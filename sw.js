const CACHE_PREFIX = 'kevintcoughlin-site-';
const IMAGE_CACHE = CACHE_PREFIX + 'image-v1';
const IMAGE_HOST = 'bauhaus.cascadiacollections.workers.dev';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

async function activate() {
  try {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith(CACHE_PREFIX) && key !== IMAGE_CACHE)
        .map((key) => caches.delete(key))
    );
  } catch (_e) {
    /* Cache cleanup failures should not prevent claiming clients. */
  }
  await self.clients.claim();
}

self.addEventListener('activate', (event) => {
  event.waitUntil(activate());
});

function isBauhausImageRequest(request) {
  const url = new URL(request.url);
  if (url.hostname === IMAGE_HOST && url.pathname === '/api/today') {
    return true;
  }

  return false;
}

// Keep each write and its cleanup together so concurrent updates cannot evict each other.
let pendingUpdate = Promise.resolve();

async function updateImageCache(cache, request, response) {
  await cache.put(request, response);
  const entries = await cache.keys();
  await Promise.all(
    entries.filter((entry) => entry.url !== request.url).map((entry) => cache.delete(entry))
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !isBauhausImageRequest(request)) {
    return;
  }

  event.respondWith(
    (async () => {
      let cache = null;
      let cached;
      try {
        cache = await caches.open(IMAGE_CACHE);
        cached = await cache.match(request);
      } catch (_e) {
        /* cache open/read failures are non-fatal; fall back to network */
      }
      const networkPromise = fetch(request)
        .then((response) => {
          if (cache && (response.ok || response.type === 'opaque')) {
            const copy = response.clone();
            pendingUpdate = pendingUpdate
              .then(() => updateImageCache(cache, request, copy))
              .catch(() => {
                /* cache write failures are non-fatal */
              });
            return pendingUpdate.then(() => response);
          }
          return response;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkPromise);
        return cached;
      }

      const network = await networkPromise;
      if (network) {
        return network;
      }

      return Response.error();
    })()
  );
});
