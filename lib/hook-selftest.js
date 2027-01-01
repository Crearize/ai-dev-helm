'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { scratchGitEnv, gitLocationProblem } = require('./utils');
const { writeOwner } = require('./leftovers/owner');
const { isGeneratedSkillIgnore } = require('./link-skills');

const CASES_FILE = path.join(__dirname, '..', 'templates', 'hooks', 'selftest-cases.json');
const HOOK_FILES = { 'quality-gate': 'quality-gate.cjs', 'review-budget': 'review-budget.cjs', 'command-guard': 'command-guard.cjs' };


// The harness's Cursor gate registrations in .cursor/hooks.json (3.7.1, D4).
function cursorGateEntries(projectDir) {
  const { isCursorGate } = require('./runtime-hooks');
  const cursor = readJson(path.join(projectDir, '.cursor', 'hooks.json'));
  const list = cursor && cursor.hooks && Array.isArray(cursor.hooks.beforeShellExecution) ? cursor.hooks.beforeShellExecution : [];
  return list.filter((e) => e && isCursorGate(e.command));
}
function decide(stdout) {
  try {
    const out = JSON.parse(stdout);
    if (out.decision === 'block' || (out.hookSpecificOutput && out.hookSpecificOutput.permissionDecision === 'deny')) return 'deny';
  } catch { /* empty or non-JSON stdout means no objection */ }
  return 'allow';
}
// 3.8.0（A5）: owner-guard の判定は 4 通り。deny（PreToolUse の差し戻し）・block（Stop の差し戻し）・context（通して
// 注意）・allow（何も出さない）。差し戻しは JSON を出して exit 0 で返す約束なので、exit 0 以外は判定にしない。
function decideOwnerGuard(run) {
  if (run.error || run.status !== 0) return `exit ${run.error ? run.error.message : run.status}`;
  const text = (run.stdout || '').trim();
  if (!text) return 'allow';
  let out;
  try { out = JSON.parse(text); } catch { return 'not JSON'; }
  const specific = out && out.hookSpecificOutput;
  if (specific && specific.permissionDecision === 'deny') return 'deny';
  if (out && out.decision === 'block') return 'block';
  if (specific && typeof specific.additionalContext === 'string' && specific.additionalContext) return 'context';
  return 'allow';
}
// 3.7.1 (D4): Cursor reads only an explicit `permission`; anything else is a gate that does not speak Cursor's output.
function decideCursor(stdout) {
  try {
    const out = JSON.parse(stdout);
    if (out && (out.permission === 'allow' || out.permission === 'deny')) return out.permission;
  } catch { /* falls through */ }
  return 'no Cursor output';
}

// A throwaway repo on a feature branch with a code commit and an origin/main ref, so the
// gates see an ordinary unreviewed feature branch (no .quality-check-passed flag).
// 3.7.1 (D6): main is one commit ahead of origin/main, so "push to main" has something to send - a declared gate that
// judges what a push sends (an adopter's) decides it as a real push. The distributed hook decides the same either way.
// 3.7.2 (rule 1, utils.scratchGitEnv): the scratch repository and the hooks run there get no variable pointing git at a
// repository - with an inherited GIT_DIR, `git init` re-initialised the product's repository as bare (C8-P1).
function makeScratchRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-hook-selftest-'));
  const g = (...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: dir, stdio: 'ignore', env: scratchGitEnv() });
  g('init', '-q', '-b', 'main');
  writeOwner(dir, { kind: 'hook-selftest' });
  fs.writeFileSync(path.join(dir, 'app.js'), '1\n');
  g('add', '.');
  g('commit', '-q', '-m', 'init');
  g('update-ref', 'refs/remotes/origin/main', 'HEAD');
  fs.writeFileSync(path.join(dir, 'main.js'), '2\n');
  g('add', '.');
  g('commit', '-q', '-m', 'main ahead of origin/main');
  g('checkout', '-q', '-b', 'feat/x');
  fs.writeFileSync(path.join(dir, 'code.js'), 'x\n');
  g('add', '.');
  g('commit', '-q', '-m', 'code');
  return dir;
}

const readJson = (file) => { try { return require('./utils').readJsonFile(file); } catch { return null; } };
const lf = (buf) => buf.toString('utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');

/**
 * 3.7.0 (C3e): the install itself - (1) each harness hook registered once in .claude/settings.json, (2) Codex's gate
 * and review-budget (and context-handoff on its three events, 3.7.1) registered once and running a file that exists, (3) the hook copies equal to this release's
 * (when the product records this release), (4) multiple copies of a skill tree (skillTargets) equal to each other.
 * Replaces the products' own checks of the same things. Returns failure lines; 3.7.1 (D6): each check that passed
 * is added to `passed` ("ok install: ..."), so the output shows what was checked. 3.7.3 (C1): what is told but not
 * failed is added to `warned` ("WARNING install: ...").
 */
