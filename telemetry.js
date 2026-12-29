import { onCLS, onFCP, onINP, onLCP, onTTFB } from '/web-vitals.js';

const API = 'https://bauhaus.cascadiacollections.workers.dev/api';

function beacon(url, body) {
  try {
    if (navigator.sendBeacon && navigator.sendBeacon(url, body)) {
      return;
    }
  } catch (_e) {
    /* fall through to fetch */
  }

  try {
    void fetch(url, {
      method: 'POST',
      body,
      keepalive: true,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    }).catch(() => {
      /* telemetry is non-critical */
    });
  } catch (_e) {
    /* telemetry is non-critical */
  }
}

function sendVital(metric) {
  beacon(
    API + '/web_vitals',
    JSON.stringify({ name: metric.name, value: metric.value, rating: metric.rating, id: metric.id })
  );
}

onCLS(sendVital);
onFCP(sendVital);
onINP(sendVital);
onLCP(sendVital);
onTTFB(sendVital);

function safeMessage(value) {
  try {
    return String(value);
  } catch (_e) {
    return '[unprintable]';
  }
}

function safeStack(value) {
  try {
    const stack = value?.stack;
    return typeof stack === 'string' ? stack.slice(0, 1024) : undefined;
  } catch (_e) {
    return undefined;
  }
}

addEventListener('error', function (e) {
  if (!(e instanceof ErrorEvent)) return;
  beacon(
    API + '/err',
    JSON.stringify({
      message: e.message,
      source: e.filename,
      lineno: e.lineno,
      colno: e.colno,
      stack: safeStack(e.error),
    })
  );
});

addEventListener('unhandledrejection', function (e) {
  beacon(
    API + '/err',
    JSON.stringify({ message: safeMessage(e.reason), stack: safeStack(e.reason) })
  );
});
