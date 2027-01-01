#!/usr/bin/env node
'use strict';

// Tries this release on copies of the products that will get it, before it is published (CONTRIBUTING.md). The products'
// own folders are only read. Not in the published package. Their names are given on the command line, not kept here.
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
  if (!options.products.length || !(options.jobs > 0)) throw new Error('give the folder of at least one product (and --jobs above 0)');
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

/** The lines of `before` (a tree of the copy) that are in no file of the same name in `after`, and that no release has. */
function lostLines(copy, before, after, known) {
  const lost = [];
  for (const file of git(copy, 'diff', '--name-only', '-z', '--no-renames', '--diff-filter=MD', before, after).split('\0').filter(Boolean)) {
    if (file === '.ai-dev-helm.json') {
      // The record of the install is written anew; what the product declares in it stays.
      const [was, is] = [before, after].map((tree) => JSON.parse(git(copy, 'show', `${tree}:${file}`)));
      for (const key of ['workflow', 'gate', 'reviewBudgetScript', 'optional', 'localSkills', 'projectName', 'tools', 'stacks']) {
        if (was[key] !== undefined && JSON.stringify(was[key]) !== JSON.stringify(is[key])) lost.push(`${file}: ${key}`);
      }
      continue;
    }
    const gone = run('git', ['cat-file', '-e', `${after}:${file}`], copy).status !== 0;
    const kept = new Set(gone ? [] : git(copy, 'show', `${after}:${file}`).split(/\r?\n/).map(same));
    for (const line of git(copy, 'show', `${before}:${file}`).split(/\r?\n/).map(same)) if (/[\p{L}\p{N}]/u.test(line) && !kept.has(line) && !known(line)) lost.push(`${file}: ${line.slice(0, 120)}`);
  }
  return lost;
}

