---
published: 2026-12-15T18:00:00Z
description: An empty MC_ADMIN_HOST reached Bun.serve as an empty hostname, which binds every interface. Shell :- treats that empty string as unset. JavaScript ?? does not.
tags:
  - minecraft
  - shell
  - tips
---

# An empty hostname binds every interface

In [mc-dad-server](https://github.com/KevinTCoughlin/mc-dad-server), the Bun dashboard has no login. An empty `MC_ADMIN_HOST` reached `Bun.serve` as `hostname: ""`, and Bun binds that to every interface. Anyone on the LAN could stop the server, send chat, or edit the whitelist. The fix is [mc-dad-server#114](https://github.com/KevinTCoughlin/mc-dad-server/pull/114) ([`188f184`](https://github.com/KevinTCoughlin/mc-dad-server/commit/188f184cf052b93c437728072048a047590e4bc3)).

## An empty string is still set

[mc-dad-server#101](https://github.com/KevinTCoughlin/mc-dad-server/pull/101) stopped `start.sh` from passing `MC_ADMIN_HOST` and `MC_ADMIN_PORT`. Before that, the script set them with the shell default:

```bash
"MC_ADMIN_HOST=${MC_ADMIN_HOST:-127.0.0.1}"
"MC_ADMIN_PORT=${MC_ADMIN_PORT:-8080}"
```

`${MC_ADMIN_HOST:-127.0.0.1}` is `127.0.0.1` when the variable is unset or empty. A variable already in the environment beats `bun-scripts/.env`, so those defaults made the `.env` settings useless. After #101, `bun-scripts/.env` or the service environment sets the variables. An `MC_ADMIN_HOST=` line sets the variable to `""`.

The dashboard still read it with `??`:

```ts
private readonly host = process.env.MC_ADMIN_HOST ?? "127.0.0.1";
private readonly port = parseInt(process.env.MC_ADMIN_PORT ?? "8080", 10);
```

`??` substitutes only for `null` or `undefined`. `"" ?? "127.0.0.1"` is `""`. That string is the `hostname` `Bun.serve` gets:

```ts
this.server = Bun.serve({
  hostname: this.host,
  port: this.port,
  maxRequestBodySize: MAX_BODY_BYTES,
  fetch: (req) => this.handleRequest(req),
});
```

I ran `bun run runtime/index.ts` with a `.env` holding `MC_ADMIN_HOST=`. `ss` showed `*:port`, and the log said `Dashboard running at http://:port`. The line that prints it is:

```ts
console.log(`[mc-admin] Dashboard running at http://${this.host}:${this.port}`);
```

An empty host leaves nothing between `http://` and the port. With the fix, that run listens on `127.0.0.1:port`.

`GET /` and `GET /dashboard` return the page. `POST /api/rcon` runs `stop`, `say`, and `whitelist`. Nothing on that path checks a login.

## An empty host is loopback

`adminHost` trims, and an empty result is `127.0.0.1`:

<!-- oxfmt-ignore -->
```ts
function adminHost(): string {
  const raw = (process.env.MC_ADMIN_HOST ?? "").trim();
  return raw === "" ? DEFAULT_ADMIN_HOST : raw;
}
```

`DEFAULT_ADMIN_HOST` is `"127.0.0.1"`. A whitespace-only value trims to empty and takes the same default.

## Ports outside 1 to 65535

`parseInt("", 10)` is `NaN`, and so is `parseInt("abc", 10)`. The comment on `adminPort` says `Bun.serve` refuses `NaN`, and the sidecar then runs without the dashboard. `parseInt("0", 10)` is `0` and `parseInt("70000", 10)` is `70000`. The old line kept both.

`adminPort` accepts a whole number from 1 to 65535. Unset, empty, or whitespace returns 8080 and does not warn. Any other bad value warns, then returns 8080:

<!-- oxfmt-ignore -->
```ts
function adminPort(): number {
  const raw = process.env.MC_ADMIN_PORT;
  if (raw === undefined || raw.trim() === "") return DEFAULT_ADMIN_PORT;
  const value = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (!(value >= 1 && value <= 65535)) {
    console.warn(`[mc-admin] MC_ADMIN_PORT="${raw}" is not a port from 1 to 65535, using ${DEFAULT_ADMIN_PORT}`);
    return DEFAULT_ADMIN_PORT;
  }
  return value;
}
```

`DEFAULT_ADMIN_PORT` is `8080`.

## The webhook host had the same empty string

`WEBHOOK_HOST` used `??` as well:

<!-- oxfmt-ignore -->
```ts
const hostname = process.env.WEBHOOK_HOST ?? "127.0.0.1";
```

`""` is not `127.0.0.1`, `localhost`, or `::1`, so this warning ran, and `Bun.serve` still received the empty hostname:

```ts
console.warn(`[mc-scripts] WARNING: Webhook binding to non-localhost address: ${hostname}`);
```

The replacement treats an empty string as missing:

<!-- oxfmt-ignore -->
```ts
const hostname = process.env.WEBHOOK_HOST?.trim() || "127.0.0.1";
```

`||` substitutes for `""`. `?.trim()` makes a whitespace-only value empty first.

## What the tests check

The new tests fail on `main`.

`sidecar.test.ts` starts the sidecar with `MC_ADMIN_HOST` set to `""`. It expects `Dashboard running at http://127.0.0.1:` and a successful fetch of the admin URL. When the machine has a non-loopback IPv4 address, it fetches that address on the same port, with a 2 second timeout, and expects the fetch to fail.

The port test uses `""`, `abc`, `0`, and `70000`. Each one has to match:

<!-- oxfmt-ignore -->
```ts
expect(sidecar.output()).toMatch(/Dashboard (running at|could not listen on) http:\/\/127\.0\.0\.1:8080\b/);
```

The comment says 8080 may already be taken on the test machine. Either way, 8080 is the port that was tried.

`webhooks.test.ts` sets `WEBHOOK_HOST` to `""` and expects the captured log to be this one line:

<!-- oxfmt-ignore -->
```ts
expect(lines).toEqual([`[mc-scripts] Webhook server listening on 127.0.0.1:${process.env.WEBHOOK_PORT}`]);
```

After the fix, `bun test tests/bun` is 65 pass.

Shell `:-` substitutes for an empty string. JavaScript `??` leaves that string in place. An empty hostname passed to `Bun.serve` binds every interface. On a dashboard with no login, that bind is the LAN.
