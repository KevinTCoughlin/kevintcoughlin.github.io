---
published: 2026-12-03T16:00:00Z
tags:
  - rust
  - gamedev
  - performance
  - tips
---

# Keep the sky between frames

Most of a race frame in [Racer](https://github.com/cascadiacollections/racer) was the sky, the clouds and the backdrop. None of that depends on where the car is. The change is [racer#71](https://github.com/cascadiacollections/racer/pull/71) ([`a316dae`](https://github.com/cascadiacollections/racer/commit/a316daead3c6240349563e928f93b16f5c95df49)).

## The picture behind the road

With the upload already at its floor, `render::road` was 23% of the Galaxy A16's GL thread, and `racer-prof` had the raster at about 0.88 ms of a 1.40 ms `process`. These are steps 1 and 2 of [#69](https://github.com/cascadiacollections/racer/issues/69). I timed the parts on the desktop first (release, `sweep_and_hairpin`, a 180×390 buffer, 4000 frames):

| Part of a race frame                          |   Time | Share |
| --------------------------------------------- | -----: | ----: |
| Sky gradient + clouds                         |  92 µs |   57% |
| Horizon backdrop (`scenery::backdrop`)        |  31 µs |   19% |
| HUD + touch pad                               |  34 µs |   21% |
| Road rows (grass, kerbs, tarmac, lane dashes) |   8 µs |    5% |
| `RoadView::build`                             |   5 µs |    3% |
| Whole frame                                   | 162 µs |       |

The phone will differ in absolute terms, not much in shares. The split is the point. The sky's dithered gradient and the clouds were over half, the horizon's backdrop most of the rest, and the road's own rows about a twentieth. The clouds are the worst of it: `cloud_at` ran for every pixel of every cloud row, every frame. A probe of 240 racing frames found the sky's rows unchanged on a straight.

## Cache it on the look and `bg_shift`

The gradient, the clouds and the still backdrop depend on the look, the horizon, the view's size and `bg_shift`. `bg_shift` stands still on a straight. `render::Sky` keeps two layers. The gradient and the clouds, one period wide, are drawn once for a horizon, a width, a view height and whether that look has clouds. The rows are composed again, with the backdrop over them, only when the look or `bg_shift` changes.

```rust
let clouds = scenery::has_clouds(look);
if self.key != Some((horizon, w, v.h, clouds)) {
    // ...
    self.key = Some((horizon, w, v.h, clouds));
    self.composed = None;
}
if self.composed != Some((look, bg_shift)) {
    let scroll = bg_shift.div_euclid(3).rem_euclid(CLOUD_PERIOD) as usize;
    // ...
    let mut open = v.clone();
    open.rows.iter_mut().for_each(|r| *r = None);
    scenery::backdrop_still(&mut self.sky, &open, bg_shift, look);
    self.composed = Some((look, bg_shift));
}
```

Clouds scroll at a third of the background. A cloudy row is the gradient with the cloud ink laid over it:

```rust
self.over.clear();
self.over.extend((0..wu).map(|x| {
    let k = cloud[(x + scroll) % period];
    if k == NO_CLOUD {
        row[x]
    } else {
        k
    }
}));
self.sky.copy_row(y as i32, &self.over);
```

The backdrop is drawn as if every row above the horizon were sky. It paints sky rows only and never reads the canvas, so a row a rising road hides is simply not copied. Each frame copies the rows the road leaves showing. The road's own rows are still drawn:

```rust
SKY.with_borrow_mut(|sky| {
    let sky = sky.keep(v, look, bg_shift);
    let wu = w.max(0) as usize;
    for y in 0..v.h {
        match v.rows[y as usize] {
            Some(r) => road_row(c, y, w, &r, track, gates),
            None if y >= v.horizon => c.span(0, w, y, GRASS_DK),
            None => c.copy_row(y, &sky[y as usize * wu..][..wu]),
        }
    }
});
// What moves by itself in the backdrop; the rest came with the sky.
scenery::backdrop_moving(c, v, bg_shift, look, anim);
```

`copy_row` is a slice copy into the canvas:

```rust
pub fn copy_row(&mut self, y: i32, indices: &[u8]) {
    if y < 0 || y >= self.h {
        return;
    }
    let n = indices.len().min(self.w as usize);
    let row = (y * self.w) as usize;
    self.px[row..row + n].copy_from_slice(&indices[..n]);
}
```

A twin's bats still flap every frame. They are the part of the backdrop that moves by itself:

```rust
pub fn backdrop_moving(c: &mut Canvas, v: &RoadView, bg_shift: i32, b: Look, anim: u32) {
    if b.spooky() {
        bats(c, v, bg_shift, anim);
    }
}
```

The cache is thread-local. Frames are drawn on one thread, and a test's thread keeps its own. It holds the gradient, a cloud strip and the composed sky, about 100 KB at the phone's size. On a bend, `bg_shift` moves every frame, so the sky is recomposed each frame: the work that was always done, now on the road-hidden rows too, plus a clone of the view and a copy.

## The review took off a 512-byte cap

Review found one latent limit. The composed cloud row had been a fixed 512 bytes, and the view is 180 wide. The follow-up removed the width limit:

```rust
let mut over = [0u8; 512];
let over = &mut over[..wu.min(512)];
```

The same pass widened the sequence test from 600 frames to 1200, and the test now asserts it meets every look, more than a hundred cloudy frames, and clouds scrolled back. NOTES records [#70](https://github.com/cascadiacollections/racer/issues/70): the swap is at its floor.

## Same pixels, then the phone

The golden digests are unchanged: `golden_frames`, `golden_screens`, and the golden-run corpus. `the_kept_sky_is_the_sky_drawn_afresh` holds the kept sky against the old drawing, the one that dithered every row and tested every cloud pixel:

```rust
assert!(
    kept.indices() == afresh.indices(),
    "frame {i}: {:?} at height {h}, shift {shift}",
    s.look()
);
```

The scroll creeps, jumps and wraps both ways, the look and the view's height change, and the road rises over the horizon. Leaving the look out of the cache key fails the test within 60 frames. 150 Movie Maker frames of `--racer-bench` on the desktop are identical to main's.

On the Galaxy A16 I measured profiling release builds as `…racer.profile`, with `--racer-profile-seed=7`: 4 interleaved 80 s runs a build, racing windows only, no range overlapping.

|               | Before               | After                |
| ------------- | -------------------- | -------------------- |
| Raster        | 0.870 ms (0.84–0.89) | 0.278 ms (0.27–0.28) |
| `process`     | 1.370 ms (1.32–1.41) | 0.783 ms (0.76–0.79) |
| `process` p95 | 1.550 ms             | 0.974 ms             |
| App CPU       | 62.1% of a core      | 57.1%                |
| Upload        | 0.404 ms             | 0.406 ms             |

The sky and clouds alone, before the backdrop was kept too, measured 0.884 → 0.300 ms raster and 1.390 → 0.807 ms `process` in their own run. The backdrop adds little on PUMPKIN PATCH, the profiling seed's track, and more in busier looks.

Desktop `raster_bench`, per frame: Meadow 158 → 16–24 µs, Coast 122 → 14, Alpine 133 → 17, Desert 36 → 12, Night 48 → 14, and the five twins 40–49 → 13–15.

## What I left

Keeping the pad and the HUD's fixed parts was the next step. Once the sky was kept they timed at 1.3 and 1.0 µs of a 21 µs frame, and the first table above had overstated them. I left them.

With the raster small, `eglSwapBuffers` is 18% of the GL thread while racing, and about three quarters of that is `Surface::queueBuffer`: Android queueing the frame, a fixed cost for each frame presented. Still screens are already capped at `frame::IDLE_FPS`, and a swap with nothing behind it costs about 7M cycles a second there, well under 1% of a core.

## What I would repeat

- **Separate the frame from the game state.** The sky, the clouds and the still backdrop do not read the car. The road does, so those rows stay per frame. A twin's bats read the clock, so they stay per frame too.
- **Key the cache on what the pixels read.** The gradient's key is the horizon, the width, the view height and whether the look has clouds. The composed sky's key is the look and `bg_shift`.
- **Copy the rows that show.** Draw the backdrop as if the road were not there, and copy only the rows the road leaves open.
- **Diff against the old drawing.** Golden digests, plus a sequence test that runs the kept sky and the pixel-by-pixel path on the same frames. Take the look out of the key once and confirm the test fails.
- **Measure on a low-end phone, interleaved.** Four 80 s runs a build on a Galaxy A16, ranges not overlapping, mean and p95. Desktop `raster_bench` is the first read.
