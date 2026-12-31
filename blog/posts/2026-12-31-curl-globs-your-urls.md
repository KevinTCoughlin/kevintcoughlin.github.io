---
published: 2026-12-31T16:30:00Z
description: curl expands `{...}` and `[...]` in URLs by default. gravatar-avatar-sync now passes --globoff so a profile photo URL is requested as written.
tags:
  - http
  - shell
  - tips
---

# curl globs your URLs

In [gravatar-avatar-sync](https://github.com/KevinTCoughlin/gravatar-avatar-sync), every download goes through `http_curl` in `lib/gravatar-avatar-sync/fetch.sh`. That function invoked `curl` without `--globoff`, so URL glob sequences (`[...]`, `{...}`) in a profile-supplied photo URL could be expanded into multiple requests or the wrong URL. The fix is [gravatar-avatar-sync#46](https://github.com/KevinTCoughlin/gravatar-avatar-sync/pull/46) ([`c0574fc`](https://github.com/KevinTCoughlin/gravatar-avatar-sync/commit/c0574fcc8c6f1af1427c25fdf74d304f554551be)). The listings below are from that commit, from `main` at `b06126f` before it, and from `main` after it.

## curl expands `[]` and `{}` unless you pass `--globoff`

[curl's man page](https://curl.se/docs/manpage.html) calls lists in braces and ranges in brackets "globbing". `--globoff` (`-g`) switches that off, so a URL that contains `{}` or `[]` is requested as written.

`http_curl` already passed `--fail`, `--location`, HTTPS-only `--proto`, timeouts, a size cap, and retries. On `main` at `b06126f`, before #46, it did not pass `--globoff`:

```bash
http_curl() {
  curl \
    --fail \
    --silent \
    --show-error \
    --location \
    --proto '=https' \
    --proto-redir '=https' \
    --connect-timeout "${GRAVATAR_CURL_CONNECT_TIMEOUT:-10}" \
    --max-time "${GRAVATAR_CURL_MAX_TIME:-45}" \
    --max-filesize "${GRAVATAR_CURL_MAX_FILESIZE:-10485760}" \
    --retry "${GRAVATAR_CURL_RETRY:-3}" \
    --retry-delay "${GRAVATAR_CURL_RETRY_DELAY:-2}" \
    --retry-all-errors \
    "$@"
}
```

The URL arrives as an extra argument. `http_get_body` and `fetch_avatar` still look like this on `main`:

```bash
http_get_body() {
  local url="$1"
  http_curl "$url"
}

fetch_avatar() {
  local url="$1"
  local output_file="$2"
  http_curl "$url" -o "$output_file"
}
```

On the username path, `gravatar_resolve_url` fetches `https://gravatar.com/${username}.json`, reads `photos[].value` or `thumbnailUrl`, then appends `s=` and `d=`. That photo URL comes from the profile JSON. The parser refuses whitespace, control characters, and bidi marks. `{`, `}`, `[`, and `]` still pass those checks, and `fetch_avatar` hands the result to curl.

## `{1,2}` became two requests

The pull request records a real-curl check against a local HTTP server. `/avatar.jpg?a={1,2}` was requested as `/avatar.jpg?a=1` and `/avatar.jpg?a=2` without `--globoff`, and stayed `/avatar.jpg?a={1,2}` with `--globoff`.

An earlier draft, [gravatar-avatar-sync#45](https://github.com/KevinTCoughlin/gravatar-avatar-sync/pull/45), recorded the bracket form as well: `https://example.com/photo[1-3].jpg` sent 3 requests without `--globoff` and 1 with it. #45 was closed without merging. #46 is the change that landed `--globoff` on `main`.

## The merged change is one flag

`http_curl` at `c0574fc` adds the flag after `--location`:

```bash
    --location \
    --globoff \
    --proto '=https' \
```

`tests/unit.sh` stubs `curl`, records its arguments, and checks that `http_curl` passed `--globoff`:

```bash
curl() { curl_args="$*"; }
GRAVATAR_CURL_MAX_TIME=7 http_curl "https://example.com/x" -o out
for flag in "--fail" "--globoff" "--proto =https" "--proto-redir =https" "--max-time 7" \
  "--max-filesize 10485760" "https://example.com/x -o out"; do
```

The pull request records that this check failed on `origin/main` with `FAIL: http_curl passes '--globoff'`. After the fix, the `fetch.sh` unit test section passed 14/14. `tests/integration/run.sh` now requires `--globoff` on every logged curl call in `test_email_path_curl_policy_and_privacy`.

## `--` before the URL is a separate guard

#45 also put `--` before `"$url"`, which ends curl's option list so a later argument is a URL:

```bash
http_get_body() {
  local url="$1"
  http_curl -- "$url"
}

fetch_avatar() {
  local url="$1"
  local output_file="$2"
  http_curl -o "$output_file" -- "$url"
}
```

Those two `--` lines are still absent from `main`. `http_get_body` calls `http_curl "$url"`, and `fetch_avatar` calls `http_curl "$url" -o "$output_file"`. #46 shipped `--globoff` and left the URL where it was.

The same option-parsing issue showed up on file paths. [gravatar-avatar-sync#43](https://github.com/KevinTCoughlin/gravatar-avatar-sync/pull/43) ([`7e9f0b9`](https://github.com/KevinTCoughlin/gravatar-avatar-sync/commit/7e9f0b9e3690b10a1cc9f06715ed237c2055324e)) prefixes a relative source or destination that starts with `-` with `./` in `install_file_if_changed`:

```bash
  # Keep relative paths beginning with a dash from being parsed as options.
  if [[ "$source" == -* ]]; then source="./$source"; fi
  if [[ "$dest" == -* ]]; then dest="./$dest"; fi
```

[gravatar-avatar-sync#48](https://github.com/KevinTCoughlin/gravatar-avatar-sync/pull/48) would pass `--` before the filename in `validate_mime` (`file --mime-type -b -- "$file"`). That pull request was closed without merging. On `main`, `validate_mime` still runs `file --mime-type -b "$file"`.

## What I would repeat

- **Pass `--globoff` (`-g`) when a script hands curl a URL it did not write.** curl expands `{...}` and `[...]` by default.
- **Put `--` before that URL.** That ends option parsing, so a value that starts with `-` stays the operand.
- **Treat a profile photo URL as untrusted input.** It is copied from Gravatar's JSON and passed through to curl.
- **Assert the flag on the argv the tests already record.** The unit stub and the integration argv log both check `--globoff`.