function checkInstall(projectDir, passed = [], warned = []) {
  const { CODEX_REVIEW_TOOLS, CODEX_QUESTION_TOOLS, calledHook, calledPath, declaredHooks, distributedCopiesCalled, matcherReaches, HANDOFF_EVENTS, HANDOFF_FILE, OWNER_GUARD_EVENTS, OWNER_GUARD_FILE, COMMAND_GUARD_EVENTS, COMMAND_GUARD_FILE, CODEX_HANDOFF_EVENTS, CLAUDE_GATE_TOOLS, cursorGateTarget, failOpenCodexGates, ownFailOpenCodexGates } = require('./runtime-hooks');
  const failures = [];
  const manifest = readJson(path.join(projectDir, '.ai-dev-helm.json')) || {};
  // C3h: gate.script / reviewBudgetScript - the registrations of the declared file count as that hook's, and the
  // distributed copy is not compared for it.
  const { declared, errors } = declaredHooks(manifest);
  for (const error of errors) failures.push(`FAIL install: .ai-dev-helm.json ${error}`);
  const count = (json, event, name) => ((json && json.hooks && json.hooks[event]) || [])
    .flatMap((entry) => (entry && Array.isArray(entry.hooks) ? entry.hooks : []))
    .map((hook) => calledHook(hook && hook.command, declared)).filter((c) => c && c.file === name);
  // ...and under a matcher that reaches the tools it guards (a registration under "NoSuchTool" runs nothing).
  const reaching = (json, event, name, tools) => ((json && json.hooks && json.hooks[event]) || [])
    .filter((entry) => (tools.any ? tools.any.some((tool) => matcherReaches(entry && entry.matcher, tool)) : tools.every((tool) => matcherReaches(entry && entry.matcher, tool))))
    .flatMap((entry) => (entry && Array.isArray(entry.hooks) ? entry.hooks : []))
    .map((hook) => calledHook(hook && hook.command, declared)).filter((c) => c && c.file === name).length;
  const once = (label, json, event, name, tools) => {
    const n = count(json, event, name).length;
    if (n !== 1) failures.push(`FAIL install: ${label} ${event} runs ${name} ${n} time(s), expected 1`);
    else if (tools && reaching(json, event, name, tools) !== 1) failures.push(`FAIL install: ${label} ${event} ${name}: its matcher does not reach ${(tools.any || tools).join(tools.any ? ' or ' : ' and ')}`);
    else passed.push(`ok install: ${label} ${event} runs ${name} once${tools ? ` (its matcher reaches ${(tools.any || tools).join(tools.any ? ' or ' : ' and ')})` : ''}`);
  };
  const claude = readJson(path.join(projectDir, '.claude', 'settings.json'));
  if (claude) {
    once('.claude/settings.json', claude, 'PreToolUse', 'quality-gate.cjs', [...CLAUDE_GATE_TOOLS]);
    once('.claude/settings.json', claude, 'PreToolUse', 'review-budget.cjs', { any: ['Agent', 'Task'] });
    once('.claude/settings.json', claude, 'PostToolUse', 'review-budget.cjs');
    for (const { event } of HANDOFF_EVENTS) once('.claude/settings.json', claude, event, HANDOFF_FILE);
    // 3.8.0 (A5): owner-guard on PreToolUse (reaching AskUserQuestion) and Stop.
    for (const { event } of OWNER_GUARD_EVENTS) once('.claude/settings.json', claude, event, OWNER_GUARD_FILE, event === 'PreToolUse' ? ['AskUserQuestion'] : undefined);
    // 3.11.0 (#269): command-guard on PreToolUse and PermissionRequest.
    for (const { event } of COMMAND_GUARD_EVENTS) once('.claude/settings.json', claude, event, COMMAND_GUARD_FILE, ['Bash', 'PowerShell']);
  }
  const codex = readJson(path.join(projectDir, '.codex', 'hooks.json'));
  const installedTools = Array.isArray(manifest.tools) ? manifest.tools : [];
  if (!codex && installedTools.includes('codex')) failures.push('FAIL install: missing or invalid .codex/hooks.json');
  // readJson goes past the mark; Codex does not.
  if (codex && fs.readFileSync(path.join(projectDir, '.codex', 'hooks.json'), 'utf8').startsWith('\uFEFF')) failures.push('FAIL install: .codex/hooks.json starts with a byte order mark, so Codex runs none of its hooks (save it as UTF-8 without one)');
  if (!claude && installedTools.includes('claude-code')) failures.push('FAIL install: missing or invalid .claude/settings.json');
  if (codex) {
    once('.codex/hooks.json', codex, 'PreToolUse', 'quality-gate.cjs', ['Bash']);
    for (const event of ['PreToolUse', 'PostToolUse']) once('.codex/hooks.json', codex, event, 'review-budget.cjs', CODEX_REVIEW_TOOLS);
    once('.codex/hooks.json', codex, 'PreToolUse', OWNER_GUARD_FILE, CODEX_QUESTION_TOOLS);
    once('.codex/hooks.json', codex, 'Stop', OWNER_GUARD_FILE);
    once('.codex/hooks.json', codex, 'PreToolUse', COMMAND_GUARD_FILE, ['Bash']);
    // 3.7.2 (G2): the gate's registration fails closed - a released fail-open wrapper (3.3.0-3.7.1) lets a command
    // through in Codex when the gate cannot run. A product's own command is not judged here.
    const failOpen = failOpenCodexGates(declared);
    const current = new Set(failOpen.values());
    for (const hook of ((codex.hooks && codex.hooks.PreToolUse) || []).flatMap((entry) => (entry && Array.isArray(entry.hooks) ? entry.hooks : []))) {
      if (!hook || typeof hook.command !== 'string') continue;
      if (failOpen.has(hook.command)) failures.push('FAIL install: .codex/hooks.json PreToolUse runs quality-gate.cjs through the 3.3.0-3.7.1 wrapper, which lets the command through when the gate cannot run; run npx @crearize/ai-dev-helm upgrade, then trust the hook again in Codex (at its start - Hooks need review - or in /hooks)');
      else if (current.has(hook.command)) passed.push('ok install: .codex/hooks.json PreToolUse quality-gate.cjs registration stops the command when the gate cannot run');
    }
    // 3.7.3 (C1): a product's own registration in the same fail-open wrapper is told, not failed - upgrade leaves it
    // as it is (the owner's call: warn, do not replace), and a product's CI does not start failing on it.
    for (const own of ownFailOpenCodexGates(codex, declared)) {
      warned.push(`WARNING install: .codex/hooks.json ${own.at} runs ${own.path} through the 3.3.0 wrapper, which lets the command through when the gate cannot run (git missing, the file missing, a crash). upgrade does not change a registration the product wrote: replace its command in the same position with the fail-closed wrapper of the same file (upgrade --plan --record <file> writes it out), then trust the hook again in Codex (at its start - Hooks need review - or in /hooks)`);
    }
    // 3.7.1 (D5): context-handoff on Codex's three events.
    for (const { event } of CODEX_HANDOFF_EVENTS) once('.codex/hooks.json', codex, event, HANDOFF_FILE);
    for (const event of ['PreToolUse', 'PostToolUse', ...CODEX_HANDOFF_EVENTS.map((item) => item.event)]) {
      for (const name of ['quality-gate.cjs', 'review-budget.cjs', HANDOFF_FILE, OWNER_GUARD_FILE, COMMAND_GUARD_FILE]) {
        for (const c of count(codex, event, name)) {
          if (!fs.existsSync(path.join(projectDir, ...calledPath(c).split('/')))) failures.push(`FAIL install: .codex/hooks.json runs ${calledPath(c)}, which does not exist`);
          else passed.push(`ok install: .codex/hooks.json ${event} runs ${calledPath(c)}, which exists`);
        }
      }
    }
  }
  // 3.7.1 (D4): Cursor's gate - registered once, fail-closed, with a gate file for its wrapper to run. Asked for where
  // `upgrade` registers it (`tools` has cursor) or where a harness registration is there to check; a product's own
  // .cursor/hooks.json without cursor in `tools` is not the harness's (upgrade does not register there either).
  const entries = cursorGateEntries(projectDir);
  const cursorTool = Array.isArray(manifest.tools) && manifest.tools.includes('cursor');
  if (cursorTool || entries.length > 0) {
    if (entries.length !== 1) failures.push(`FAIL install: .cursor/hooks.json beforeShellExecution runs quality-gate.cjs ${entries.length} time(s), expected 1`);
    else if (entries[0].failClosed !== true || entries[0].matcher !== undefined) failures.push('FAIL install: .cursor/hooks.json beforeShellExecution quality-gate.cjs is not failClosed: true without a matcher');
    // 3.7.2 (C5-M1): a check that passed says so, as the other registrations' do.
    else passed.push('ok install: .cursor/hooks.json beforeShellExecution runs quality-gate.cjs once (failClosed: true, no matcher)');
    const target = cursorGateTarget(projectDir, declared['quality-gate.cjs'] || null);
    if (!target) failures.push('FAIL install: .cursor/hooks.json finds no quality-gate.cjs to run (gate.script, .claude/hooks, .codex/hooks or .cursor/hooks)');
    else passed.push(`ok install: .cursor/hooks.json runs ${target}, which exists`);
  }
  const copiesCalled = distributedCopiesCalled({ claude, codex }, declared);
  const version = require('../package.json').version;
  if (manifest.version === version) {
    for (const runtime of ['.claude', '.codex', '.cursor']) {
      for (const file of ['quality-gate.cjs', 'review-budget.cjs', HANDOFF_FILE, OWNER_GUARD_FILE, COMMAND_GUARD_FILE]) {
        // A declared hook's distributed copy is compared only while a registration still runs it (cycle 1).
        if (declared[file] && !copiesCalled.has(`${runtime}/hooks/${file}`)) continue;
        const copy = path.join(projectDir, runtime, 'hooks', file);
        if (!fs.existsSync(copy)) continue;
        if (lf(fs.readFileSync(copy)) !== lf(fs.readFileSync(path.join(__dirname, '..', 'templates', 'hooks', file)))) {
          failures.push(`FAIL install: ${runtime}/hooks/${file} differs from ${version}'s copy (upgrade, or resolve the pending conflict)`);
        } else passed.push(`ok install: ${runtime}/hooks/${file} equals ${version}'s copy`);
      }
    }
  }
  const targets = manifest.skillTargets && typeof manifest.skillTargets === 'object' ? manifest.skillTargets : {};
  const { skillRoots, plainDirectory } = require('./skill-targets');
  const validated = [];
  try {
    for (const tree of Object.keys(targets)) {
      if (!['project', 'superpowers'].includes(tree)) throw new Error('unknown tree');
      const list = skillRoots(manifest, tree);
      for (const root of list) plainDirectory(projectDir, root);
      if (list.length > 1) validated.push([tree, list]);
    }
  } catch {
    failures.push('FAIL install: invalid skillTargets or a directory outside this worktree');
    return failures;
  }
  for (const [tree, list] of validated) {
    const listing = (root) => {
      const out = new Map();
      const walk = (d, rel) => {
        if (!plainDirectory(projectDir, rel ? root + '/' + rel : root)) return;
        const entries = fs.readdirSync(d, { withFileTypes: true });
        for (const e of entries) {
          const r = rel ? `${rel}/${e.name}` : e.name;
          if (e.isDirectory()) walk(path.join(d, e.name), r);
          else if (e.isFile()) {
            const content = fs.readFileSync(path.join(d, e.name));
            if (!isGeneratedSkillIgnore(`${root}/${r}`, content)) out.set(r, lf(content));
          }
        }
      };
      walk(path.join(projectDir, root), '');
      return out;
    };
    let copies;
    try { copies = list.map(listing); }
    catch {
      failures.push('FAIL install: unsafe or unreadable directory within skillTargets');
      continue;
    }
    const [first, ...rest] = copies;
    rest.forEach((other, i) => {
      const differ = [...new Set([...first.keys(), ...other.keys()])].filter((k) => first.get(k) !== other.get(k));
      if (differ.length) failures.push(`FAIL install: skill copies of "${tree}" differ between ${list[0]} and ${list[i + 1]} (${differ.slice(0, 3).join(', ')}${differ.length > 3 ? ', ...' : ''})`);
      else passed.push(`ok install: skill copies of "${tree}" are the same in ${list[0]} and ${list[i + 1]}`);
    });
  }
  return failures;
}

