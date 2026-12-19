# Copilot Instructions for kevintcoughlin.github.io

> **Canonical guide:** [`AGENTS.md`](../AGENTS.md) at the repo root.
> This file remains for tooling that specifically reads `.github/copilot-instructions.md`.
> When the two conflict, `AGENTS.md` wins.

## TL;DR

- Static personal website. No framework. No backend. Blog Markdown is rendered during the Pages build; do not commit generated pages.
- Node 26 LTS + Bun 1.5.0. ESLint v10 flat config. Oxfmt 0.83.0.
- `master` auto-deploys to Cloudflare Pages → <https://kevintcoughlin.com>.
- Analytics: **Cloudflare Web Analytics** (Google Analytics + AdSense were removed in #47).
- Background images: Cloudflare Worker at `bauhaus.cascadiacollections.workers.dev`.

## Workflows you need to know

| Command                  | What it does                                           |
| ------------------------ | ------------------------------------------------------ |
| `bun install`            | Install dev deps                                       |
| `bun start`              | http-server on :8080 (raw repo; writing list is empty) |
| `bun run blog:check`     | Render the blog in memory and lint the pages           |
| `bun run stage`          | Produce `./_site` — **what Cloudflare Pages serves**   |
| `bun run preview`        | stage + http-server `./_site` (includes posts)         |
| `bun run preview:docker` | Production-parity preview via nginx                    |
| `bun run validate`       | ESLint + Oxfmt + blog build                            |

Cloudflare Pages runs [`scripts/stage-site.sh`](../scripts/stage-site.sh) as the
single source of truth for the file list shipped to production. If you add a new
runtime file, add it there too.

## Conventions

- **Commits:** Conventional Commits. Dependabot uses `chore(deps)` / `chore(ci)`.
- **Branch:** trunk-based on `master`.
- **Don't introduce frameworks/bundlers/transpilers.** The blog renderer in `scripts/blog.js` is the only build step. A post PR adds `blog/posts/*.md` only.
- **Don't modify `web-vitals.js` by hand** — it's vendored.
- **CSP is in `index.html`** via `<meta http-equiv="Content-Security-Policy">`.
  Any new external origin must be added there.
- **GitHub Actions** pinned to major-version tags; Dependabot bumps weekly.

## Quality bars (enforced by CI)

- Lighthouse: perf ≥ 90, a11y ≥ 95, best-practices ≥ 90, SEO ≥ 95
- Lychee: no broken links in `index.html`, `README.md`, `sitemap.xml`
- CodeQL: clean for JavaScript (provided by GitHub's default Code Scanning setup)
- OSSF Scorecard: monitored weekly

## File map (selected)

- `index.html` — entry point (inline `<style>`, ES module imports)
- `bauhaus.js` — daily background image + caching
- `sw.js` — service worker (image cache)
- `telemetry.js`, `web-vitals.js` — self-hosted beacons
- `manifest.json` — PWA
- `.well-known/security.txt` — disclosure contact
- `scripts/stage-site.sh` — staging script
- `Dockerfile`, `docker-compose.yml` — local preview parity
- `.github/workflows/` — CI (ci, quality, favicon, copilot-setup-steps)

## When unsure

- Read [`AGENTS.md`](../AGENTS.md).
- Look at recent merged PRs (`gh pr list --state merged --limit 10`).
- Open a draft PR with a question rather than guessing on architecture.
