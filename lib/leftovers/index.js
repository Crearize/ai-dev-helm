'use strict';

/**
 * `ai-dev-helm leftovers` (3.11.0, #266, #267): the temporary directories, branches, worktrees, port allocations,
 * containers, networks, volumes and images that earlier work left behind. Without `clean` it lists them and changes nothing. With it, it removes what decide.js
 * says may go - checked again right before each removal, never forced, and stopping at the first failure so that the
 * same command goes on from there. A worktree and its branch are only removed when the branch is named.
 */

const fs = require('fs');
const path = require('path');
const { collect, worktrees, midwayOf, git, tryGit, LeftoversError, TEMP } = require('./collect');
const { decide, REMOVE, KEEP, ASK, UNKNOWN } = require('./decide');
const files = require('./files');
const { removeDocker, LABEL: IN_DOCKER } = require('./docker');
const { integrateCheck } = require('../integrate-check');

const LABEL = { ...IN_DOCKER, worktree: '作業ツリー', branch: '枝', folder: '登録の無いフォルダ', port: 'ポートの割当', temp: '一時フォルダ' };
// Docker first: the worktree leads to the owner of its containers.
const ORDER = ['container', 'network', 'volume', 'image', 'worktree', 'folder', 'branch', 'port', 'temp'];
const SHOWN = 20;
const MEASURING = 5000; // ms
// As it can be run anywhere: the scoped name, in this version.
const CLI = `npx -y @crearize/ai-dev-helm@${require('../../package.json').version}`;

const hasCompose = (at) => /(^|\n)([^\n]*\/)?(docker-)?compose[^/\n]*\.ya?ml(\n|$)/.test(tryGit(at, ['ls-files']) || '');

/** A submodule with files in it, or what is left of one. `git worktree remove` refuses such a worktree, after the ignored files are gone. */
const hasSubmodule = (at) => fs.existsSync(path.join(git(at, ['rev-parse', '--absolute-git-dir']).trim(), 'modules'))
  || git(at, ['ls-files', '-s', '-z']).split('\0').some((entry) => entry.startsWith('160000 ') && fs.existsSync(path.join(at, entry.slice(entry.indexOf('\t') + 1), '.git')));

