---
published: 2026-12-28T16:00:00Z
description: Quitting lazydeck could freeze for 15 seconds. Shutdown waited for a device command Bubble Tea had not started and would drop on quit.
tags:
  - golang
  - tips
---

# Quitting waited for a command that never started

In [lazydeck](https://github.com/KevinTCoughlin/lazydeck), quitting the TUI could freeze for 15 seconds. Device commands were counted as running when handed to Bubble Tea. Bubble Tea drops commands it has not started when the program quits, so `Shutdown` waited out its whole budget for a command that would never finish. The fix is [lazydeck#266](https://github.com/KevinTCoughlin/lazydeck/pull/266) ([`388bd7f`](https://github.com/KevinTCoughlin/lazydeck/commit/388bd7fd5f5c3eb18ac2b200510d461a19d0c67f)). The listings are from that commit, in `internal/tui/tui.go` and `internal/tui/quit_test.go`.

## The count happened at handoff

`q` and Ctrl+C cancel the command context and return `tea.Quit`. Bubble Tea returns without joining the command goroutines. `main` then calls `Shutdown`, which cancels that context again and waits:

```go
_, err = p.Run()
// Bubble Tea returns without joining command goroutines. Cancel any
// still in flight and wait until their process groups exit.
m.Shutdown()
return err
```

The wait is capped at 15 seconds, past the client's 10 second `WaitDelay` after `SIGKILL`. Spinner and auto-refresh ticks are left out of the count, or `Shutdown` would sit on a timer.

`track` used to increment the wait group before the command was handed to Bubble Tea. `Done` ran when the command returned:

```go
// track counts cmd so Shutdown can wait for it. Add happens before the
// command is handed to Bubble Tea; Done runs when the command returns,
// including when the process group has been killed.
func (m Model) track(cmd tea.Cmd) tea.Cmd {
	if cmd == nil || m.gate == nil {
		return cmd
	}
	m.gate.wg.Add(1)
	return func() tea.Msg {
		defer m.gate.wg.Done()
		return cmd()
	}
}
```

`s` refreshes every device through `beginRefresh`, which wraps each status command in `track`. If `s` and Ctrl+C arrive together, Bubble Tea can quit before it runs that refresh batch. The command is already counted. It never starts, so `Done` never runs. `Shutdown` then waits the full 15 seconds.

It is a narrow race. Sending `s` and Ctrl+C to the real binary in a single write to a pty, 3 of 10 quits on `main` took 15.1 s. With the fix, 0 of 10 did.

## Count it when it starts

A command is now counted from when Bubble Tea starts it. `track` returns the wrapper and leaves the wait group alone. The wrapper calls `begin` first:

```go
// track counts cmd, from when Bubble Tea starts it until it returns
// (including when the process group has been killed), so Shutdown can wait
// for it. It is not counted any earlier: Bubble Tea drops commands it has not
// started when the program quits, and Shutdown would wait for one of those
// until its budget ran out.
func (m Model) track(cmd tea.Cmd) tea.Cmd {
	if cmd == nil || m.gate == nil {
		return cmd
	}
	return func() tea.Msg {
		if !m.gate.begin() {
			return nil
		}
		defer m.gate.wg.Done()
		return cmd()
	}
}
```

`begin` is the start gate. Once the gate has been cancelled, a command that would start has nobody waiting for it, so it does not run:

```go
// begin counts one more running command, or reports false once the gate has
// been cancelled: a command that starts after that has nobody waiting for it.
func (g *commandGate) begin() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.ctx.Err() != nil {
		return false
	}
	g.wg.Add(1)
	return true
}
```

`Shutdown` cancels under the same mutex, then waits:

```go
func (m Model) Shutdown() {
	if m.gate == nil {
		return
	}
	m.gate.mu.Lock()
	m.gate.cancel()
	m.gate.mu.Unlock()
	done := make(chan struct{})
	go func() {
		m.gate.wg.Wait()
		close(done)
	}()
	// ...
}
```

The mutex orders `begin` against `Shutdown`, so `wg.Add` never runs once `Shutdown` is waiting. A command that starts first is counted and waited for. A command that would start after the cancel returns without running.

## The test never starts the command

`TestShutdownDoesNotWaitForCommandsNeverStarted` hands a command to `track` and never runs it, then calls `Shutdown`. On the old count that wait sits until the 15 second budget. The test fails after 5 seconds. With the fix, `Shutdown` returns, and calling the dropped command afterwards does not run it:

```go
func TestShutdownDoesNotWaitForCommandsNeverStarted(t *testing.T) {
	cfg := &config.Config{Devices: []config.Device{{Name: "dev", Machine: "deck.local"}}}
	m := NewWithUserConfig(nil, cfg, "", nil)
	ran := false
	dropped := m.track(func() tea.Msg { ran = true; return nil })

	done := make(chan struct{})
	go func() { m.Shutdown(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Shutdown is waiting for a command that was never started")
	}

	dropped()
	if ran {
		t.Error("a command ran after Shutdown")
	}
}
```

The pull request records that this test fails on `main` and passes with the fix. `TestQuitTerminatesCustomCommandProcessGroup` still passes: quitting still kills a running command's process group. Locally on Linux, `go vet`, `go test -race ./...`, and golangci-lint were clean. The Python suite, macOS, and real devkit hardware were not run.

## What I would repeat

- **Count work when it starts.** Handing a command to a scheduler or runtime that may drop it is not the same as the work being in flight.
- **Close the start gate under the same lock as shutdown.** Otherwise a command can pass the check, shutdown can begin waiting, and the count can still go up.
- **A command that would start after shutdown has begun should not run.** Nothing would wait for the process it starts.
