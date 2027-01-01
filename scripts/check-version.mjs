#!/usr/bin/env node
/**
 * check-version.mjs: the version the app ships must be stated the same way everywhere it ships from.
 *
 *   node scripts/check-version.mjs [X.Y.Z] [--pbw build/companion-memory.pbw]
 *
 * package.json holds the release version. appinfo.json (the manifest CloudPebble reads) and
 * APP_VERSION on the phone must match. Only the watch manifest can shorten it to X.Y.
 * Check the display names too. Given X.Y.Z, that must be the release. With --pbw the built bundle is checked too:
 * its appinfo.json, the version bytes in each platform binary, and that the phone companion is
 * not cut off from the network (newer SDKs build manifestVersion 2 bundles, whose JavaScript
 * only reaches it with usesPermissions).
 * Node built-ins only; --pbw also needs `unzip`.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const COMPANION = 'src/js/pebble-js-app.js';
const SHORT_NAME = 'Companion Memory';
const LONG_NAME = 'Companion Memory for Pebble';

function checkNames(info, bundled = false) {
  if (info.shortName !== SHORT_NAME) fail(`shortName must be "${SHORT_NAME}"`);
  // SDK 4.33.1 uses its one displayName for both names in the built manifest.
  if (info.longName !== LONG_NAME && !(bundled && info.longName === SHORT_NAME)) {
    fail(`longName must be "${LONG_NAME}"`);
  }
  if (bundled && info.displayName !== SHORT_NAME) fail(`displayName must be "${SHORT_NAME}"`);
}

function checkPhoneVersion(js, version, where) {
  const reported = /^[ \t]*var APP_VERSION = '([^']*)';/m.exec(js)?.[1]
    ?? fail(`${where} has no line var APP_VERSION = '...';`);
  if (reported !== version) fail(`${where} APP_VERSION "${reported}" does not match ${version}`);
}

function fail(message) {
  throw new Error(message);
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** The release version the source tree declares, once its two manifests agree. */
export function checkSource(root = ROOT, wanted) {
  const { version } = readJson(join(root, 'package.json'));
  const [, major, minor] = (RELEASE.exec(version) || fail(`package.json version "${version}" is not X.Y.Z`)).map(Number);
  // The firmware keeps major and minor in one byte each; the patch never reaches it.
  if (major > 255 || minor > 255) fail(`package.json version "${version}": X and Y must be 255 or less`);
  if (wanted !== undefined && wanted !== version) fail(`asked for "${wanted}", but package.json says ${version}`);
  const appinfo = readJson(join(root, 'appinfo.json'));
  checkNames(appinfo);
  checkPhoneVersion(readFileSync(join(root, COMPANION), 'utf8'), version, COMPANION);
  const short = `${major}.${minor}`;
  if (appinfo.versionLabel !== version && appinfo.versionLabel !== short) {
    fail(`appinfo.json versionLabel "${appinfo.versionLabel}" does not match ${version} (use "${short}" or "${version}")`);
  }
  return { version, major, minor, appinfo };
}

/** Checks a built .pbw against what checkSource() returned. */
export function checkBundle(pbw, source) {
  const unzip = (...args) => execFileSync('unzip', args, { maxBuffer: 32 * 1024 * 1024 });
  const names = unzip('-Z1', pbw).toString().split('\n');
  const member = (name) => (names.includes(name) ? unzip('-p', pbw, name) : fail(`the bundle has no ${name}`));
  const info = JSON.parse(member('appinfo.json').toString('utf8'));
  checkNames(info, true);
  checkPhoneVersion(member('pebble-js-app.js').toString('utf8'), source.version, 'bundle');
  if (info.versionLabel !== source.version) {
    fail(`the bundle says version ${info.versionLabel}, package.json says ${source.version}`);
  }
  if (info.uuid !== source.appinfo.uuid) fail(`the bundle's uuid ${info.uuid} is not the one in appinfo.json`);
  for (const platform of source.appinfo.targetPlatforms) {
    const bin = member(`${platform}/pebble-app.bin`);
    // Header: "PBLAPP\0\0", struct version (2 bytes), SDK version (2), then app major and minor.
    if (bin.toString('latin1', 0, 6) !== 'PBLAPP') fail(`${platform}/pebble-app.bin is not a Pebble app binary`);
    if (bin[12] !== source.major || bin[13] !== source.minor) {
      fail(`${platform}/pebble-app.bin carries version ${bin[12]}.${bin[13]}, expected ${source.major}.${source.minor}`);
    }
  }
  if (names.includes('pebble-js-app.js') && info.manifestVersion >= 2 && !info.usesPermissions?.length) {
    fail('manifestVersion 2 bundle with no usesPermissions: on the phone the companion could not reach ' +
      'the network. Build with the SDK release.yml pins, or declare usesPermissions in appinfo.json');
  }
}

// Compare real paths. Node resolves symlinks in import.meta.url but not in argv, and a run that
// matched nothing would exit 0 without having checked anything.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const args = process.argv.slice(2);
    const flag = args.indexOf('--pbw');
    const pbw = flag === -1 ? undefined : (args.splice(flag, 2)[1] ?? fail('--pbw needs a file'));
    if (args.length > 1 || args[0]?.startsWith('-')) fail('usage: check-version.mjs [X.Y.Z] [--pbw FILE]');
    const source = checkSource(ROOT, args[0]);
    if (pbw) checkBundle(pbw, source);
    console.log(`check-version: ${source.version}, ${pbw ? 'sources and bundle agree' : 'sources agree'}`);
  } catch (error) {
    console.error(`check-version: ${error.message}`);
    process.exit(1);
  }
}
