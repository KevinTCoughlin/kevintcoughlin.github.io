---
published: 2026-12-21T16:00:00Z
description: Forcing Intl hourCycle h24 made the Bauhaus promo start convert one day early. Hour 24 is midnight on the same calendar date.
tags:
  - javascript
  - tips
  - web
---

# Hour 24 is midnight on the same date

The marketing window for [Bauhaus Android](https://github.com/cascadiacollections/bauhaus-android) is
computed in `docs/promo.js`. `PROMO.start` is `"2026-11-27T00:00:00"` in `America/Los_Angeles`, which
should convert to `2026-11-27T08:00:00.000Z`. Forcing `Intl.DateTimeFormat` onto hour cycle `h24`
made `zonedTimeToUtc` return `2026-11-26T08:00:00.000Z`, one day early. The fix is
[bauhaus-android#216](https://github.com/cascadiacollections/bauhaus-android/pull/216)
([`65d4134`](https://github.com/cascadiacollections/bauhaus-android/commit/65d413459dfdff1ad77e6cc1ec4696768ad42450)).
The report is [issue #215](https://github.com/cascadiacollections/bauhaus-android/issues/215).

## The offset helper asked for h23

`zoneOffsetMs` formats a UTC instant in the campaign zone, reads the parts, and rebuilds a UTC
timestamp from those year, month, day, and hour values. The difference is the zone offset. The
formatter requests `hourCycle: "h23"`:

<!-- oxfmt-ignore -->
```js
var fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: timeZone,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
```

`h23` writes midnight as hour 0. `h24` writes that same instant as hour 24, on the calendar date
already in the parts. Formatting `2026-11-27T08:00:00.000Z` in `America/Los_Angeles` with `h24`
yields day `27` and hour `24`.

The source still asks for `h23`. The issue reproduction and the regression test both force
`hourCycle: "h24"`. That override is how the one-day shift shows up.

## The old code treated hour 24 as the previous day

```js
// A few engines report midnight as 24:00 on the day that just ended.
if (hour === 24) {
  hour = 0;
  var rolled = new Date(Date.UTC(year, month - 1, day + 1));
  year = rolled.getUTCFullYear();
  month = rolled.getUTCMonth() + 1;
  day = rolled.getUTCDate();
}
```

That comment describes 24:00 as the end of the day that just ended, so the calendar date moves
forward. Intl `h24` keeps hour 24 on the date already formatted. Hour 24 is hour zero of that same
day.

`zonedTimeToUtc` takes two passes. The first guess, `2026-11-27T00:00:00Z`, formats as 16:00 on
November 26 in Los Angeles, so hour 24 never appears. The second pass formats
`2026-11-27T08:00:00.000Z`, which is midnight Pacific. Under `h24` that is November 27, hour 24.
Rolling the date to November 28 made the rebuilt timestamp a day late, the offset 24 hours too
large, and the campaign start `2026-11-26T08:00:00.000Z`.

On the original code, the same conversion with the requested `h23` cycle still returned
`2026-11-27T08:00:00.000Z`.

## Keep the date, set the hour to zero

```js
// Intl h24 represents hour zero as 24 on the same calendar date.
if (hour === 24) hour = 0;
```

That is the whole change in `docs/promo.js`.

## The regression test forces h24

From the repository root, the issue reproduction is:

```bash
node -e 'const p=require("./docs/promo.js"); const F=Intl.DateTimeFormat; Intl.DateTimeFormat=function(l,o){return new F(l,{...o,hourCycle:"h24"})}; console.log(new Date(p.zonedTimeToUtc(p.PROMO.start,p.PROMO.timeZone)).toISOString())'
```

Before the fix that printed `2026-11-26T08:00:00.000Z`. After the fix it prints
`2026-11-27T08:00:00.000Z`.

The new test in `test/site/promo.test.js` does the same override:

<!-- oxfmt-ignore -->
```js
test("midnight reported as hour 24 keeps the formatted calendar date", (t) => {
  const DateTimeFormat = Intl.DateTimeFormat;
  t.mock.method(Intl, "DateTimeFormat", function (locale, options) {
    return new DateTimeFormat(locale, { ...options, hourCycle: "h24" });
  });

  assert.equal(atLosAngeles(PROMO.start).toISOString(), "2026-11-27T08:00:00.000Z");
});
```

The issue records that this test failed on the original implementation with the same one-day
discrepancy. After the fix, `node test/site/promo.test.js` passed all 20 tests.

## What I would repeat

- **Hour 24 from Intl `h24` is midnight on the date already formatted.** Rolling the calendar
  forward matches "24:00 on the day that just ended," which is a different convention from the one
  Intl uses.
- **The source asks for `h23`.** The failure is reproduced by forcing `hourCycle: "h24"`, which is
  what the issue command and the regression test do.
- **A midnight conversion is the case that tells `h23` and `h24` apart.** Every other hour looks
  the same.
