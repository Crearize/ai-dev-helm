'use strict';

/**
 * `ai-dev-helm leftovers` (3.11.0, #266): the temporary directories, branches, worktrees and port allocations that
 * earlier work left behind. Without `clean` it lists them and changes nothing. With it, it removes what decide.js
 * says may go - checked again right before each removal, never forced, and stopping at the first failure so that the
 * same command goes on from there. A worktree and its branch are only removed when the branch is named.
 */

const fs = require('fs');
const path = require('path');
const { collect, worktrees, midwayOf, git, tryGit, LeftoversError, TEMP } = require('./collect');
const { decide, REMOVE, KEEP, ASK, UNKNOWN } = require('./decide');
const files = require('./files');
const { integrateCheck } = require('../integrate-check');

const LABEL = { worktree: '作業ツリー', branch: '枝', folder: '登録の無いフォルダ', port: 'ポートの割当', temp: '一時フォルダ' };
const ORDER = ['worktree', 'folder', 'branch', 'port', 'temp'];
const SHOWN = 20;
// As it can be run anywhere: the scoped name, in this version.
const CLI = `npx -y @crearize/ai-dev-helm@${require('../../package.json').version}`;

// Docker is not looked at yet (#267). A worktree with a compose file stays: it leads to the owner of its containers.
const hasCompose = (at) => /(^|\n)([^\n]*\/)?(docker-)?compose[^/\n]*\.ya?ml(\n|$)/.test(tryGit(at, ['ls-files']) || '');

/** A submodule with files in it. `git worktree remove` refuses such a worktree, after the ignored files are gone. */
const hasSubmodule = (at) => (tryGit(at, ['ls-files', '-s', '-z']) || '').split('\0').some((entry) => entry.startsWith('160000 ') && fs.existsSync(path.join(at, entry.slice(entry.indexOf('\t') + 1), '.git')));

/** decide(), and for a worktree that may go the checks decide.js does not make. */
function judge(item) {
  const verdict = decide(item.facts);
  if (item.note) verdict.why = item.note;
  if (item.kind !== 'worktree' || verdict.result !== REMOVE || !fs.existsSync(item.path)) return verdict;
  if (hasCompose(item.path)) return { result: KEEP, why: 'compose の設定があり、Docker は調べていない。残ったコンテナが無いと確かめて、手作業で消す' };
  if (hasSubmodule(item.path)) return { result: KEEP, why: '中身のあるサブモジュールがあり、git が消すのを断る。手作業で消す' };
  try {
    const check = integrateCheck({ dir: item.path, beforeRemove: true });
    if (!check.ok) return { result: ASK, why: '変更が隠れているかもしれないファイルがある（skip-worktree など）', files: check.problems.map((p) => p.path) };
  } catch (error) {
    return { result: UNKNOWN, why: `integrate-check: ${error.message}` };
  }
  return verdict;
}

/** The last look before a folder is removed: is somebody working in it? */
function lastLook(item, probe) {
  if (!fs.existsSync(item.path)) return null;
  const { use, why } = probe(item.path);
  if (use === 'no') return null;
  const verdict = decide({ ...plain(item.facts), use });
  return why ? { ...verdict, why: `${verdict.why}（${why}）` } : verdict;
}
const plain = (facts) => Object.fromEntries(Object.keys(facts).map((key) => [key, facts[key]]));

