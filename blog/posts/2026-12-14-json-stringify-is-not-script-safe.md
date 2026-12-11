---
published: 2026-12-14T16:00:00Z
description: JSON.stringify leaves < in chart text, so </script> closed Podr's inline script. Escape < as \u003c, and pass a function to replace().
tags:
  - web
  - tips
---

# JSON.stringify is not safe inside a script tag

[Podr](https://github.com/cascadiacollections/podr)'s production build inlines the iTunes top-podcasts chart into `index.html` as `<script>window.PODR_TOP_PODCASTS = <JSON></script>`. The chart is text publishers wrote. `JSON.stringify` leaves `<` as it is, so a title containing `</script>` closed that script and the rest of the string was parsed as HTML, including any `<script>` it carried. The change is [podr#215](https://github.com/cascadiacollections/podr/pull/215) ([`98095a0`](https://github.com/cascadiacollections/podr/commit/98095a02f532819e17ccaae479ea0d73efebc33f)).

## The inline script closed early

`ApiInlinerPlugin`, in `packages/webpack-api-inliner-plugin/index.ts`, fetches the chart at build time. On `html-webpack-plugin`'s `beforeEmit` hook it writes one script tag per endpoint. The production endpoint in `webpack.config.js` sets `variableName` to `PODR_TOP_PODCASTS`, so the page gets `window.PODR_TOP_PODCASTS`. Before the fix the assignment was `JSON.stringify` of the fetched entry:

```ts
const scriptContent: string = `window.${variableName} = ${JSON.stringify(entry.data)};`;
scriptTags.push(`<script>${scriptContent}</script>`);
```

`JSON.stringify` escapes quotes, backslashes, and control characters. A `<` stays a `<`. The HTML parser reads the file before any of that script runs, and it closes a script element at the first `</script>`. A publisher string `</script><script>alert(1)</script>` is then markup, including the `<script>` it carried. That is script injection into the home page from chart data.

`<!--` is the other sequence. It pushes the HTML parser into the escaped script state, and the rest of `<head>` can be swallowed with it.

## Write `<` as `\u003c`

`toInlineScriptJson` still starts from `JSON.stringify`, then replaces every `<` with `\u003c`:

```ts
/**
 * Serializes data for an inline `<script>`. JSON.stringify leaves `<` as it is,
 * so a string holding `</script>` or `<!--` ended or derailed the element, and
 * the rest of the string ran as markup. `\u003c` is the same character to
 * JavaScript and never markup to the HTML parser.
 * @param data - The data to inline
 * @returns A JavaScript expression for the data
 */
export function toInlineScriptJson(data: unknown): string {
  return (JSON.stringify(data) ?? 'undefined').replace(/</g, '\\u003c');
}
```

`\u003c` is `<` once JavaScript parses the script. The HTML parser never sees a tag. When `JSON.stringify` returns no string, the assignment is the identifier `undefined`. The tag calls the helper:

```ts
const scriptContent: string = `window.${variableName} = ${toInlineScriptJson(entry.data)};`;
scriptTags.push(`<script>${scriptContent}</script>`);
```

The inlined JSON grows by 5 bytes per `<` in the chart text.

## A string passed to `replace` is a pattern

The tags were spliced in by replacing `</head>`:

```ts
data.html = data.html.replace('</head>', `${scriptTags.join('\n')}\n</head>`);
```

The second argument is a replacement pattern when it is a string. `$$` inserts `$`, so `Mo$$ey` became `Mo$ey`. `$&` inserts the matched text, so `$&` became `</head>`. `$'` is the text after the match, and `` $` `` is the text before it. The chart is publisher text, so those characters have to come through unchanged.

The fix passes a function. Its return value is inserted as written:

```ts
// A function, so `$&`, `$'` and `$$` in the data are not replacement patterns
data.html = data.html.replace('</head>', () => `${scriptTags.join('\n')}\n</head>`);
```

## One script, and the value comes back

`packages/webpack-api-inliner-plugin/__tests__/index.test.js` drives `beforeRun` and `beforeEmit` with a mocked `html-webpack-plugin`, splits the output into `<script>` elements the way the HTML parser would, and runs that script in a `vm` context. The test endpoint calls the variable `TOP`.

```js
/** The inline scripts as the HTML parser would split them */
function scripts(html) {
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
}
```

The breakout fixture is a chart entry whose title is `Late </script><script>alert(1)</script> Show` and whose summary is `<!-- <script>`:

```js
const html = await inline(data);
const found = scripts(html);

expect(found).toHaveLength(1);
expect(html).not.toContain('<!--');

const window = {};
vm.runInNewContext(found[0], { window });
expect(window.TOP).toEqual(data);
```

The pull request records that fixture on `main`: the page got 3 scripts, one of them `alert(1)`. With the fix there is 1 script, and `window.TOP` equals the input. The second test inlines a title that holds every replacement pattern:

```js
const data = { title: "Mo$$ey $& $' $` Talk" };
const html = await inline(data);
const found = scripts(html);

expect(found).toHaveLength(1);

const window = {};
vm.runInNewContext(found[0], { window });
expect(window.TOP).toEqual(data);
expect(html.endsWith('</head><body></body></html>')).toBe(true);
```

Both tests fail on `main` and pass with the fix. The pull request reports the full Jest suite at 37 suites and 325 tests. The production webpack build was not part of that local run. It needs Node 24 and a live API at build time, and CI covers the build.

## What I would repeat

- **Any time you put JSON in a `<script>`, escape `<`.** `JSON.stringify` leaves it as itself. `\u003c` is the same character to JavaScript and never markup to the HTML parser.
- **Any time you pass untrusted text as `replace`'s second argument, use a function.** A string replacement expands `$$`, `$&`, `$'`, and `` $` ``. The function's return value goes in verbatim.
