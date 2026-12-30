import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'bun:test';

const REPO_ROOT = resolve(import.meta.dir, '..');
const STATIC_FILES = [
  '404.html',
  'manifest.json',
  'robots.txt',
  'llms.txt',
  'humans.txt',
  'bauhaus.js',
  'site-config.js',
  'sw.js',
  'telemetry.js',
  'web-vitals.js',
  'favicon.png',
  'icon-192.png',
  'icon-512.png',
  'og-image.png',
  'saltline-scene.png',
  'apple-touch-icon-180.png',
];

function withCdpathFixture(scriptName, run) {
  const root = mkdtempSync(join(tmpdir(), 'scripts-cdpath-'));
  try {
    const repo = join(root, 'repo');
    const trap = join(root, 'trap');
    const bin = join(root, 'bin');
    const log = join(root, 'calls.log');
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    mkdirSync(join(trap, 'scripts'), { recursive: true });
    mkdirSync(bin, { recursive: true });
    cpSync(join(REPO_ROOT, 'scripts', scriptName), join(repo, 'scripts', scriptName));
    run({
      repo: realpathSync(repo),
      trap: realpathSync(trap),
      bin: realpathSync(bin),
      log,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function writeStub(bin, name, body) {
  const path = join(bin, name);
  writeFileSync(path, `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`);
  chmodSync(path, 0o755);
}

describe('shell scripts ignore inherited CDPATH', () => {
  it('stage-site.sh stages inside the checkout when CDPATH matches a decoy scripts/', () => {
    withCdpathFixture('stage-site.sh', ({ repo, trap, bin, log }) => {
      mkdirSync(join(repo, '.well-known'), { recursive: true });
      writeFileSync(join(repo, '.well-known', 'security.txt'), 'contact: test\n');
      for (const file of STATIC_FILES) writeFileSync(join(repo, file), '');

      mkdirSync(join(trap, '_site'), { recursive: true });
      const trapSentinel = join(trap, '_site', 'keep.txt');
      writeFileSync(trapSentinel, 'do-not-delete\n');

      writeStub(
        bin,
        'bun',
        `if [[ "\${1:-}" == "--version" ]]; then echo "1.5.0"; exit 0; fi
printf '%s %s\\n' "$PWD" "$*" >> ${JSON.stringify(log)}`
      );

      const result = spawnSync('bash', ['scripts/stage-site.sh', '_site'], {
        cwd: repo,
        encoding: 'utf8',
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          CDPATH: trap,
        },
      });

      expect(existsSync(trapSentinel)).toBe(true);
      expect(readFileSync(trapSentinel, 'utf8')).toBe('do-not-delete\n');
      expect(result.status).toBe(0);
      expect(existsSync(join(repo, '_site', 'manifest.json'))).toBe(true);
      const calls = readFileSync(log, 'utf8').trim().split('\n');
      expect(calls.every((line) => line.startsWith(`${repo} `))).toBe(true);
    });
  });

  it('og-image.sh renders inside the checkout when CDPATH matches a decoy scripts/', () => {
    withCdpathFixture('og-image.sh', ({ repo, trap, bin, log }) => {
      writeFileSync(join(repo, 'scripts', 'og-image.html'), '<!doctype html>\n');
      writeFileSync(join(repo, 'og-image.png'), 'repo-png\n');
      writeFileSync(join(trap, 'scripts', 'og-image.html'), '<!doctype html>\n');
      writeFileSync(join(trap, 'og-image.png'), 'trap-png\n');

      writeStub(
        bin,
        'chromium',
        `printf 'chromium %s %s\\n' "$PWD" "$*" >> ${JSON.stringify(log)}`
      );
      writeStub(bin, 'oxipng', `printf 'oxipng %s %s\\n' "$PWD" "$*" >> ${JSON.stringify(log)}`);

      const result = spawnSync('bash', ['scripts/og-image.sh'], {
        cwd: repo,
        encoding: 'utf8',
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          CDPATH: trap,
        },
      });

      expect(result.status).toBe(0);
      const calls = readFileSync(log, 'utf8').trim().split('\n');
      expect(calls).toHaveLength(2);
      expect(calls[0]).toContain(`chromium ${repo} `);
      expect(calls[0]).toContain(`--screenshot=${repo}/og-image.png`);
      expect(calls[0]).toContain(`file://${repo}/scripts/og-image.html`);
      expect(calls[1]).toBe(`oxipng ${repo} -o 4 --strip safe --quiet og-image.png`);
      expect(calls.join('\n')).not.toContain(trap);
    });
  });
});