/** The harness's commands in the installed documents, a placeholder given as a name with a gate word in it. */
function documentCommands(copy) {
  const found = new Set();
  const files = git(copy, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.md').split('\0').filter((file) => /(?:^|\/)(?:skills|shared)\/|^(?:CLAUDE|AGENTS)\.md$/.test(file));
  for (const file of files) {
    const text = fs.existsSync(path.join(copy, file)) ? fs.readFileSync(path.join(copy, file), 'utf8') : '';
    const code = [...text.matchAll(/```\w*\r?\n([\s\S]*?)```/g)].flatMap((m) => m[1].replace(/\\\r?\n\s*/g, ' ').split(/\r?\n/)).concat([...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]));
    for (const line of code.map((one) => one.replace(/\s+#\s.*$/, '').trim())) {
      if (!/^(?:npx (?:-\S+ )*(?:@crearize\/)?ai-dev-helm(?:@\S+)? [a-z]|node \.\S*(?:review-budget|owner-guard)\.cjs -?-?[a-z])/.test(line) || / install-deps\b|…|\.\.\. |\*/.test(line)) continue;
      found.add(line.replace(/ai-dev-helm@<[^<>]*>/, `ai-dev-helm@${VERSION}`).replace(/<[^<>]*>|\{[^{}]*\}/g, 'feat/push-notice').replace(/[[\]]/g, '').replace(/\s*\|\s*\S+/g, ''));
    }
  }
  return [...found];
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

function previousPackage(version, work) {
  const at = path.join(work, `previous-${version}`);
  if (fs.existsSync(path.join(at, 'package', 'package.json'))) return path.join(at, 'package');
  fs.mkdirSync(at, { recursive: true });
  const packed = run('npm', ['pack', `@crearize/ai-dev-helm@${version}`, '--silent'], at, { shell: process.platform === 'win32', env: { ...process.env, NODE_NO_WARNINGS: '1' } });
  const file = fs.readdirSync(at).find((name) => name.endsWith('.tgz'));
  if (packed.status || !file) throw new Error(`npm pack of ${version} failed: ${tail(packed.text)}`);
  const unpacked = run('tar', ['-xf', file], at);
  if (unpacked.status) throw new Error(`could not unpack ${file}: ${tail(unpacked.text)}`);
  return path.join(at, 'package');
}

function tryOne(product, { work, previous, lint }) {
  const lines = [];
  const say = (ok, what, detail = '') => lines.push(`  ${ok === null ? '--' : ok ? 'ok' : 'NG'} ${what}${detail ? `: ${detail}` : ''}`);
  const cli = path.join(ROOT, 'bin', 'cli.js');
  const copy = path.join(work, path.basename(product));
  const source = git(product, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim();
  const head = run('git', ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], product).stdout.trim() || 'refs/remotes/origin/main';
  git(work, 'clone', '-q', '--no-checkout', '--no-local', '--config', 'core.autocrlf=false', '--config', 'core.longpaths=true', slash(source), copy);
  git(copy, 'fetch', '-q', slash(source), '+refs/remotes/origin/*:refs/remotes/origin/*');
  git(copy, 'symbolic-ref', 'refs/remotes/origin/HEAD', head);
  git(copy, 'checkout', '-q', '--no-track', '-B', 'trial/upgrade', head);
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
  const installed = JSON.parse(git(copy, 'show', `${head}:.ai-dev-helm.json`)).version;
  // `upgrade` leaves a product that has this version as it is, so everything after it would be about the old files.
  if (installed === VERSION) throw new Error(`${path.basename(product)} already has ${VERSION}: give the release its version in package.json first`);
  const base = previous || previousPackage(installed, work);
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
  const gate = ['.claude/hooks', '.codex/hooks'].map((dir) => path.join(copy, dir, 'quality-gate.cjs')).find((file) => fs.existsSync(file));
  if (gate) {
    const commands = documentCommands(copy);
    const probe = run(process.execPath, ['-e', 'const g=require(process.argv[1]);const c=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(JSON.stringify(c.filter((x)=>["posix","powershell"].some((s)=>g.classify(x,{},s).decision!=="allow"))))', gate], copy, { input: JSON.stringify(commands) });
    const refused = probe.status ? null : JSON.parse(probe.stdout);
    say(refused && !refused.length, `${commands.length} commands of the documents go through the gate`, refused ? refused.slice(0, 5).join('\n      ') : tail(probe.text));
  } else say(null, 'no quality gate in this product');
  // 6
  if (lint) {
    const linted = run(lint, [], copy, { shell: true });
    say(linted.status === 0, `lint (${lint})`, linted.status ? tail(linted.text, 10) : '');
  }
  // 3
  const known = [linesOf(base), linesOf(ROOT)];
  const lost = lostLines(copy, start, done, (line) => known.some((has) => has(line)));
  say(!lost.length, 'no line of the product is lost', lost.slice(0, 12).join('\n      '));
  // 2: a file that cannot be written stops the upgrade where it stands
  const written = git(copy, 'diff', '--name-only', '-z', '--no-renames', '--diff-filter=M', start, done).split('\0').filter(Boolean);
  for (const part of [1 / 4, 1 / 2, 3 / 4]) {
    reset();
    const file = written[Math.floor(written.length * part)];
    if (!file) { say(null, 'nothing to stop at'); break; }
    const at = path.join(copy, file);
    const held = process.platform === 'win32' ? at : path.dirname(at);
    const mode = fs.statSync(held).mode;
    fs.chmodSync(held, process.platform === 'win32' ? 0o444 : 0o555);
    const stopped = upgrade();
    fs.chmodSync(held, mode);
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
  const work = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'helm-trial-'));
  // One package of the previous release serves all: it is fetched before they start together.
  const versions = new Set(options.products.map((dir) => JSON.parse(fs.readFileSync(path.join(dir, '.ai-dev-helm.json'), 'utf8')).version));
  if (!options.previous) for (const version of versions) if (version !== VERSION) previousPackage(version, work);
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
      if (code) failed += 1;
      console.log(`${code ? 'NG' : 'ok'} ${path.basename(product)} (${Math.round((Date.now() - started) / 1000)} s)\n${text.trimEnd()}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.jobs, queue.length) }, worker));
  console.log(`\n${options.products.length - failed} of ${options.products.length} ok`);
  if (options.keep) console.log(`The copies are in ${work}`);
  else fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 2; });
module.exports = { VERSION, summary, linesOf, lostLines, documentCommands, parseArgs };
