---
published: 2026-12-16T18:00:00Z
description: Each update-status call advanced a shared scroll and equalizer, so N windows ran them N times faster than update_interval. The frame now comes from the clock.
tags:
  - macos
  - tips
---

# Several windows scrolled the title too fast

In [wezterm-media](https://github.com/KevinTCoughlin/wezterm-media), every WezTerm window runs `update-status`, and each call to `get_status_elements` advanced the shared scroll position and equalizer frame. With N windows the title scrolled and the equalizer cycled N times faster than `update_interval`. A composed bar (`skip_handler`) that renders more often sped them up the same way. The fix is [wezterm-media#8](https://github.com/KevinTCoughlin/wezterm-media/pull/8) ([`ae2bf93`](https://github.com/KevinTCoughlin/wezterm-media/commit/ae2bf93d568dc1c33cbb366dd384b2c5e9c375e1)). Both now take their frame from the clock. The public API and the options are unchanged.

## One step per call

The module kept a scroll position and an equalizer frame. A new track set `position` back to 0.

```lua
local state = {
  position = 0,
  last_track = "",
  eq_frame = 1,
```

While the title was wider than `scroll_width`, the call drew the window at `position` and then stepped it by `scroll_speed`:

```lua
      display = marquee_window(state.units, state.position, cfg.scroll_width)
      state.position = (state.position + cfg.scroll_speed) % #state.units
```

The equalizer stepped after it was drawn, and only while something was playing:

```lua
    local eq = is_playing and eq_frames[state.eq_frame] or "⏸"
    if is_playing then
      state.eq_frame = (state.eq_frame % #eq_frames) + 1
    end
```

`apply_to_config` registers one callback. WezTerm runs it for every window, and `state` is one table for all of them. `skip_handler` leaves the callback unregistered so a composed bar can call `get_status_elements` itself. Those calls stepped the same counters.

```lua
  if not merged.skip_handler then
    wezterm.on("update-status", function(window, pane)
      local elements = M.get_status_elements(merged)
      window:set_right_status(#elements > 0 and wezterm.format(elements) or "")
    end)
  end
```

One step per call matches `update_interval` only when the callback runs once per interval. The default interval is 500 ms.

## One frame per interval

`position` and `eq_frame` are gone. The state records when the current track started scrolling, and when the equalizer's count started:

```lua
local state = {
  last_track = "",
  scroll_since = nil,      -- ms clock when the current track started scrolling
  eq_since = nil,          -- ms clock the equalizer animation counts from
```

The clock is `wezterm.time.now()`, read to the millisecond. A build without `wezterm.time` falls back to `os.time()`, which is whole seconds:

```lua
local function now_ms()
  local time = wezterm.time
  if type(time) == "table" and type(time.now) == "function" then
    local ok, stamp = pcall(function() return time.now():format("%s%.3f") end)
    local seconds = ok and tonumber(stamp)
    if seconds then return seconds * 1000 end
  end
  return os.time() * 1000
end
```

`frames_since` is one frame per `interval` milliseconds since that anchor. A missing anchor, or a clock that has stepped backwards, restarts the count at `now` and returns frame 0:

```lua
local function frames_since(since, now, interval)
  if not since or now < since then return 0, now end
  return math.floor((now - since) / interval), since
end
```

Scroll counts from the track change. The equalizer counts from the first render. Both use `update_interval`:

```lua
    local now = now_ms()
    if track ~= state.last_track then
      state.last_track = track
      state.scroll_since = now
    end
```

```lua
      local frames
      frames, state.scroll_since = frames_since(state.scroll_since, now, cfg.update_interval)
      local position = (frames % #state.units) * cfg.scroll_speed % #state.units
      display = marquee_window(state.units, position, cfg.scroll_width)
```

```lua
    local eq_count
    eq_count, state.eq_since = frames_since(state.eq_since, now, cfg.update_interval)
    local eq = is_playing and eq_frames[eq_count % #eq_frames + 1] or "⏸"
```

`math.floor` stays on the same frame until a full interval has passed, so another render inside that interval shows the same frame. A tick that arrives late uses the time that has passed, so it catches up. `apply_to_config` sets `config.status_update_interval` to `update_interval`. The README in this commit says to keep those equal: a longer interval skips frames rather than slowing the animation.

## The 2-window case fails on the old code

The test fakes `wezterm.time.now()` and moves that clock itself. It runs 1, 2 and 3 windows, at `scroll_speed` 1 and 3, for frames 0 through 30. Each window ticks at its own offset inside the frame. Every window has to show the same title and the same equalizer frame:

```lua
      for frame = 0, 30 do
        for i, win in ipairs(windows) do
          -- Each window ticks at its own offset within the frame.
          clock_ms = start + frame * 500 + (i - 1) * 150
          handlers["update-status"](win, {})
          local eq, track = parts(win.status)
          assert(track == expected_track(frame, speed), string.format(
            "%d windows, speed %d, frame %d, window %d: title %q, want %q",
            window_count, speed, frame, i, tostring(track), expected_track(frame, speed)))
          assert(eq == wave[frame % #wave + 1] .. "  ", string.format(
            "%d windows, frame %d, window %d: equalizer %q, want %q",
            window_count, frame, i, tostring(eq), wave[frame % #wave + 1]))
        end
      end
```

The title is five cells of `abcdefghij---`, starting at `frame * speed`:

```lua
  local units = "abcdefghij---"
  local function expected_track(frame, speed)
    local start = frame * speed % #units
    return (units .. units):sub(start + 1, start + 5)
  end
```

On the old step, the first window draws `position` and then adds `scroll_speed`. The next window in that same frame draws the new position, and the equalizer has moved on too. The commit says the 2-window case fails on the old code.

The rest of the test calls `get_status_elements` directly, with `skip_handler` set. Ten renders at one clock must keep the title. Adding 1600 ms has to land on frame 3. The test calls that a slow tick on which three frames have passed. Stepping the clock back 60000 ms must not raise, and the scroll starts over at frame 0:

```lua
  for _ = 1, 10 do
    local _, again = parts(media.get_status_elements(cfg))
    assert(again == first_track, "renders within one update_interval must not scroll")
  end
  clock_ms = clock_ms + 1600 -- a slow tick: three frames have passed
  local _, late = parts(media.get_status_elements(cfg))
  assert(late == expected_track(3, 1), "a late tick must catch up: " .. tostring(late))
  clock_ms = clock_ms - 60000
  local ok, err = pcall(media.get_status_elements, cfg)
  assert(ok, "a clock that steps back must not raise: " .. tostring(err))
  local _, reset = parts(err)
  assert(reset == expected_track(0, 1), "a clock that steps back restarts the scroll: " .. tostring(reset))
```

Advancing one step per call breaks when the callback fires more often than the interval. Several windows do that. A composed bar does it too. The frame is how many `update_interval` periods have passed since the anchor. A render inside the current period shows that same frame, a late tick catches up, and a clock that steps backwards restarts the count.
