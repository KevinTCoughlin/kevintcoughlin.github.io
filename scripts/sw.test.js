import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { URL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'bun:test';

const SW_PATH = resolve(import.meta.dir, '..', 'sw.js');
const SW_SOURCE = readFileSync(SW_PATH, 'utf8');
const TODAY_URL = 'https://bauhaus.cascadiacollections.workers.dev/api/today?d=2026-12-23';

function loadServiceWorker({ caches, fetch }) {
  const listeners = new Map();
  const self = {
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    skipWaiting: () => Promise.resolve(),
    clients: { claim: () => Promise.resolve() },
  };
  runInNewContext(SW_SOURCE, {
    self,
    caches,
    fetch,
    URL,
    Response: globalThis.Response,
  });
  return {
    dispatchFetch(request) {
      let responsePromise = null;
      const waitUntilPromises = [];
      const event = {
        request,
        respondWith(promise) {
          responsePromise = promise;
        },
        waitUntil(promise) {
          waitUntilPromises.push(promise);
        },
      };
      listeners.get('fetch')(event);
      return { responsePromise, waitUntilPromises };
    },
  };
}

describe('sw.js CacheStorage failure fallback', () => {
  it('falls back to network when caches.open rejects', async () => {
    const networkResponse = new globalThis.Response('image-bytes', { status: 200 });
    const sw = loadServiceWorker({
      caches: {
        open: () => Promise.reject(new Error('SecurityError: CacheStorage unavailable')),
      },
      fetch: () => Promise.resolve(networkResponse),
    });

    const { responsePromise } = sw.dispatchFetch({ method: 'GET', url: TODAY_URL });
    const response = await responsePromise;
    expect(response).toBe(networkResponse);
  });

  it('falls back to network when cache.match rejects', async () => {
    const networkResponse = new globalThis.Response('image-bytes', { status: 200 });
    const sw = loadServiceWorker({
      caches: {
        open: () =>
          Promise.resolve({
            match: () => Promise.reject(new Error('IOError: cache read failed')),
            put: () => Promise.resolve(),
            keys: () => Promise.resolve([]),
            delete: () => Promise.resolve(true),
          }),
      },
      fetch: () => Promise.resolve(networkResponse),
    });

    const { responsePromise } = sw.dispatchFetch({ method: 'GET', url: TODAY_URL });
    const response = await responsePromise;
    expect(response).toBe(networkResponse);
  });

  it('returns Response.error() when both CacheStorage and network fail', async () => {
    const sw = loadServiceWorker({
      caches: {
        open: () => Promise.reject(new Error('SecurityError: CacheStorage unavailable')),
      },
      fetch: () => Promise.reject(new Error('offline')),
    });

    const { responsePromise } = sw.dispatchFetch({ method: 'GET', url: TODAY_URL });
    const response = await responsePromise;
    expect(response.type).toBe('error');
  });
});