/**
 * 3.7.3 (U3, 40-c): this CLI against the release the manifest records. An older CLI runs its own release's decision
 * table and compares no hook copies (checkInstall compares them for its own release only), so its run is never a pass
 * (`older`: an ACTION REQUIRED line). A newer one - run before an upgrade - is only noted (`note`). A version that is
 * not a plain release number is not echoed into a command line.
 */
function cliVersionCheck(manifest) {
  const recorded = manifest && typeof manifest.version === 'string' ? manifest.version : null;
  const version = require('../package.json').version;
  if (!recorded || recorded === version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(recorded)) return {};
  const what = `its decision table is ${version}'s and the hook copies were not compared`;
  if (!require('./render').versionAtLeast(version, recorded)) {
    return { older: `ACTION REQUIRED: this is @crearize/ai-dev-helm@${version}, older than the ${recorded} recorded in .ai-dev-helm.json; ${what}. Run npx -y @crearize/ai-dev-helm@${recorded} hook-selftest` };
  }
  return { note: `NOTE: this is @crearize/ai-dev-helm@${version}, newer than the ${recorded} recorded in .ai-dev-helm.json; ${what} (run it again after upgrade).` };
}

/**
 * 3.8.0（A5）: owner-guard の判定表。本体（.claude/hooks/owner-guard.cjs）を直接起動して全件を流し、.claude/settings.json
 * に登録したコマンド（PreToolUse・Stop）の形でも、判定ごとに 1 件ずつ流す（登録のラッパーは本体の終了コードを
 * 捨てるので、ラッパーを通しても JSON の差し戻し・注意・通過がそのまま届くことを見る）。延長の事例（`reviewState`）のために、使い捨ての
 * リポジトリにブランチを作り、配布の review-budget で状態を作る（below: quality 1/5 巡、reached: quality 1/1 巡、
 * design-last: quality 1/5 の後に design 1/1、production-last: quality 1/1 の後に production 1/5、mutation-last:
 * quality 2/5 の後に mutation 1/1、plan-last: quality 1/5 の後に plan 1/3）。
 * 事例を流す間はブランチを切り替えるので、ほかのフックの事例の後に呼ぶ。返り値は { failed, ran }。
 */