const folderOf = (branch) => branch.replace(/\//g, '-');
/** Are the two of one work? In the main checkout one branch comes after the other, so there the branch tells. */
function ofOneWork(holder, item) {
  if (item.kind === 'branch') return holder.branch ? holder.branch === item.branch : holder.treeName === folderOf(item.branch);
  if (item.kind === 'port') return holder.treeName === item.name || Boolean(holder.branch) && folderOf(holder.branch) === item.name;
  const tree = item.kind === 'worktree' || item.kind === 'folder' ? item.path : item.kind in IN_DOCKER && item.tree;
  return Boolean(tree) && files.samePath(holder.tree, tree) && (holder.treeName !== null || holder.branch === item.branch);
}
const howTo = (item) => {
  if (item.stop) return `。止め方: ${item.stop}`;
  if (item.kind !== 'volume') return '';
  return item.ledByContainers
    ? `。中身を確かめてから docker compose -p ${item.project} down --rmi local を流す（ボリュームは残る）。要らなければ docker volume rm ${item.name} も流し、もう一度 leftovers を流す`
    : `。中身を確かめ、要らなければ、使っているこの作業のコンテナと一緒に手で消す（docker volume rm ${item.name}）。残すなら、作業ツリーと枝を手で消す`;
};

/** decide(), and for a worktree that may go the checks decide.js does not make. */
function judge(item, noDocker) {
  const verdict = decide(item.facts);
  if (item.note) verdict.why = item.note;
  if (item.kind === 'worktree' && verdict.result === UNKNOWN && fs.existsSync(item.path) && !fs.existsSync(path.join(item.path, '.git'))) {
    verdict.why = '`.git` が無い。中身を見てから `git worktree prune` を流し、もう一度 leftovers を流す';
  }
  if (item.kind !== 'worktree' || verdict.result !== REMOVE || !fs.existsSync(item.path)) return verdict;
  // Without Docker nobody can tell whether containers are left, and the worktree is what leads to their owner.
  if (noDocker && hasCompose(item.path)) return { result: KEEP, why: `compose の設定があり、残ったコンテナを調べられない（${noDocker}）。Docker が動いてから、もう一度流す` };
  try {
    if (hasSubmodule(item.path)) return { result: KEEP, why: 'サブモジュールを使った作業ツリーで、git が消すのを断る。手作業で消す' };
    const check = integrateCheck({ dir: item.path, beforeRemove: true });
    if (!check.ok) return { result: ASK, why: '変更が隠れているかもしれないファイルがある（skip-worktree など）', files: check.problems.map((p) => p.path) };
  } catch (error) {
    return { result: UNKNOWN, why: `確かめられなかった: ${error.message}` };
  }
  return verdict;
}

/** The last look before a folder is removed: does it still hold nothing of its own, and is somebody working in it? */
function lastLook(item, probe) {
  if (!fs.existsSync(item.path)) return null;
  item.lookAgain();
  const { use, why } = probe(item.path);
  const verdict = decide(Object.create(item.facts, { use: { value: use } }));
  if (verdict.result === REMOVE) return null;
  return why ? { ...verdict, why: `${verdict.why}（${why}）` } : verdict;
}
const grown = (unique) => `確かめた後に、ほかに無いファイルが増えた: ${unique.slice(0, 5).join('、')}`;

const remove = {
  ...Object.fromEntries(Object.keys(IN_DOCKER).map((kind) => [kind, (item, repo, docker) => removeDocker(item, docker)])),
  worktree(item, repo) {
    if (fs.existsSync(item.path)) {
      const held = files.worktreeFiles(git, item.path, repo.main);
      if (held.unique.length) throw new Error(grown(held.unique));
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
 * @param {{ dir?: string, clean?: boolean, branch?: string, gh?: Function, docker?: Function, tmp?: string, now?: number, probe?: Function }} options
 * @returns {{ items: object[], notes: string[], removed: object[], failed: object|null, lines: string[], exitCode: number }}
 */
function leftovers({ dir = process.cwd(), clean = false, branch, probe = files.probeUse, ...lookups } = {}) {
  const { repo, items: found, notes, noDocker } = collect({ dir, named: branch, ...lookups });
  if (branch !== undefined && (!branch || repo.keeps(branch))) throw new LeftoversError(`--branch には、終えた作業の枝を指定してください（${branch || '空'} は消さない枝）`);

  const probes = found.filter((item) => item.kind === 'probe');
  for (const item of probes) {
    const to = item.path.slice(0, -files.PROBE_SUFFIX.length);
    if (clean && !fs.existsSync(to)) fs.renameSync(item.path, to);
    notes.push(`${item.name}: 使用中かを調べる途中で止まり、名前が変わったまま${clean && !fs.existsSync(item.path) ? 'だったので、元に戻した。もう一度流す' : '。--clean で元に戻す'}`);
  }

  // Of other work only what is in Docker matters here: it may hold on to the named one. The rest takes long to look at.
  const inScope = ({ item }) => branch === undefined || item.facts.named;
  const judged = found.filter((item) => item.kind !== 'probe' && (inScope({ item }) || item.kind in IN_DOCKER)).map((item) => ({ item, ...judge(item, noDocker) }));
  for (const entry of judged) {
    if (!['worktree', 'folder'].includes(entry.item.kind) || entry.result !== REMOVE) continue;
    const user = found.find(({ binds = [] }) => binds.some((at) => files.isInside(at, entry.item.path)));
    if (user) Object.assign(entry, { result: KEEP, why: `コンテナ ${user.name} が、このフォルダをマウントして動いている` });
  }
  // While a container of a work stays, nothing of that work goes. Nor while a volume that may hold data does, as long as
  // there is a worktree to go with it: it is the containers that tell whose the volume is.
  const holders = judged.filter(({ item, result }) => item.tree && result !== REMOVE && (item.kind === 'container' || (item.kind === 'volume' && fs.existsSync(item.tree) && item.treeName !== null)));
  for (const entry of judged) {
    const holder = entry.result === REMOVE && holders.find(({ item }) => ofOneWork(item, entry.item));
    if (holder) Object.assign(entry, { result: holder.result, why: `${LABEL[holder.item.kind]} ${holder.item.name}: ${holder.why}${howTo(holder.item)}` });
  }
  const scope = judged.filter(inScope);
  const removed = [];
  let failed = null;

  // Nothing of the named work goes while its worktree, or the folder left of it, stays.
  const homes = branch === undefined ? [] : scope.filter(({ item }) => item.kind === 'worktree' || item.kind === 'folder');
  if (clean) for (const home of homes) if (home.result === REMOVE) Object.assign(home, lastLook(home.item, probe));
  const staying = homes.find((home) => home.result !== REMOVE) || (branch === undefined ? undefined : holders.find((holder) => scope.includes(holder)));
  if (staying) {
    for (const entry of scope) if (entry.result === REMOVE) Object.assign(entry, { result: KEEP, why: `${LABEL[staying.item.kind]} ${staying.item.name} を残すため${howTo(staying.item)}` });
  }

  if (clean) {
    for (const entry of ORDER.flatMap((kind) => scope.filter(({ item }) => item.kind === kind))) {
      if (entry.result !== REMOVE) continue;
      try {
        if (entry.item.kind === 'worktree' || entry.item.kind === 'folder') {
          const now = lastLook(entry.item, probe);
          if (now) {
            Object.assign(entry, now);
            if (homes.includes(entry)) throw new Error(now.result === ASK ? grown(entry.item.held().unique) : now.why);
            continue;
          }
        }
        remove[entry.item.kind](entry.item, repo, lookups.docker);
        removed.push(entry);
      } catch (error) {
        failed = { ...entry, error: error.message };
        break;
      }
    }
  }

  const view = ({ item, result, why, files: listed }) => ({
    kind: item.kind, name: item.name, path: item.path, branch: item.branch || undefined, worktree: item.tree && (path.relative(repo.main, item.tree).replace(/\\/g, '/') || '.'), pr: item.pr, result, why,
    files: listed || (result === ASK && item.held ? item.held().unique : undefined), more: (!listed && result === ASK && item.held && item.held().more) || undefined,
    ...(sizes.has(item) ? { bytes: sizes.get(item).bytes, lastChange: day(sizes.get(item).newest) } : {}),
  });
  const left = scope.filter((entry) => !removed.includes(entry));
  // Nobody's directories are only told of, so their size must not hold up the list.
  const sizes = new Map();
  const until = Date.now() + MEASURING;
  for (const { item } of left) if (item.kind === 'temp' && item.facts.owner === 'unknown' && (!sizes.size || Date.now() < until)) sizes.set(item, files.measure(item.path));
  const lines = report({ repo, branch, clean, scope: left, removed, failed, sizes, notes, noDocker, view });
  return {
    items: left.map(view), removed: removed.map(view), failed: failed && { ...view(failed), error: failed.error }, notes, noDocker, lines, exitCode: failed ? 1 : 0,
  };
}

const day = (time) => new Date(time).toISOString().slice(0, 10);
// Goes into a command as it is: nothing in it that a shell would read.
const plainName = (branch) => /^[\p{L}\p{N}_][\p{L}\p{N}_./-]*$/u.test(branch);
const megabytes = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)}MB`;

function report({ repo, branch, clean, scope, removed, failed, sizes, notes, noDocker, view }) {
  const lines = [`leftovers: ${repo.main}（既定の枝 ${repo.trunk}${branch ? `、名指し ${branch}` : ''}）`];
  const section = (title, entries) => {
    if (!entries.length) return;
    lines.push('', `${title}（${entries.length}）`);
    for (const entry of entries.slice(0, SHOWN)) {
      const { kind, name, pr, why, branch: of, worktree, files: listed, more } = view(entry);
      const whose = [kind !== 'branch' && of && `枝 ${of}`, worktree && `作業ツリー ${worktree}`].filter(Boolean).join('、');
      lines.push(`  ${LABEL[kind]} ${name}${whose ? `（${whose}）` : ''}: ${why}${pr ? `（PR #${pr}）` : ''}`);
      const specs = entry.result === REMOVE && kind === 'worktree' ? (entry.item.held().specs || []).length : 0;
      if (specs && !removed.includes(entry)) lines.push(`      ほかに無い設計書 ${specs} 件は、本体の同じ場所へ写してから消す`);
      if (entry.item.stop && entry.item.facts.owner === 'ours') lines.push(`      止め方: ${entry.item.stop}`);
      if (more) lines.push(...listed.map((rel) => `      ${rel}`), `      （${listed.length} 件以上。数えるのはここまで）`);
      else if (listed) lines.push(...listed.slice(0, SHOWN).map((rel) => `      ${rel}`), ...(listed.length > SHOWN ? [`      ほか ${listed.length - SHOWN} 件`] : []));
      if (kind === 'worktree' && !entry.item.facts.named && why.startsWith('終わった作業')) lines.push(plainName(of) ? `      ${CLI} leftovers --clean --branch ${of}` : '      leftovers --clean --branch に、枝の名前をシェルの引用符で囲んで渡す');
    }
    if (entries.length > SHOWN) lines.push(`  ほか ${entries.length - SHOWN} 件（--json で全部出る）`);
  };
  // What nobody can be named for is told as one line for each kind; so is what belongs to other repositories.
  const lump = (entry) => entry.result === UNKNOWN && entry.item.facts.owner !== 'ours' && (entry.item.kind === 'temp' || entry.item.kind in IN_DOCKER);
  const lumped = (owner, kind) => scope.filter((entry) => lump(entry) && entry.item.facts.owner === owner && (entry.item.kind === 'temp') === (kind === 'temp'));
  const count = (entries) => Object.keys(IN_DOCKER).map((kind) => [kind, entries.filter(({ item }) => item.kind === kind).length]).filter(([, n]) => n).map(([kind, n]) => `${LABEL[kind]} ${n}`).join('、');
  const by = (result) => scope.filter((entry) => entry.result === result && !lump(entry));

  section('消した', removed);
  if (failed) lines.push('', `止めた: ${LABEL[failed.item.kind]} ${failed.item.name} を消せなかった（${failed.error}）。直してからもう一度流すと、続きから進む`);
  // Their containers are gone, and with them what told whose these are.
  const next = failed ? scope.filter(({ item, result }) => result === REMOVE && item.ledByContainers && !scope.some((other) => other.item.kind === 'container' && other.item.tree && files.samePath(other.item.tree, item.tree))) : [];
  if (next.length) lines.push('  次からは持ち主が分からなくなるので、直したら名指しで消す:', ...next.map(({ item }) => `      docker ${item.kind} rm ${item.ref}`));
  if (!failed) section(clean ? '残っている' : '消せる。--clean で消す（使用中かは、消す直前に調べる）', by(REMOVE));
  section('聞く。オーナーが決めるまで残す', by(ASK));
  section('確かめられない。残す', by(UNKNOWN));
  section('残す', by(KEEP));

  const nobody = lumped('unknown', 'temp');
  if (nobody.length) {
    const all = [...sizes.values()];
    lines.push('', `持ち主の分からない一時フォルダ ${nobody.length} 個、${all.length < nobody.length ? `測った分（${all.length} 個）` : ''}${megabytes(all.reduce((sum, s) => sum + s.bytes, 0))}、最も新しい更新 ${day(Math.max(...all.map((s) => s.newest)))}（残す。名前は --json）`);
  }
  const unmarked = count(lumped('unknown', 'docker'));
  if (unmarked) lines.push('', `持ち主の分からない Docker のもの: ${unmarked}（残す。名前は --json。docker inspect で、使っている作業を確かめてから決める）`);
  const elsewhere = [lumped('other', 'temp').length && `一時フォルダ ${lumped('other', 'temp').length}`, count(lumped('other', 'docker'))].filter(Boolean).join('、');
  if (elsewhere) lines.push('', `ほかのリポジトリのものと、本体で起こした compose のもの: ${elsewhere}（ここでは消さない。ほかのリポジトリのものは、そこで流すと出る）`);
  if (!scope.length && !removed.length) lines.push('', branch ? `${branch} の残り物は無い` : '残り物は無い');
  if (branch) lines.push('', `ほかの作業の分は、--branch なしで出る（${CLI} leftovers）`);
  if (noDocker) lines.push('', `Docker は調べていない（${noDocker}）`);
  if (notes.length) lines.push(...notes.map((note) => `知らせ: ${note}`));
  return lines;
}

module.exports = { leftovers, LeftoversError };