const remove = {
  worktree(item, repo) {
    if (fs.existsSync(item.path)) {
      const held = files.worktreeFiles(git, item.path, repo.main);
      if (held.unique.length) throw new Error(`確かめた後に、ほかに無いファイルが増えた: ${held.unique.slice(0, 5).join('、')}`);
      for (const rel of held.specs) {
        const to = path.join(repo.main, rel);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(path.join(item.path, rel), to, fs.constants.COPYFILE_EXCL);
      }
      // What git ignores goes first and by fs.rmSync: links are not followed, long paths are no obstacle.
      for (const rel of held.ignored) files.removeTree(path.join(item.path, rel));
    }
    git(repo.main, ['worktree', 'remove', '--', item.path]);
    if (fs.existsSync(item.path)) throw new Error('登録は消えたが、フォルダが残っている。もう一度流すと、登録の無いフォルダとして扱う');
  },
  folder(item) { files.removeTree(item.path); },
  branch(item, repo) {
    const open = worktrees(repo.main).find((tree) => tree.branch === item.branch || (midwayOf(tree) || {}).branch === item.branch);
    if (open) throw new Error(`${open.path} で開いている`);
    git(repo.main, ['update-ref', '-d', `refs/heads/${item.branch}`, item.tip]);
    tryGit(repo.main, ['config', '--remove-section', `branch.${item.branch}`]);
  },
  port(item) {
    const registry = JSON.parse(fs.readFileSync(item.path, 'utf8'));
    delete registry.allocations[item.name];
    const next = `${item.path}.${process.pid}.tmp`;
    fs.writeFileSync(next, `${JSON.stringify(registry, null, 2)}\n`);
    fs.renameSync(next, item.path);
  },
  temp(item) {
    const st = files.lstat(item.path);
    if (!st || !st.isDirectory() || !TEMP.test(path.basename(item.path))) throw new Error('一時フォルダでなくなっている');
    files.removeTree(item.path);
  },
};

/**
 * @param {{ dir?: string, clean?: boolean, branch?: string, gh?: Function, tmp?: string, now?: number, probe?: Function }} options
 * @returns {{ items: object[], notes: string[], removed: object[], failed: object|null, lines: string[], exitCode: number }}
 */
function leftovers({ dir = process.cwd(), clean = false, branch, probe = files.probeUse, ...lookups } = {}) {
  const { repo, items: found, notes } = collect({ dir, named: branch, ...lookups });
  if (branch !== undefined && (!branch || repo.keeps(branch))) throw new LeftoversError(`--branch には、終えた作業の枝を指定してください（${branch || '空'} は消さない枝）`);

  const probes = found.filter((item) => item.kind === 'probe');
  for (const item of probes) {
    const to = item.path.slice(0, -files.PROBE_SUFFIX.length);
    if (clean && !fs.existsSync(to)) fs.renameSync(item.path, to);
    notes.push(`${item.name}: 使用中かを調べる途中で止まり、名前が変わったまま${clean && !fs.existsSync(item.path) ? 'だったので、元に戻した。もう一度流す' : '。--clean で元に戻す'}`);
  }

  const judged = found.filter((item) => item.kind !== 'probe').map((item) => ({ item, ...judge(item) }));
  const inScope = ({ item }) => branch === undefined || item.facts.named;
  const scope = judged.filter(inScope);
  const removed = [];
  let failed = null;

  // Nothing of the named work goes while its worktree, or the folder left of it, stays.
  const homes = branch === undefined ? [] : scope.filter(({ item }) => item.kind === 'worktree' || item.kind === 'folder');
  if (clean) for (const home of homes) if (home.result === REMOVE) Object.assign(home, lastLook(home.item, probe));
  const staying = homes.find((home) => home.result !== REMOVE);
  if (staying) {
    for (const entry of scope) if (entry.result === REMOVE) Object.assign(entry, { result: KEEP, why: `${LABEL[staying.item.kind]} ${staying.item.name} を残すため` });
  }

  if (clean) {
    for (const entry of ORDER.flatMap((kind) => scope.filter(({ item }) => item.kind === kind))) {
      if (entry.result !== REMOVE) continue;
      try {
        if (entry.item.kind === 'worktree' || entry.item.kind === 'folder') {
          const now = lastLook(entry.item, probe);
          if (now) {
            Object.assign(entry, now);
            if (homes.includes(entry)) throw new Error(now.why);
            continue;
          }
        }
        remove[entry.item.kind](entry.item, repo);
        removed.push(entry);
      } catch (error) {
        failed = { ...entry, error: error.message };
        break;
      }
    }
  }

  const view = ({ item, result, why, files: listed }) => ({
    kind: item.kind, name: item.name, path: item.path, branch: item.branch || undefined, pr: item.pr, result, why,
    files: listed || (result === ASK && item.held ? item.held().unique : undefined),
    ...(item.kind === 'temp' && item.facts.owner === 'unknown' ? { bytes: item.measure().bytes, lastChange: day(item.measure().newest) } : {}),
  });
  const left = scope.filter((entry) => !removed.includes(entry));
  const others = judged.filter((entry) => !inScope(entry) && worthTelling(entry)).length;
  const lines = report({ repo, branch, clean, scope: left, removed, failed, others, notes, view });
  return {
    items: left.map(view), removed: removed.map(view), failed: failed && { ...view(failed), error: failed.error }, others, notes, lines, exitCode: failed ? 1 : 0,
  };
}