function runOwnerGuardCases(projectDir, scratch, cases, lines) {
  const script = path.join(projectDir, '.claude', 'hooks', 'owner-guard.cjs');
  if (!fs.existsSync(script)) {
    lines.push('owner-guard: not installed (.claude/hooks/owner-guard.cjs); skipped');
    return { failed: 0, ran: 0 };
  }
  const { calledHook, calledPath, matcherReaches, OWNER_GUARD_FILE } = require('./runtime-hooks');
  const env = scratchGitEnv();
  const git = (...args) => execFileSync('git', args, { cwd: scratch, stdio: 'ignore', env });
  const budget = path.join(__dirname, '..', 'templates', 'hooks', 'review-budget.cjs');
  // 状態ごとのブランチと、その順に予約する巡（[フェーズ, ロール, --limit]）。判定は最後に予約した巡のフェーズで行う。
  const STATES = {
    below: [['quality', 'integrated-reviewer', null]],
    reached: [['quality', 'integrated-reviewer', '1']],
    'design-last': [['quality', 'integrated-reviewer', null], ['design', 'document-reviewer', '1']],
    'production-last': [['quality', 'integrated-reviewer', '1'], ['production', 'integrated-reviewer', null]],
    // plan・mutation はオーナーの判断を待たないので、その後でも quality の上限の内の延長は差し戻す。
    'mutation-last': [['quality', 'integrated-reviewer', null], ['quality', 'verification-reviewer', null], ['mutation', 'falsification-qa', '1']],
    'plan-last': [['quality', 'integrated-reviewer', null], ['plan', 'document-reviewer', null]],
  };
  const branches = { none: 'feat/x' };
  for (const [state, rounds] of Object.entries(STATES)) {
    branches[state] = `review/${state}`;
    git('checkout', '-q', '-b', branches[state], 'feat/x');
    for (const [phase, role, limit] of rounds) {
      const made = spawnSync(process.execPath, [budget, 'begin', '--phase', phase, '--roles', role, ...(limit ? ['--limit', limit] : [])], { cwd: scratch, encoding: 'utf8', env });
      if (made.status !== 0) throw new Error(`owner-guard: could not prepare the review state (${state}): ${made.stderr}`);
    }
  }
  // 登録したコマンド: PreToolUse は AskUserQuestion に届くもの、Stop はすべて。
  const settings = readJson(path.join(projectDir, '.claude', 'settings.json'));
  const registered = (event) => (((settings && settings.hooks && settings.hooks[event]) || []))
    .filter((entry) => entry && (event !== 'PreToolUse' || matcherReaches(entry.matcher, 'AskUserQuestion')))
    .flatMap((entry) => (Array.isArray(entry.hooks) ? entry.hooks : []))
    .filter((hook) => { const called = hook && calledHook(hook.command); return Boolean(called && called.file === OWNER_GUARD_FILE); })
    .map((hook) => hook.command);
  const runners = [{ label: '.claude/hooks/owner-guard.cjs', run: (input) => spawnSync(process.execPath, [script], { cwd: scratch, input, encoding: 'utf8', timeout: 30000, env }) }];
  // ラッパー（node -e "…"）はそのソースを、導入先が直接書いた登録（node .claude/hooks/owner-guard.cjs 等）は、その
  // 登録が走らせるファイルを node で起動する（シェルの違い（$CLAUDE_PROJECT_DIR の展開）で判定を変えないため）。
  for (const event of ['PreToolUse', 'Stop']) {
    for (const command of registered(event)) {
      const wrapper = /^\s*node(?:\.exe)?\s+-e\s+"([^"]*)"\s*$/.exec(command);
      const args = wrapper ? ['-e', wrapper[1]] : [path.join(projectDir, ...calledPath(calledHook(command)).split('/'))];
      runners.push({
        label: `.claude/settings.json ${event} owner-guard (registered command)`,
        event,
        run: (input) => spawnSync(process.execPath, args, { cwd: scratch, input, encoding: 'utf8', timeout: 30000, env: { ...env, CLAUDE_PROJECT_DIR: projectDir } }),
      });
    }
  }
  let failed = 0;
  let ran = 0;
  // ブランチは変わるときだけ切り替える（事例ごとに git を起動しない）。
  let current = null;
  const switchTo = (name) => { if (name !== current) { git('checkout', '-q', name); current = name; } };
  for (const runner of runners) {
    // 登録の形では、その登録の出来事の事例のうち、判定（deny・allow・context・block）と読めない入力の組ごとに
    // 最初の 1 件だけを流す（見るのはラッパーが本体の JSON と exit 0 をそのまま通すかで、判定の全件は本体で流す。
    // 全件を 3 通りの形で流すと、hook-selftest を何度も呼ぶテストが負荷の高い環境で時間を超えたため）。
    const seen = new Set();
    const list = cases.filter((c) => {
      if (!runner.event) return true;
      if (((c.event && c.event.hook_event_name) || 'PreToolUse') !== runner.event) return false;
      const kind = `${c.expect}:${c.raw !== undefined}`;
      if (seen.has(kind)) return false;
      seen.add(kind);
      return true;
    });
    let bad = 0;
    for (const c of list) {
      switchTo(branches[c.reviewState || 'none']);
      const input = c.raw !== undefined ? c.raw : JSON.stringify({ cwd: scratch, hook_event_name: 'PreToolUse', ...c.event });
      const got = decideOwnerGuard(runner.run(input));
      ran += 1;
      if (got !== c.expect) {
        bad += 1;
        lines.push(`FAIL ${runner.label}: ${c.name} (expected ${c.expect}, got ${got})`);
      }
    }
    failed += bad;
    lines.push(`${runner.label}: ${list.length - bad}/${list.length} cases passed`);
  }
  return { failed, ran };
}

