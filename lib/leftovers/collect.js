'use strict';

/** Finds what earlier work left behind and looks up the facts decide.js needs (3.11.0, #266, #267). Changes nothing. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { readOwner } = require('./owner');
const files = require('./files');
const { collectDocker } = require('./docker');
const { samePath, isInside, lstat } = files;

const DAY = 24 * 60 * 60 * 1000;
const TEMP = /^(ai-dev-helm-qc-|ai-dev-helm-render-|helm-hook-selftest-)/;
// Long-lived branches by their usual names. The product's own are in workflow.protectedBranches.
const LONG_LIVED = /^(main|master|trunk|dev|develop|development|stg|stage|staging|release(\/.*)?|prod|production|hotfix|gh-pages)$/i;

class LeftoversError extends Error {}

function git(cwd, args, input) {
  const run = spawnSync('git', args, {
    cwd, input, encoding: 'utf8', windowsHide: true, maxBuffer: 512 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  if (run.error || run.status !== 0) throw new LeftoversError(`git ${args.slice(0, 3).join(' ')} が失敗した（${cwd}）: ${run.error ? run.error.message : run.stderr.trim() || `終了コード ${run.status}`}`);
  return run.stdout;
}
const tryGit = (cwd, args) => { try { return git(cwd, args); } catch { return null; } };

function runGh(cwd, args) {
  const run = spawnSync('gh', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 64 * 1024 * 1024 });
  return run.status === 0 ? run.stdout : null;
}

/** The registered worktrees, the main checkout first. */
function worktrees(dir) {
  const list = [];
  for (const line of git(dir, ['worktree', 'list', '--porcelain']).split(/\r?\n/)) {
    const [, key, value] = /^(\S+) ?(.*)$/.exec(line) || [];
    if (key === 'worktree') list.push({ path: path.resolve(value), branch: null, locked: false });
    else if (key === 'branch') list[list.length - 1].branch = value.replace(/^refs\/heads\//, '');
    else if (key === 'locked') list[list.length - 1].locked = true;
  }
  for (const tree of list) {
    tree.exists = Boolean(lstat(tree.path));
    if (tree.exists) try { tree.path = fs.realpathSync.native(tree.path); } catch { /* as listed */ }
  }
  return list;
}

/** The branch of a rebase or bisect going on in a worktree, which git does not list as its branch; null when none is. */
function midwayOf(tree) {
  const out = tree.exists && tryGit(tree.path, ['rev-parse', '--absolute-git-dir']);
  if (!out) return null;
  const at = (name) => path.join(out.trim(), name);
  const going = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG'].filter((name) => lstat(at(name)));
  if (!going.length) return null;
  for (const name of ['rebase-merge/head-name', 'rebase-apply/head-name', 'BISECT_START']) {
    try { return { branch: fs.readFileSync(at(name), 'utf8').trim().replace(/^refs\/heads\//, '') }; } catch { /* the next */ }
  }
  return { branch: null };
}

function repository(dir) {
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) {
    if (process.env[key]) throw new LeftoversError(`環境変数 ${key} を外してから実行してください（どのリポジトリを見るかが変わるため）`);
  }
  const top = fs.realpathSync.native(git(dir, ['rev-parse', '--show-toplevel']).replace(/\r?\n$/, ''));
  const commonDir = fs.realpathSync.native(path.resolve(dir, git(dir, ['rev-parse', '--git-common-dir']).replace(/\r?\n$/, '')));
  const trees = worktrees(top);
  const main = trees[0].path;
  const named = (tryGit(top, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']) || '').trim().replace(/^refs\/remotes\/origin\//, '');
  const exists = (ref) => tryGit(top, ['rev-parse', '--verify', '--quiet', ref]) !== null;
  const trunk = named || ['main', 'master'].find((b) => exists(`refs/remotes/origin/${b}`) || exists(`refs/heads/${b}`));
  if (!trunk) throw new LeftoversError('既定の枝（main か master）が見つからない');
  let declared = [];
  try { declared = require('../workflow').extraBranches(JSON.parse(fs.readFileSync(path.join(main, '.ai-dev-helm.json'), 'utf8')).workflow); } catch { /* none declared */ }
  return {
    top, commonDir, trees, main, trunk, managed: path.join(main, '.worktrees'),
    trunkRefs: [`refs/remotes/origin/${trunk}`, `refs/heads/${trunk}`].filter(exists),
    keeps: (branch) => branch === trunk || LONG_LIVED.test(branch) || declared.includes(branch),
  };
}

/** Which branches are in the trunk, by its history or by a merged pull request. */
function integration(repo, named, gh) {
  const branches = new Map();
  for (const line of git(repo.main, ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(committerdate:unix)', 'refs/heads']).split('\n').filter(Boolean)) {
    const [ref, tip, date] = line.split('\t');
    branches.set(ref.slice('refs/heads/'.length), { tip, date: Number(date) * 1000 });
  }
  const contained = new Set(repo.trunkRefs.flatMap((ref) => git(repo.main, ['for-each-ref', `--merged=${ref}`, '--format=%(refname)', 'refs/heads']).split('\n').filter(Boolean))
    .map((ref) => ref.slice('refs/heads/'.length)));

  let pulls = [];
  let asked = true;
  const query = (...extra) => {
    let list = null;
    try { list = JSON.parse(gh(repo.main, ['pr', 'list', '--state', 'merged', '--json', 'number,headRefName,headRefOid', ...extra])); } catch { /* no answer */ }
    if (Array.isArray(list)) pulls = pulls.concat(list);
    else asked = false;
  };
  if (git(repo.main, ['remote']).trim()) {
    query('--limit', '500');
    if (asked && named && !pulls.some((pr) => pr.headRefName === named)) query('--limit', '20', '--head', named);
  }

  const reflogs = new Map();
  const reflog = (branch) => {
    if (!reflogs.has(branch)) {
      const out = tryGit(repo.main, ['log', '-g', '--date=unix', '--format=%H%x09%gd%x09%gs', `refs/heads/${branch}`, '--']) || '';
      reflogs.set(branch, out.split('\n').filter(Boolean).map((line) => {
        const [oid, at, what] = line.split('\t');
        return { oid, time: Number((/@\{(\d+)\}$/.exec(at) || [])[1]) * 1000, what };
      }));
    }
    return reflogs.get(branch);
  };
  const isAncestor = (a, b) => tryGit(repo.main, ['merge-base', '--is-ancestor', a, b]) !== null;
  // A branch just made is in the trunk as well. Only one that had a commit of its own has been integrated.
  const hadOwnCommit = (branch, tip) => reflog(branch).some((entry) => (/^(commit|cherry-pick|revert|am)\b/.test(entry.what) || movedCommits(entry)) && isAncestor(entry.oid, tip));
  /** A rebase makes the commits anew and records only its end: that is another commit than the one it went onto when there were any. */
  const movedCommits = ({ oid, what }) => {
    const [, onto] = /^(?:rebase|pull)\b.*\(finish\): .*\bonto ([0-9a-f]{40,64})$/.exec(what) || [];
    return Boolean(onto) && onto !== oid;
  };

  const state = (branch) => {
    const { tip } = branches.get(branch);
    const pr = pulls.find((p) => p.headRefName === branch && p.headRefOid === tip);
    if (pr) return { merged: 'yes', pr: pr.number };
    if (contained.has(branch)) return { merged: hadOwnCommit(branch, tip) ? 'yes' : 'fresh' };
    return { merged: asked ? 'no' : 'unknown' };
  };
  const states = new Map();
  const mergedOf = (branch) => {
    if (!states.has(branch)) states.set(branch, state(branch));
    return states.get(branch);
  };
  return {
    branches, asked, pulls, mergedOf,
    /** For a branch that may be gone here: `head` is a commit of the work. */
    mergedWork(branch, head) {
      if (branches.has(branch)) return mergedOf(branch);
      const pr = pulls.find((p) => p.headRefName === branch);
      if (pr) return { merged: 'yes', pr: pr.number };
      return { merged: head && repo.trunkRefs.some((ref) => isAncestor(head, ref)) ? 'yes' : 'unknown' };
    },
    lastMove: (branch) => (reflog(branch)[0] || {}).time || branches.get(branch).date,
  };
}

/** Whose temporary directory it is: owner.json, else the meta.json of a review pack made before 3.11.0. */
function tempOwner(dir, repo) {
  const packs = path.join(dir, 'quality-check');
  let meta = null;
  try {
    const cycles = fs.readdirSync(packs).map((name) => Number((/^cycle-(\d+)$/.exec(name) || [])[1])).filter(Boolean).sort((a, b) => b - a);
    for (const n of cycles) if (!meta) try { meta = JSON.parse(fs.readFileSync(path.join(packs, `cycle-${n}`, 'meta.json'), 'utf8')); } catch { /* an earlier one */ }
  } catch { /* not a review pack */ }
  const head = meta && /^[0-9a-f]{40,64}$/.test(meta.head) ? meta.head : null;
  const owner = readOwner(dir);
  if (owner) return { ...owner, head: head || owner.head, ours: samePath(owner.commonDir, repo.commonDir) };
  if (!meta || typeof meta.repo !== 'string' || typeof meta.branch !== 'string') return null;
  return { worktree: meta.repo, branch: meta.branch, head, ours: isInside(meta.repo, repo.managed) || repo.trees.some((tree) => samePath(tree.path, meta.repo)) };
}

/** Is the process that made the directory still there? A number from before the last start of the machine is not it. */
function processLives(owner) {
  if (!Number.isInteger(owner.pid) || Date.parse(owner.createdAt) < Date.now() - os.uptime() * 1000 - 60000) return false;
  try { process.kill(owner.pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}

/**
 * @param {{ dir: string, named?: string, gh?: Function, docker?: Function, tmp?: string, now?: number }} options
 * @returns the repository, its integration state, and the items: { kind, name, path?, branch?, facts, note? }
 */
function collect({ dir, named, gh = runGh, docker, tmp = os.tmpdir(), now = Date.now() }) {
  const repo = repository(dir);
  const work = integration(repo, named, gh);
  const items = [];
  const notes = [];
  const relative = (p) => path.relative(repo.main, p).replace(/\\/g, '/');
  const here = [process.cwd(), dir].map((p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } });

  // What a worktree holds, looked up once and only when a rule asks.
  const looked = new Map();
  const treeState = (at) => {
    if (samePath(at, repo.main)) return { state: 'clean' };
    if (!looked.has(at)) {
      let found;
      if (!lstat(at)) found = { state: 'none' };
      else if (!repo.trees.some((tree) => samePath(tree.path, at))) found = { state: 'unknown' };
      else {
        try {
          const held = files.worktreeFiles(git, at, repo.main);
          found = { state: held.unique.length ? 'unique' : 'clean', ...held };
        } catch (error) { found = { state: 'unknown', error: error.message }; }
      }
      looked.set(at, found);
    }
    return looked.get(at);
  };

  /** The worktree some copy or container of the work belongs to. One that is registered but not there may have been moved. */
  const workState = (at, merged) => {
    const { state } = treeState(at);
    return state === 'none' && merged !== 'yes' && repo.trees.some((tree) => samePath(tree.path, at)) ? 'unknown' : state;
  };

  const elsewhere = new Set(); // branches open where they stay
  const removing = new Map(); // branch -> its worktree under .worktrees/
  const opens = new Map(); // worktree -> the branch open in it, or being rebased
  for (const [i, tree] of repo.trees.entries()) {
    const midway = midwayOf(tree);
    if (midway && midway.branch) elsewhere.add(midway.branch);
    opens.set(tree, tree.branch || (midway && midway.branch));
    const isManaged = samePath(path.dirname(tree.path), repo.managed);
    const current = here.some((p) => isInside(p, tree.path));
    if (tree.branch) {
      if (i === 0 || !isManaged || current || tree.locked) elsewhere.add(tree.branch);
      else removing.set(tree.branch, tree.path);
    }
    if (i === 0) continue;
    const longLived = Boolean(tree.branch) && repo.keeps(tree.branch);
    const merged = tree.branch && work.branches.has(tree.branch) ? work.mergedOf(tree.branch) : { merged: 'unknown' };
    items.push({
      kind: 'worktree', name: isManaged ? relative(tree.path) : tree.path, path: tree.path, branch: tree.branch, pr: merged.pr,
      note: current ? '今いる作業ツリー' : tree.locked ? 'git worktree lock で固定されている' : longLived ? '長く残る枝の作業ツリー。要らなければ手で消す' : undefined,
      held: () => treeState(tree.path),
      lookAgain: () => looked.delete(tree.path),
      facts: {
        kind: 'worktree', owner: 'ours', where: isManaged ? 'managed' : 'elsewhere', merged: merged.merged, use: 'no',
        protected: current || tree.locked || longLived, midway: !tree.branch || Boolean(midway), named: Boolean(named) && tree.branch === named,
        get tree() { return treeState(tree.path).state; },
        get recent() { return now - treeTime(tree.path) < DAY; },
      },
    });
  }

  for (const [branch, { tip }] of work.branches) {
    if (repo.keeps(branch)) continue;
    const open = elsewhere.has(branch) ? 'elsewhere' : removing.has(branch) ? 'removing' : 'no';
    const merged = work.mergedOf(branch);
    items.push({
      kind: 'branch', name: branch, branch, tip, pr: merged.pr,
      note: repo.trees[0].branch === branch ? `本体で開いている。先に ${repo.trunk} へ切り替える` : undefined,
      facts: {
        kind: 'branch', owner: 'ours', where: open === 'removing' ? 'managed' : 'main', merged: merged.merged, use: 'no', protected: false,
        open, named: branch === named,
        get tree() { return open === 'removing' ? treeState(removing.get(branch)).state : 'none'; },
        get recent() { return now - work.lastMove(branch) < DAY; },
      },
    });
  }

  const folderOf = (branch) => branch.replace(/\//g, '-');
  const folderName = named && folderOf(named);
  const entries = fs.existsSync(repo.managed) ? fs.readdirSync(repo.managed, { withFileTypes: true }) : [];
  for (const entry of entries) {
    const at = path.join(repo.managed, entry.name);
    // Also the parent of one: `git worktree add .worktrees/feat/login`.
    if (!entry.isDirectory() || repo.trees.some((tree) => isInside(tree.path, at))) continue;
    if (entry.name.endsWith(files.PROBE_SUFFIX)) {
      items.push({ kind: 'probe', name: relative(at), path: at });
      continue;
    }
    let held;
    const holds = () => {
      if (!held) try { held = files.folderFiles(git, at, repo.main, repo.commonDir); } catch (error) { held = { error: error.message }; }
      return held;
    };
    items.push({
      kind: 'folder', name: relative(at), path: at, held: holds, lookAgain: () => { held = undefined; },
      facts: {
        kind: 'folder', where: 'managed', merged: 'unknown', use: 'no', named: entry.name === folderName,
        get owner() { return holds().foreign ? 'unknown' : 'ours'; },
        get tree() { return holds().error ? 'unknown' : holds().unique.length ? 'unique' : 'clean'; },
        get recent() { return files.movedSince(at, now - DAY); },
      },
    });
  }

  const registry = path.join(repo.managed, '.ports.json');
  let allocations = {};
  try { allocations = JSON.parse(fs.readFileSync(registry, 'utf8')).allocations || {}; } catch { /* no registry */ }
  const namedTree = items.find((item) => item.kind === 'worktree' && item.facts.named);
  for (const name of Object.keys(allocations)) {
    const at = path.join(repo.managed, name);
    // The name is that of the folder or of the branch, and the worktree may be anywhere.
    const users = repo.trees.filter((tree) => [path.basename(tree.path), opens.get(tree) && folderOf(opens.get(tree))].some((other) => other && samePath(path.join(repo.managed, other), at)) || samePath(tree.path, at));
    const ofNamedTree = Boolean(namedTree) && users.length > 0 && users.every((tree) => samePath(tree.path, namedTree.path));
    // With the folder the named work has left goes its allocation: nothing would tell of it afterwards.
    const ofNamedFolder = items.some((item) => item.kind === 'folder' && item.facts.named && samePath(item.path, at));
    const gone = !users.length && (!lstat(at) || ofNamedFolder);
    if (gone || ofNamedTree) {
      items.push({ kind: 'port', name, path: registry, facts: { kind: 'port', owner: 'ours', where: 'managed', merged: gone ? 'unknown' : namedTree.facts.merged, use: 'no', tree: gone ? 'none' : 'clean', recent: false, named: ofNamedTree || name === folderName } });
    }
  }

  const tmpRoot = fs.realpathSync.native(tmp);
  for (const entry of fs.readdirSync(tmpRoot, { withFileTypes: true })) {
    if (!TEMP.test(entry.name) || !entry.isDirectory()) continue;
    const at = path.join(tmpRoot, entry.name);
    const st = lstat(at);
    if (!st || (process.getuid && st.uid !== process.getuid())) continue;
    const owner = tempOwner(at, repo);
    const noBranch = Boolean(owner && !owner.branch);
    const merged = owner && owner.ours && owner.branch ? work.mergedWork(owner.branch, owner.head) : { merged: 'unknown' };
    items.push({
      kind: 'temp', name: entry.name, path: at, branch: owner && owner.branch, pr: merged.pr,
      facts: {
        kind: 'temp', owner: !owner ? 'unknown' : owner.ours ? 'ours' : 'other', merged: merged.merged, noBranch, branchHere: Boolean(owner && owner.ours && owner.branch && work.branches.has(owner.branch)),
        where: owner && samePath(owner.worktree, repo.main) ? 'main' : 'managed',
        use: noBranch && processLives(owner) ? 'yes' : 'no', named: Boolean(named && owner && owner.branch === named),
        get tree() {
          const tree = repo.trees.find((t) => samePath(t.path, owner.worktree));
          const open = tree && opens.get(tree);
          // The worktree has gone on to another branch: what it holds now is no longer of this work.
          return open && open !== owner.branch ? 'clean' : workState(owner.worktree, merged.merged);
        },
        get recent() { return files.movedSince(at, now - DAY); },
      },
    });
  }

  const inDocker = collectDocker({ repo, work, named, now, day: DAY, workState, docker });
  items.push(...inDocker.items);

  // Told only: nothing below is ever removed.
  const head = git(repo.main, ['rev-parse', 'HEAD']).trim();
  try {
    const flag = JSON.parse(fs.readFileSync(path.join(repo.main, '.quality-check-passed'), 'utf8'));
    if (flag.commit !== head) notes.push('本体に、今の HEAD と違うコミットの .quality-check-passed が残っている');
  } catch { /* none */ }
  if (!named) {
    const remote = 'refs/remotes/origin/';
    const inTrunk = new Set(tryGit(repo.main, ['for-each-ref', `--merged=${remote}${repo.trunk}`, '--format=%(refname)', remote])?.split('\n') || []);
    const left = (tryGit(repo.main, ['for-each-ref', '--format=%(refname)%09%(objectname)', remote]) || '').split('\n').filter(Boolean).map((line) => line.split('\t'))
      .filter(([ref, oid]) => !repo.keeps(ref.slice(remote.length)) && ref !== `${remote}HEAD` && (inTrunk.has(ref) || work.pulls.some((pr) => pr.headRefOid === oid)))
      .map(([ref]) => ref.slice(remote.length));
    if (left.length) notes.push(`リモートに、統合済みと見られる枝が ${left.length} 本ある（消さない）: ${left.slice(0, 5).join('、')}${left.length > 5 ? ' ほか' : ''}`);
    if (work.pulls.length && String(gh(repo.main, ['api', 'repos/{owner}/{repo}', '--jq', '.delete_branch_on_merge'])).trim() === 'false') {
      notes.push('GitHub の「マージ後に枝を自動で消す」設定（delete_branch_on_merge）がオフ。変えるのはオーナーの承認後');
    }
  }
  if (!work.asked) notes.push('GitHub に聞けなかったので、PR で統合した枝は「統合済みかを確かめられない」になる');
  return { repo, items, notes, noDocker: inDocker.why };

  function treeTime(at) {
    const gitDir = (tryGit(at, ['rev-parse', '--absolute-git-dir']) || '').trim();
    const times = gitDir ? ['logs/HEAD', 'index'].map((name) => (lstat(path.join(gitDir, name)) || { mtimeMs: 0 }).mtimeMs) : [];
    const { unique = [] } = treeState(at);
    return Math.max(0, ...times, ...unique.map((rel) => (lstat(path.join(at, rel)) || { mtimeMs: 0 }).mtimeMs));
  }
}

module.exports = { collect, worktrees, midwayOf, git, tryGit, runGh, LeftoversError, TEMP };
