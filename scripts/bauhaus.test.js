import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'bun:test';

const BAUHAUS_PATH = resolve(import.meta.dir, '..', 'bauhaus.js');
const BAUHAUS_SOURCE = readFileSync(BAUHAUS_PATH, 'utf8');

function loadBauhaus({ fetch, storage = new Map() } = {}) {
  const listeners = new Map();
  const classes = new Set();
  const attrLink = { href: '', rel: '', textContent: '' };
  const bg = {
    src: '',
    crossOrigin: '',
    style: { transition: '' },
    onload: null,
    onerror: null,
    classList: {
      add(name) {
        classes.add(name);
      },
      remove(name) {
        classes.delete(name);
      },
    },
  };
  const attribution = {
    child: null,
    appendChild(child) {
      this.child = child;
      return child;
    },
  };
  const document = {
    getElementById(id) {
      if (id === 'bg') return bg;
      if (id === 'attribution') return attribution;
      return null;
    },
    createElement(tag) {
      if (tag === 'a') return attrLink;
      return {};
    },
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
  };
  const window = {
    addEventListener() {},
  };
  const localStorage = {
    getItem(key) {
      return storage.has(key) ? storage.get(key) : null;
    },
    setItem(key, value) {
      storage.set(key, String(value));
    },
  };

  runInNewContext(BAUHAUS_SOURCE, {
    document,
    window,
    navigator: {},
    localStorage,
    fetch:
      fetch ||
      (() =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ title: 'Today Painting' }),
        })),
    Date,
    Math,
    encodeURIComponent,
  });

  return {
    bg,
    attrLink,
    dispatch(type, event) {
      const listener = listeners.get(type);
      if (listener) listener(event);
    },
  };
}

describe('bauhaus.js touch swipe handling', () => {
  it('ignores multi-touch gestures such as pinch-to-zoom', () => {
    const app = loadBauhaus();
    const initialSrc = app.bg.src;

    app.dispatch('touchstart', {
      touches: [{ identifier: 0, clientX: 300, clientY: 200 }],
      changedTouches: [{ identifier: 0, clientX: 300, clientY: 200 }],
    });
    app.dispatch('touchstart', {
      touches: [
        { identifier: 0, clientX: 300, clientY: 200 },
        { identifier: 1, clientX: 100, clientY: 200 },
      ],
      changedTouches: [{ identifier: 1, clientX: 100, clientY: 200 }],
    });
    app.dispatch('touchend', {
      touches: [{ identifier: 1, clientX: 100, clientY: 200 }],
      changedTouches: [{ identifier: 0, clientX: 300, clientY: 200 }],
    });
    app.dispatch('touchend', {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 100, clientY: 200 }],
    });

    expect(app.bg.src).toBe(initialSrc);
  });

  it('ignores a touchend after touchcancel', () => {
    const app = loadBauhaus();
    const initialSrc = app.bg.src;

    app.dispatch('touchstart', {
      touches: [{ identifier: 0, clientX: 100, clientY: 200 }],
      changedTouches: [{ identifier: 0, clientX: 100, clientY: 200 }],
    });
    app.dispatch('touchcancel', {
      touches: [],
      changedTouches: [{ identifier: 0, clientX: 100, clientY: 200 }],
    });
    app.dispatch('touchend', {
      touches: [],
      changedTouches: [{ identifier: 0, clientX: 250, clientY: 200 }],
    });

    expect(app.bg.src).toBe(initialSrc);
  });

  it('ignores diagonal swipes with equal horizontal and vertical travel', () => {
    const app = loadBauhaus();
    const initialSrc = app.bg.src;
    const start = { identifier: 0, clientX: 100, clientY: 200 };

    app.dispatch('touchstart', { touches: [start], changedTouches: [start] });
    app.dispatch('touchend', {
      touches: [],
      changedTouches: [{ identifier: 0, clientX: 220, clientY: 80 }],
    });

    expect(app.bg.src).toBe(initialSrc);
  });

  it('still navigates to the previous day and back on single-finger swipes', () => {
    const app = loadBauhaus();
    const initialSrc = app.bg.src;

    app.dispatch('touchstart', {
      touches: [{ identifier: 0, clientX: 100, clientY: 200 }],
      changedTouches: [{ identifier: 0, clientX: 100, clientY: 200 }],
    });
    app.dispatch('touchend', {
      touches: [],
      changedTouches: [{ identifier: 0, clientX: 220, clientY: 205 }],
    });
    expect(app.bg.src).not.toBe(initialSrc);
    expect(app.bg.src).toMatch(/\/api\/\d{4}-\d{2}-\d{2}$/);

    app.dispatch('touchstart', {
      touches: [{ identifier: 1, clientX: 220, clientY: 200 }],
      changedTouches: [{ identifier: 1, clientX: 220, clientY: 200 }],
    });
    app.dispatch('touchend', {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 100, clientY: 205 }],
    });
    expect(app.bg.src).toBe(initialSrc);
  });
});

describe('bauhaus.js offline fallback attribution', () => {
  it('keeps the offline fallback attribution when metadata resolves after an image error', async () => {
    let resolveMeta;
    const metaPromise = new Promise((resolveFn) => {
      resolveMeta = resolveFn;
    });

    const app = loadBauhaus({
      fetch: () => metaPromise,
    });

    app.bg.onerror();
    expect(app.bg.src.startsWith('data:image/svg+xml')).toBe(true);
    expect(app.attrLink.textContent).toBe('🎨 bauhaus (offline fallback)');

    resolveMeta({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ title: 'Stale Artwork Title' }),
    });
    await delay(0);

    expect(app.attrLink.textContent).toBe('🎨 bauhaus (offline fallback)');
  });
});

it('does not reuse an old title when storage fills up during a cache update', async () => {
  const storage = new Map([
    ['bg-date', '2000-01-01'],
    ['bg-title', 'Old'],
  ]);
  storage.set = function (key, value) {
    if (value.length > 10) throw new Error('Quota exceeded');
    return Map.prototype.set.call(this, key, value);
  };

  const first = loadBauhaus({ storage });
  await delay(0);
  expect(first.attrLink.textContent).toBe('🎨 Today Painting');

  const reload = loadBauhaus({ storage });
  await delay(0);
  expect(reload.attrLink.textContent).toBe('🎨 Today Painting');
});
