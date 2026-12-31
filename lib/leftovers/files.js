'use strict';

/**
 * What a folder that may be removed holds, and whether somebody works in it (3.11.0, #266). Everything here only
 * reads, except probeUse on Windows (renames the folder and renames it back) and removeTree.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// Ignored folders that can be made again. A closed list: anything else is asked about.
const REGENERABLE = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'coverage', '.next', '.nuxt', '.turbo', '.gradle',
  '.vite', '.cache', '__pycache__', '.pytest_cache', '.stryker-tmp', 'reports/mutation', 'playwright-report', 'test-results']);
const FINISHED_WORK = ['docs/superpowers/plans/', 'docs/superpowers/verification/'];
const SPECS = 'docs/superpowers/specs/';
const PROBE_SUFFIX = '.leftovers-probe';

const lstat = (p) => fs.lstatSync(p, { throwIfNoEntry: false });
const regenerable = (rel) => {
  const parts = rel.split('/');
  return REGENERABLE.has(parts[parts.length - 1]) || REGENERABLE.has(parts.slice(-2).join('/'));
};

function sameContent(a, b) {
  const [x, y] = [lstat(a), lstat(b)];
  if (!x || !y || !x.isFile() || !y.isFile() || x.size !== y.size) return false;
  const [fa, fb] = [fs.openSync(a, 'r'), fs.openSync(b, 'r')];
  try {
    const [p, q] = [Buffer.alloc(1 << 20), Buffer.alloc(1 << 20)];
    for (;;) {
      const n = fs.readSync(fa, p, 0, p.length, null);
      if (n !== fs.readSync(fb, q, 0, q.length, null) || p.compare(q, 0, n, 0, n) !== 0) return false;
      if (n === 0) return true;
    }
  } finally {
    fs.closeSync(fa);
    fs.closeSync(fb);
  }
}

/** Every file under `rel`, without entering a folder that can be made again or a link; `{ rel, nested }` for a repository. */
function* walk(root, rel) {
  const st = lstat(path.join(root, rel));
  if (!st || st.isSymbolicLink()) return;
  if (!st.isDirectory()) { yield { rel }; return; }
  if (rel && regenerable(rel)) return;
  const names = fs.readdirSync(path.join(root, rel));
  if (rel && names.includes('.git')) { yield { rel, nested: true }; return; }
  for (const name of names) yield* walk(root, rel ? `${rel}/${name}` : name);
}

/**
 * The files of a worktree that exist nowhere else.
 * @returns {{ unique: string[], specs: string[], ignored: string[] }} `specs` are to be copied to the main checkout
 *   first; `ignored` are the ignored entries at their top, which may be removed when `unique` is empty.
 */
