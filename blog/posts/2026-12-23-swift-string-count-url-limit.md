---
published: 2026-12-23T16:00:00Z
description: GitHubIssueURLBuilder compared String.count to a 7,500-byte URL cap. 1,200 graphemes of a 15-byte emoji became 53,964 URL bytes.
tags:
  - ios
  - swift
  - tips
---

# String.count missed the 7,500-byte URL cap

In [ShoutKit](https://github.com/cascadiacollections/shoutkit), `GitHubIssueURLBuilder` builds a
prefilled GitHub bug-report URL. `maxURLLength` is 7500, a conservative cap because GitHub and
Safari both reject very long URLs. Both length checks compared `built.absoluteString.count` to
that cap. In Swift, `String.count` is extended grapheme clusters. The URL GitHub sees is
percent-encoded UTF-8. The fix is
[shoutkit#386](https://github.com/cascadiacollections/shoutkit/pull/386)
([`805431c`](https://github.com/cascadiacollections/shoutkit/commit/805431c)). The listings are
from that commit, in
`Packages/SettingsFeatureCore/Sources/SettingsFeatureCore/GitHubIssueURLBuilder.swift`.

## The cap counted graphemes

Before #386 the first overflow dropped logs and rebuilt. The second overflow truncated only
`description`:

```swift
        if built.absoluteString.count > maxURLLength {
            description = truncated(description, limit: 1200)
            built = makeURL(
                title: title,
                description: description,
                device: context.deviceAndOS,
                appVersion: context.versionString,
            )
        }
```

`truncated` sliced by `String.count` and appended `"…"`. `title` on that path was already
`truncated(firstLine, limit: 80)`, also by grapheme count. `device` and `appVersion` were not
truncated at all.

## One Character can be 45 URL bytes

`"👩🏽‍🚀"` is U+1F469 + U+1F3FD + U+200D + U+1F680. Swift treats that sequence as one `Character`:
`count == 1`, `utf8.count == 15`. Percent-encoding writes `%XX` for each UTF-8 byte, so those 15
bytes become 45 URL bytes.

A 1,200-grapheme `description` is 1,199 of those clusters plus `"…"`. That string is 17,988 UTF-8
bytes and 53,964 URL bytes, over 7× the 7,500-byte limit. Eighty graphemes in `title` add another
~3,600 URL bytes. The fallback returned that URL with no further length check.

## Count UTF-8 bytes, then budget the four fields

Both checks now use `built.absoluteString.utf8.count`. When logs are already omitted and the URL
is still over the cap, the second fallback caps all four dynamic query fields in UTF-8 bytes:

```swift
        if built.absoluteString.utf8.count > maxURLLength {
            // One UTF-8 byte can become three URL bytes ("%XX"). These
            // budgets leave room for the base URL and fixed query fields.
            built = makeURL(
                title: truncatedUTF8(title, limit: 320),
                description: truncatedUTF8(description, limit: 1200),
                device: truncatedUTF8(context.deviceAndOS, limit: 256),
                appVersion: truncatedUTF8(context.versionString, limit: 256),
            )
        }
```

320 + 1,200 + 256 + 256 is 2,032 UTF-8 bytes. At three URL bytes each, that is at most 6,096
percent-encoded bytes, which leaves room under 7,500 for the base URL and the fixed query
fields.

`truncatedUTF8` budgets in UTF-8 bytes while iterating Swift `Character`s, so it never splits a
visible grapheme cluster or produces invalid UTF-8. It reserves `ellipsis.utf8.count` (3 bytes
for `"…"`):

```swift
    /// Fits the byte budget without splitting a visible character.
    private static func truncatedUTF8(_ text: String, limit: Int) -> String {
        guard text.utf8.count > limit else { return text }
        let ellipsis = "…"
        var remaining = limit - ellipsis.utf8.count
        let prefix = text.prefix { character in
            remaining -= String(character).utf8.count
            return remaining >= 0
        }
        return String(prefix) + ellipsis
    }
```

## The regression is 1,300 of those graphemes

The test in `DiagnosticReportTests.swift` feeds 1,300 repeats of `"👩🏽‍🚀"` into `userDescription`.
It checks `url.absoluteString.utf8.count <= GitHubIssueURLBuilder.maxURLLength`, and that both
`title` and `description` end with `"…"` with every preceding `Character` still the intact
`"👩🏽‍🚀"` grapheme:

```swift
    @Test func `long Unicode reports fit the encoded URL length cap`() throws {
        let grapheme = "👩🏽‍🚀"
        var context = sampleContext()
        context.userDescription = String(repeating: grapheme, count: 1300)

        let url = GitHubIssueURLBuilder.url(for: context)
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let values = Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })

        #expect(url.absoluteString.utf8.count <= GitHubIssueURLBuilder.maxURLLength)
        #expect(values["template"] == "bug_report.yml")
        #expect(values["device"] == context.deviceAndOS)
        #expect(values["app-version"] == context.versionString)
        for field in ["title", "description"] {
            let text = try #require(values[field])
            let prefix = text.dropLast()
            #expect(text.last == "…")
            #expect(!prefix.isEmpty)
            #expect(prefix.allSatisfy { String($0) == grapheme })
        }
    }
```

## What I would repeat

- **`String.count` is graphemes. A URL limit is bytes.** `absoluteString.count` can sit under
  7,500 while the encoded URL is many times that.
- **Percent-encoding triples each UTF-8 byte.** One `"👩🏽‍🚀"` is 15 bytes and 45 URL bytes. A
  grapheme budget of 1,200 does not bound the URL.
- **Truncate on `Character` boundaries, budget in UTF-8.** `truncatedUTF8` keeps the visible
  cluster intact and still fits the byte cap.
