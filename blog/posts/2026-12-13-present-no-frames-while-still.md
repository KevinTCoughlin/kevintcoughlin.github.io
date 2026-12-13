---
published: 2026-12-13T18:00:00Z
tags:
  - android
  - gamedev
  - performance
---

# Present no frames while play is still

In [Salt Line](https://github.com/cascadiacollections/saltline), aiming is most of a run and the picture does not move. The engine still presented that frame 90 times a second.

The change is [saltline#250](https://github.com/cascadiacollections/saltline/pull/250) ([`7a5d4167`](https://github.com/cascadiacollections/saltline/commit/7a5d416777f8c134d1d6bf5eb2add91163ff1ebc)). The listings are from that commit. [NOTES](https://github.com/cascadiacollections/saltline/blob/7a5d416777f8c134d1d6bf5eb2add91163ff1ebc/NOTES.md) has the December 2026 entry, "Still play presents nothing".

## The cost was fill

I profiled `main` on a Galaxy A16 (Mali-G68, 90 Hz), the stripped Godot 4.8 engine and the Rust core. GPU load, from `/sys/kernel/gpu/gpu_busy` and `gpu_clock`, was about 75% busy with the clock at 500–600 MHz. Flat and layered drawing cost the same, so the layers are not the cause. A bare test project showed it is fill. An empty Godot frame already keeps the GPU about 32% busy (the render target, plus the copy to the screen), and one full-screen texture adds 20 to 30 points.

simpleperf on the GL thread, an auto-played run, was 1.91M instructions a frame. Half the thread is the Mali driver (buffer swap 15%, the engine's screen copy 12.5%, texture upload 6%, the per-frame fence 5%), and the game's own code about 40%. Nothing in the game's code stands out any more.

`Redraw` already skipped the raster and the upload while play was still. The engine went on re-rendering and presenting the old frame 90 times a second.

## Four undrawn frames, then stop

Menus turn on low-processor mode with the menu cap, and have since [saltline#220](https://github.com/cascadiacollections/saltline/pull/220). Play now does it too, after four undrawn frames in a row, and turns it off with the next drawn frame. A frame that moves keeps the project's pacing, because the mode is off again before the engine waits for the next one.

`frame::STILL_AFTER` is 4. `frame::Still` counts the frames `Redraw` skipped:

```rust
/// How many frames in a row must go undrawn before play counts as still.
///
/// Not one. On a Galaxy A16 (Godot 4.8, Mali), a frame drawn alone between
/// two still stretches did not reach the screen when low-processor mode came
/// back on the very next frame: a tap that pressed and released inside one
/// frame changed the angle and left the old number showing. With the engine
/// presenting for a few more frames, as it does all the time outside this
/// mode, the last frame drawn is the one left on screen.
pub const STILL_AFTER: u8 = 4;

/// Counts the frames [`Redraw`] skipped in a row, to say when play is still.
#[derive(Debug, Default)]
pub struct Still {
    undrawn: u8,
}

impl Still {
    /// Once per frame, with whether it was drawn. True when stillness
    /// changed, which is when the engine's mode needs setting again.
    pub fn frame(&mut self, rendered: bool) -> bool {
        let was = self.is_still();
        self.undrawn = if rendered {
            0
        } else {
            self.undrawn.saturating_add(1).min(STILL_AFTER)
        };
        was != self.is_still()
    }

    /// Nothing has been drawn for [`STILL_AFTER`] frames.
    pub fn is_still(&self) -> bool {
        self.undrawn >= STILL_AFTER
    }
}

/// Whether the engine should be in low-processor mode, where a frame that
/// draws nothing is not presented: everywhere the menu cap applies, and in
/// play once the frame is still ([`Still`]).
pub fn low_processor(on_menu: bool, still: bool) -> bool {
    on_menu || still
}
```

The counter updates after the draw decision. `apply_frame_cap` has already run for this frame's cap. It runs again only when stillness changed, so a frame that is due is never held back by the mode it is about to leave:

```rust
let rendered = self.redraw.due(self.busy());
if rendered {
    self.render();
}
// After the draw decision, so a frame that is due is never held
// back by the mode it is about to leave.
if self.still.frame(rendered) {
    self.apply_frame_cap();
}
```

That function is where the mode is set:

```rust
let low = frame::low_processor(on_menu, self.still.is_still());
if low != self.low_processor {
    self.low_processor = low;
    Os::singleton().set_low_processor_usage_mode(low);
}
```

## Measured while aiming

Galaxy A16, run screen 1, aiming, nothing touched, 12 seconds. CPU is `/proc` ticks per thread, percent of one core. One run each. The difference is far outside run-to-run noise.

|                    | GPU busy | GPU clock | GL thread | Mali thread | binder thread |
| ------------------ | -------: | --------: | --------: | ----------: | ------------: |
| `main` (`05ec080`) |      78% |  ~500 MHz |     21.8% |       14.0% |          7.4% |
| this branch        |     0–2% |       off |      9.6% |           – |             – |

An auto-played profiling run was unchanged: 1439 and 1440 frames per 16 s, at 90 fps. Process mean was 1.13 ms on updated frames and 0.70 ms on frozen ones (1.15 and 0.72 on `main`). The GPU check passed `run`, `versus` and `night-long-lens`. A shell in flight draws every frame, and the GPU goes idle again after the landing.

## One undrawn frame hid a lone frame

My first version went still after one undrawn frame. On the A16 a frame drawn alone between two still stretches was then not shown. A tap pressed and released inside one frame changed the angle, and the old number stayed on screen until the next input. That was 5 of 6 quick taps. With four frames, 12 taps out of 12 show at once.

A bare Godot 4.8 project with the official template does show such a lone frame, so the cause is in this build (the stripped template, the in-place texture patch, or the Gradle build with its plugins). I have not found it. Four frames avoid it by letting the engine present a few more frames, as it does all the time outside this mode.

NOTES.md says the same, and stops there:

```text
Why not after one undrawn frame: a frame drawn alone between two still
stretches (a tap pressed and released inside one frame) was then not
shown, and the angle read its old value until the next input. Four
frames in a row showed 12 taps out of 12. A bare Godot 4.8 project with
the official template shows such a lone frame, so the cause is in this
build and is not found yet.
```

## Not checked

A 120 Hz display, iOS, and desktop. On desktop, low-processor mode sleeps 6.9 ms per loop, and only on frames where nothing is drawn. Also not checked: versus with the AI aiming, the level editor, and the review and duck agents.

`cargo fmt --check`, `clippy -D warnings`, and the workspace tests passed: 1045. A new unit test covers `Still`. On the A16 by touch: angle taps, a held button, fire and landing, home and back (the pause overlay), and resume.
