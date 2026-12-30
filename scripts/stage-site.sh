#!/usr/bin/env bash
# Stage runtime assets into ./_site for Cloudflare Pages, Lighthouse, and local preview.
# Mirrors what Cloudflare Pages serves in production. The build command is
# `bash scripts/stage-site.sh _site` and the output directory is `_site`.
#
# Blog pages, tag pages, blog/feed.atom, and the generated regions of index.html
# and sitemap.xml are rendered from blog/posts/*.md. Those outputs are not in git.
set -euo pipefail
# Ignore an inherited CDPATH when resolving the repository root.
unset CDPATH

cd -- "$(dirname "$0")/.."

OUT="${1:-_site}"
# Recreate the output dir so removed files don't linger from a previous run.
rm -rf "$OUT"
mkdir -p "$OUT/.well-known"

# CI and this repo pin Bun 1.5.0 (package.json "packageManager"). Cloudflare
# Pages preinstalls Bun and will use BUN_VERSION when that variable is set.
# Install the pin when the bun on PATH is missing or different, so Markdown
# rendering matches CI even if the Pages image default moves.
BUN_PIN="1.5.0"
if ! command -v bun >/dev/null 2>&1 || [[ "$(bun --version)" != "$BUN_PIN" ]]; then
  echo "Installing Bun ${BUN_PIN}"
  curl --proto '=https' --tlsv1.2 -fsSL https://bun.sh/install | bash -s "bun-v${BUN_PIN}"
  export PATH="${HOME}/.bun/bin:${PATH}"
  hash -r
fi
if [[ "$(bun --version)" != "$BUN_PIN" ]]; then
  echo "Bun ${BUN_PIN} is required to build the blog (got $(bun --version))" >&2
  exit 1
fi

bun install --frozen-lockfile
bun scripts/blog.js --out "$OUT"

# Runtime files only — exclude lockfiles, configs, tooling, docs.
# index.html and sitemap.xml were written by scripts/blog.js.
cp \
  404.html \
  manifest.json \
  robots.txt \
  llms.txt \
  humans.txt \
  bauhaus.js \
  site-config.js \
  sw.js \
  telemetry.js \
  web-vitals.js \
  "$OUT/"

cp \
  favicon.png \
  icon-192.png \
  icon-512.png \
  og-image.png \
  saltline-scene.png \
  apple-touch-icon-180.png \
  "$OUT/"

cp .well-known/security.txt "$OUT/.well-known/"

echo "Staged $(find "$OUT" -type f | wc -l | tr -d ' ') files into $OUT"
