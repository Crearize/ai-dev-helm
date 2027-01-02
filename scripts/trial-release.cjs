#!/usr/bin/env node
'use strict';

// Tries this release on copies of the products that will get it, before it is published (CONTRIBUTING.md). The products'
// own folders are only read, and not fetched: fetch them first. Not in the published package. Their names are given on
// the command line, not kept here. The copies have LF line ends, whatever the real work tree has.
//
//   node scripts/trial-release.cjs [--previous <unpacked package>] [--lint "<command>"] [--jobs 4] [--keep] <product>...
//
// For each product (exit 1 when any line says NG):
//   1 upgrade, --verify and hook-selftest end with 0, and a second upgrade changes nothing
//   2 an upgrade that was stopped on its way, run again, ends the same as one that was not
//   3 no line that only the product has is lost
//   4 the commands the documents tell to run go through the installed quality gate
//   5 `leftovers` on the real folder (a list; nothing is removed): what it keeps of integrated work, beside the previous release
//   6 --lint, when given, ends with 0 in the copy
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const { fetchPackage } = require('../lib/render');
const { declaredHooks } = require('../lib/runtime-hooks');

const ROOT = path.join(__dirname, '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const slash = (p) => p.replace(/\\/g, '/');
const run = (command, args, cwd, options = {}) => {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, timeout: 15 * 60 * 1000, ...options });
  return { ...result, status: result.status === null ? 1 : result.status, text: `${result.stdout || ''}${result.stderr || ''}${result.error ? result.error.message : ''}` };
};
const git = (cwd, ...args) => {
  const result = run('git', ['-c', 'core.autocrlf=false', '-c', 'core.longpaths=true', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=trial', '-c', 'user.email=trial@example.com', ...args], cwd);
  if (result.status) throw new Error(`git ${args.join(' ')}: ${result.text.trim().slice(0, 300)}`);
  return result.stdout;
};
const tail = (text, lines = 6) => text.trim().split(/\r?\n/).slice(-lines).join('\n      ');

function parseArgs(argv) {
  const options = { products: [], jobs: 4, previous: null, lint: null, keep: false, one: null };
  for (let i = 0; i < argv.length; i += 1) {
    const name = /^--(previous|lint|jobs|one)$/.exec(argv[i]);
    if (name) {
      if (argv[i + 1] === undefined) throw new Error(`${argv[i]} needs a value`);
      options[name[1]] = argv[i += 1];
    } else if (argv[i] === '--keep') options.keep = true;
    else if (argv[i].startsWith('-')) throw new Error(`unknown option ${argv[i]}`);
    else options.products.push(path.resolve(argv[i]));
  }
  options.jobs = Number(options.jobs);
  if (!options.products.length || !(Number.isInteger(options.jobs) && options.jobs > 0)) throw new Error('give the folder of at least one product (and --jobs of 1 or more)');
  const names = options.products.map((dir) => path.basename(dir).toLowerCase());
  if (new Set(names).size < names.length) throw new Error('two products have the same folder name, which their copies would share: try them one by one');
  return options;
}

/** Every line the package has or writes: the exact ones, and a pattern for each with a placeholder in it. */
function linesOf(packageRoot) {
  const exact = new Set();
  const patterns = [];
  for (const dir of ['templates', 'skills', 'stacks', 'shared', 'configs', 'lib', 'bin']) {
    const at = path.join(packageRoot, dir);
    if (!fs.existsSync(at)) continue;
    for (const entry of fs.readdirSync(at, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || entry.name.endsWith('.test.js')) continue;
      for (const line of fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8').split(/\r?\n/).map(same)) {
        exact.add(line);
        if (/\{\{[^{}]+\}\}/.test(line) && line.replace(/\{\{[^{}]+\}\}/g, '').length > 2) {
          patterns.push(new RegExp(`^${line.split(/\{\{[^{}]+\}\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`));
        }
      }
    }
  }
  return (line) => exact.has(line) || patterns.some((pattern) => pattern.test(line));
}
const same = (line) => line.trim().replace(/,$/, '');

/** What an upgrade writes in the manifest. The rest is the product's. */
const WRITTEN = ['version', 'upgradedFrom', 'appliedAt', 'complete', 'layoutRead', 'files', 'pending', 'resolved'];

/** The lines of `before` (a tree of the copy) that are in no file of the same name in `after`, and that no release has. */
function lostLines(copy, before, after, known) {
  const lost = [];
  for (const file of git(copy, 'diff', '--name-only', '-z', '--no-renames', '--diff-filter=MD', before, after).split('\0').filter(Boolean)) {
    if (file === '.ai-dev-helm.json') {
      // The record of the install is written anew; what the product declares in it stays.
      const [was, is] = [before, after].map((tree) => JSON.parse(git(copy, 'show', `${tree}:${file}`)));
      for (const key of Object.keys(was)) if (!WRITTEN.includes(key) && JSON.stringify(was[key]) !== JSON.stringify(is[key])) lost.push(`${file}: ${key}`);
      continue;
    }
    const gone = run('git', ['cat-file', '-e', `${after}:${file}`], copy).status !== 0;
    const left = new Map(); // how many times each line is still there
    for (const line of gone ? [] : git(copy, 'show', `${after}:${file}`).split(/\r?\n/).map(same)) left.set(line, (left.get(line) || 0) + 1);
    for (const line of git(copy, 'show', `${before}:${file}`).split(/\r?\n/).map(same)) {
      if (!/[\p{L}\p{N}]/u.test(line) || known(line)) continue;
      if (left.get(line)) left.set(line, left.get(line) - 1); else lost.push(`${file}: ${line.slice(0, 120)}`);
    }
  }
  return lost;
}

/** The harness's commands in a document. A placeholder (<…>, {…}) is given as a name with a gate word in it, and the optional part ([…]) is given too. */
function commandsOf(text) {
  const code = [...text.matchAll(/```\w*\r?\n([\s\S]*?)```/g)].flatMap((m) => m[1].replace(/\\\r?\n\s*/g, ' ').split(/\r?\n/)).concat([...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]));
  return code.map((line) => line.replace(/\s+#\s.*$/, '').trim())
    .filter((line) => /^(?:cd \S+ && )?(?:npx (?:-\S+ )*(?:@crearize\/)?ai-dev-helm(?:@\S+)? [a-z]|node \S*(?:review-budget|owner-guard)\.cjs -?-?[a-z])/.test(line) && !/…|\.\.\. /.test(line))
    // `*` is no simple form, whatever the command: with a gate word in that path, name the files one by one.
    .map((line) => line.replace(/ai-dev-helm@<[^<>]*>/, `ai-dev-helm@${VERSION}`).replace(/<[^<>]*>(?=\/\*)/, 'x').replace(/<[^<>]*>|\{[^{}]*\}/g, 'feat/push-notice').replace(/[[\]]/g, '').replace(/\s*\|\s*\S+/g, ''));
}

/** Those of the documents an install has: the skills, documents/development/, and the two at the root. */
function documentCommands(copy) {
  const files = git(copy, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.md').split('\0')
    .filter((file) => /(?:^|\/)skills\/|^documents\/development\/|^(?:CLAUDE|AGENTS)\.md$/.test(file) && fs.existsSync(path.join(copy, file)));
  return [...new Set(files.flatMap((file) => commandsOf(fs.readFileSync(path.join(copy, file), 'utf8'))))];
}

/** The quality gate the product runs: the one it declares, or an installed copy. */
function gateOf(copy) {
  const { declared } = declaredHooks(JSON.parse(fs.readFileSync(path.join(copy, '.ai-dev-helm.json'), 'utf8')));
  return [declared['quality-gate.cjs'], ...['.claude', '.codex', '.cursor'].map((dir) => `${dir}/hooks/quality-gate.cjs`)].filter(Boolean).map((file) => path.join(copy, file)).find((file) => fs.existsSync(file));
}

/** The commands the gate does not let through, or why it could not be asked. */
function refusedBy(gate, commands) {
  const source = 'const g=require(process.argv[1]);const c=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(JSON.stringify(c.filter((x)=>["posix","powershell"].some((s)=>g.classify(x,{},s).decision!=="allow"))))';
  const probe = run(process.execPath, ['-e', source, gate], path.dirname(gate), { input: JSON.stringify(commands) });
  try { return probe.status ? { error: tail(probe.text) } : { refused: JSON.parse(probe.stdout) }; } catch { return { error: `no answer: ${tail(probe.text)}` }; }
}

/** What `leftovers` keeps of finished work, by reason. */
function leftovers(cli, product) {
  const started = Date.now();
  const result = run(process.execPath, [cli, 'leftovers', '--json', '--dir', product], product, { env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  const seconds = Math.round((Date.now() - started) / 1000);
  let list;
  try { list = JSON.parse(result.stdout); } catch { return { failed: true, text: `exit ${result.status}, no list: ${tail(result.text, 2)}` }; }
  return { failed: result.status === 2, text: `${seconds} s; ${summary(list)}` };
}

/** How many would go, and why the others of this product stay. What is not merged, or nobody's, is left out: no release may take it. */
function summary({ items }) {
  const own = items.filter(({ kind }) => ['worktree', 'branch', 'temp'].includes(kind));
  const counts = {};
  for (const { kind, result, why } of own) {
    if (result === 'remove' || /^(?:統合していない|まだコミットの無い枝|持ち主が分からない|ほかのリポジトリのもの)/.test(why)) continue;
    const reason = `${kind} ${why.replace(/[:：（].*$/s, '').slice(0, 60)}`;
    counts[reason] = (counts[reason] || 0) + 1;
  }
  const kept = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([reason, n]) => `${reason} ${n}`);
  return `${own.filter(({ result }) => result === 'remove').length} would go; kept: ${kept.join(' / ') || 'none'}`;
}

/** The branch a product is tried on, and whether its clone says so. */
function headOf(product) {
  const named = run('git', ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], product).stdout.trim();
  return { named: Boolean(named), head: named || 'refs/remotes/origin/main' };
}
const manifestAt = (dir, head) => JSON.parse(git(dir, 'show', `${head}:.ai-dev-helm.json`));

function tryOne(product, { work, previous, lint }) {
  const lines = [];
  const say = (ok, what, detail = '') => lines.push(`  ${ok === null ? '--' : ok ? 'ok' : 'NG'} ${what}${detail ? `: ${detail}` : ''}`);
  const cli = path.join(ROOT, 'bin', 'cli.js');
  const copy = path.join(work, path.basename(product));
  const source = git(product, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim();
  const { named, head } = headOf(product);
  git(work, 'clone', '-q', '--no-checkout', '--no-local', '--config', 'core.autocrlf=false', '--config', 'core.longpaths=true', slash(source), copy);
  git(copy, 'fetch', '-q', slash(source), '+refs/remotes/origin/*:refs/remotes/origin/*');
  git(copy, 'config', 'remote.origin.pushurl', 'a-trial-copy-sends-nothing'); // a copy that is kept still names the real folder
  git(copy, 'symbolic-ref', 'refs/remotes/origin/HEAD', head);
  git(copy, 'checkout', '-q', '--no-track', '-B', 'trial/upgrade', head);
  say(null, `a copy of ${head.replace('refs/remotes/', '')}${named ? '' : ' (origin/HEAD is not set)'}`, git(copy, 'log', '-1', '--format=%h of %cs').trim());
  const start = git(copy, 'rev-parse', 'HEAD^{tree}').trim();
  const snapshot = () => {
    // The time of the run is the one thing that differs between two that end the same.
    const manifest = path.join(copy, '.ai-dev-helm.json');
    fs.writeFileSync(manifest, fs.readFileSync(manifest, 'utf8').replace(/("appliedAt": )"[^"]*"/, '$1""'));
    git(copy, 'add', '-A');
    return git(copy, 'write-tree').trim();
  };
  const reset = () => {
    git(copy, 'reset', '-q', '--hard', head);
    git(copy, 'clean', '-fdxq');
  };
  const manifest = manifestAt(copy, head);
  const installed = manifest.version;
  // `upgrade` leaves a product that has this version as it is, so everything after it would be about the old files.
  if (installed === VERSION) throw new Error(`${path.basename(product)} already has ${VERSION}: give the release its version in package.json first`);
  const base = previous || fetchPackage(installed);
  const helm = (...args) => run(process.execPath, [cli, ...args, '--dir', copy], copy);
  const upgrade = () => helm('upgrade', '--base-dir', base);

  // 1
  const first = upgrade();
  say(first.status === 0, `upgrade from ${installed}`, first.status ? tail(first.text, 12) : '');
  const done = snapshot();
  const verify = helm('upgrade', '--verify', '--base-dir', base);
  say(verify.status === 0, 'upgrade --verify', verify.status ? tail(verify.text, 12) : '');
  const selftest = helm('hook-selftest');
  say(selftest.status === 0, 'hook-selftest', selftest.status ? selftest.text.split(/\r?\n/).filter((line) => /FAIL/.test(line)).slice(0, 6).join('\n      ') || tail(selftest.text) : '');
  const again = upgrade();
  const twice = snapshot();
  say(again.status === 0 && twice === done, 'a second upgrade changes nothing', twice === done ? '' : git(copy, 'diff', '--stat', done, twice).trim().split('\n').slice(-6).join('\n      '));
  // 4, on the upgraded copy
  const gate = gateOf(copy);
  if (gate) {
    const commands = documentCommands(copy);
    const { refused, error } = refusedBy(gate, commands);
    say(!error && !refused.length, `${commands.length} commands of the documents go through the gate`, error || refused.slice(0, 5).join('\n      '));
  } else say(null, 'no quality gate in this product');
  // 6
  if (lint) {
    const linted = run(lint, [], copy, { shell: true });
    say(linted.status === 0, `lint (${lint})`, linted.status ? tail(linted.text, 10) : '');
  }
  // 3
  const known = [linesOf(base), linesOf(ROOT)];
  // The documents name a declared budget script, and the folders of `skillTargets`, where the package names its own.
  const own = declaredHooks(manifest).declared['review-budget.cjs'];
  const asReleased = (line) => ['.claude', '.codex', '.cursor'].flatMap((dir) => {
    const hooks = own ? line.replaceAll(own, `${dir}/hooks/review-budget.cjs`) : line;
    return [hooks, ...Object.keys(manifest.skillTargets || {}).map((tree) => hooks.replace(/\.(?:claude|codex|cursor|agents)\/skills\/(?!project\/|superpowers\/)/g, `${dir}/skills/${tree}/`))];
  });
  const lost = lostLines(copy, start, done, (line) => known.some((has) => has(line) || asReleased(line).some(has)));
  say(!lost.length, 'no line of the product is lost', lost.slice(0, 12).join('\n      '));
  // 2: a file that cannot be written stops the upgrade where it stands
  const written = git(copy, 'diff', '--name-only', '-z', '--no-renames', '--diff-filter=M', start, done).split('\0').filter(Boolean);
  for (const part of [1 / 4, 1 / 2, 3 / 4]) {
    reset();
    const file = written[Math.floor(written.length * part)];
    if (!file) { say(null, 'nothing to stop at'); break; }
    const at = path.join(copy, file);
    const { mode } = fs.statSync(at);
    fs.chmodSync(at, 0o444);
    const stopped = upgrade();
    fs.chmodSync(at, mode);
    if (stopped.status === 0) { say(false, `the upgrade was to stop at ${file}, and did not (root may write anything: run this as another user)`); continue; }
    const finished = upgrade();
    const result = snapshot();
    say(finished.status === 0 && result === done, `stopped at ${file} (exit ${stopped.status}), then run again: the same end`, finished.status ? tail(finished.text, 8) : result === done ? '' : git(copy, 'diff', '--stat', done, result).trim().split('\n').slice(-6).join('\n      '));
  }
  // 5
  const now = leftovers(cli, product);
  say(!now.failed, 'leftovers, this release', now.text);
  const was = path.join(base, 'bin', 'cli.js');
  const old = fs.existsSync(path.join(base, 'node_modules')) ? leftovers(was, product) : { text: 'the previous package has no dependencies beside it' };
  say(null, 'leftovers, the one before', old.text);
  return lines;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.one) { // one product, in a process of its own
    const lines = [];
    try { lines.push(...tryOne(options.products[0], { work: options.one, previous: options.previous, lint: options.lint })); } catch (error) { lines.push(`  NG ${error.stack}`); }
    console.log(lines.join('\n'));
    process.exitCode = lines.some((line) => /^ {2}NG /.test(line)) ? 1 : 0;
    return;
  }
  const versions = new Set(options.products.map((dir) => manifestAt(dir, headOf(dir).head).version));
  const work = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'helm-trial-'));
  try { await tryAll(options, versions, work); } finally {
    if (options.keep) console.log(`The copies are in ${work}`);
    else fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function tryAll(options, versions, work) {
  process.env.AI_DEV_HELM_CACHE_DIR = path.join(work, 'cache'); // what the upgrades render goes with the copies
  fs.mkdirSync(process.env.AI_DEV_HELM_CACHE_DIR, { mode: 0o700 });
  // One package of the previous release serves all: it is fetched before they start together.
  if (!options.previous) for (const version of versions) if (version !== VERSION) fetchPackage(version);
  const queue = [...options.products];
  let failed = 0;
  const worker = async () => {
    for (let product = queue.shift(); product; product = queue.shift()) {
      const args = [__filename, '--one', work, ...(options.previous ? ['--previous', path.resolve(options.previous)] : []), ...(options.lint ? ['--lint', options.lint] : []), product];
      const started = Date.now();
      const { code, text } = await new Promise((resolve) => {
        const child = spawn(process.execPath, args, { windowsHide: true });
        let out = '';
        for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { out += data; });
        child.on('close', (status) => resolve({ code: status, text: out }));
      });
      if (code !== 0) failed += 1; // null: it was killed
      console.log(`${code !== 0 ? 'NG' : 'ok'} ${path.basename(product)} (${Math.round((Date.now() - started) / 1000)} s)\n${text.trimEnd()}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.jobs, queue.length) }, worker));
  console.log(`\n${options.products.length - failed} of ${options.products.length} ok`);
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 2; });
module.exports = { VERSION, summary, linesOf, lostLines, commandsOf, documentCommands, gateOf, refusedBy, parseArgs };
