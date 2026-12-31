'use strict';

/**
 * owner.json: whose a temporary directory of the harness is (3.11.0, #266).
 *
 * Written into every `ai-dev-helm-qc-*`, `ai-dev-helm-render-*` and `helm-hook-selftest-*` directory, so that
 * `ai-dev-helm leftovers` can tell the leftovers of this product from another's. In a scratch repository it goes
 * inside `.git`, where it is neither rendered nor seen by the hooks under test. Nothing here may fail the command
 * that makes the directory: without the file the directory is only reported as "cannot tell".
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const OWNER_FILE = 'owner.json';
// The CLI runs itself inside a scratch repository (lib/render.js): the product is where the outer run started.
const FROM_ENV = 'AI_DEV_HELM_OWNER_DIR';

const ownerDir = () => process.env[FROM_ENV] || process.cwd();
const located = new Map();

function locate(dir) {
  if (!located.has(dir)) {
    const run = spawnSync('git', ['rev-parse', '--show-toplevel', '--git-common-dir'], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 10000 });
    const [top, common] = run.status === 0 ? run.stdout.split(/\r?\n/) : [];
    located.set(dir, top && common ? { worktree: fs.realpathSync.native(top), commonDir: fs.realpathSync.native(path.resolve(dir, common)) } : null);
  }
  return located.get(dir);
}

/** @param {{ kind: string, dir?: string, branch?: string, head?: string }} options `branch` only for a review pack. */
function writeOwner(target, { kind, dir = ownerDir(), branch, head }) {
  try {
    const place = locate(dir);
    if (!place) return;
    const owner = { kind, ...place, createdAt: new Date().toISOString() };
    if (branch) Object.assign(owner, { branch, head });
    else Object.assign(owner, { pid: process.pid, startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString() });
    const inGit = path.join(target, '.git');
    fs.writeFileSync(path.join(fs.existsSync(inGit) ? inGit : target, OWNER_FILE), `${JSON.stringify(owner, null, 2)}\n`);
  } catch { /* see above */ }
}

/** The recorded owner, or null (none, unreadable, or not the expected shape). */
function readOwner(target) {
  for (const file of [path.join(target, OWNER_FILE), path.join(target, '.git', OWNER_FILE)]) {
    try {
      const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (typeof owner.commonDir === 'string' && typeof owner.worktree === 'string') return owner;
    } catch { /* the next place */ }
  }
  return null;
}

module.exports = { writeOwner, readOwner, ownerDir, FROM_ENV };
