---
published: 2026-12-24T16:00:00Z
description: citibike clamped timeouts to 2^32-1. Node's AbortSignal.timeout overflows at 2^31 and resets the timer to 1 ms, so huge timeouts failed immediately.
tags:
  - javascript
  - tips
---

# A timeout of 2^31 fired after 1 ms

In [citibike](https://github.com/cascadiacollections/citibike), `request()` passes
`timeoutMs(client.options.timeout)` to `AbortSignal.timeout(timeout)`. `timeoutMs()` already
sanitized `options.timeout` so values like `Infinity`, `"5000"`, or `2500.5` would not throw a
`RangeError` or `TypeError` from Node. Finite positive values were clamped to `4294967295`
(`2^32 - 1`). That number is past Node's signed 32-bit timer limit, `2147483647` (`2^31 - 1`,
about 24.85 days). A timeout of `2^31` or larger overflowed, and the request failed at once.
The fix is [citibike#64](https://github.com/cascadiacollections/citibike/pull/64)
([`ac6dd3a`](https://github.com/cascadiacollections/citibike/commit/ac6dd3a)), consolidated onto
`main` in [citibike#69](https://github.com/cascadiacollections/citibike/pull/69)
([`a198924`](https://github.com/cascadiacollections/citibike/commit/a198924)). The listings are
from `src/citibike.ts`.

## The request timed out from `AbortSignal.timeout`

`request()` builds the abort timer from the sanitized timeout. When that signal is already
aborted, `transportError` reports `ETIMEDOUT` with the sanitized millisecond count:

```ts
async function request(client: Citibike, url: string): Promise<unknown> {
  const timeout = timeoutMs(client.options.timeout),
    timer = timeout > 0 ? AbortSignal.timeout(timeout) : undefined,
    doFetch = client.options.fetch || globalThis.fetch;
  let res: Response, body: string;

  function transportError(error: unknown, duringBody: boolean) {
    if (timer && timer.aborted) {
      return new CitibikeError('ETIMEDOUT', 'Request timed out after ' + timeout + 'ms', {
        url: url,
        cause: error
      });
    }
```

A timeout of `0` means no timer. Any positive value goes to `AbortSignal.timeout`.

## `timeoutMs` clamped to 2^32 - 1

Before #64, finite positive values were floored and capped at `4294967295`:

```ts
function timeoutMs(value: unknown): number {
  let ms: number;
  try {
    ms = Number(value);
  } catch {
    // An object with no primitive value, or a Symbol: Number() throws, and
    // every request rejected with that TypeError instead of running.
    return 0;
  }
  if (!(ms > 0) || ms === Infinity) return 0;
  return Math.min(Math.floor(ms), 4294967295);
}
```

`2 ** 31` is `2147483648`, which is still under `4294967295`, so `timeoutMs` returned
`2147483648`. `2 ** 32 - 1` stayed `4294967295`. `2 ** 40` became `4294967295`. Each of those
is at least `2^31`.

## Node overflows a delay of 2^31 or more

`4294967295` (`2^32 - 1`) exceeds Node.js's signed 32-bit timer limit (`2147483647`, `2^31 - 1`,
about 24.85 days). Passing any `timeout >= 2^31` to `AbortSignal.timeout()` in Node triggers a
`TimeoutOverflowWarning` and resets the underlying timer duration to **1 ms**. The 1 ms timer
then aborted the request. For `timeout: 2 ** 31`, `request()` failed immediately with:

```
CitibikeError [ETIMEDOUT]: Request timed out after 2147483648ms
```

The pull request records that failure, with `TimeoutOverflowWarning`, on the branch before the
fix. A caller who asked for a timeout of about 25 days or more got a timeout of 1 ms.

## Clamp to 2^31 - 1

The change in `timeoutMs()` is the cap:

<!-- oxfmt-ignore -->
```ts
  if (!(ms > 0) || ms === Infinity) return 0;
  return Math.min(Math.floor(ms), 2147483647);
```

`2147483647` is the largest delay Node's signed 32-bit timer accepts. Values above that now
become `2147483647` instead of overflowing to 1 ms. The comment on `timeoutMs` now names that
limit: values above `2^31 - 1` overflow `setTimeout` and fire after 1 ms.

## The regression waits 25 ms

The test in `test/regressions.test.js` sets `timeout` to `2 ** 31`, `2 ** 32 - 1`, and
`2 ** 40`. Each fetch waits 25 ms, then returns a feed. After the clamp, that wait finishes
and `res.data` is `{}`:

<!-- oxfmt-ignore -->
```js
test('a timeout above 2^31 - 1 does not overflow the timer and time out immediately', async function () {
  for (const timeout of [2 ** 31, 2 ** 32 - 1, 2 ** 40]) {
    const c = new Citibike({
      restBase: 'http://x',
      timeout: timeout,
      fetch: async function () {
        await new Promise(function (resolve) {
          setTimeout(resolve, 25);
        });
        return {
          ok: true,
          status: 200,
          text: async function () {
            return JSON.stringify({ last_updated: 1, ttl: 60, data: {} });
          }
        };
      }
    });
    const res = await c.feed('a');
    assert.deepEqual(res.data, {}, String(timeout));
  }
});
```

The pull request records that this test failed on the previous branch with the immediate
`ETIMEDOUT` above. After the fix, `npm test` passed 251 tests plus `test:types`, and the run
produced no `TimeoutOverflowWarning`.

## What I would repeat

- **Node's timer delay is a signed 32-bit integer.** `AbortSignal.timeout` and `setTimeout`
  share that limit: `2147483647` ms, about 24.85 days.
- **A delay of `2^31` or more becomes 1 ms.** Node emits `TimeoutOverflowWarning` and resets
  the duration. A "very large timeout" then fails immediately.
- **Clamp to `2147483647`, not `4294967295`.** `2^32 - 1` is the unsigned 32-bit maximum.
  Node's timers use the signed maximum.
