---
published: 2026-12-09T16:00:00Z
description: ShoutKit used 4% over 36 minutes with the screen locked. It decoded at 44.1 kHz on a 48 kHz route, so every callback resampled. Energy is unmeasured.
tags:
  - audio
  - ios
  - performance
  - swift
---

# The player decoded at 44.1 on a 48 kHz route

Settings > Battery on Dec 5, 2026 showed [ShoutKit](https://github.com/cascadiacollections/shoutkit) at 4% over 36 minutes, 0 minutes on screen and 36 minutes in the background, and the phone was hot. One live station was playing with the screen locked. Those listens were almost entirely the Opie and Anthony stream. [shoutkit#307](https://github.com/cascadiacollections/shoutkit/pull/307) ([`4a71347`](https://github.com/cascadiacollections/shoutkit/commit/4a71347d98db3466c6ef693a1bc33ec008de774a)) builds the player at the route's sample rate, asks for a 40 ms IO buffer, detaches a flat equalizer, and stops a 1 Hz countdown while the app is backgrounded. That environment could not measure energy. The on-device comparison is still to come.

## What that stream was

The player uses `https://stream.zeno.fm/5pvcfhqnclquv`. Opening it the way playback does (`Icy-MetaData: 1`, follow redirects) does one 302 onto a signed `stream-175.surfernetwork.com` URL. `Content-Type` is `audio/aac`. A stripped capture and the ADTS header agree: AAC-LC (ADTS profile 1), 44100 Hz (`sample_rate_index` 4), stereo. `icy-br` is 64. ffprobe reported about 67 kbps, and the socket read at about 76 kbps. There is no playlist.

`icy-metaint` is 16000, a slot about every 2 seconds. In about 85 seconds there were 44 slots, 43 of them a zero-length byte. One block carried `StreamTitle='Opie & Anthony - 2009-08-20 Worst Of with Bill Burr'`. The demuxer does not callback on a zero-length byte, so that capture woke the app for metadata once. The signed URL's query is a JWT with a 60-second expiry. The socket was still streaming at 75 seconds, when the capture stopped. ShoutKit keeps the zeno.fm URL, so a later reconnect asks zeno for a fresh token.

The stream is AAC-LC at 44.1 kHz. The capture had one redirect, one title, and no drop.

## `play(source:format:)` ignores `format`

[AudioStreaming](https://github.com/dimitris-c/AudioStreaming) 1.4.6, the release ShoutKit pins, builds the player's output format once from `AudioPlayerConfiguration.outputSampleRate`. `AudioPlayer()` uses `.default`, 44.1 kHz. `play(source:format:)` ignores `format`. The engine constructed `AudioPlayer()` and passed a 44.1 kHz `streamOutputFormat()`. The iPhone route runs at 48 kHz, and the engine renders manually, so the output unit resampled 44.1 to 48 on every hardware callback for the whole session.

The pull request cites upstream's note on [AudioStreaming#146](https://github.com/dimitris-c/AudioStreaming/pull/146): a 48 kHz route resamples again in the output unit, and a 48 kHz source is converted down and then back up. This station is already 44.1 kHz, so the extra conversion was the output unit's 44.1 to 48.

The player is now built at 44.1, 48, or 96 kHz, whichever `AVAudioSession.sampleRate` reports within 1 Hz after the session is active. 0, the value before activation, and a voice rate stay at 44.1:

```swift
static let fallbackSampleRate: Double = 44_100

private static let supportedSampleRates: [Double] = [44_100, 48_000, 96_000]

static func outputSampleRate(matching hardwareSampleRate: Double) -> Double {
    for rate in supportedSampleRates where abs(rate - hardwareSampleRate) < 1 {
        return rate
    }
    return fallbackSampleRate
}
```

The comment on `supportedSampleRates` names 8, 16, and 32 kHz as voice rates to leave alone. Matching one would throw away a music stream's highs, and the playback category does not stay there. `PlaybackRenderFormatTests` adopts 44.1, 48, and 96 kHz, treats 47999.4 Hz as 48 kHz, and leaves 0, 16 kHz, 8 kHz, and -1 at 44.1.

`activateAndAdoptRoute()` calls `setActive`, then replaces the player when the route's rate differs, before audio starts. `sampleRate` is 0 until activation. A same-rate resume still calls `player.resume()`, which acts only when AudioStreaming's state is `.paused`. A resume whose route rate changed installs a new player. That player is not paused, so `resume()` calls `replayCurrentStream()` and rejoins. A route change during playback does not rebuild. `adoptActiveRouteSampleRate()` says that would cut a stream already playing on the new route. The mismatch lasts until the next start, resume, or rejoin.

The format is still passed, at the player's rate, so the two cannot drift if a later release starts reading the argument:

```swift
/// The format passed to `play(source:)`. AudioStreaming 1.4.6 ignores it and
/// decodes to the player's own rate; it is still passed at that same rate
/// so the two cannot drift if a later release starts reading it again.
static func streamOutputFormat(sampleRate: Double) -> AVAudioFormat {
    // Force-unwrap is safe: a fixed, standard PCM layout.
    // swiftlint:disable:next force_unwrapping
    AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 2, interleaved: true)!
}
```

```swift
let format = Self.streamOutputFormat(sampleRate: playerOutputSampleRate)
player.play(source: source, entryId: url.absoluteString, format: format)
```

For this station one conversion remains. The source is 44.1 kHz and the route is 48 kHz. Before, the decoder emitted 44.1 and the output unit resampled on every callback. After, the player is built at the route rate, so the converter does 44.1 to 48 as AAC frames arrive and the output unit does not. Forcing the session to 44.1, so this stream needed no resample, was left alone. The built-in route often stays at 48 kHz, a 48 kHz station would then pay the conversion, and the measurement would be comparing something else.

`playerConfiguration(outputSampleRate:)` spells the configuration out. The public initializer defaults `enableLogs` to `true`, which is not `AudioPlayerConfiguration.default`. Setting only the rate would turn the library's logger on. The configuration passes `enableLogs: false` and `bufferSizeInSeconds: 10`, with `outputSampleRate` set.

## 40 ms, before the first `setActive`

`setPreferredIOBufferDuration` was never called. It is now `0.04`, from `configureSession` on launch and on a media-services reset, before the first `setActive`. It is not set again on resume. Setting it on an active session can reconfigure the hardware.

```swift
static let preferredIOBufferDuration: TimeInterval = 0.04
```

```swift
try session.setPreferredIOBufferDuration(PlaybackRenderFormat.preferredIOBufferDuration)
```

40 ms is about 1920 frames at 48 kHz and 3840 at 96 kHz, under AudioStreaming's 8192-frame render slice. The system default is often about 5–23 ms. The route may clamp the preference. A failure leaves the route's own buffer. A later route change can restore a shorter buffer until the session is configured again. The test checks that 44.1, 48, and 96 kHz times 0.04 seconds fit in 8192 frames and ask for more than 1024.

## Normal left five biquads in the graph

`reattachEqualizerIfNeeded()` already skips `.normal`. `setEqualizerPreset(.normal)` attached an `AVAudioUnitEQ` and zeroed the bands. A 0 dB parametric EQ still runs five biquads on every render slice until the next player rebuild. The default is Normal, and the first `start()` already rebuilds without the node, so a listener who never leaves Normal was not paying this during playback. Selecting Normal after another preset was. `.normal` now detaches it:

```swift
guard preset != .normal else {
    detachEqualizer()
    return
}
```

## A 1 Hz countdown behind the lock screen

The sleep-timer `TimelineView(.periodic(from: .now, by: 1))` was mounted whenever the timer was running, including with the scene backgrounded. `SleepTimer`'s task is what pauses playback. The timeline is the label. It is mounted only while the timer is running and `scenePhase == .active`:

```swift
if isTimerActive, scenePhase == .active {
    TimelineView(.periodic(from: .now, by: 1)) { timeline in
        content(timeline.date)
    }
} else {
    content(.now)
}
```

Backgrounded, the label stays on the last date and the timeline is not in the hierarchy.

## Checked, and set aside

These already stop, or never start, while the screen is locked:

- `LiveAudioLevelsView` meters only while `isActive && scenePhase == .active`. Cancelling that task removes the mixer tap. The DFT is an on-screen cost.
- The playing indicator's timeline already pauses when `scenePhase != .active`.
- Now Playing updates on a track change and a playback-state change. Nothing writes elapsed time on a timer. Lock-screen artwork is one fetch per URL.
- Album art is one lookup per track. ICY metadata arrives in the stream. On this station the title arrived once.
- Watch connectivity sends one application context when a station is chosen. There is no analytics SDK. MetricKit delivers about once a day. `enableLogs` stays `false`. `DebugResourceMonitor` is debug-only.
- The widget heartbeat is a file write every five minutes and does not reload the widget.
- The PCM ring is already 10 seconds. A live station sends at realtime, so a larger buffer does not let the radio sleep. The request is already `networkServiceType = .avStreaming`. Reconnects run after a failure. This stream did not drop in the 75-second capture.
- Spatial audio and head tracking stay off unless the listener turns them on.

## Still to measure

`PlaybackRenderFormatTests` runs in the existing simulator plan. It covers the rate choice and the 40 ms buffer. It does not measure energy. The pull request's on-device item is unchecked: this station, the route from the hot session, Low Power Mode off, screen locked, 30 minutes, against `main`, with the Energy gauge, Instruments, and Settings > Battery. I have no before-and-after battery or CPU number. The changelog line that background listening should warm the phone less is the intended effect.

## What I would repeat

- **Look at the real-time render callback.** The work on every hardware callback was a 44.1 to 48 resample. The IO period was whatever the route picked, often about 5–23 ms, until `configureSession` asked for 40 ms.
- **Check that the library uses the format you pass.** AudioStreaming 1.4.6 ignores `play(source:format:)`. The rate is `outputSampleRate`, fixed when the player is built. 1.4.6 already had that field. This app was still calling `AudioPlayer()`, which decodes at 44.1 kHz.
- **A 0 dB parametric EQ still runs.** Five biquads stay on the render thread until the node is detached.
- **A mounted 1 Hz timeline ticks while backgrounded.** The sleep timer's task pauses playback. The countdown label does not have to.
- **Leave the saving unmeasured until a device says so.** The mechanism is in [`4a71347`](https://github.com/cascadiacollections/shoutkit/commit/4a71347d98db3466c6ef693a1bc33ec008de774a). The 30 minute locked listen in [shoutkit#307](https://github.com/cascadiacollections/shoutkit/pull/307) has not been run.