// Replay the exact shipped registrations in a throwaway repository. Never evaluate a
// product's inline shell command or write reservations into a real worktree.
function runCodexRegistrations(projectDir, scratch, lines) {
  const config = readJson(path.join(projectDir, '.codex', 'hooks.json'));
  const { hookCommand, matcherReaches } = require('./runtime-hooks');
  const result = { failed: 0, ran: 0 };
  if (!config?.hooks) return result;
  const hooks = path.join(scratch, '.codex', 'hooks');
  const opts = { cwd: scratch, encoding: 'utf8', timeout: 30000, env: scratchGitEnv() };
  const install = (name, events) => {
    const command = hookCommand('codex', name);
    const source = path.join(projectDir, '.codex', 'hooks', name);
    if (!events.every((event) => config.hooks[event]?.some((e) => e.hooks?.some((h) => h.command === command))) ||
        !fs.existsSync(source) || lf(fs.readFileSync(source)) !== lf(fs.readFileSync(path.join(__dirname, '..', 'templates', 'hooks', name)))) {
      lines.push('WARNING .codex/hooks.json ' + name + ': registered-command replay unavailable (custom, missing or different version)');
      return null;
    }
    fs.mkdirSync(hooks, { recursive: true });
    fs.copyFileSync(source, path.join(hooks, name));
    return (event, expected) => {
      const payload = { cwd: scratch, hook_event_name: 'PreToolUse', session_id: 'selftest', tool_use_id: 'probe-' + result.ran, ...event };
      const group = config.hooks[payload.hook_event_name].find((e) => e.hooks?.some((h) => h.command === command));
      const matched = !payload.tool_name || matcherReaches(group.matcher, payload.tool_name);
      const run = matched && spawnSync(process.execPath, ['-e', command.slice(9, -1)], { ...opts, input: JSON.stringify(payload) });
      const got = run ? decideOwnerGuard(run) : 'not matched';
      result.ran++;
      if (got !== expected || run.stderr?.trim()) {
        result.failed++;
        lines.push('FAIL .codex/hooks.json ' + name + ' ' + (payload.tool_name || payload.hook_event_name) +
          ' expected ' + expected + ', got ' + got + (run.stderr ? ' with diagnostics' : ''));
      }
    };
  };
  const guard = install('owner-guard.cjs', ['PreToolUse', 'Stop']);
  if (guard) {
    const ask = (title) => ({ tool_name: 'request_user_input_async', tool_input: { questions: [{ title }] } });
    guard(ask('A と B のどちらにしますか？'), 'deny');
    guard(ask('設計：この設計で進めてもよいですか？'), 'allow');
    guard({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'この設計で進めてもよいですか？' }, 'block');
  }
  const check = install('review-budget.cjs', ['PreToolUse', 'PostToolUse']);
  if (check) {
    const role = 'integrated-reviewer';
    const spawn = (task_name) => ({ tool_name: 'collaborationspawn_agent', tool_input: { task_name } });
    check(spawn('explore_files'), 'allow');
    check(spawn('helm_review_' + '0'.repeat(32) + '_integrated_reviewer'), 'deny');
    // Keep feat/x free of reservations for the Claude 'none' cases below.
    execFileSync('git', ['checkout', '-q', '-b', 'review/codex'], { cwd: scratch, env: opts.env });
    const run = spawnSync(process.execPath, [path.join(hooks, 'review-budget.cjs'), 'begin', '--phase', 'quality', '--roles', role], opts);
    let name;
    try { name = JSON.parse(run.stdout).task_names[role]; } catch { /* reported below */ }
    if (!name) {
      result.failed++;
      result.ran++;
      lines.push('FAIL .codex/hooks.json review-budget.cjs could not reserve a role in the temporary repository');
    } else {
      const call = { ...spawn(name), tool_use_id: 'accepted' };
      check(call, 'allow');
      check({ ...call, hook_event_name: 'PostToolUse', tool_response: { agent_id: 'probe-target' } }, 'allow');
      check(spawn(name), 'deny');
      check({ tool_name: 'collaboration.followup_task', tool_input: { target: 'probe-target', message: 'Continue' } }, 'deny');
    }
    execFileSync('git', ['checkout', '-q', 'feat/x'], { cwd: scratch, env: opts.env });
  }
  if (result.ran) lines.push('.codex/hooks.json registered commands: ' + (result.ran - result.failed) + '/' + result.ran + ' cases passed');
  return result;
}

