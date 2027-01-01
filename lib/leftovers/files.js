'use strict';

/**
 * What a folder that may be removed holds, and whether somebody works in it (3.11.0, #266). Everything here only
 * reads, except probeUse on Windows (renames the folder and renames it back) and removeTree.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { holdsOnlySkillLinks } = require('../link-skills');
const { isCopiedEnv, ENV_FILE } = require('./env');

// Ignored folders that can be made again. A closed list, shared with command-guard: anything else is asked about.
const { REGENERABLE } = require('../../templates/hooks/command-guard.cjs');
const FINISHED_WORK = ['docs/superpowers/plans/', 'docs/superpowers/verification/'];
const SPECS = 'docs/superpowers/specs/';
const PROBE_SUFFIX = '.leftovers-probe';
// The mark worktree-parallel has a product's setup leave in a worktree that is ready.
const SETUP_DONE = '.worktree-setup-done';
// One file is enough to keep a folder, and a folder may hold hundreds of thousands: counting stops here.
const ENOUGH = 20;
const AT_ONCE = 500;

const lstat = (p) => fs.lstatSync(p, { throwIfNoEntry: false });
const regenerable = (rel) => {
  const parts = rel.split('/');
  const name = parts[parts.length - 1];
  return REGENERABLE.includes(name) || REGENERABLE.includes(parts.slice(-2).join('/')) || REGENERABLE.prefixed(name);
};

function sameContent(a, b) {
  const [x, y] = [lstat(a), lstat(b)];
  if (!x || !y || !x.isFile() || !y.isFile() || x.size !== y.size) return false;
  const [fa, fb] = [fs.openSync(a, 'r'), fs.openSync(b, 'r')];
  try {
    const size = Math.min(x.size || 1, 1 << 20);
    const [p, q] = [Buffer.alloc(size), Buffer.alloc(size)];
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
function* walk(root, rel, remade = regenerable) {
  const st = lstat(path.join(root, rel));
  if (!st || st.isSymbolicLink()) return;
  if (!st.isDirectory()) { yield { rel }; return; }
  const names = fs.readdirSync(path.join(root, rel));
  if (rel && names.includes('.git')) { yield { rel, nested: true }; return; }
  if (rel && remade(rel)) return;
  for (const name of names) yield* walk(root, rel ? `${rel}/${name}` : name, remade);
}

/** An ignored file that the steps of the harness made and would make again, not somebody's work. */
function madeBySetup(top, rel, main) {
  const [file, name] = [path.join(top, rel), rel.split('/').pop()];
  if (name === SETUP_DONE) return lstat(file).isFile() && lstat(file).size <= 1024;
  if (ENV_FILE.test(name)) return isCopiedEnv(file, path.join(main, rel), path.basename(top));
  return name === '.gitignore' && holdsOnlySkillLinks(top, rel, main);
}

/**
 * A removal may stop half-way and is run again: what a `.gitignore` names must not outlast it, or it counts as untracked,
 * and the links must be there as long as any other file is, as the lines of the list are told by them.
 */
function inOrder(top, ignored) {
  const last = (rel) => (path.basename(rel) === '.gitignore' ? 2 : Number(Boolean(lstat(path.join(top, rel))?.isSymbolicLink())));
  return [0, 1, 2].flatMap((n) => ignored.filter((rel) => last(rel) === n));
}

/**
 * The files of a worktree that exist nowhere else.
 * @returns {{ unique: string[], more: boolean, specs: string[], ignored: string[] }} `more` when it stopped at 20 files;
 *   `specs` are to be copied to the main checkout first; `ignored` are the ignored entries at their top, which may be
 *   removed, in this order, when `unique` is empty.
 */
