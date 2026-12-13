# kevintcoughlin.com

[![CI](https://github.com/KevinTCoughlin/kevintcoughlin.github.io/actions/workflows/ci.yml/badge.svg)](https://github.com/KevinTCoughlin/kevintcoughlin.github.io/actions/workflows/ci.yml)
[![Quality](https://github.com/KevinTCoughlin/kevintcoughlin.github.io/actions/workflows/quality.yml/badge.svg)](https://github.com/KevinTCoughlin/kevintcoughlin.github.io/actions/workflows/quality.yml)

My personal website. Static, framework-free, deployed to Cloudflare Pages.

> **For AI coding agents:** start with [`AGENTS.md`](./AGENTS.md).

## Features

- Single-page static site — no framework, no build step
- Daily rotating background from the [Bauhaus](https://github.com/cascadiacollections/bauhaus) Cloudflare Worker, with an inline SVG fallback so the hero never goes blank
- PWA manifest + service-worker image cache (`sw.js`)
- Self-hosted error / Web Vitals beacons (`telemetry.js`)
- Cloudflare Web Analytics (privacy-respecting, no cookies)
- CSP via `<meta>`, `security.txt`, and a Keyoxide identity link

## Development

### Prerequisites

- [Node.js](https://nodejs.org/) 26.x (LTS) — pinned via [`.nvmrc`](.nvmrc)
- [Bun](https://bun.sh/) 1.4.x — installed via Bun setup / local toolchain
- [Docker](https://www.docker.com/) (optional — for production-parity preview)

A [devcontainer](.devcontainer/devcontainer.json) is provided for VS Code and Codespaces.

### Common commands

```bash
bun install             # Install dev deps
bun start               # http-server on :8080 — fastest local loop
bun run stage           # Produce ./_site (exactly what Cloudflare Pages serves)
bun run preview         # stage + http-server ./_site
bun run preview:docker  # stage + nginx via docker compose (prod parity)
bun run preview:container  # same image via Apple `container` on macOS (no compose)

bun run lint            # ESLint (incl. html-eslint)
bun run format          # Prettier check
bun run validate        # lint + format — matches CI
```

### Docker preview

```bash
docker compose up --build       # → http://localhost:8084
# or, on this machine:
podman compose up --build       # → http://localhost:8084
```

Runs nginx as non-root on a read-only rootfs, serving the same staged files
Cloudflare Pages publishes. Use for a final sanity check before opening a PR.
For day-to-day editing, `bun start` is faster (no build step).

## Deployment

Push to `master` and Cloudflare Pages builds the site:

```bash
bash scripts/stage-site.sh _site
```

The project output directory is `_site`. [`scripts/stage-site.sh`](scripts/stage-site.sh)
is the file list that ships — Lighthouse CI and Docker use it too. `404.html`
is a real page in that list. Unknown paths are served from it with HTTP 404.

[`ci.yml`](.github/workflows/ci.yml) lints, checks formatting, and checks that
the blog output is fresh. It does not deploy.

Icons are separate. [`favicon.yml`](.github/workflows/favicon.yml) runs
[`scripts/sync-favicon.sh`](scripts/sync-favicon.sh) on demand and every Monday.
It needs the `GRAVATAR_EMAIL` secret and ImageMagick, and it opens a pull
request when the PNGs change. To refresh them by hand:

```bash
GRAVATAR_EMAIL=you@example.com bash scripts/sync-favicon.sh
```

## CI workflows

| Workflow                  | Purpose                                                                 | Trigger                           |
| ------------------------- | ----------------------------------------------------------------------- | --------------------------------- |
| `ci.yml`                  | Lint, format check, blog freshness                                      | pull request and push to `master` |
| `favicon.yml`             | Sync Gravatar icons and open a PR when they change                      | manual, weekly                    |
| `quality.yml`             | Lighthouse CI + lychee link check (PRs); devcontainer smoke test (cron) | PRs / push / weekly cron          |
| `copilot-setup-steps.yml` | Preinstall env for Copilot Coding Agent                                 | manual                            |

CodeQL is provided by GitHub's **default Code Scanning setup** (configured in
repository Settings → Code security), so no workflow file is needed.

## External integrations

- **Bauhaus API** — daily backgrounds from `bauhaus.cascadiacollections.workers.dev`
- **Cloudflare Web Analytics** — cookieless page-load and Web Vitals
- **Bauhaus Worker** — error and Web Vitals telemetry endpoints

## Security

See [`.github/SECURITY.md`](./.github/SECURITY.md) and
[`.well-known/security.txt`](./.well-known/security.txt).

## License

[MIT](./LICENSE).