const worthTelling = ({ item, result }) => item.facts.owner === 'ours' && (result !== KEEP || item.facts.merged === 'yes');
const day = (time) => new Date(time).toISOString().slice(0, 10);
// Goes into a command as it is: nothing in it that a shell would read.
const plainName = (branch) => /^[\p{L}\p{N}_][\p{L}\p{N}_./-]*$/u.test(branch);
const megabytes = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)}MB`;

function report({ repo, branch, clean, scope, removed, failed, others, notes, view }) {
  const lines = [`leftovers: ${repo.main}（既定の枝 ${repo.trunk}${branch ? `、名指し ${branch}` : ''}）`];
  const section = (title, entries) => {
    if (!entries.length) return;
    lines.push('', `${title}（${entries.length}）`);
    for (const entry of entries.slice(0, SHOWN)) {
      const { kind, name, pr, why, branch: of, files: listed } = view(entry);
      lines.push(`  ${LABEL[kind]} ${name}${kind !== 'branch' && of ? `（枝 ${of}）` : ''}: ${why}${pr ? `（PR #${pr}）` : ''}`);
      const specs = entry.result === REMOVE && kind === 'worktree' ? (entry.item.held().specs || []).length : 0;
      if (specs && !removed.includes(entry)) lines.push(`      ほかに無い設計書 ${specs} 件は、本体の同じ場所へ写してから消す`);
      if (listed) lines.push(...listed.slice(0, SHOWN).map((rel) => `      ${rel}`), ...(listed.length > SHOWN ? [`      ほか ${listed.length - SHOWN} 件`] : []));
      if (kind === 'worktree' && !entry.item.facts.named && why.startsWith('終わった作業')) lines.push(plainName(of) ? `      ${CLI} leftovers --clean --branch ${of}` : '      leftovers --clean --branch に、枝の名前をシェルの引用符で囲んで渡す');
    }
    if (entries.length > SHOWN) lines.push(`  ほか ${entries.length - SHOWN} 件（--json で全部出る）`);
  };
  // Temporary directories nobody can be named for are told as one line; so are those of other repositories.
  const lump = (entry) => entry.item.kind === 'temp' && entry.result === UNKNOWN && entry.item.facts.owner !== 'ours';
  const by = (result) => scope.filter((entry) => entry.result === result && !lump(entry));

  section('消した', removed);
  if (failed) lines.push('', `止めた: ${LABEL[failed.item.kind]} ${failed.item.name} を消せなかった（${failed.error}）。直してからもう一度流すと、続きから進む`);
  if (!failed) section(clean ? '残っている' : '消せる。--clean で消す（使用中かは、消す直前に調べる）', by(REMOVE));
  section('聞く。オーナーが決めるまで残す', by(ASK));
  section('確かめられない。残す', by(UNKNOWN));
  section('残す', by(KEEP));

  const nobody = scope.filter((entry) => lump(entry) && entry.item.facts.owner === 'unknown');
  if (nobody.length) {
    const sizes = nobody.map(({ item }) => item.measure());
    lines.push('', `持ち主の分からない一時フォルダ ${nobody.length} 個、${megabytes(sizes.reduce((sum, s) => sum + s.bytes, 0))}、最も新しい更新 ${day(Math.max(...sizes.map((s) => s.newest)))}（残す。名前は --json）`);
  }
  const elsewhere = scope.filter((entry) => lump(entry) && entry.item.facts.owner === 'other').length;
  if (elsewhere) lines.push('', `ほかのリポジトリの一時フォルダ ${elsewhere} 個（それぞれのリポジトリで流すと出る）`);
  if (!scope.length && !removed.length) lines.push('', branch ? `${branch} の残り物は無い` : '残り物は無い');
  if (branch) lines.push('', others ? `ほかの作業の残り物が ${others} 件ある（${CLI} leftovers で一覧）` : 'ほかの作業の残り物は無い');
  lines.push('', 'Docker は調べていない（この版の対象外）');
  if (notes.length) lines.push(...notes.map((note) => `知らせ: ${note}`));
  return lines;
}

module.exports = { leftovers, LeftoversError };
