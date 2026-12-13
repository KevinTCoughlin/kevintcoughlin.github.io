---
published: 2026-12-08T17:00:00Z
description: AccountsService refuses an icon over 1 MiB, whatever its dimensions. gravatar-avatar-sync now refetches a smaller image, down to 256 px, before SetIconFile.
tags:
  - shell
  - tips
---

# AccountsService's avatar limit is 1 MiB

[gravatar-avatar-sync](https://github.com/KevinTCoughlin/gravatar-avatar-sync) writes a Gravatar image to `~/.face` and `~/.face.icon`, then calls `org.freedesktop.Accounts.User.SetIconFile` with the copy it keeps under `~/.local/share/avatars`. The size it asks for is 512-2048 px. AccountsService refuses an icon file over 1 MiB, whatever the dimensions, so that call failed after the files were already written. The fix is [gravatar-avatar-sync#20](https://github.com/KevinTCoughlin/gravatar-avatar-sync/pull/20) ([`60abcc8`](https://github.com/KevinTCoughlin/gravatar-avatar-sync/commit/60abcc858b097ae8f6ecae9900999e67d245943d)).

## The limit is the file size

`detect_avatar_size` reads the display and clamps the result:

```bash
    if (v < 512) v = 512
    if (v > 2048) v = 2048
```

An explicit `GRAVATAR_SIZE` is an integer from 1 to 2048. That is also the range in [Gravatar's image docs](https://docs.gravatar.com/api/avatars/images/): `s=` or `size=` is dynamically delivered, from 1 px to 2048 px. The script sends `s=`. A larger value is a sharper image. It can also be a bigger file. AccountsService does not look at the pixels.

[`src/user.c`](https://gitlab.freedesktop.org/accountsservice/accountsservice/-/blob/4e254d9624cc48224c9920b9509df0b144f7be0c/src/user.c#L59) at `4e254d96` defines the cap:

```c
#define ICON_FILE_MAX_SIZE 1048576
```

1048576 bytes is 1 MiB. The script passes the cache file (`~/.local/share/avatars` by default). When that path is not already under the icon directory, `SetIconFile` copies it, and the helper exits when `st.st_size` is over the cap:

```c
        if (st.st_size > ICON_FILE_MAX_SIZE)
                _exit (COPY_ICON_EXIT_TOO_LARGE);
```

The parent reports that as `file '%s' is too large to be used as an icon`. A file that is already under the icon directory is rejected in place, on its size in bytes, with the same message. The comment on that check is "1MB ought to be enough for everybody". Width and height are not read.

The script then validated the MIME type, wrote `~/.face`, `~/.face.icon` and the cache file, and only then called `SetIconFile`. `update_accounts_service` returns 1 when the call fails. The script is `set -euo pipefail`, and [`gravatar-avatar-sync.service`](https://github.com/KevinTCoughlin/gravatar-avatar-sync/blob/60abcc858b097ae8f6ecae9900999e67d245943d/systemd/gravatar-avatar-sync.service) is `Type=oneshot`, so the service exits non-zero. [`gravatar-avatar-sync.timer`](https://github.com/KevinTCoughlin/gravatar-avatar-sync/blob/60abcc858b097ae8f6ecae9900999e67d245943d/systemd/gravatar-avatar-sync.timer) sets `OnUnitActiveSec=12h`, so the next start is 12 hours after the service last became active. The local files had already been updated.

## Halve the request until it fits

`fetch_avatar_fitting` resolves the URL and downloads it. Over 1 MiB, it halves the requested size and tries again. Gravatar delivers the requested `s=` as the image, so the next response is a new file at the smaller size. The floor is 256 px. Still too large there, it prints an error and returns. That is before `write_local_files` and `update_accounts_service`. The temp download is removed on the way out.

```bash
# AccountsService refuses an icon file larger than 1 MiB, whatever its
# dimensions (ICON_FILE_MAX_SIZE in accountsservice's src/user.c). A large
# PNG at 1024-2048 px easily exceeds that, and SetIconFile would then fail on
# every run. Gravatar resizes server-side, so a smaller size is a new request.
ICON_MAX_BYTES=1048576
ICON_MIN_RETRY_SIZE=256

fetch_avatar_fitting() {
  local resolve_fn="$1" username="$2" email="$3" size="$4" default_style="$5"
  local out_file="$6"
  local bytes

  while true; do
    PROVIDER_URL=""
    "$resolve_fn" "$username" "$email" "$size" "$default_style" || return 1
    fetch_avatar "$PROVIDER_URL" "$out_file" || return 1

    bytes="$(file_size_bytes "$out_file")"
    if (( bytes <= ICON_MAX_BYTES )); then
      # shellcheck disable=SC2034 # read by the caller
      FETCHED_SIZE="$size"
      return 0
    fi
    if (( size <= ICON_MIN_RETRY_SIZE )); then
      echo "Avatar is still ${bytes} bytes at size ${size}; AccountsService refuses icons over ${ICON_MAX_BYTES} bytes." >&2
      return 1
    fi

    size=$(( size / 2 ))
    if (( size < ICON_MIN_RETRY_SIZE )); then
      size="$ICON_MIN_RETRY_SIZE"
    fi
    echo "Avatar is ${bytes} bytes, over AccountsService's ${ICON_MAX_BYTES}-byte limit; retrying at size ${size}." >&2
  done
}
```

The orchestrator keeps the size that fit. The summary line uses it:

```bash
fetch_avatar_fitting "${PROVIDER}_resolve_url" "$USERNAME" "$EMAIL" "$SIZE" "$DEFAULT_STYLE" "$TMP_FILE"
SIZE="$FETCHED_SIZE"
```

```bash
  echo "Updated avatar from Gravatar for $SOURCE_LABEL (size=${SIZE})"
```

An unchanged file prints `Avatar unchanged for … (size=${SIZE})` with the same value. `gravatar_resolve_url` puts that size in the query. A username profile gets `?s=` or `&s=`. An email hash is `https://www.gravatar.com/avatar/${hash}?s=${size}&d=${default_style}`.

## What the tests request

The mock curl writes 1048577 bytes, one past the cap, when `s=` is above `MOCK_IMAGE_OVERSIZE_ABOVE`:

```bash
    head -c 1048577 /dev/zero >"$output_file"
```

`test_oversized_avatar_is_fetched_smaller` sets `GRAVATAR_SIZE=2048` and the cutoff to 512. The image log contains `s=2048`, `s=1024` and `s=512`. The saved file is at most 1048576 bytes, `SetIconFile` is called, and stdout contains `(size=512)`.

`test_failure_avatar_too_large_at_every_size` sets `GRAVATAR_SIZE=1024` and the cutoff to 0, so 256 px is still over. The run fails. Stderr contains `AccountsService refuses icons over 1048576 bytes`. The gdbus log is not written.

## What I would repeat

- **The cap is bytes.** `ICON_FILE_MAX_SIZE` is 1048576. A size inside Gravatar's 2048 px limit can still be a file `SetIconFile` rejects.
- **Let the server resize, and step down.** Halve `s=` and request again, down to 256 px. Stop before writing if it never fits.
- **Fail before the files and the bus.** The error returns from `fetch_avatar_fitting`, which is before `write_local_files` and `update_accounts_service`.
- **Report the size you kept.** `SIZE` becomes `FETCHED_SIZE`, so the summary line is the request that fit.
