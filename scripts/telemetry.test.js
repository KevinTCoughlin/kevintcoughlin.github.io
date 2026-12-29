import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execPath } from 'node:process';
import { describe, expect, it } from 'bun:test';

const TELEMETRY_PATH = resolve(import.meta.dir, '..', 'telemetry.js');
const TELEMETRY_SOURCE = readFileSync(TELEMETRY_PATH, 'utf8');

function runTelemetryScenario(scenarioCode) {
  const dir = mkdtempSync(join(tmpdir(), 'telemetry-test-'));
  try {
    writeFileSync(
      join(dir, 'web-vitals.js'),
      'export const onCLS = () => {}; export const onFCP = () => {}; export const onINP = () => {}; export const onLCP = () => {}; export const onTTFB = () => {};\n'
    );
    writeFileSync(
      join(dir, 'telemetry.js'),
      TELEMETRY_SOURCE.replace("'/web-vitals.js'", "'./web-vitals.js'")
    );
    writeFileSync(
      join(dir, 'run.mjs'),
      `
const listeners = new Map();
const beacons = [];
class MockErrorEvent {
  constructor(init) {
    Object.assign(this, init);
  }
}
globalThis.ErrorEvent = MockErrorEvent;
globalThis.addEventListener = (type, fn) => listeners.set(type, fn);
globalThis.navigator = {
  sendBeacon: (url, body) => {
    beacons.push({ url, payload: JSON.parse(body) });
    return true;
  },
};
globalThis.fetch = () => Promise.resolve();
await import('./telemetry.js');
${scenarioCode}
console.log(JSON.stringify(beacons));
`
    );
    return spawnSync(execPath, [join(dir, 'run.mjs')], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('telemetry.js error listeners', () => {
  it('reports unhandled rejections whose reason cannot be stringified or has a non-string stack', () => {
    const result = runTelemetryScenario(`
const noProto = Object.create(null);
listeners.get('unhandledrejection')({ reason: noProto });
listeners.get('unhandledrejection')({
  reason: {
    toString() {
      throw new Error('boom');
    },
    stack: 123,
  },
});
listeners.get('unhandledrejection')({
  reason: {
    toString() {
      return 'throwing-stack';
    },
    get stack() {
      throw new Error('stack getter boom');
    },
  },
});
`);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const beacons = JSON.parse(result.stdout);
    expect(beacons).toHaveLength(3);
    expect(beacons[0].payload).toEqual({ message: '[unprintable]' });
    expect(beacons[1].payload).toEqual({ message: '[unprintable]' });
    expect(beacons[2].payload).toEqual({ message: 'throwing-stack' });
  });

  it('reports ErrorEvent instances when error.stack is non-string or throws', () => {
    const result = runTelemetryScenario(`
listeners.get('error')(new ErrorEvent({
  message: 'non-string stack',
  filename: 'app.js',
  lineno: 10,
  colno: 2,
  error: { stack: 42 },
}));
listeners.get('error')(new ErrorEvent({
  message: 'throwing stack',
  filename: 'app.js',
  lineno: 20,
  colno: 4,
  error: {
    get stack() {
      throw new Error('cannot read stack');
    },
  },
}));
`);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const beacons = JSON.parse(result.stdout);
    expect(beacons).toHaveLength(2);
    expect(beacons[0].payload).toEqual({
      message: 'non-string stack',
      source: 'app.js',
      lineno: 10,
      colno: 2,
    });
    expect(beacons[1].payload).toEqual({
      message: 'throwing stack',
      source: 'app.js',
      lineno: 20,
      colno: 4,
    });
  });

  it('calls fetch fallback once and swallows synchronous fetch errors', () => {
    const result = runTelemetryScenario(`
let fetchCalls = 0;
globalThis.navigator = { sendBeacon: () => false };
globalThis.fetch = () => {
  fetchCalls += 1;
  throw new TypeError('blocked synchronously');
};
listeners.get('unhandledrejection')({ reason: new Error('first failure') });
const callsAfterFalse = fetchCalls;

fetchCalls = 0;
globalThis.navigator = {
  sendBeacon: () => {
    throw new TypeError('sendBeacon unavailable');
  },
};
listeners.get('error')(new ErrorEvent({
  message: 'second failure',
  filename: 'app.js',
  lineno: 1,
  colno: 1,
  error: null,
}));
const callsAfterThrow = fetchCalls;

beacons.push({ callsAfterFalse, callsAfterThrow });
`);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([{ callsAfterFalse: 1, callsAfterThrow: 1 }]);
  });
});
