---
published: 2026-12-30T16:30:00Z
description: An inherited CDPATH made bash cd print a second path, so REPO_ROOT became two copies of the wrong directory. Unset CDPATH before resolving the repo root.
tags:
  - shell
  - tips
---

# An inherited CDPATH doubled the repo root

In [godot-device-power](https://github.com/KevinTCoughlin/godot-device-power), six scripts still resolved the repository root with the usual `cd` plus `pwd` idiom after [godot-device-power#123](https://github.com/KevinTCoughlin/godot-device-power/pull/123) had already unset `CDPATH` in `scripts/build_android.sh` and `scripts/package.sh`. With `CDPATH` pointing at a directory that contained `scripts/`, `cd` followed that entry and printed the resolved path. Command substitution captured that line and `pwd`, so `REPO_ROOT` became two newline-separated copies of the trap directory. The follow-up is [godot-device-power#133](https://github.com/KevinTCoughlin/godot-device-power/pull/133) ([`51bce97`](https://github.com/KevinTCoughlin/godot-device-power/commit/51bce979f481855dff4f8bbca63bda186011e492)). The same idiom was fixed in [godot-xdg-portals#151](https://github.com/KevinTCoughlin/godot-xdg-portals/pull/151) and [godot-xdg-portals#152](https://github.com/KevinTCoughlin/godot-xdg-portals/pull/152). The listings below are from those commits.

## The idiom assumes `cd` is silent

Each of those scripts started with the same two lines after `set -euo pipefail`. This is `scripts/check.sh` on `main` at `8996420`, before #133:

```bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"
```

When the script is invoked as `bash scripts/check.sh`, `dirname` is `scripts`, so the `cd` operand is `scripts/..`. With `CDPATH` unset, that is a quiet relative `cd` into the checkout, and `pwd` is the repo root.

Bash searches `CDPATH` when the operand does not begin with `/`. If a `CDPATH` entry contains `scripts/`, `cd scripts/..` lands in that entry instead of the current directory, and `cd` writes the directory it entered to stdout. Inside `$(...)`, that line is kept. `pwd` then prints the same directory again. `REPO_ROOT` is two copies of the trap path, separated by a newline.

I reproduced that with Bash 5.2.21. A checkout at `/tmp/.../repo` with `scripts/`, a trap directory with its own `scripts/`, and `CDPATH` set to the trap:

```bash
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
```

printed:

```
REPO_ROOT<</tmp/.../trap
/tmp/.../trap>>
```

`cd "$REPO_ROOT"` then failed with `No such file or directory`, because the value was no longer a single path. The same doubling happened with `CDPATH=.`: `cd` still printed, so `REPO_ROOT` was two copies of the real checkout. Invoking the script as `./scripts/show_root.sh` or by absolute path left `REPO_ROOT` as one correct line, because `dirname` then began with `.` or `/` and Bash did not search `CDPATH`.

#123 recorded the same failure on `package.sh` before that earlier fix: `CDPATH="$tmp/elsewhere" bash scripts/package.sh` exited 1 with `cd: $'.../elsewhere\n.../elsewhere': No such file or directory`. That pull request added `unset CDPATH` only to `package.sh` and `build_android.sh` ([`edb4b5e`](https://github.com/KevinTCoughlin/godot-device-power/commit/edb4b5e9c0df9528cac501e156c6218fd7b429bd)).

## Six scripts still inherited `CDPATH`

#133 names the six that still used the idiom without unsetting `CDPATH`: `build_native.sh`, `check.sh`, `check_gdextension_reload.sh`, `check_godot_lib.sh`, `run_tests.sh`, and `smoke_native.sh`. Each one now unsets `CDPATH` before resolving the root. `scripts/check.sh` at `51bce97`:

```bash
set -euo pipefail
# Ignore an inherited CDPATH when resolving the repository root.
unset CDPATH

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"
```

`package.sh` uses the same `unset`, with a comment that also covers staging paths: that script later runs `cd "$workdir"` and `cd dist`.

Redirecting `cd`'s stdout is not enough. In the same Bash 5.2.21 repro, `REPO_ROOT="$(cd scripts/.. >/dev/null && pwd)"` dropped the extra line and still stored the trap directory, because `cd` had already followed `CDPATH`. `CDPATH= cd -- scripts/..` did resolve to the real checkout, and left the caller's `CDPATH` unchanged. [godot-xdg-portals#151](https://github.com/KevinTCoughlin/godot-xdg-portals/pull/151) used that prefix form on `scripts/build.sh`:

```bash
# Resolve the checkout relative to the script, not Bash's directory search path.
REPO_ROOT="$(CDPATH='' cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
```

#151's test runs a relative `bash scripts/build.sh` with `CDPATH=.`. Before the fix, a stub CMake received a duplicated source path. #152 then added `unset CDPATH` to the other seven scripts in that repo that resolved `REPO_ROOT` the same way.

## The regression runs each script with a hostile `CDPATH`

`tests/scripts_cdpath.sh` copies the six scripts into a fixture checkout, puts a second `scripts/` under a trap directory, and exports `CDPATH` to that trap. Each script is then run from the fixture repo. Output that contains the trap path fails the test. The check for `check.sh` is:

```bash
export CDPATH="$fixture/trap"
# ...
cd "$fixture/repo"

assert_no_trap() {
	local label="$1" output="$2"
	if [[ "$output" == *"$fixture/trap"* ]]; then
		echo "FAIL: $label resolved REPO_ROOT via CDPATH trap: $output" >&2
		exit 1
	fi
}

set +e
out="$(bash scripts/check.sh -h 2>&1)"
status=$?
set -e
assert_no_trap "check.sh" "$out"
```

The pull request records that this test failed on `origin/main` (`8996420`) with `FAIL: check.sh resolved REPO_ROOT via CDPATH trap`. I ran the same test against that commit. The captured output was `scripts/check.sh: line 25: cd: $'/tmp/.../trap\n/tmp/.../trap': No such file or directory`, and the script exited 1. On `51bce97` it printed `scripts CDPATH isolation ok`.

#123 had already added `CDPATH` traps to `tests/build_android_aar_path.sh` and `tests/package_large_archive.sh` for the two scripts it fixed. #133 is the pass that covers the rest of the device-power scripts. #152 extends `tests/test_script_args.sh` in godot-xdg-portals so those seven scripts run under `CDPATH=".:$fixture/cdpath-trap"`.

## What I would repeat

- **Unset `CDPATH` before a relative `cd` that has to stay in the checkout.** An inherited search path can send `cd scripts/..` somewhere else, and Bash prints that directory when it does.
- **Command substitution keeps that printed line.** `pwd` then adds a second copy, so `REPO_ROOT` is two lines and later `cd "$REPO_ROOT"` fails.
- **Clearing `cd`'s stdout does not put you back in the right directory.** The `cd` still followed `CDPATH`. Unset it, or run that one `cd` with `CDPATH=` empty.
- **A regression has to export a hostile `CDPATH`.** The scripts pass when `CDPATH` is unset, which is how they usually run.
