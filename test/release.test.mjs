// scripts/check-version.mjs against this tree and against hand-made bundles.
// No dependencies: `node --test test/` (the bundle cases use the system zip and unzip).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkBundle, checkSource } from '../scripts/check-version.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLATFORMS = ['aplite', 'basalt'];

function tree(t, { version = '1.2.0', label = '1.2', reported = label } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pebble-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }));
  writeFileSync(join(dir, 'appinfo.json'), JSON.stringify({ versionLabel: label, uuid: 'u-1', targetPlatforms: PLATFORMS }));
  mkdirSync(join(dir, 'src/js'), { recursive: true });
  writeFileSync(join(dir, 'src/js/pebble-js-app.js'), `var DEVICE_TYPE = 'smartwatch';\nvar APP_VERSION = '${reported}';\n`);
  return dir;
}

function bundle(t, { info = {}, bytes = [1, 2], platforms = PLATFORMS } = {}) {
  const dir = tree(t);
  const src = join(dir, 'pbw');
  mkdirSync(src);
  writeFileSync(join(src, 'appinfo.json'), JSON.stringify({ versionLabel: '1.2.0', uuid: 'u-1', ...info }));
  writeFileSync(join(src, 'pebble-js-app.js'), '// companion\n');
  for (const platform of platforms) {
    mkdirSync(join(src, platform));
    const bin = Buffer.alloc(16);
    bin.write('PBLAPP', 'latin1');
    bin.set(bytes, 12);
    writeFileSync(join(src, platform, 'pebble-app.bin'), bin);
  }
  execFileSync('zip', ['-qr', '../app.pbw', '.'], { cwd: src });
  return () => checkBundle(join(dir, 'app.pbw'), checkSource(dir));
}

test('this tree states one version', () => {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(checkSource(ROOT).version, version);
});

test('the requested version must be the one in package.json', (t) => {
  const dir = tree(t);
  assert.equal(checkSource(dir, '1.2.0').version, '1.2.0');
  for (const wanted of ['1.2.1', '1.2', 'v1.2.0', '']) {
    assert.throws(() => checkSource(dir, wanted), /package\.json says 1\.2\.0/);
  }
});

test('appinfo.json agrees in full or as X.Y', (t) => {
  checkSource(tree(t, { version: '1.2.3', label: '1.2' }));
  checkSource(tree(t, { version: '1.2.3', label: '1.2.3' }));
  for (const label of ['1.3', '1.2.0', '1']) {
    assert.throws(() => checkSource(tree(t, { version: '1.2.3', label })), /versionLabel/);
  }
});

test('run through a symlinked path, a wrong version still fails', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pebble-link-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const link = join(dir, 'check-version.mjs');
  symlinkSync(join(ROOT, 'scripts/check-version.mjs'), link);
  const run = spawnSync(process.execPath, [link, '9.9.9'], { encoding: 'utf8' });
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /asked for "9\.9\.9"/);
});

test('the version the companion reports to Memory agrees too', (t) => {
  checkSource(tree(t, { version: '1.2.3', label: '1.2', reported: '1.2.3' }));
  for (const reported of ['1.0', '1.2.0']) {
    assert.throws(() => checkSource(tree(t, { version: '1.2.3', label: '1.2', reported })), /APP_VERSION/);
  }
  const dir = tree(t);
  writeFileSync(join(dir, 'src/js/pebble-js-app.js'), '// no constant\n');
  assert.throws(() => checkSource(dir), /has no line var APP_VERSION/);
});

test('versions the watch cannot hold are refused', (t) => {
  for (const version of ['1.0', '01.0.0', '1.0.0-beta']) {
    assert.throws(() => checkSource(tree(t, { version })), /is not X\.Y\.Z/);
  }
  assert.throws(() => checkSource(tree(t, { version: '256.0.0', label: '256.0' })), /255 or less/);
});

test('a bundle that matches the tree passes', (t) => {
  bundle(t)();
});

test('a bundle carrying another version, app or platform set is refused', (t) => {
  assert.throws(bundle(t, { info: { versionLabel: '1.0.0' } }), /bundle says version 1\.0\.0/);
  assert.throws(bundle(t, { bytes: [1, 0] }), /carries version 1\.0, expected 1\.2/);
  assert.throws(bundle(t, { info: { uuid: 'u-2' } }), /uuid u-2/);
  assert.throws(bundle(t, { platforms: ['aplite'] }), /no basalt\/pebble-app\.bin/);
});

test('a manifestVersion 2 bundle needs usesPermissions, or the companion is offline', (t) => {
  assert.throws(bundle(t, { info: { manifestVersion: 2 } }), /usesPermissions/);
  assert.throws(bundle(t, { info: { manifestVersion: 2, usesPermissions: [] } }), /usesPermissions/);
  bundle(t, { info: { manifestVersion: 2, usesPermissions: ['declared'] } })();
  bundle(t, { info: { manifestVersion: 1 } })();
});
