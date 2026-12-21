# Repository Guidelines for AI Agents

This file is the canonical entry point for AI coding agents working in this repo
(GitHub Copilot, Codex, Claude, Cursor, etc.). It supersedes the older
`.github/copilot-instructions.md` where they conflict.

## Project at a glance

- **Type:** static personal website (no framework). Blog pages are rendered from Markdown during the Cloudflare Pages build.
- **Production:** Cloudflare Pages — auto-deployed on push to `master`
- **Domain:** <https://kevintcoughlin.com>
- **Stack:** vanilla HTML / CSS / ES modules, served by Cloudflare Pages
- **Toolchain:** Node 26 LTS, Bun 1.5.0, ESLint v10 (flat config), Oxfmt 0.84.0
- **Analytics:** Cloudflare Web Analytics (Google Analytics + AdSense were removed in #47)
- **Background images:** Cloudflare Worker at `bauhaus.cascadiacollections.workers.dev`

## What lives where

| Path                                      | Purpose                                                                                                                                                                                                         |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.html`                              | Single-page entry; inline `<style>` + module imports                                                                                                                                                            |
| `404.html`                                | Not-found page. Cloudflare Pages serves it with HTTP 404. Root-absolute asset paths. Omitted from `sitemap.xml`.                                                                                                |
| `bauhaus.js`                              | Hero image rotation + caching logic                                                                                                                                                                             |
| `sw.js`                                   | Service worker (image cache)                                                                                                                                                                                    |
| `telemetry.js`                            | Self-hosted error/perf beacons                                                                                                                                                                                  |
| `web-vitals.js`                           | Vendored web-vitals (do not lint/modify by hand)                                                                                                                                                                |
| `manifest.json`                           | PWA manifest                                                                                                                                                                                                    |
| `sitemap.xml`, `robots.txt`, `humans.txt` | SEO / crawler hints                                                                                                                                                                                             |
| `.well-known/security.txt`                | Disclosure contact                                                                                                                                                                                              |
| `scripts/stage-site.sh`                   | **Source of truth** for "what files ship to prod"                                                                                                                                                               |
| `blog/posts/*.md`                         | Blog sources. The Pages build renders post pages, `blog/tags/`, `blog/feed.atom`, and the marked regions of `index.html` (Writing) and `sitemap.xml`. Do not commit that output. See [Blog posts](#blog-posts). |
| `scripts/og-image.sh`                     | Regenerates `og-image.png` from `scripts/og-image.html` (Chromium + oxipng; not shipped)                                                                                                                        |
| `Dockerfile` + `docker-compose.yml`       | Production-parity local preview via nginx                                                                                                                                                                       |
| `.github/workflows/ci.yml`                | Lint, format check, blog build, and site stage on pull requests and pushes to `master`                                                                                                                          |
| `.github/workflows/favicon.yml`           | On demand and weekly: sync Gravatar icons and open a PR when they change                                                                                                                                        |
| `.github/workflows/quality.yml`           | Lighthouse CI + lychee link check (PRs); devcontainer smoke test (weekly cron)                                                                                                                                  |
| `.github/workflows/images.yml`            | Fails PR if any shipping PNG can be losslessly minified by ≥ 5% (oxipng)                                                                                                                                        |
| `.github/rulesets/branch-master.json`     | Branch-protection rules for `master`, version-controlled (apply via `gh api`)                                                                                                                                   |
| `.github/workflows/codeql.yml`            | _(removed — GitHub's default Code Scanning setup is enabled in repo settings; no workflow file required)_                                                                                                       |

## Blog posts

Sources live in `blog/posts/YYYY-MM-DD-slug.md`. A post pull request adds that
file and nothing generated. `scripts/stage-site.sh` runs `scripts/blog.js` and
writes `blog/<slug>/index.html`, `blog/index.html`, `blog/tags/`,
`blog/feed.atom`, and the marked regions of `index.html` and `sitemap.xml`
into `_site/`. Those paths are gitignored. The markers in `index.html` and
`sitemap.xml` stay empty in git.

`published` is not a gate. Every post is rendered, including one whose date is
still in the future, and it goes live on the deploy of the commit that adds
the Markdown. There is no scheduled republish.

```yaml
---
published: 2026-01-18T19:22:33Z # fixed once the post ships
updated: 2026-02-01T12:00:00Z # optional; significant edits only
tags:
  - macos
  - shell
---
```

- The first line of the body is a `# Title` heading. That heading is the h1
  and the feed title. It is also the document title, with ` — Kevin Coughlin`
  appended when the result is still 65 characters or fewer. Optional `title`
  is a shorter document and social title when the heading is longer than that.
- The first paragraph is the summary shown on the index and in the feed. It is
  also the meta description when it is about 160 characters or fewer; otherwise
  the generator keeps whole sentences that fit. Optional `description` replaces
  that meta description when the trimmed lead would drop the point.
- `tags` is required. Use 2–4 lowercase, hyphenated labels (`github-actions`,
  not `GitHub Actions`). Reuse a tag that already appears in `blog/posts/`
  before adding one. Tags render on the post and the blog index, link to
  `blog/tags/<tag>/`, and are `<category term="...">` entries in the Atom feed.
- `published` never moves. Bump `updated` only for a significant edit.
- Dates need a `T` and an explicit `Z` or `±HH:MM` offset
  (`2026-01-18T19:22:33Z`). A bare `YYYY-MM-DD` means midnight UTC. A time
  with no offset is an error, so output never depends on the machine's time zone.
- The slug is the file name minus the date and `.md`: lowercase words, digits,
  and hyphens, unique across posts, and not `posts` or `tags`. Renaming or
  deleting a post removes its old page on the next build.

## Commands

```bash
bun install             # Bun lockfile + package resolution
bun start               # http-server on :8080 — raw files, empty writing list
bun run blog:check      # Build the blog in memory and lint the pages
bun run lint            # ESLint
bun run format          # Oxfmt check
bun run validate        # lint + format + blog:check
bun run stage           # Produce ./_site (what Cloudflare Pages serves)
bun run preview         # stage + http-server ./_site — posts included

docker compose up       # Production-parity preview (built nginx image)
```

## Hard rules for agents

1. **No framework.** Don't introduce bundlers, transpilers, React/Vue/etc.
   The page is one HTML file and a handful of JS modules. The exception is the
   blog: `scripts/blog.js` renders Markdown during `scripts/stage-site.sh`.
   Do not commit generated blog pages, the feed, tag pages, or filled marker
   regions in `index.html` and `sitemap.xml`.
2. **No backend.** All logic runs client-side. External APIs go through Cloudflare Workers,
   not new server-side code in this repo.
3. **Keep the shipped surface small.** If you add a file that must ship to production,
   add it to `scripts/stage-site.sh` and verify it appears in `_site/` after running
   `bun run stage`. The Cloudflare Pages build runs that script, so only listed files ship.
   Blog HTML, the feed, and tag pages are not listed one by one: the script renders them.
4. **Don't modify `web-vitals.js` by hand** — it's vendored. Replace it wholesale if upgrading.
5. **CSP is set via `<meta http-equiv>` in `index.html`.** Any new external origin
   (script, image, fetch) must be added to the appropriate directive.
6. **No secrets in this repo.** There is no server, so there's no place for them anyway.
7. **GitHub Actions pinning:** any action can use a major-version tag — Dependabot
   bumps them weekly. Pinning to SHA is optional; only do it if there's a concrete
   threat model (a personal static site doesn't have one).
8. **Bun is the package manager.** `package-lock.json` should never appear.

## Quality bars (enforced by CI)

- Lighthouse: perf ≥ 90, a11y ≥ 95, best-practices ≥ 90, SEO ≥ 95 (desktop preset, 3 runs)
- Lychee: no broken links in the staged `index.html` and `sitemap.xml`, or in `README.md`
- ESLint: html-eslint rules including `require-img-alt`, `no-target-blank`, `require-meta-*`
- Oxfmt: all files except `ignorePatterns` in `.oxfmtrc.json`

## Conventions

- **Commit messages:** Conventional Commits (`feat:`, `fix:`, `chore(deps):`, `chore(ci):`).
  Dependabot uses `chore(deps)` / `chore(ci)` prefixes — match them.
- **PRs:** one logical change per PR; CI must be green before merge.
- **Branch:** trunk-based on `master`. No long-lived feature branches.
- **Dependencies:** justify every new dep in the PR description.
  This repo has 5 devDeps total — keep it that way.

## When you're unsure

- Read `.github/copilot-instructions.md` for additional historical context.
- Reference the most recent merged PRs (`gh pr list --state merged --limit 10`) for tone.
- Open a draft PR and ask in the description rather than guessing on architecture.
