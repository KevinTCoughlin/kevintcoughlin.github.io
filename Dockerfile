# Build a production-parity preview of the static site using nginx.
# Usage:
#   docker build -t kevintcoughlin-site .
#   docker run --rm -p 8080:8080 kevintcoughlin-site
# Or via compose:
#   docker compose up
# Or with Apple's `container` CLI on macOS (no compose; see `bun run preview:container`):
#   container build -t kevintcoughlin-site:local .
#   container run --rm -p 8080:8080 kevintcoughlin-site:local

# ---------- Stage 1: install Bun, render the blog, stage runtime assets ----------
FROM alpine:3.25 AS stage
WORKDIR /src
# stage-site.sh installs Bun 1.5.0 when it is not already on PATH.
RUN apk add --no-cache bash curl unzip ca-certificates
COPY . .
RUN bash scripts/stage-site.sh /out

# ---------- Stage 2: nginx serving the staged site ----------
FROM nginx:1.31-alpine AS runtime

# Run as non-root for parity with restricted environments.
# nginx:alpine ships a 'nginx' user (uid 101). We:
#   - flip listen port from 80 → 8080 (non-root can't bind <1024)
#   - point document root at /srv
#   - relocate the pid file to /tmp (mounted as tmpfs in compose) so the
#     container can run with a read-only root filesystem
RUN sed -i 's/listen\s*80;/listen 8080;/' /etc/nginx/conf.d/default.conf \
 && sed -i 's|/usr/share/nginx/html|/srv|g' /etc/nginx/conf.d/default.conf \
 && sed -i -E 's|^pid\s+.*;|pid /tmp/nginx.pid;|' /etc/nginx/nginx.conf \
 && printf '%s\n' \
    'server_tokens off;' \
    'add_header X-Content-Type-Options "nosniff" always;' \
    'add_header Referrer-Policy "strict-origin-when-cross-origin" always;' \
    'add_header X-Frame-Options "SAMEORIGIN" always;' \
    > /etc/nginx/conf.d/security.conf \
 && mkdir -p /srv /var/cache/nginx \
 && chown -R nginx:nginx /srv /var/cache/nginx /var/log/nginx /etc/nginx/conf.d \
 && find / -xdev -perm /6000 -type f -exec chmod a-s {} +

COPY --from=stage --chown=nginx:nginx /out /srv

USER nginx
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1

CMD ["nginx", "-g", "daemon off;"]
