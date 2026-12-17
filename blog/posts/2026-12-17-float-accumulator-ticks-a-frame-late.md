---
published: 2026-12-17T16:00:00Z
tags:
  - rust
  - gamedev
  - tips
---

# A float accumulator ticks a frame late

In [Salt Line](https://github.com/cascadiacollections/saltline) the Drone Trial summed each frame as
an `f64` and stepped while the sum held a tick. At 144 Hz it landed a hair under, so the tick ran a
frame late.

I made the fix in Racer first and ported it. The change is
[saltline#279](https://github.com/cascadiacollections/saltline/pull/279)
([`6438d165`](https://github.com/cascadiacollections/saltline/commit/6438d1658bf2a0e3196ffe006adddd76be61ed0a)).
The listings are from that commit.

## Six frames should be five ticks

`salt_line_sim::DT` is fixed:

```rust
/// Fixed simulation timestep. Never make this variable.
pub const DT: f64 = 1.0 / 120.0;
```

Six frames of `1/144` are `1/24` of a second. Five ticks of `1/120` are `1/24` too. In real
arithmetic the sixth frame finishes the fifth tick.

Racer's `Game::racing` added the frame and stepped while the sum held a tick:

```rust
self.acc += delta;
let mut last = player;
while self.acc >= DT {
    self.acc -= DT;
```

`DT` there is `1/120`. The tick reads `player`, the input for this frame. On the sixth frame, four
ticks have already been taken. What is left is six additions of `1/144` minus four
of `1/120`. That remainder lands a hair under `DT`. The tick due on the sixth frame's last instant
runs on the seventh frame, with that frame's keys.

Salt Line's `step_trial` did the same sum. `accumulator` started at `0.0`, and each frame did this:

```rust
trial.accumulator += delta;
for _ in 0..240 {
    let can_step = self.trial.as_ref().is_some_and(|trial| {
        trial.accumulator >= salt_line_sim::DT && !trial.simulation.finished()
    });
```

A tick that ran then subtracted `DT`:

```rust
trial.simulation.step();
trial.accumulator -= salt_line_sim::DT;
```

A shot is stamped with the sim's tick when it is fired. The tick that should have closed the
previous frame was still waiting, so a shot fired on the next frame was recorded a tick early, and
the round ended a tick short.

The same miss showed up at 48 and 165 Hz with even frames, at 75 Hz with frames 30% long and short
by turns, and at 90 and 144 Hz when the frames are whole microseconds. At 144 Hz those frames are
6944 and 6945 µs. In Racer, two seconds of play ended a tick short in each of those cases, and at
144 Hz with even frames.

The old Salt Line test only played 30, 60, 90 and 120 Hz. Its comment already named the other rates:

```rust
/// The shots sit exactly on tick boundaries. At some rates (48 and 144 Hz,
/// say) the summed frame times fall a hair short of one, so a shot is
/// taken a tick earlier and the round ends a tick short. The trial still
/// records the tick each shot was fired on, so its replay is exact; real
/// frame times jitter by far more than that.
```

`1/144` and `1/120` are not exact `f64` values, because 144 and 120 are not powers of two. Repeated
addition drifts relative to the threshold the `while` compares against. The usual fixed-timestep
accumulator does this: add the frame, step while the sum holds one tick. That is the loop from
[Fix Your Timestep](https://gafferongames.com/post/fix_your_timestep/).
The comparison is the part that drifts, and the late tick takes the next frame's input.

## Count the frame in whole units

`frame::TickClock` counts frame time in integer units, 9,009,000,000 a second. A frame is rounded
once. After that the clock only adds and subtracts.

```rust
/// Sim ticks a second: [`salt_line_sim::DT`] is `1 / TICKS_PER_SEC`.
pub const TICKS_PER_SEC: u64 = 120;
const _: () = assert!(salt_line_sim::DT == 1.0 / TICKS_PER_SEC as f64);

/// Units the sim clock counts a frame in, per second:
/// 2⁶·3²·5⁶·7·11·13. Every whole microsecond (the engine's own clock) is a
/// whole number of them, and so is a sim tick and a frame at every common
/// refresh rate: 30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 180, 240,
/// 360 Hz and the 1001-based 59.94 and 119.88.
pub const UNITS_PER_SEC: u64 = 9_009_000_000;

/// One sim tick in [`UNITS_PER_SEC`] units.
pub const UNITS_PER_TICK: u64 = UNITS_PER_SEC / TICKS_PER_SEC;
const _: () = assert!(UNITS_PER_SEC.is_multiple_of(TICKS_PER_SEC));
```

The const assertion ties the clock's 120 ticks a second to `salt_line_sim::DT`.

A microsecond is `1/1_000_000` of a second, and `1_000_000 = 2^6 · 5^6`.
A tick needs `120 = 2^3 · 3 · 5`. `72` and `144` need a second `3`.
A microsecond's factors are twos and fives. `165 = 3 · 5 · 11`.
The test's 59.94 Hz frame is `1001/60_000` seconds, and the comment lists 119.88 Hz as the other 1001-based rate.
`1001 = 7 · 11 · 13`.

Grouped, the constant is `1_000_000 × 9 × 1001 = 9_009_000_000`,
which is `2^6 · 3^2 · 5^6 · 7 · 11 · 13`. The `9` is the `3^2`. A whole microsecond, a tick, and a frame at every
rate in the comment are whole numbers of units. The test checks the integer rates with
`UNITS_PER_SEC.is_multiple_of(hz)`.

`add` rounds one frame to the nearest unit. Negative and NaN count as no time. The cast saturates,
so an infinite frame cannot wrap:

```rust
/// A frame of `seconds`. Negative and NaN count as none.
pub fn add(&mut self, seconds: f64) {
    // `as` saturates: NaN and negatives are 0, and the caller's clamp
    // (`resume::frame_delta`) keeps the frame short, so the sum stays
    // far from overflow.
    let units = (seconds * UNITS_PER_SEC as f64).round() as u64;
    self.units = self.units.saturating_add(units);
}

/// Take one tick if a whole one has built up.
pub fn take(&mut self) -> bool {
    let due = self.units >= UNITS_PER_TICK;
    if due {
        self.units -= UNITS_PER_TICK;
    }
    due
}
```

In Racer a NaN frame used to make `acc` NaN, which froze the race until the next one began. Salt
Line already dropped NaN and negative frames in `resume::frame_delta`. The clock counts them as no
time too.

`step_trial` adds the frame, then takes ticks from the clock:

```rust
trial.clock.add(delta);
for _ in 0..240 {
    let can_step = self
        .trial
        .as_mut()
        .is_some_and(|trial| !trial.simulation.finished() && trial.clock.take());
    if !can_step {
        break;
    }
```

## The same trial at every refresh rate

`the_trial_is_the_same_at_30_60_90_and_120_hz` became `the_trial_is_the_same_at_every_refresh_rate`.
It plays ten rates, 30, 48, 50, 60, 75, 90, 120, 144, 165 and 240 Hz, at three paces. Even frames
are `1/hz`. Uneven frames alternate 30% long and 30% short. Whole microseconds are what the engine's
clock counts, spread so the second is exact. Each pace sums to one second.

Three seconds: an aim tap on the first frame, and shots on the first frame of the second and third
seconds. Every case has to reach tick 360, with the shots on ticks 120 and 240, and the same state
hash, commands and ammo as 60 Hz even.

```rust
let at_60 = play(60, Pace::Even);
assert_eq!(at_60.0, 360);
let fired: Vec<_> = at_60.2.iter().map(|c| c.tick).collect();
assert_eq!(fired, [120, 240], "both shots fired on the second");
```

Before the fix, the failing cells were a tick short, and both shots a tick early. 30, 50, 60, 120
and 240 Hz passed on every pace.

| Hz  | even                     | uneven ±30%              | whole µs                 |
| --- | ------------------------ | ------------------------ | ------------------------ |
| 48  | 359 ticks, shots 119/239 | pass                     | pass                     |
| 75  | pass                     | 359 ticks, shots 119/239 | pass                     |
| 90  | pass                     | pass                     | 359 ticks, shots 119/239 |
| 144 | 359 ticks, shots 119/239 | pass                     | 359 ticks, shots 119/239 |
| 165 | 359 ticks, shots 119/239 | pass                     | pass                     |

After the fix, every cell passes. The clock's own test wants the fifth tick on the sixth 144 Hz
frame, and the same pattern again over the next six:

```rust
// Five ticks to six frames at 144 Hz, the fifth on the sixth frame;
// a float sum of 1/144 fell short and took it a frame late.
let t = ticks_per_frame([1.0 / 144.0; 12]);
assert_eq!(t, [0, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1]);
```

One second at each listed rate sums to 120 ticks. So do 6944 and 6945 µs frames at 144 Hz. A single
microsecond is `UNITS_PER_SEC / 1_000_000` units.

Racer's test is the same shape over two seconds, right then left. It has to be 240 ticks, with the
same state hash as 30 Hz even. The failing cells above were 239 ticks before that fix.

The trial's replay stores each shot's tick, so a stored replay is unaffected. Runs and matches
resolve a whole shot when it is fired, so their frame rate only paces the animation. The sim is
untouched. The determinism digest stays `0x1b3cfe1e37a5c99b`, and the trial digest stays
`0xff8e006571cf0da1`.