function worktreeFiles(git, top, main) {
  const unique = git(top, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']).split('\0').filter(Boolean).map((rec) => rec.slice(3));
  const ignored = git(top, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']).split('\0').filter(Boolean)
    // A folder with nothing but ignored folders in it is listed beside them.
    .filter((rel, i, all) => !all.some((other) => other !== rel && other.endsWith('/') && rel.startsWith(other))).map((rel) => rel.replace(/\/$/, ''));
  const specs = [];
  for (const entry of ignored) {
    // A folder git lists as one entry holds nothing it tracks; one of its parents may already be such a folder.
    for (const { rel, nested } of walk(top, entry)) {
      if (!nested) {
        if (rel.startsWith('.quality-check-')) continue;
        if (FINISHED_WORK.some((dir) => rel.startsWith(dir))) continue;
        if (sameContent(path.join(top, rel), path.join(main, rel))) continue;
        if (rel.startsWith(SPECS) && !lstat(path.join(main, rel))) { specs.push(rel); continue; }
      }
      unique.push(nested ? `${rel}/` : rel);
    }
  }
  return { unique, specs, ignored };
}

/**
 * The files of a folder under .worktrees/ that is not registered: `unique` are those whose content no branch or tag
 * holds. `foreign` when its `.git` file names something else than a registration of this repository that is gone.
 */
function folderFiles(git, folder, main, commonDir) {
  const dotGit = lstat(path.join(folder, '.git'));
  if (dotGit && !dotGit.isFile()) return { unique: ['.git/'], foreign: false };
  if (dotGit) {
    const pointer = /^gitdir: (.+?)\r?\n?$/.exec(fs.readFileSync(path.join(folder, '.git'), 'utf8'));
    const target = pointer && path.resolve(folder, pointer[1]);
    // Registered by another system's path (WSL and Windows): the registration is still there under its name.
    if (!target || !samePath(path.dirname(target), path.join(commonDir, 'worktrees')) || lstat(target)) return { unique: [], foreign: true };
  }
  const unique = [];
  const wanted = [];
  for (const name of fs.readdirSync(folder)) {
    if (name === '.git') continue;
    for (const { rel, nested } of walk(folder, name)) {
      if (nested) unique.push(`${rel}/`);
      else if (!rel.startsWith('.quality-check-') && !sameContent(path.join(folder, rel), path.join(main, rel))) wanted.push(rel);
    }
  }
  if (wanted.length) {
    // One file per line: a name with a line break cannot be asked about, so it counts as unique.
    const askable = wanted.filter((rel) => !/[\r\n]/.test(rel));
    unique.push(...wanted.filter((rel) => /[\r\n]/.test(rel)));
    const hash = (extra) => (askable.length ? git(main, ['hash-object', ...extra, '--stdin-paths'], `${askable.map((rel) => path.join(folder, rel)).join('\n')}\n`).split('\n').filter(Boolean) : []);
    const [plain, filtered] = [hash(['--no-filters']), hash([])];
    const known = new Set(git(main, ['rev-list', '--objects', '--branches', '--tags', '--remotes']).split('\n').map((line) => line.slice(0, line.indexOf(' ') === -1 ? undefined : line.indexOf(' '))));
    askable.forEach((rel, i) => { if (!known.has(plain[i]) && !known.has(filtered[i])) unique.push(rel); });
  }
  return { unique, foreign: false };
}

function samePath(a, b) {
  const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  return norm(a) === norm(b);
}

function isInside(child, root) {
  const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const rel = path.relative(norm(root), norm(child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** The newest modification time (ms) and the size under `dir`. */
function measure(dir) {
  const st = lstat(dir);
  if (!st) return { newest: 0, bytes: 0 };
  const sum = { newest: st.mtimeMs, bytes: st.isFile() ? st.size : 0 };
  if (st.isDirectory()) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { /* its own time */ }
    for (const name of names) {
      const { newest, bytes } = measure(path.join(dir, name));
      sum.newest = Math.max(sum.newest, newest);
      sum.bytes += bytes;
    }
  }
  return sum;
}

// A folder that is the working directory of a process cannot be renamed on Windows. `git worktree remove` tried on
// one fails too, but only after it has emptied the folder and dropped the registration.
function probeByRename(folder) {
  const probe = folder + PROBE_SUFFIX;
  if (lstat(probe)) return 'unknown';
  try {
    fs.renameSync(folder, probe);
  } catch (error) {
    return ['EBUSY', 'EPERM', 'EACCES'].includes(error.code) ? 'yes' : 'unknown';
  }
  for (let i = 0; ; i += 1) {
    try {
      fs.renameSync(probe, folder);
      return 'no';
    } catch (error) {
      if (i === 20) throw new Error(`${probe} を元の名前 ${folder} に戻せない: ${error.message}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

// Where the processes of another person work cannot be read without root. The accounts of the system run in the
// background on every machine (and as root in containers): those are not counted, or the answer would never be "no".
const PEOPLE = process.platform === 'darwin' ? 501 : 1000;
const isPerson = (uid) => uid >= PEOPLE && uid < 60000;

function linuxCwds() {
  const cwds = [];
  for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      cwds.push(fs.readlinkSync(`/proc/${pid}/cwd`));
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ESRCH') continue; // it has just ended
      const st = fs.statSync(`/proc/${pid}`, { throwIfNoEntry: false });
      if (st && (st.uid === process.getuid() || isPerson(st.uid))) return null;
    }
  }
  return cwds;
}

function macCwds() {
  const run = spawnSync('lsof', ['-a', '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024 });
  const users = spawnSync('ps', ['-axo', 'uid='], { encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024 });
  if (run.error || !run.stdout || users.error || !users.stdout) return null;
  const me = process.getuid();
  if (me !== 0 && users.stdout.split('\n').some((uid) => uid.trim() && Number(uid) !== me && isPerson(Number(uid)))) return null;
  return run.stdout.split('\n').filter((line) => line.startsWith('n')).map((line) => line.slice(1));
}

/** 'yes' | 'no' | 'unknown': does a process work in this folder? Asked right before a removal, never by a listing. */
function probeUse(folder) {
  if (process.platform === 'win32') return probeByRename(folder);
  let cwds = null;
  try { cwds = process.platform === 'darwin' ? macCwds() : linuxCwds(); } catch { /* unknown */ }
  if (!cwds) return 'unknown';
  if (cwds.some((cwd) => isInside(cwd, folder))) return 'yes';
  // A Windows drive seen from WSL: the processes of Windows are not in /proc.
  return /^\/mnt\/[a-z]\//.test(folder) ? probeByRename(folder) : 'no';
}

/** Remove a folder. Links are removed, never followed (fs.rmSync), and long Windows paths are no obstacle. */
function removeTree(target) {
  fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  if (lstat(target)) throw new Error(`${target} を消せない`);
}

module.exports = { worktreeFiles, folderFiles, measure, probeUse, removeTree, samePath, isInside, lstat, PROBE_SUFFIX };
