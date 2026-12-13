---
published: 2026-12-10T18:00:00Z
tags:
  - gamedev
  - performance
  - tips
---

# A ring buffer that wrapped lost every event

A ring buffer in [godot-perfetto](https://github.com/KevinTCoughlin/godot-perfetto) that turned over faster than once a second saved a trace with no events at all, not even the last one.

The fix is [godot-perfetto#19](https://github.com/KevinTCoughlin/godot-perfetto/pull/19) ([`e39effc`](https://github.com/KevinTCoughlin/godot-perfetto/commit/e39effc4034bef4fef7c316ff9f15de57c775900)). The addon is the one from [Game-side Perfetto traces from GDScript](/blog/game-side-perfetto-traces/). `start_recording()` keeps a ring of the most recent events. The default size is 16 MiB.

## Written once, then referenced

Each thread writes its event names and track descriptions once. Later events refer to that incremental state, and the thread writes the descriptions again only after a clear. The clear was once a second: `INCREMENTAL_STATE_PERIOD_MS`, 1000.

A ring buffer overwrites its oldest bytes, which is where the thread first wrote those descriptions. When the buffer turns over before the next clear, the trace holds events whose names are gone. The trace processor then drops every event the thread recorded. The saved trace has no events at all, not even the last one.

`start_session` already said why the names have to be written again. The call passed the fixed period:

```cpp
	// A ring buffer overwrites its oldest data, which is where each thread
	// first wrote its event names and track descriptions. Without those the
	// newer events cannot be read, so have them written again regularly.
	config.mutable_incremental_state_config()->set_clear_period_ms(INCREMENTAL_STATE_PERIOD_MS);
```

## The default buffer hid it

`DEFAULT_BUFFER_KB` is 16384. At 16 MiB a one-second clear still lands before the buffer wraps, so a recording at the default keeps its names. The empty traces were smaller buffers.

I found them by fuzzing. With a 1 MiB buffer at 100k events a second, recordings of 2.3, 2.9 and 3.4 seconds came back with 0 slices. A 64 KiB buffer, the minimum and allowed for hitch capture, came back with 0 slices at any length past its first wrap.

## Scale the period with the buffer

The period is now an eighth of a millisecond per KiB, between 10 ms and 1 s. The default 16 MiB buffer keeps 1 s. `incremental_state_period_ms` in `src/perfetto_trace.cpp` is that rule:

```cpp
constexpr int64_t MAX_INCREMENTAL_STATE_PERIOD_MS = 1000;
constexpr int64_t MIN_INCREMENTAL_STATE_PERIOD_MS = 10;

// The descriptions must be written again before the ring buffer wraps, or a
// reader drops every event the thread recorded since: a 1 MiB buffer at 100k
// events a second wrapped in about 0.25 s, so a 1 s period left traces empty.
// An eighth of a millisecond per KiB keeps up with about 8 MB/s of events.
uint32_t incremental_state_period_ms(int64_t p_buffer_kb) {
	return static_cast<uint32_t>(std::clamp<int64_t>(p_buffer_kb / 8, MIN_INCREMENTAL_STATE_PERIOD_MS, MAX_INCREMENTAL_STATE_PERIOD_MS));
}
```

`start_session` passes the buffer size through:

```cpp
	config.mutable_incremental_state_config()->set_clear_period_ms(incremental_state_period_ms(p_buffer_kb));
```

The return is `buffer_kb / 8`, then clamped. The default 16384 KiB divides to 2048, so it stays at 1 s. 8 MiB is 8192 KiB, and 8192 / 8 is 1024, which clamps to the same 1 s. That is the README's "a second at 8 MiB and up". A 1 MiB buffer is 1024 KiB, so the function returns 128 ms, under the about 0.25 s the comment gives for that buffer at 100k events a second. A 64 KiB buffer is 64 / 8, and the floor raises that to 10 ms, the README's "10 ms at the smallest".

The README says the buffer has to hold more than that period's events. One that turns over faster keeps events no viewer can name, and the viewer drops them. At 100,000 events a second, it says 1 MiB is enough.

Those recordings now keep their tail: 25k-35k slices and the last event at 1 MiB, and the last event at 64 KiB even at 1M events a second.

The clear has to be shorter than the time the buffer takes to wrap. A buffer that turns over sooner keeps events whose names and track descriptions the trace processor can no longer read, and the saved trace has no events at all.