function runHookSelftest({ dir = process.cwd() } = {}) {
  const projectDir = path.resolve(dir);
  const cases = JSON.parse(fs.readFileSync(CASES_FILE, 'utf8'));
  const lines = [];
  // Rule 3: told, not refused (hook-selftest writes nothing in the product).
  const locationProblem = gitLocationProblem(null);
  if (locationProblem) lines.push(`WARNING: ${locationProblem}`);
  if (process.env.AI_DEV_HELM_COMMAND_GUARD === 'off') lines.push('WARNING: AI_DEV_HELM_COMMAND_GUARD=off: command-guard is switched off in this environment');
  else {
    const { judgeProgram } = require('../templates/hooks/command-guard.cjs');
    for (const [agent, at] of [['claude', '.claude'], ['codex', '.codex']]) {
      if (fs.existsSync(path.join(projectDir, at, 'hooks', 'command-guard.cjs')) && !judgeProgram(agent)) lines.push(`WARNING: command-guard: the ${agent} command was not found on PATH, so in ${at} what it would ask another AI about is stopped`);
    }
  }
  const cliVersion = cliVersionCheck(readJson(path.join(projectDir, '.ai-dev-helm.json')));
  if (cliVersion.note) lines.push(cliVersion.note);
  let failed = 0;
  let ran = 0;
  const scratch = makeScratchRepo();
  try {
    // C3h: a hook the manifest declares (gate.script / reviewBudgetScript) gets the same decision table.
    const hooks = require('./runtime-hooks');
    const { declared } = hooks.declaredHooks(readJson(path.join(projectDir, '.ai-dev-helm.json')));
    // ...and so does a distributed copy a registration still runs next to the declared file (cycle 1).
    const copiesCalled = hooks.distributedCopiesCalled({
      claude: readJson(path.join(projectDir, '.claude', 'settings.json')),
      codex: readJson(path.join(projectDir, '.codex', 'hooks.json')),
    }, declared);
    for (const [hook, file] of Object.entries(HOOK_FILES)) {
      const copies = ['.claude', '.codex']
        .map((runtime) => ({ runtime, label: `${runtime}/hooks/${file}`, script: path.join(projectDir, runtime, 'hooks', file) }))
        .filter((c) => fs.existsSync(c.script) && (!declared[file] || copiesCalled.has(c.label)));
      const installed = declared[file]
        ? [{ runtime: declared[file], label: declared[file], script: path.join(projectDir, ...declared[file].split('/')) }, ...copies]
        : copies;
      if (!installed.length) {
        lines.push(`${hook}: not installed (.claude/hooks/${file} or .codex/hooks/${file}); skipped`);
        continue;
      }
      if (declared[file] && !fs.existsSync(installed[0].script)) {
        lines.push(`FAIL ${declared[file]}: declared in .ai-dev-helm.json (${hook === 'quality-gate' ? 'gate.script' : 'reviewBudgetScript'}) but not found`);
        failed += 1;
        ran += 1;
        continue;
      }
      for (const { runtime, label, script } of installed) {
        let bad = 0;
        // 3.7.1 (D6): a case may also accept another decision from a declared file (`declaredAlso`): an unreadable
        // payload is fail-open in the distributed hook, and fail-closed is the safer side for a product's own gate.
        const isDeclared = Boolean(declared[file]) && label === declared[file];
        for (const c of cases[hook]) {
          const input = c.raw !== undefined ? c.raw : JSON.stringify({ cwd: scratch, hook_event_name: 'PreToolUse', ...(c.event || { tool_name: 'Bash', tool_input: { command: c.command } }) });
          // command-guard: its cases need no AI, and its records stay in the scratch repository.
          const env = hook === 'command-guard' ? { ...scratchGitEnv(), AI_DEV_HELM_GUARD_DIR: path.join(scratch, '.git', 'command-guard'), AI_DEV_HELM_COMMAND_GUARD: '' } : scratchGitEnv();
          const run = spawnSync(process.execPath, [script], { cwd: scratch, input, encoding: 'utf8', timeout: 30000, env });
          const got = decide(run.stdout || '');
          ran += 1;
          if (got !== c.expect && !(isDeclared && c.declaredAlso === got)) {
            bad += 1;
            lines.push(`FAIL ${runtime}/${hook}: ${c.name} (expected ${c.expect}, got ${got}${run.error ? `; ${run.error.message}` : ''})`);
          }
        }
        failed += bad;
        lines.push(`${label}: ${cases[hook].length - bad}/${cases[hook].length} cases passed`);
      }
    }
    // 3.7.1 (D4): the gate Cursor's wrapper would run, through Cursor's input and output (`cursor` argument). The
    // cases with an `event` are another tool's payload (Monitor) and are not Cursor's.
    const manifest = readJson(path.join(projectDir, '.ai-dev-helm.json')) || {};
    if ((Array.isArray(manifest.tools) && manifest.tools.includes('cursor')) || cursorGateEntries(projectDir).length > 0) {
      const target = hooks.cursorGateTarget(projectDir, declared['quality-gate.cjs'] || null);
      if (target) {
        const list = cases['quality-gate'].filter((c) => c.event === undefined);
        // As for the other runtimes: a declared gate may also answer a case's `declaredAlso` (fail-closed).
        const isDeclared = Boolean(declared['quality-gate.cjs']) && target === declared['quality-gate.cjs'];
        let bad = 0;
        for (const c of list) {
          const input = c.raw !== undefined ? c.raw : JSON.stringify({ hook_event_name: 'beforeShellExecution', command: c.command, cwd: scratch });
          const run = spawnSync(process.execPath, [path.join(projectDir, ...target.split('/')), 'cursor'], { cwd: scratch, input, encoding: 'utf8', timeout: 30000, env: scratchGitEnv() });
          const got = decideCursor(run.stdout || '');
          ran += 1;
          if (got !== c.expect && !(isDeclared && c.declaredAlso === got)) {
            bad += 1;
            lines.push(`FAIL cursor/quality-gate (${target}): ${c.name} (expected ${c.expect}, got ${got}${run.error ? `; ${run.error.message}` : ''})`);
          }
        }
        failed += bad;
        lines.push(`cursor -> ${target}: ${list.length - bad}/${list.length} cases passed`);
      }
    }
    const registered = runCodexRegistrations(projectDir, scratch, lines);
    failed += registered.failed;
    ran += registered.ran;
    // 3.8.0 (A5): owner-guard (Claude Code), the hook itself and its registered commands. Run last: it switches
    // the scratch repository's branch for the review-state cases.
    const guard = runOwnerGuardCases(projectDir, scratch, cases['owner-guard'], lines);
    failed += guard.failed;
    ran += guard.ran;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  if (!ran) {
    lines.push(`ACTION REQUIRED: no installed hook found; run \`npx -y @crearize/ai-dev-helm@${require('../package.json').version} init\` (or harness-upgrade) first.`);
    return { lines, exitCode: 1, failed, ran };
  }
  const passed = [];
  const warned = [];
  const install = checkInstall(projectDir, passed, warned);
  lines.push(...passed, ...warned, ...install);
  failed += install.length;
  if (failed) lines.push(`ACTION REQUIRED: ${failed} check(s) failed; the installed hooks differ from the distributed ones. Update them (npx @crearize/ai-dev-helm upgrade).`);
  if (cliVersion.older) lines.push(cliVersion.older);
  else if (!failed) lines.push('hook-selftest: all cases passed');
  return { lines, exitCode: failed || cliVersion.older ? 1 : 0, failed, ran };
}

module.exports = { runHookSelftest, checkInstall };
