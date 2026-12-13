#!/usr/bin/env bash
# Stage runtime assets into ./_site for Cloudflare Pages, Lighthouse, and local preview.
# Mirrors what Cloudflare Pages serves in production. The build command is
# `bash scripts/stage-site.sh _site` and the output directory is `_site`.
set -euo pipefail

OUT="${1:-_site}"
# Recreate the output dir so removed files don't linger from a previous run.
rm -rf "$OUT"
mkdir -p "$OUT/.well-known"

# Runtime files only — exclude lockfiles, configs, tooling, docs.
cp \
  index.html \
  404.html \
  manifest.json \
  sitemap.xml \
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

# Blog pages and feed are pre-rendered by scripts/blog.js; ship them, not the Markdown.
cp -R blog "$OUT/"
rm -rf "$OUT/blog/posts"

echo "Staged $(find "$OUT" -type f | wc -l | tr -d ' ') files into $OUT"
