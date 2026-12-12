---
published: 2026-12-12T16:00:00Z
description: ShoutKit's playing indicator kept animating behind the Now Playing sheet, since a sheet leaves the scene active. Core Animation cut its main-thread cost to 0.
tags:
  - ios
  - swift
  - performance
---

# A sheet does not pause a TimelineView

The three small bars over the playing station's artwork in [ShoutKit](https://github.com/cascadiacollections/shoutkit) used 2 to 3.5% of a core on the main thread, for as long as a station played. That included the time they were covered by the Now Playing sheet, where nobody could see them. [shoutkit#315](https://github.com/cascadiacollections/shoutkit/pull/315) ([`9f72e49`](https://github.com/cascadiacollections/shoutkit/commit/9f72e49e37decade14fe7f5e9dd947032e85277b)) animates them with Core Animation instead. The main thread went to 0.0%.

## What was left after the meter

[shoutkit#314](https://github.com/cascadiacollections/shoutkit/pull/314) moved the level meter off SwiftUI. To see what else moved, I profiled with Show Visualizer off, so the meter was not drawing at all. The setup was an iPhone 18 Pro (iOS 27.3), a Release build with `Shipping.xcconfig`, the built-in speaker, one live MP3 stream and `xctrace` Time Profiler. The main thread still used 2 to 3.5% of a core. It did so on Listen Now, the station list, and with Now Playing covering the list. The cost was `PlayingIndicator`.

## Eight updates a second, behind the sheet

The indicator was a `TimelineView` driving a sine wave:

```swift
TimelineView(.animation(minimumInterval: 0.12, paused: isPaused)) { timeline in
    let time = timeline.date.timeIntervalSinceReferenceDate
    HStack(alignment: .bottom, spacing: 2) {
        ForEach(0 ..< 3, id: \.self) { index in
            Capsule()
                .fill(color)
                .frame(width: 3, height: barHeight(index: index, time: time))
        }
    }
}
```

```swift
private func barHeight(index: Int, time: TimeInterval) -> CGFloat {
    guard !isPaused else { return 6 }
    let phase = time * 6 + Double(index) * 1.7
    let normalized = (sin(phase) + 1) / 2 // 0...1
    return 4 + normalized * 10
}
```

A minimum interval of 0.12 seconds is about eight ticks a second. Each tick is a SwiftUI graph update, a layout pass and a commit, and in this view tree each one takes a few milliseconds.

The indicator already tried not to waste them. An August change paused it when the scene was not active:

```swift
private var isPaused: Bool {
    !isAnimating || reduceMotion || scenePhase != .active
}
```

That covers a locked screen and a backgrounded app. It does not cover a sheet. Presenting a sheet does not change `scenePhase`: the scene is still foreground and active, and only part of the view tree is covered. Now Playing is a sheet. A listener with the screen on is mostly looking at Now Playing, so the indicator under it kept ticking where nobody could see it.

## Three layers and one animation each

`PlayingIndicator` now hosts `PlayingIndicatorBarsView`: three `CALayer`s anchored at the bottom. Each has one repeating, auto-reversing animation on its height:

```swift
let animation = CABasicAnimation(keyPath: "bounds.size.height")
animation.fromValue = PlayingIndicatorLayout.heights.lowerBound
animation.toValue = PlayingIndicatorLayout.heights.upperBound
animation.duration = PlayingIndicatorLayout.halfCycle
animation.autoreverses = true
animation.repeatCount = .infinity
animation.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
animation.timeOffset = PlayingIndicatorLayout.timeOffset(forBar: index)
animation.isRemovedOnCompletion = false
bar.add(animation, forKey: Self.animationKey)
```

The render server runs these. The app does nothing per frame, whether the bars are visible or covered by a sheet. Covered bars cost no main-thread time, so the sheet case no longer needs its own pause.

## The same motion, without the sine

The old wave was `4 + 10 * (sin(6t + 1.7i) + 1) / 2`. That gives heights from 4 to 14 points, a period of 2π/6, about 1.05 seconds, and each bar 1.7/6 of a second ahead of the one before it. The layout keeps those numbers:

```swift
static let heights: ClosedRange<CGFloat> = 4 ... 14

/// One rise, or one fall. A bar's full cycle is twice this.
static let halfCycle: CFTimeInterval = .pi / 6

/// How far each bar runs ahead of the one before it, so the three never
/// move together.
static func timeOffset(forBar index: Int) -> CFTimeInterval {
    Double(index) * 1.7 / 6
}
```

An ease-in-out curve between the two heights, reversing at each end, follows a sine closely. `timeOffset` starts each bar partway through its cycle, which gives the stagger. A test checks the layout, the stagger, and that the bars animate only while playing and in a window.

## Core Animation drops animations

Core Animation removes a layer's animations when its view leaves the window, and when the app goes to the background. The SwiftUI version restarted on its own. The layer version has to put its animations back:

```swift
/// Core Animation drops a layer's animations when its view leaves the
/// window or the app goes to the background, so put them back whenever
/// the view is on screen again.
override func didMoveToWindow() {
    super.didMoveToWindow()
    updateAnimations()
}
```

`updateAnimations()` removes the animation when the indicator is paused or has no window. Otherwise it adds the animation, but only if the layer does not already have it, so a SwiftUI update does not restart the bars mid-cycle. The indicator still rests when the station is not playing, under Reduce Motion, and when the scene is not active.

## Numbers

Show Visualizer was off, so the level meter was not in these numbers. The runs were 45 to 60 seconds, not the five minutes I used for the meter.

|                                              | main     | #315       |
| -------------------------------------------- | -------- | ---------- |
| Now Playing open: main thread, % of one core | 3.5, 2.8 | 0.0, 0.0   |
| Now Playing open: process CPU, % of one core | 4.4, 3.7 | 0.45, 0.45 |
| Listen Now: main thread, % of one core       | 2.1      | 0.0        |
| Listen Now: process CPU, % of one core       | 2.4      | 1.4        |

Process CPU includes the audio render thread. The profiler sampled that thread at anywhere from 0 to 1% between otherwise identical runs, so the main-thread rows are the comparison to trust. Background streaming was not measured again: the indicator already rested there.

## Not done

The indicator was checked on the device, on the playing station's tile and in the mini player. Two things were not run. One is the by-hand playback checks: a call or Siri interrupting, route changes, lock-screen controls, resume after background. The other is a look at the indicator after returning from the background, which is when `didMoveToWindow` has to put the animations back.

## What I would repeat

- **`scenePhase` is not visibility.** A sheet covers the view and leaves the scene active. A pause tied to `scenePhase` keeps running under it.
- **Give a repeating decoration to Core Animation.** `repeatCount = .infinity` with `autoreverses` costs the app nothing per frame, visible or covered.
- **Put the animations back in `didMoveToWindow`.** Core Animation drops them when the view leaves its window or the app goes to the background. Check that the animation is missing before adding it, so an update does not restart the motion.
- **Turn off the biggest cost before profiling the next one.** With the meter on, this 3% was noise under 18%.
