---
published: 2026-12-11T16:00:00Z
description: ShoutKit's level meter eased with SwiftUI at 120 Hz for data that changes ten times a second. Two CAShapeLayers took the app from 18.4% of a core to 5.0%.
tags:
  - ios
  - swift
  - performance
---

# The level meter was 120 SwiftUI updates a second

With Now Playing on screen, [ShoutKit](https://github.com/cascadiacollections/shoutkit) used 18.4% of one core on an iPhone 18 Pro, and almost all of it was the level meter. The meter's data changes ten times a second. SwiftUI was easing between frames at the display's 120 Hz, on the main thread. [shoutkit#314](https://github.com/cascadiacollections/shoutkit/pull/314) ([`129fe09`](https://github.com/cascadiacollections/shoutkit/commit/129fe09df29b8233f42537475bf11c0642989802)) draws it with two `CAShapeLayer`s and lets the render server do the easing. The same five-minute run now uses 5.0%.

## Where the 18% went

The runs were on an iPhone 18 Pro (iOS 27.3), a Release build with `Shipping.xcconfig`, the built-in speaker and one live MP3 stream. They were recorded with `xctrace` (Time Profiler and Activity Monitor), five minutes each. With Show Visualizer on, the process used 18.4% of a core. With it off, about 4%. The analysis behind the meter, ten DFTs a second, was 0.1%. The difference was the main thread and SwiftUI's render thread.

The meter got a new frame of band levels ten times a second and eased to it with `.animation(_:value:)`:

```swift
GeometryReader { proxy in
    HStack(spacing: barSpacing) {
        ForEach(levels.bands.indices, id: \.self) { band in
            bar(
                level: displayed(levels.bands[band]),
                peak: displayed(peakHold.peaks.indices.contains(band) ? peakHold.peaks[band] : 0),
                height: proxy.size.height,
            )
        }
    }
}
.animation(reduceMotion ? nil : animation, value: levels)
.animation(reduceMotion ? nil : animation, value: peakHold)
```

The animation was `.easeOut(duration: 0.12)`, slightly longer than the gap between frames, so steps read as motion. SwiftUI runs that animation at the display's refresh rate. On this phone that is 120 a second. Each pass is a graph update, a layout pass and a commit on the main thread. The data was changing ten times a second, and the app was doing 120 rounds of work to show it.

## Two fixes that did not fix it

Fewer views. The 24 bands were 72 views. Drawing them as two animatable shapes changed nothing that mattered: 18.0% against 18.4%. The cost was one update per display frame, not the number of views in each update.

A slower clock. A `Canvas` on a 30 Hz `TimelineView`, with its own easing, got to 14.6%. Each tick is still a SwiftUI update, and each one in this view tree took about three milliseconds. Fewer ticks only reduced the cost a little. Any per-frame SwiftUI work was still too much.

## Let the render server ease

On UIKit platforms, `LiveAudioLevelsView` now hosts `LevelMeterLayerView`: one `CAShapeLayer` for the bars and one for the peak caps. When a frame arrives, each layer gets its new path and one `CABasicAnimation` from the path on screen to the new one:

```swift
/// Eases from wherever the layer is on screen now, so a frame that
/// lands mid-move bends the motion instead of restarting it.
private func set(_ path: CGPath, on layer: CAShapeLayer, easing: AudioLevelsView.Easing?) {
    let onScreen = layer.presentation()?.path ?? layer.path
    layer.removeAnimation(forKey: Self.animationKey)
    layer.path = path
    guard let easing, easing.duration > 0, let onScreen, UIAccessibility.isReduceMotionEnabled == false else {
        return
    }
    let animation = CABasicAnimation(keyPath: "path")
    animation.fromValue = onScreen
    animation.toValue = path
    animation.duration = easing.duration
    animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
    layer.add(animation, forKey: Self.animationKey)
}
```

The render server interpolates the path at the display's rate, so the motion is as smooth as before. The app works when a frame arrives, ten times a second, not 120. Starting from `presentation()` matters: frames arrive every 100 ms and the easing lasts 120 ms, so most frames land mid-move. Starting from the model value would make the bars jump.

## A frame that is not a view update

A layer only helps if a new frame does not also go through SwiftUI. Before, every frame wrote two pieces of `@State`: the levels, and the auto-gain that scales quiet stations up. Each write is a view update.

Frames now go to the layer through `LevelMeterSurface`, a plain object SwiftUI does not observe:

```swift
final class LevelMeterSurface {
    weak var view: LevelMeterLayerView?
    private var frames = LevelFrameBuilder(showsPeaks: true)

    func show(_ levels: AudioLevels, showsPeaks: Bool, easing: AudioLevelsView.Easing?) {
        frames.showsPeaks = showsPeaks
        view?.show(frames.frame(for: levels), easing: easing)
    }
}
```

The auto-gain moved into the metering task as a local:

```swift
// Local, not view state: a write to `@State` on every frame is a view
// update on every frame.
var autoGain = AutoGain()
// Ends when this task is cancelled (`isMetering` flipped, or the view
// left the hierarchy), which ends the stream.
for await frame in source() {
    let scaled = autoGains ? autoGain.apply(to: frame) : frame
    show(displayBandCount.map { scaled.resampled(to: $0) } ?? scaled, easing: AudioLevelsView.defaultEasing)
}
```

The task still runs only while `isActive && scenePhase == .active`. Cancelling it ends the stream, which removes the audio tap.

## Paths must keep their shape

Core Animation interpolates between two paths only when they have the same elements in the same order. Two things would have broken that.

The first was `addRoundedRect`. Its element count is its own business, and it changes for a degenerate rectangle, such as a bar at its minimum height. `LevelBarsLayout` builds every capsule by hand from the same ten elements: a move, four lines, four quarter-circle curves and a close.

```swift
/// A rounded rectangle with fully round ends, as four lines and four
/// quarter-circle curves. Not `addRoundedRect`, whose element count is its
/// own business and changes for a degenerate rectangle.
private static func addCapsule(_ rect: CGRect, to path: CGMutablePath) {
    let radius = min(rect.width, rect.height) / 2
    // The usual cubic approximation of a quarter circle.
    let control = radius * 0.552_284_75
    path.move(to: CGPoint(x: rect.minX + radius, y: rect.minY))
    path.addLine(to: CGPoint(x: rect.maxX - radius, y: rect.minY))
    // ...three more corners and sides...
    path.closeSubpath()
}
```

The second was silence. A band at zero has no peak cap, and skipping it would change the element count from one frame to the next. A silent band's cap is an empty rectangle in place, so the count never depends on the levels. A test pins the element count. If the number of bands changes, the paths cannot be interpolated, so the view jumps to the new frame instead of easing.

## Tint, not foreground style

A `UIView` cannot read SwiftUI's foreground style. It can read `tintColor`, which SwiftUI's `.tint` reaches. All three places that use the meter already set `.foregroundStyle(.tint)`, so nothing changed on screen. The layers take the tint in `tintColorDidChange()`, so the meter still follows the artwork's color.

## Numbers

Foreground, Now Playing on screen, five minutes. Where there are two numbers there were two runs. The first run on `main` was recorded without Activity Monitor, so some `main` rows have one number.

|                                      | main       | #314           |
| ------------------------------------ | ---------- | -------------- |
| CPU, % of one core (process)         | 18.4       | 5.1, 5.0       |
| Main thread, % of one core           | 11.4, 11.5 | 3.5, 3.4       |
| SwiftUI render thread, % of one core | 4.8, 4.9   | 0.0, 0.0       |
| Wakeups per second                   | 112        | 67, 67         |
| Context switches per second          | 675        | 270, 276       |
| Memory footprint, steady             | 52.9 MiB   | 49.2, 49.7 MiB |
| Main-thread hangs over 250 ms        | 0, 0       | 0, 0           |

Background streaming did not change and was not expected to: the meter is off when the scene is not active. It used 0.7% of a core on `main` and 0.8% with the change, one run each. Station switching and cold launch were also recorded. Those times depend mostly on each stream's connect time, and the samples were small, so I read them as no change.

`AudioLevelsView`, the data-driven view, stays. It is the macOS and watchOS path, now the `Canvas` version on a 30 Hz timeline that stops once the bars reach the newest frame. Its `animation: Animation?` parameter became `easing: Easing?`, because a SwiftUI `Animation` cannot be evaluated by hand. Nothing outside the repository used it.

## Not done

The tests cover layout, path element counts, easing and the frame builder: 35 pass in `Packages/AudioLevels`. The meter was checked by eye on the device, on Now Playing and in the mini player. The by-hand playback checks were not run: a call or Siri interrupting, headphone and AirPlay route changes, lock-screen controls, resume after background. The change does not touch playback code, but those checks were the reason it started as a draft.

## What I would repeat

- **Count updates, not views.** Going from 72 views to two shapes saved 0.4 points. Going from 120 updates a second to ten saved thirteen.
- **On a 120 Hz screen, `.animation(_:value:)` runs 120 times a second.** That rate does not depend on how often the value changes. For data that changes ten times a second, that is twelve rounds of main-thread work per frame of data.
- **Hand repeating easing to Core Animation.** Each frame of data becomes one `CABasicAnimation`, starting from the presentation layer.
- **Keep path element counts fixed.** Build shapes by hand, and draw an empty shape rather than skip one.
- **Keep per-frame values out of `@State`.** A write to `@State` on every frame is a view update on every frame, even if nothing in the view reads it.