function worktreeFiles(git, top, main) {
  // Without it git answers for the checkout around the folder.
  if (!lstat(path.join(top, '.git'))) throw new Error(`${top} に .git が無い`);
  const unique = git(top, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']).split('\0').filter(Boolean).map((rec) => rec.slice(3));
  const ignored = git(top, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']).split('\0').filter(Boolean)
    // A folder with nothing but ignored folders in it is listed beside them.
    .filter((rel, i, all) => !all.some((other) => other !== rel && other.endsWith('/') && rel.startsWith(other))).map((rel) => rel.replace(/\/$/, ''));
  const specs = [];
  const result = () => ({ unique: unique.slice(0, ENOUGH), more: unique.length >= ENOUGH, specs, ignored: inOrder(top, ignored) });
  for (const entry of ignored) {
    // A folder git lists as one entry holds nothing it tracks; one of its parents may already be such a folder.
    for (const { rel, nested } of walk(top, entry)) {
      if (unique.length >= ENOUGH) return result();
      if (!nested) {
        if (rel.startsWith('.quality-check-')) continue;
        if (FINISHED_WORK.some((dir) => rel.startsWith(dir))) continue;
        if (sameContent(path.join(top, rel), path.join(main, rel)) || madeBySetup(top, rel, main)) continue;
        if (rel.startsWith(SPECS) && !lstat(path.join(main, rel))) { specs.push(rel); continue; }
      }
      unique.push(nested ? `${rel}/` : rel);
    }
  }
  return result();
}

/**
 * The files of a folder under .worktrees/ that is not registered: `unique` are those whose content no branch or tag
 * holds, `more` when it stopped at 20 of them. `foreign` when its `.git` file names something else than a registration of this repository that is gone.
 */
function folderFiles(git, folder, main, commonDir) {
  const dotGit = lstat(path.join(folder, '.git'));
  if (dotGit && !dotGit.isFile()) return { unique: ['.git/'], more: false, foreign: false };
  if (dotGit) {
    const pointer = /^gitdir: (.+?)\r?\n?$/.exec(fs.readFileSync(path.join(folder, '.git'), 'utf8'));
    const target = pointer && path.resolve(folder, pointer[1]);
    // Registered by another system's path (WSL and Windows): the registration is still there under its name.
    if (!target || !samePath(path.dirname(target), path.join(commonDir, 'worktrees')) || lstat(target)) return { unique: [], more: false, foreign: true };
  }
  // A `build/` may be source: it can only be made again when git lists the whole folder as ignored - by the folder's
  // own rules, with nothing in it that the main checkout tracks - and no branch has ever had a file there (case aside,
  // as disks do), nor a submodule around it, whose files this repository does not know.
  const ignored = git(folder, [`--git-dir=${commonDir}`, `--work-tree=${folder}`, 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'])
    .split('\0').filter((entry) => entry.endsWith('/'));
  let submodules;
  const inSubmodule = (rel) => {
    submodules ||= [...git(main, ['log', '--all', '--raw', '-z', '--no-renames', '--ignore-submodules=none', '--format='])
      .matchAll(/(?:^|\0):(?:160000 \d{6}|\d{6} 160000) [^\0]*\0([^\0]+)/g)].map(([, place]) => `${place}/`.toLowerCase());
    return submodules.some((place) => `${rel}/`.toLowerCase().startsWith(place));
  };
  const remade = (rel) => regenerable(rel) && ignored.some((entry) => `${rel}/`.startsWith(entry))
    && !git(main, ['log', '--all', '-1', '--format=%H', '--', `:(top,literal,icase)${rel}`]) && !inSubmodule(rel);
  const unique = [];
  let known;
  /** Adds those of `wanted` that are in no commit. Only these count: a folder may begin with any number that are. */
  const check = (wanted) => {
    if (!wanted.length) return;
    // One file per line: a name with a line break cannot be asked about, so it counts as unique.
    const askable = wanted.filter((rel) => !/[\r\n]/.test(rel));
    unique.push(...wanted.filter((rel) => /[\r\n]/.test(rel)));
    const hash = (extra) => (askable.length ? git(main, ['hash-object', ...extra, '--stdin-paths'], `${askable.map((rel) => path.join(folder, rel)).join('\n')}\n`).split('\n').filter(Boolean) : []);
    const [plain, filtered] = [hash(['--no-filters']), hash([])];
    known ||= new Set(git(main, ['rev-list', '--objects', '--branches', '--tags', '--remotes']).split('\n').map((line) => line.slice(0, line.indexOf(' ') === -1 ? undefined : line.indexOf(' '))));
    askable.forEach((rel, i) => { if (!known.has(plain[i]) && !known.has(filtered[i])) unique.push(rel); });
  };
  const result = () => ({ unique: unique.slice(0, ENOUGH), more: unique.length >= ENOUGH, foreign: false });
  let wanted = [];
  for (const name of fs.readdirSync(folder)) {
    if (name === '.git') continue;
    for (const { rel, nested } of walk(folder, name, remade)) {
      if (nested) unique.push(`${rel}/`);
      else if (!rel.startsWith('.quality-check-') && !sameContent(path.join(folder, rel), path.join(main, rel))) wanted.push(rel);
      if (wanted.length === AT_ONCE) { check(wanted); wanted = []; }
      if (unique.length >= ENOUGH) return result();
    }
  }
  check(wanted);
  return result();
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

/** Has anything under `dir` been modified after `time` (ms)? Stops at the first that has. */
function movedSince(dir, time) {
  const st = lstat(dir);
  if (!st) return false;
  if (st.mtimeMs > time) return true;
  if (!st.isDirectory()) return false;
  let names = [];
  try { names = fs.readdirSync(dir); } catch { /* its own time */ }
  return names.some((name) => movedSince(path.join(dir, name), time));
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

// Where the processes of others work cannot be read without root. Of another person who may enter the folder, that
// leaves the answer open. Not counted, as every machine has some and the answer would never be "no": root, the accounts
// of the system, and processes of our own that hide themselves (ssh-agent).
const PEOPLE = process.platform === 'darwin' ? 501 : 1000;
const isPerson = (uid) => uid >= PEOPLE && !(uid >= 61184 && uid <= 65534) && uid < 4294967294;

/** May this user enter the folder? "Yes" when a group or everybody may pass each folder above it. */
function mayEnter(uid, folder) {
  for (let at = folder; ; at = path.dirname(at)) {
    const st = fs.statSync(at);
    if (st.uid !== uid && !(st.mode & 0o011)) return false;
    if (at === path.dirname(at)) return true;
  }
}
const hides = (uid, folder) => uid !== process.getuid() && isPerson(uid) && mayEnter(uid, folder);

/** The working directories that can be read, and a process whose own cannot be but matters. */
function linuxCwds(folder) {
  let hidden = null;
  const cwds = [];
  for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      cwds.push(fs.readlinkSync(`/proc/${pid}/cwd`));
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ESRCH') continue; // it has just ended
      const st = fs.statSync(`/proc/${pid}`, { throwIfNoEntry: false });
      if (st && hides(st.uid, folder)) hidden = `プロセス ${pid} の作業場所を読めない`;
    }
  }
  return { cwds, hidden };
}

function macCwds(folder) {
  const run = spawnSync('lsof', ['-a', '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024 });
  const users = spawnSync('ps', ['-axo', 'uid='], { encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024 });
  if (run.error || !run.stdout || users.error || !users.stdout) return null;
  const other = process.getuid() === 0 ? undefined : [...new Set(users.stdout.split('\n').filter((uid) => uid.trim()).map(Number))].find((uid) => hides(uid, folder));
  return {
    cwds: run.stdout.split('\n').filter((line) => line.startsWith('n')).map((line) => line.slice(1)),
    hidden: other === undefined ? null : `利用者 ${other} のプロセスの作業場所を読めない`,
  };
}

/**
 * Does a process work in this folder? Asked right before a removal, never by a listing.
 * @returns {{ use: 'yes'|'no'|'unknown', why?: string }}
 */
function probeUse(folder) {
  if (process.platform === 'win32') return { use: probeByRename(folder) };
  let seen = null;
  try { seen = process.platform === 'darwin' ? macCwds(folder) : linuxCwds(folder); } catch { /* unknown */ }
  if (!seen) return { use: 'unknown' };
  if (seen.cwds.some((cwd) => isInside(cwd, folder))) return { use: 'yes' };
  if (seen.hidden) return { use: 'unknown', why: seen.hidden };
  // A Windows drive seen from WSL: the processes of Windows are not in /proc.
  return { use: /^\/mnt\/[a-z]\//.test(folder) ? probeByRename(folder) : 'no' };
}

/** Remove a folder. Links are removed, never followed (fs.rmSync), and long Windows paths are no obstacle. */
function removeTree(target) {
  fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  if (lstat(target)) throw new Error(`${target} を消せない`);
}

module.exports = { worktreeFiles, folderFiles, movedSince, measure, probeUse, isPerson, mayEnter, removeTree, samePath, isInside, lstat, PROBE_SUFFIX };
