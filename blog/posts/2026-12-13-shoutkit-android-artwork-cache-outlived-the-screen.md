---
published: 2026-12-13T16:00:00Z
description: ShoutKit for Android kept browsing artwork in memory during screen-off playback. The UI-hidden signal never arrives then, so the app makes its own.
tags:
  - android
  - audio
  - performance
---

# The artwork cache outlived the screen

With a station playing and the screen off, [ShoutKit for Android](https://github.com/cascadiacollections/shoutkit-android) still held the artwork it had decoded while the listener browsed. Coil gives its memory cache back on `onTrimMemory`, and the system does not send `TRIM_MEMORY_UI_HIDDEN` while a foreground service keeps the process running. [shoutkit-android#360](https://github.com/cascadiacollections/shoutkit-android/pull/360) ([`875e8a2`](https://github.com/cascadiacollections/shoutkit-android/commit/875e8a2a23d597bb7fabedc2fec885d02bb2f17c)) clears that cache when the last activity stops. It also stops allocating a 512 KB buffer for a feature that is off.

## Why memory with the screen off matters now

A radio app spends most of its life with no UI. The process stays alive because a `mediaPlayback` foreground service is playing, and nothing is drawn. Android 18 gives a process in that state a per-process memory limit, for every app, [whatever its `targetSdkVersion`](https://developer.android.com/about/versions/18/features-and-changes). `mediaPlayback` is one of the service types it covers; only visible UI and the `camera`, `microphone` and `phoneCall` types are exempt. The limit is soft. Crossing it does not kill the app, but the kernel starts evicting the app's cold file-backed pages and compressing its idle heap into zRAM, so the app runs slower. It is [rolling out in stages during the beta](https://developer.android.com/blog/posts/the-first-beta-of-android-18), so a Beta 1 device may not enforce it yet. Memory that only the UI needs should be given back when the UI goes away.

Nothing in the app reacted to the UI going away. That left two things that were not needed with the screen off.

## The signal that never comes

`AppImageLoader` builds Coil with its default memory cache, a fraction of the heap limit. Coil 3.6.3 gives that cache back on `onTrimMemory`. The usual "the UI is gone" callback is `TRIM_MEMORY_UI_HIDDEN`. The system does not send it while a foreground service keeps the process running, which is exactly the case here. The artwork from a browsing session stayed resident for as long as the radio played.

So the app makes its own signal from activity lifecycle callbacks:

```kotlin
internal class UiPresence(private val onHidden: () -> Unit) : Application.ActivityLifecycleCallbacks {

    private var startedActivities = 0

    override fun onActivityStarted(activity: Activity) {
        startedActivities++
    }

    override fun onActivityStopped(activity: Activity) {
        // A stop this class never saw the start of (registered late) must not go negative.
        startedActivities = (startedActivities - 1).coerceAtLeast(0)
        if (startedActivities == 0 && !activity.isChangingConfigurations) onHidden()
    }

    // ...the other callbacks do nothing...
}
```

It counts started activities. When the count reaches zero, no UI is on screen. Two cases do not count as hiding. A rotation stops the activity to recreate it, so `isChangingConfigurations` rules it out. Moving from one activity to another starts the next before stopping the last, so the count never reaches zero.

## Release only what the UI can rebuild

`SirApp` registers it in `onCreate`:

```kotlin
// With no activity on screen, give back the artwork only the UI was using. Playback,
// its notification and its controllers do not go through this.
registerActivityLifecycleCallbacks(UiPresence(AppImageLoader::releaseMemoryCache))
```

`releaseMemoryCache()` clears Coil's memory cache and nothing else:

```kotlin
// The loader handed to Coil as its singleton, so [releaseMemoryCache] can reach its cache
// without asking Coil for the singleton (which would build one in a UI-less process).
@Volatile
private var current: WeakReference<ImageLoader>? = null

fun releaseMemoryCache() {
    current?.get()?.memoryCache?.clear()
}
```

The weak reference is there for one case. If no screen has loaded an image yet, asking Coil for its singleton would build an image loader just to clear an empty cache. With the reference, that case does nothing.

The cache only holds decoded images kept for reuse. Images a screen is still showing are held by that screen. The disk cache is untouched, and the cache's size limit is unchanged, so it refills when the listener opens the app again. The notification and lock-screen artwork are loaded by the media session, not by this loader.

## 512 KB for a feature that is off

The playback service owns a time-shift buffer, a `CircularByteBuffer` for seeking back in a live stream. It was allocated when the service was created. `SEEKBACK_ENABLED` is `false`, so nothing ever wrote to it, and the service held 512 KB (`REPLAY_BUFFER_SIZE = 524_288`) for its whole life.

The array is now allocated by the first write:

```kotlin
// Allocated by the first write, not at construction: a service holds one of these for its
// whole life, and one that never time-shifts (a direct-read player) must not pay for it.
// Guarded by [lock]. Kept across [clear] so a station change does not reallocate it.
private var storage: ByteArray? = null
```

The read path cannot meet a missing array: unread bytes exist only after a write, and the first write allocates. `clear()` keeps the array, so changing station does not allocate a new one.

## Checked, and left alone

- The level meter already stops with the activity (`repeatOnLifecycle(STARTED)`).
- Tearing down the service already releases everything it holds.
- The app's other caches are LRU-bounded.

## Tests

`UiPresenceTest` covers the last activity stopping, every return to the background, moving between two activities, a rotation, and a stop without a matching start. `AppImageLoaderTest` covers the release. `UiHiddenMemoryTest` runs the real `SirApp` and service through five background cycles. The cache is cleared each time, and the player instance, `playWhenReady` and the media item stay the same. The test fails without the hook. Two `CircularByteBufferTest` cases cover the lazy allocation.

## Numbers

I used a Pixel 10 on Android 17 (API 37.2) with an R8-minified benchmark build. Each run was three cycles of browsing, then Home, while playing. PSS was read 20 seconds after Home.

|           | Before       | After        |
| --------- | ------------ | ------------ |
| Total PSS | 66.8–67.6 MB | 58.2–63.2 MB |
| Graphics  | 18.4 MB      | 14.9–16.6 MB |
| Playback  | playing      | playing      |

That is a small saving. The Browse list I used has little artwork, and the before and after columns come from separate process launches.

Those runs pressed Home with the screen on, so I also measured with the screen off, the case the change is for. I used the same phone and build, with one run per build. I chose the Jazz genre, scrolled its list, played a station and opened the player. In the foreground, both builds used 134 MB. Then I pressed the sleep key and read PSS 30 and 60 seconds later. The station was still playing at every read.

|                   | Before  | After   |
| ----------------- | ------- | ------- |
| Total PSS at 30 s | 63.0 MB | 63.3 MB |
| Total PSS at 60 s | 65.9 MB | 62.7 MB |
| Graphics          | 18.1 MB | 15.1 MB |

Turning the screen off stops the activity, just as Home does, so the hook runs. Graphics was 3 MB lower after the change at both reads, close to the Home runs. The two total readings differed by about as much as the noise between them. Most of the drop from 134 MB is the system freeing the UI's graphics buffers, which happens with or without this change.

## Not tested

- Android 18 itself: I have no device with it. This Android 17 build already answers `adb shell am memory-limiter status`. It reports limits on, and for a process with no visible UI a `memHigh` of 3,686 MB and a `memMax` of 4,096 MB. The app used 63 MB. `dumpsys meminfo` showed no `Limit` row. I can't tell from here whether Android 18 sets lower limits.
- Bluetooth route changes, Cast handoff, Android Auto and Wear.

The change does not touch how those play.

## What I would repeat

- **A foreground service hides `TRIM_MEMORY_UI_HIDDEN`.** If the process stays alive for playback, build the UI-hidden signal from activity callbacks, and rule out rotation.
- **Release only what the UI can rebuild, from code that can run any number of times.** A reuse cache qualifies. Anything playback reads does not.
- **Don't build a singleton just to clear it.** Keep a weak reference to the instance you handed over.
- **Allocate for a feature when it is first used.** A buffer for a disabled feature cost 512 KB for as long as the service ran.
- **Report a small saving as small.** On a Browse list with little artwork, I measured 3.6 to 9.4 MB of PSS after Home and 3 MB of graphics memory with the screen off.
