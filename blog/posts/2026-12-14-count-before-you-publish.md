---
published: 2026-12-14T17:00:00Z
description: The mutex made the push and the PCM counters one step. Count the chunk before an rtrb ring publishes its length.
tags:
  - audio
  - rust
  - performance
---

# Count the chunk before you publish it

The ffmpeg/AAC output callback in [cascadia-audio-win-mvp](https://github.com/cascadiacollections/cascadia-audio-win-mvp) shared a `Mutex<VecDeque>` with the decoder. [cascadia-audio-win-mvp#21](https://github.com/cascadiacollections/cascadia-audio-win-mvp/pull/21) ([`960f3d4`](https://github.com/cascadiacollections/cascadia-audio-win-mvp/commit/960f3d4df8594ee17993173978e88b9c068d0e69)) moved both decode paths onto an [rtrb](https://docs.rs/rtrb) 0.4.1 ring. The counters that the mutex had kept with the push were updated after the chunk was already visible. [cascadia-audio-win-mvp#22](https://github.com/cascadiacollections/cascadia-audio-win-mvp/pull/22) ([`2d2ffd2`](https://github.com/cascadiacollections/cascadia-audio-win-mvp/commit/2d2ffd202ab23d53246971de6a98188cb3cf4b07)) counts them first.

## The lock covered the copy

On the ffmpeg/AAC path the queue was a `Mutex<VecDeque<Vec<f32>>>`. The decoder thread held it for the whole chunk. It counted the samples, pushed the buffer, counted the chunk, and trimmed the queue to 256 frames before it dropped the guard:

```rust
let mut queue_guard = lock_audio_queue(&stdout_queue);
BUFFERED_SAMPLES.fetch_add(samples.len() as u64, Ordering::Relaxed);
queue_guard.push_back(samples);
QUEUED_BUFFERS.fetch_add(1, Ordering::Relaxed);
trim_queued_frames(&mut queue_guard, 256);
```

`lock_audio_queue` calls `queue.lock().expect("audio queue poisoned")`. The allow comment says a poisoned queue means the decoder thread already panicked, and panicking preserves that failure instead of playing a torn buffer. The output callback takes the same lock and holds it across the whole fill, including `pop_front`.

Replacing that `lock` with `try_lock`, and writing silence when the lock is busy, would glitch on every push. The decoder holds the mutex for the whole chunk copy, and the callback needs the same lock.

The symphonia path was a `sync_channel` of 64 `Vec<f32>`, and its callback used `try_recv`. Both paths now write the same ring.

## The length comes after the samples

The callback copies samples out and applies volume. It does not allocate, lock, log, or panic. `push_piece` copies the samples first. The chunk length is published only after that piece is fully copied. A `stop` halfway through a push returns before the length is published, so the callback cannot play a partial piece. That replaces the poison panic.

An empty ring while the producer is still running is silence, and `UNDERRUNS` increments. After the producer is dropped, the same empty read is a drain. `Drop` for `PcmProducer` stores `finished` with `Release`, and the callback loads it with `Acquire`. `stop` still fills the device buffer with silence and returns without waiting out the queue.

A full ring waits on the producer thread. That wait checks that the session is still active and that the consumer has not been dropped. It is the backpressure the old 256-frame trim was approximating, without a lock in the callback.

## The counters moved after the publish

`push_piece` in #21 pushed the length, and only then added the chunk to `BUFFERED_SAMPLES` and `QUEUED_BUFFERS`:

```rust
if self.lengths.push(len).is_ok() {
    BUFFERED_SAMPLES.fetch_add(samples.len() as u64, Ordering::Relaxed);
    QUEUED_BUFFERS.fetch_add(1, Ordering::Relaxed);
    return true;
}
```

`lengths.push` makes the record visible. The callback can then pop the length, read the samples, and subtract. The subtraction saturates at zero. The producer's later addition stays behind as buffered audio that has already been played.

Reported latency is that sample count, in milliseconds. A leftover count reports audio that is already gone. The ffmpeg prebuffer opens when `BUFFERED_SAMPLES >= prebuffer_samples` or `QUEUED_BUFFERS >= 96`. `prebuffer_samples` is the output sample rate times the channel count times 4. A phantom count can open that gate early.

Before #21 the push and the count happened under one mutex. This ordering is a regression from #21.

## Count, then commit

#22 reserves the length slot, adds both counters, writes the length, and then commits:

```rust
if let Ok(mut record) = self.lengths.write_chunk(1) {
    BUFFERED_SAMPLES.fetch_add(samples.len() as u64, Ordering::Relaxed);
    QUEUED_BUFFERS.fetch_add(1, Ordering::Relaxed);
    let (slot, _) = record.as_mut_slices();
    slot.fill(len);
    record.commit_all();
    length_published();
    return true;
}
```

A reservation that fails counts nothing. A push that stops before the reservation counts nothing. Nothing after the reservation can fail. `length_published` runs the callback in tests at the moment the length becomes visible. Outside tests it is empty.

`commit_all` stores the ring's write position with `Release`. The callback loads that position with `Acquire` before it can see the record, so the `Relaxed` increments happen before its decrements. The fix adds no `SeqCst`.

`saturating_sub_atomic` still stops at zero. `Session::begin` can reset the counters while an old callback is still subtracting, so the fix keeps `saturating_sub` and leaves `fetch_sub` out. The comment now says the loop is lock-free but not wait-free. The compare-exchange retries when the producer's increment, a session reset, or a spurious failure lands between the load and the exchange. A zero count returns immediately.

## What the tests saw

A test runs the callback on the producer thread the instant the length is visible, before `push` returns. On the old order that test sees counters `(0, 0)` instead of `(1000, 1)`. A concurrent run that wraps both rings ends at `(93, 1)` instead of `(0, 0)`. With the fix, all 42 lib tests pass, and 100 repeated runs of the queue tests had no failures.

Those runs were on Linux. Real WASAPI callbacks and Windows scheduling were not exercised.

## The bench

#21 timed `copy_into` with divan 0.1.21 on one Linux x86_64 host. Stereo `f32`, 100 samples, 800 iterations:

| Frames | Fastest  | Median   | Mean     | Slowest  |
| ------ | -------- | -------- | -------- | -------- |
| 480    | 357.5 ns | 379.4 ns | 387.9 ns | 1.15 µs  |
| 1024   | 1.346 µs | 1.961 µs | 2.057 µs | 3.552 µs |

The note #22 added to that file says earlier baselines moved the queue into the timed closure, so they also timed dropping it, and that is why they read higher. With the drop outside the timer, on one shared 4-vCPU Linux x86_64 container, counting before the commit stayed inside run-to-run noise. Each per-call sample includes one `Instant::now` pair (about 20 ns). The arrow is before the counter fix, then after:

| Case                    | Frames | Median         | p95            | p99            |
| ----------------------- | ------ | -------------- | -------------- | -------------- |
| `fill_output`           | 480    | 147 → 146 ns   | 152 → 151 ns   | 167 → 168 ns   |
| `fill_output`           | 1024   | 215 → 215 ns   | 218 → 220 ns   | 237 → 250 ns   |
| `fill_output_contended` | 480    | 798 → 801 ns   | 1.28 → 1.27 µs | 1.79 → 1.74 µs |
| `fill_output_contended` | 1024   | 1.37 → 1.38 µs | 2.13 → 2.10 µs | 3.08 → 3.05 µs |

`fill_output_contended` is a producer thread pushing chunks of 1 to 64 samples while the callback decrements the same counters. Both tables are in [`docs/perf/callback-fill.md`](https://github.com/cascadiacollections/cascadia-audio-win-mvp/blob/2d2ffd202ab23d53246971de6a98188cb3cf4b07/docs/perf/callback-fill.md). CI compiles the bench with `cargo bench --no-run` and does not record new numbers.

## Still left from before #21

A reconnect builds a new queue without resetting the counters, so counts from the dropped queue carry over. An old producer can pass its `active()` check just before a new session resets the counters, and its increment then lands in the new session. A consumer dropped with audio still queued leaves its counts until the next session starts. The same doc sketches per-queue monotonic counters, so a reset would replace the queue instead of zeroing the shared ones. That is a separate change.

The mutex made the push and the counters one step. The ring publishes the samples and the length on their own. Count the chunk before that length is visible.
