'use strict';

// 3.11.0 (#270): Z3 (z3-solver, 41 MB unpacked) is not a dependency of this package - every run through npx
// would fetch it. It is installed into the user's own cache the first time a model asks for it, exactly as the lock file in
// shared/verify/z3 records it (`npm ci`, integrity checked, no install scripts), and never into a product.
// Run as a program (index.js does, so that the install does not block the other models): prints one line of JSON,
// { dir, temporary } or { error }.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { userCacheDir, privateDir, privateEntry, drop, sweepTemporaries, placeEntry, npmCommand, runNpm } = require('../private-cache');

const LOCKED = path.join(__dirname, '..', '..', 'shared', 'verify', 'z3');
const FILES = ['package.json', 'package-lock.json'];

function lockedVersion() {
  return JSON.parse(fs.readFileSync(path.join(LOCKED, 'package.json'), 'utf8')).dependencies['z3-solver'];
}

function entryName() {
  const lock = fs.readFileSync(path.join(LOCKED, 'package-lock.json'), 'utf8').replace(/\r\n/g, '\n');
  return `${lockedVersion()}-${crypto.createHash('sha256').update(lock).digest('hex').slice(0, 12)}`;
}

function complete(dir) {
  try {
    return privateEntry(dir) && fs.existsSync(path.join(dir, '.complete'))
      && JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', 'z3-solver', 'package.json'), 'utf8')).version === lockedVersion();
  } catch {
    return false;
  }
}

// Set by an npm or npx that started this process; they would point `npm ci` at another directory or command.
const NPM_CONTEXT = /^npm_config_(?:local_prefix|prefix|global|location|package|call|workspace|workspaces|include_workspace_root|dry_run|omit|include|package_lock|package_lock_only)$/i;
const npmEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !NPM_CONTEXT.test(key)));

/** { dir, temporary }: the directory whose node_modules holds z3-solver. `temporary`: not cached, the caller removes it. */
function ensureZ3({ npm = npmCommand(), waitMs, timeoutMs = 5 * 60 * 1000 } = {}) {
  const root = privateDir(path.join(privateDir(userCacheDir('design-check')), 'z3'));
  const dir = path.join(root, entryName());
  if (complete(dir)) return { dir, temporary: false };
  sweepTemporaries(root);
  const tmp = fs.mkdtempSync(path.join(root, '.tmp-'));
  try {
    for (const name of FILES) fs.copyFileSync(path.join(LOCKED, name), path.join(tmp, name));
    const run = runNpm(npm, ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: tmp, env: npmEnv(), encoding: 'utf8', timeout: timeoutMs });
    if (run.status !== 0) {
      // npm says why first; what follows is about its log file.
      const said = `${run.stderr || ''}`.split(/\r?\n/).map((line) => line.replace(/^npm (?:error|ERR!)\s*/, '').trim()).filter(Boolean);
      const reason = said.slice(0, 2).join(' / ') || (run.error && run.error.message);
      throw new Error(`z3-solver ${lockedVersion()} を取得できません（${reason || `npm の終了コード ${run.status}`}）`);
    }
    fs.writeFileSync(path.join(tmp, '.complete'), '');
    if (!complete(tmp)) throw new Error(`取得した z3-solver が ${lockedVersion()} ではありません`);
  } catch (error) {
    drop(tmp);
    throw error;
  }
  return placeEntry(tmp, dir, complete, { waitMs }) === 'uncached' ? { dir: tmp, temporary: true } : { dir, temporary: false };
}

if (require.main === module) {
  let answer;
  try {
    answer = ensureZ3();
  } catch (error) {
    answer = { error: error.message };
  }
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}

module.exports = { ensureZ3, entryName, lockedVersion, complete };
