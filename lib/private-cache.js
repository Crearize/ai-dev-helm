'use strict';

// 3.11.0 (#270): what the user's own caches share - the render cache (render.js) and the Z3 one (verify/z3-cache.js):
// where they are, the check that nobody else can write into them, placing a finished entry whole, and running npm.
// Moved here from render.js unchanged except for the wording of the messages.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// The user's cache directory of this harness. AI_DEV_HELM_CACHE_DIR replaces the whole path (tests, a moved cache).
function userCacheDir(name) {
  if (process.env.AI_DEV_HELM_CACHE_DIR) return path.resolve(process.env.AI_DEV_HELM_CACHE_DIR);
  const base = process.platform === 'win32'
    ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    : process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.resolve(base, 'ai-dev-helm', name);
}

function privateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertPrivate(dir);
  return dir;
}

function assertPrivate(dir) {
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`the cache ${dir} is not a plain directory; remove it or set AI_DEV_HELM_CACHE_DIR`);
  if (process.platform !== 'win32' && typeof process.getuid === 'function') {
    if (stat.uid !== process.getuid()) throw new Error(`the cache ${dir} belongs to another user; remove it or set AI_DEV_HELM_CACHE_DIR`);
    if (stat.mode & 0o022) throw new Error(`the cache ${dir} is writable by other users (mode ${(stat.mode & 0o777).toString(8)}); chmod 700 it or set AI_DEV_HELM_CACHE_DIR`);
  }
}

// A cache entry is used only when it is a plain directory this user owns (checked like the root).
function privateEntry(dir) {
  try { assertPrivate(dir); return true; } catch { return false; }
}
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// 3.7.1 (D6): two runs filling the same cache entry at once (two products upgraded in parallel) must not remove or
// overwrite each other's work. Each run builds in its own temporary directory beside the entry, finishes it (its
// .complete mark included) and then renames it into place. A run never moves or removes an entry it did not place
// (cycle 3: judging an entry abandoned by its time misjudged one still being filled, and moving one aside hid it from
// the run that placed it). When the rename fails because the entry is there, a complete entry is used and the
// temporary one dropped. An entry there that is not complete (3.7.2: in PLACED none is but by a hand or a fault - an
// older release filled its entries in place) is waited for up to WAIT_MS; still unfinished, this run uses its own temporary directory without caching it
// ('uncached': the caller removes it after use) and says once which entry to remove by hand. A rename that keeps
// failing with no entry there (Windows: a scanner holding the new directory) ends the same way.
const RENAME_BUSY = new Set(['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES', 'EBUSY']);
const WAIT_MS = 30 * 1000;
// Removal that a held file (Windows) does not turn into a failed run: a leftover is unused and can be removed by hand.
function drop(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* left over */ }
}

// A temporary directory left by a stopped run is swept once it is this old - no run builds or uses one that long.
const STALE_MS = 24 * 60 * 60 * 1000;
function sweepTemporaries(parent, { now = Date.now(), staleMs = STALE_MS, inUse = [] } = {}) {
  let names = [];
  try { names = fs.readdirSync(parent); } catch { return; }
  for (const name of names) {
    if (!name.startsWith('.tmp-')) continue;
    const dir = path.join(parent, name);
    try {
      const stat = fs.lstatSync(dir);
      if (!stat.isDirectory() || now - stat.mtimeMs < staleMs || inUse.includes(dir) || !privateEntry(dir)) continue;
    } catch { continue; }
    drop(dir);
  }
}
// 3.7.2 (U5, 3.7.1 C3-M2): nothing is renamed onto an entry that is there at all (POSIX rename replaces an empty
// directory). Entries are kept apart from the older releases' (PLACED), so the entry there is one another run of this
// release or a later one placed whole: complete, or being checked by that run. It is waited for as any unfinished one.
function placeEntry(tmp, dir, isComplete, { waitMs = WAIT_MS, delayMs = 250 } = {}) {
  const started = Date.now();
  let lastError = null;
  for (;;) {
    if (fs.existsSync(dir)) lastError = Object.assign(new Error(`${dir} exists`), { code: 'EEXIST' });
    else {
      try {
        fs.renameSync(tmp, dir);
        return 'placed';
      } catch (error) {
        if (!RENAME_BUSY.has(error.code)) { drop(tmp); throw error; }
        lastError = error;
      }
    }
    if (isComplete(dir)) {
      drop(tmp);
      return 'reused';
    }
    if (Date.now() - started >= waitMs) break;
    sleep(delayMs);
  }
  console.error(fs.existsSync(dir)
    ? `Warning: the cache entry ${dir} is unfinished (not complete, or not a plain directory of this user's); this run did not cache. Remove it by hand when no upgrade is running.`
    : `Warning: could not place the cache entry ${dir} (${lastError && lastError.code}); this run did not cache.`);
  return 'uncached';
}

// npm run without a shell: its JavaScript entry through this node (a .cmd shim needs a shell, which concatenates
// arguments unescaped). The plain command remains the fallback where the entry is not found (the version is
// checked against VERSION_RE first, so nothing but a version reaches it).
function npmCommand() {
  const exec = process.env.npm_execpath || '';
  const candidates = [exec, exec.replace(/npx-cli\.js$/, 'npm-cli.js'), path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  const cli = candidates.find((c) => c && /npm-cli\.js$/.test(c) && fs.existsSync(c));
  return cli ? { file: process.execPath, pre: [cli], shell: false } : { file: 'npm', pre: [], shell: process.platform === 'win32' };
}

// Run npm. Through a shell (Windows without a resolvable npm-cli.js) every argument is quoted, so a path with spaces
// stays one argument (the command line is built here, not concatenated by Node).
function runNpm(npm, args, options) {
  if (!npm.shell) return spawnSync(npm.file, [...npm.pre, ...args], options);
  const quote = (a) => (/^[A-Za-z0-9_@./:=+-]+$/.test(a) ? a : `"${String(a).replace(/"/g, '\\"')}"`);
  return spawnSync([npm.file, ...npm.pre, ...args].map(quote).join(' '), { ...options, shell: true });
}

module.exports = { userCacheDir, privateDir, assertPrivate, privateEntry, sleep, drop, sweepTemporaries, placeEntry, npmCommand, runNpm, STALE_MS };
