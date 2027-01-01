---
published: 2027-01-01T17:30:00Z
description: POSIX keeps SIG_IGN across exec. Python leaves SIGINT ignored, so Ctrl-C never raises KeyboardInterrupt.
tags:
  - python
  - tips
---

# An ignored SIGINT survived exec

In [wezterm-ollama](https://github.com/KevinTCoughlin/wezterm-ollama), chat tabs run `helpers/chat.py`. Ctrl-C is supposed to stop a streaming reply and return to the prompt. [wezterm-ollama#77](https://github.com/KevinTCoughlin/wezterm-ollama/issues/77) recorded the Ctrl-C terminal test timing out after `^C`, with the slow reply still printing `tick`. The fix is [wezterm-ollama#78](https://github.com/KevinTCoughlin/wezterm-ollama/pull/78) ([`d3da777`](https://github.com/KevinTCoughlin/wezterm-ollama/commit/d3da7775fee55f625f798782efea198f231ddbaa)). The listings below are from that commit and from `main` at `0d32a70` before it.

## Ignored dispositions survive `exec`

[POSIX `exec`](https://pubs.opengroup.org/onlinepubs/9799919799/functions/exec.html) keeps a signal that was set to `SIG_IGN` ignored in the new process image. A signal that was being caught is reset to the default action. A background job, a launcher, or a non-interactive shell can ignore `SIGINT` and then `exec` a program. That program starts with `SIGINT` still ignored.

[Python's `signal` docs](https://docs.python.org/3/library/signal.html) say `SIGINT` is translated into `KeyboardInterrupt` if the parent process has not changed it. CPython installs `signal.default_int_handler` only when `SIGINT` is still at the default disposition at startup. An inherited `SIG_IGN` stays ignored.

I checked that on Python 3.12.3. A parent that set `SIGINT` to `SIG_IGN` and then `execve`'d Python left `signal.getsignal(signal.SIGINT)` as `SIG_IGN`. A parent that installed a Python handler and then `execve`'d left the child with `default_int_handler`.

## Ctrl-C echoed `^C` and the reply kept going

`chat()` catches `KeyboardInterrupt` around `stream_reply`. On that exception it drops the unfinished turn, writes `^C`, and returns to `>>> `. That path needs Python's `SIGINT` handler. With `SIGINT` ignored, the PTY still echoes `^C`, and the stream keeps going until the request times out.

On `main` at `0d32a70`, `main()` went straight to argument parsing:

```python
def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
```

#77 is an automated `oss-loop` failure of the chat tests on that commit. The traceback is the Ctrl-C terminal test: after `^C`, `read_until` waited 15 seconds for `>>> ` and saw more `tick` output. The suite ran 65 tests in 21.954s and failed that one.

I ran the same suite on `0d32a70` with the test process started under `signal.SIG_IGN`. The child inherits that disposition across `pty.fork` and `execve`. The failure matched #77: `^C` appeared, `>>> ` did not, and the captured output was more `tick` lines.

## Restore the handler only when `SIGINT` is ignored

#78 restores `signal.default_int_handler` at the start of `main()` when `SIGINT` is ignored. A custom handler installed by a caller stays in place, because `getsignal` then returns that callable.

`helpers/chat.py` at `d3da777`:

```python
def main(argv=None):
    if signal.getsignal(signal.SIGINT) == signal.SIG_IGN:
        signal.signal(signal.SIGINT, signal.default_int_handler)
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
```

The pull request records `make check` as passing, including 65 chat tests. It also records `python3 -m unittest discover -s tests -p test_chat.py` under `signal.signal(signal.SIGINT, signal.SIG_IGN)`: 65/65 passed in 6.85s, after the same command had failed with a 15s timeout before the fix.

## The terminal test now covers both launches

`TerminalTest.spawn` forks a PTY and `execve`s `python3 -I helpers/chat.py`. #78 adds `ignore_sigint`. When that flag is true, the child sets `SIGINT` to `SIG_IGN` before `execve`, which is the inherited-ignore case.

`tests/test_chat.py` at `d3da777`:

```python
    def spawn(self, case, args=("--", "m"), ignore_sigint=False):
        import pty

        pid, fd = pty.fork()
        if pid == 0:
            if ignore_sigint:
                signal.signal(signal.SIGINT, signal.SIG_IGN)
            os.execve(sys.executable, [sys.executable, "-I", SCRIPT, "--host", self.base + "/" + case] + list(args),
                      child_env())
```

The Ctrl-C terminal test runs as `ignore_sigint=(False, True)` subtests. Each one starts a slow reply, writes `\x03`, waits for `^C` and then `>>> `, and checks that `/bye` exits 0:

```python
        for ignore_sigint in (False, True):
            with self.subTest(ignore_sigint=ignore_sigint):
                pid, fd = self.spawn("slow", ignore_sigint=ignore_sigint)
                seen = [b""]
                self.read_until(fd, b">>> ", seen)
                os.write(fd, b"go\r")
                self.read_until(fd, b"tick tick", seen)
                os.write(fd, b"\x03")
                self.read_until(fd, b"^C", seen)
                self.read_until(fd, b">>> ", seen, start=seen[0].rindex(b"^C"))
                os.write(fd, b"/bye\r")
                self.assertEqual(self.wait_exit(pid, fd, seen), 0)
```

## What I would repeat

- **`SIG_IGN` survives `exec`. A caught handler does not.** POSIX keeps ignored signals ignored and resets caught signals to the default action.
- **Python installs `KeyboardInterrupt` only when `SIGINT` is still default at startup.** An inherited ignore stays ignored, so Ctrl-C never becomes `KeyboardInterrupt`.
- **If a program needs Ctrl-C, restore `default_int_handler` only when `getsignal(SIGINT)` is `SIG_IGN`.** That leaves a caller's custom handler alone.
- **A regression has to start the child with `SIGINT` ignored.** The usual launch leaves `SIGINT` at the default, which is how the old test passed.
