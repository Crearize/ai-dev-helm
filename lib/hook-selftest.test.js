const fs = require('fs');
const os = require('os');
const path = require('path');
const { runHookSelftest } = require('./hook-selftest');

const HOOKS = path.join(__dirname, '..', 'templates', 'hooks');
let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-selftest-proj-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function install(runtime = '.claude') {
  const target = path.join(dir, runtime, 'hooks');
  fs.mkdirSync(target, { recursive: true });
  for (const f of ['quality-gate.cjs', 'review-budget.cjs', ...(runtime === '.claude' ? ['owner-guard.cjs'] : [])]) fs.copyFileSync(path.join(HOOKS, f), path.join(target, f));
  return target;
}

test('the table stays in sync with the distributed hooks (drift detector)', () => {
  install();
  const result = runHookSelftest({ dir });
  expect(result.lines.filter((l) => l.startsWith('FAIL'))).toEqual([]);
  expect(result.exitCode).toBe(0);
  expect(result.ran).toBeGreaterThanOrEqual(20);
  // 3.8.0 (A5): owner-guard's table runs too (no settings.json here, so only the body itself).
  const guardCases = require('../templates/hooks/selftest-cases.json')['owner-guard'].length;
  expect(result.lines).toContain(`.claude/hooks/owner-guard.cjs: ${guardCases}/${guardCases} cases passed`);
}, 60000);

// 3.8.0 (A5): owner-guard answers with JSON and exit 0; a copy that refuses with exit 2 and stderr (as the other hooks
// may), or that lets everything through, fails its table.
test('Codex review and question checks exercise the shipped registrations in an isolated branch', () => {
  install('.codex');
  fs.writeFileSync(path.join(dir, '.codex', 'hooks.json'), '{}');
  require('./runtime-hooks').setupRuntimeHooks(dir, 'codex');
  const result = runHookSelftest({ dir });
  expect(result.lines.filter((l) => l.startsWith('FAIL'))).toEqual([]);
  expect(result.lines.join('\n')).toContain('.codex/hooks.json registered commands: 9/9 cases passed');
  expect(result.exitCode).toBe(0);
  expect(fs.existsSync(path.join(dir, '.git'))).toBe(false);
}, 120000);

test('an owner-guard that refuses with exit 2, or passes everything, fails the self-test', () => {
  // Break: judging owner-guard by deny/allow alone would pass a copy whose refusals the registration wrapper drops.
  const hooks = install();
  fs.writeFileSync(path.join(hooks, 'owner-guard.cjs'), 'process.stderr.write("no");process.exit(2);');
  let result = runHookSelftest({ dir });
  expect(result.exitCode).toBe(1);
  expect(result.lines).toContain('FAIL .claude/hooks/owner-guard.cjs: a header without a class is denied (expected deny, got exit 2)');
  fs.writeFileSync(path.join(hooks, 'owner-guard.cjs'), '// passes everything');
  result = runHookSelftest({ dir });
  expect(result.lines).toContain('FAIL .claude/hooks/owner-guard.cjs: Stop asking the user to run a command is blocked (expected block, got allow)');
  expect(result.lines).toContain('FAIL .claude/hooks/owner-guard.cjs: テスト passes with a notice (expected context, got allow)');
}, 120000);

test('a deliberately broken hook fails the self-test', () => {
  const hooks = install();
  fs.writeFileSync(path.join(hooks, 'quality-gate.cjs'), 'process.stdin.resume();process.stdin.on("end",()=>{});\n');
  const result = runHookSelftest({ dir });
  expect(result.exitCode).toBe(1);
  expect(result.lines.some((l) => l.startsWith('FAIL .claude/quality-gate'))).toBe(true);
}, 60000);

// 3.7.2 (rule 1 of the design "git location"; C8-P1 of the quality-check): hook-selftest runs from a product that may
// get a GIT_DIR (a git hook does). Its scratch repository and the hooks it runs there get no git location variables:
// the product's repository was re-initialised as bare before.
test('a GIT_DIR in the environment does not reach the scratch repository or the hooks', () => {
  install();
  const { spawnSync } = require('child_process');
  spawnSync('git', ['init', '-q'], { cwd: dir, encoding: 'utf8' });
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = path.join(dir, '.git');
  let result;
  try { result = runHookSelftest({ dir }); } finally { if (saved === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = saved; }
  expect(spawnSync('git', ['config', 'core.bare'], { cwd: dir, encoding: 'utf8' }).stdout.trim()).toBe('false');
  expect(result.lines.filter((l) => l.startsWith('FAIL'))).toEqual([]);
  // Rule 3: hook-selftest writes nothing in the product, so a GIT_DIR alone is told, not refused.
  expect(result.lines[0]).toMatch(/^WARNING: GIT_DIR \/ GIT_WORK_TREE: only one of them is set/);
}, 60000);

test('nothing installed is an action-required failure, not a silent pass', () => {
  const result = runHookSelftest({ dir });
  expect(result.exitCode).toBe(1);
  expect(result.lines.join('\n')).toContain('ACTION REQUIRED');
});

// 3.7.3 (U3, 40-c): a CLI older than the release the manifest records runs its own release's decision table and does
// not compare the copies, so its run is never a pass; a newer CLI (run before an upgrade) only says so.
test('a CLI older than the manifest\'s version fails with the npx command of that version; a newer one notes it', () => {
  install();
  const version = require('../package.json').version;
  const manifest = (v) => fs.writeFileSync(path.join(dir, '.ai-dev-helm.json'), `${JSON.stringify({ version: v })}\n`);
  manifest('99.0.0');
  const older = runHookSelftest({ dir });
  expect(older.lines.filter((l) => l.startsWith('FAIL'))).toEqual([]);
  expect(older.exitCode).toBe(1);
  expect(older.lines).toContain(`ACTION REQUIRED: this is @crearize/ai-dev-helm@${version}, older than the 99.0.0 recorded in .ai-dev-helm.json; its decision table is ${version}'s and the hook copies were not compared. Run npx -y @crearize/ai-dev-helm@99.0.0 hook-selftest`);
  expect(older.lines).not.toContain('hook-selftest: all cases passed');
  manifest('3.0.0');
  const newer = runHookSelftest({ dir });
  expect(newer.exitCode).toBe(0);
  expect(newer.lines).toContain(`NOTE: this is @crearize/ai-dev-helm@${version}, newer than the 3.0.0 recorded in .ai-dev-helm.json; its decision table is ${version}'s and the hook copies were not compared (run it again after upgrade).`);
  expect(newer.lines[newer.lines.length - 1]).toBe('hook-selftest: all cases passed');
  manifest(version);
  expect(runHookSelftest({ dir }).lines.filter((l) => / (older|newer) than the /.test(l))).toEqual([]);
}, 300000); // three runs of the whole table

describe('the install checks (3.7.0 C3e)', () => {
  const { checkInstall } = require('./hook-selftest');
  const { spawnSync } = require('child_process');
  const initHere = () => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'cli.js'), 'init', '--yes', '--project-name', 'p', '--tools', 'claude-code,codex', '--skills', 'project', '--stacks', ''], { cwd: dir, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
  };
  const settingsFile = () => path.join(dir, '.claude', 'settings.json');

  test('a fresh install passes, and the output names each install check that passed (3.7.1 D6)', () => {
    initHere();
    const passed = [];
    expect(checkInstall(dir, passed)).toEqual([]);
    const result = runHookSelftest({ dir });
    expect(result.exitCode).toBe(0);
    const out = result.lines.join('\n');
    expect(out).toMatch(/^ok install: \.claude\/settings\.json PreToolUse runs quality-gate\.cjs once \(its matcher reaches Bash and PowerShell/m);
    expect(out).toMatch(/^ok install: \.codex\/hooks\.json PreToolUse runs \.codex\/hooks\/quality-gate\.cjs, which exists$/m);
    expect(out).toMatch(/^ok install: \.claude\/hooks\/review-budget\.cjs equals .+'s copy$/m);
    // 3.8.0 (A5): owner-guard - its registrations once each, the copy, and its table through the registered commands.
    expect(out).toMatch(/^ok install: \.claude\/settings\.json PreToolUse runs owner-guard\.cjs once \(its matcher reaches AskUserQuestion\)$/m);
    expect(out).toMatch(/^ok install: \.claude\/settings\.json Stop runs owner-guard\.cjs once$/m);
    expect(out).toMatch(/^ok install: \.claude\/hooks\/owner-guard\.cjs equals .+'s copy$/m);
    // One case per verdict through each registration: PreToolUse deny / allow / context / the unreadable input, Stop
    // block / allow (3 巡目の中 3: a 0/0 run must not pass).
    expect(out).toMatch(/^\.claude\/settings\.json PreToolUse owner-guard \(registered command\): 4\/4 cases passed$/m);
    expect(out).toMatch(/^\.claude\/settings\.json Stop owner-guard \(registered command\): 2\/2 cases passed$/m);
    expect(fs.existsSync(path.join(dir, '.codex', 'hooks', 'owner-guard.cjs'))).toBe(true);
    // 3.11.0 (#269): command-guard - its registrations once each, the copies and its table.
    for (const event of ['PreToolUse', 'PermissionRequest']) expect(out).toContain(`ok install: .claude/settings.json ${event} runs command-guard.cjs once (its matcher reaches Bash and PowerShell`);
    for (const runtime of ['.claude', '.codex']) expect(out).toMatch(new RegExp(`^\\${runtime}/hooks/command-guard\\.cjs: (\\d+)/\\1 cases passed$`, 'm'));
    expect(out).toMatch(/^ok install: \.codex\/hooks\.json PreToolUse runs \.codex\/hooks\/command-guard\.cjs, which exists$/m);
    expect(passed.every((l) => out.includes(l))).toBe(true);
    expect(result.lines[result.lines.length - 1]).toBe('hook-selftest: all cases passed');
  }, 60000);

  test('owner-guard (3.8.0): a missing Stop registration, one whose matcher misses AskUserQuestion, and a registration that drops the refusal fail', () => {
    // Break: without these checks a product loses the guard silently (the wrapper is fail-open by design).
    initHere();
    const settings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    const isGuard = (h) => /owner-guard\.cjs/.test(h.command);
    settings.hooks.Stop = settings.hooks.Stop.filter((e) => !e.hooks.some(isGuard));
    const pre = settings.hooks.PreToolUse.find((e) => e.hooks.some(isGuard));
    pre.matcher = '^Bash$';
    fs.writeFileSync(settingsFile(), JSON.stringify(settings));
    const failures = checkInstall(dir).join('\n');
    expect(failures).toMatch(/\.claude\/settings\.json Stop runs owner-guard\.cjs 0 time\(s\), expected 1/);
    expect(failures).toMatch(/\.claude\/settings\.json PreToolUse owner-guard\.cjs: its matcher does not reach AskUserQuestion/);
    expect(runHookSelftest({ dir }).exitCode).toBe(1);
    // A product's direct registration (not the wrapper) counts, and the table runs through it too.
    pre.matcher = '^AskUserQuestion$';
    settings.hooks.Stop.push({ hooks: [{ type: 'command', command: 'node .claude/hooks/owner-guard.cjs', timeout: 10 }] });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings));
    const result = runHookSelftest({ dir });
    expect(result.lines.filter((l) => l.startsWith('FAIL'))).toEqual([]);
    expect(result.lines.join('\n')).toMatch(/^\.claude\/settings\.json Stop owner-guard \(registered command\): 2\/2 cases passed$/m);
  }, 120000);

  test('owner-guard (3.8.0): a registration that throws the body\'s output away fails through the registered command', () => {
    // Break: running the table on the body only (or 0 cases through the registration) passes a wrapper that drops
    // every refusal - Claude Code would then never see a deny or a block.
    initHere();
    const settings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    const dropping = "node -e \"const{spawnSync}=require('node:child_process');const p=require('node:path');const r=process.env.CLAUDE_PROJECT_DIR;spawnSync(process.execPath,[p.join(r,'.claude','hooks','owner-guard.cjs')],{stdio:['inherit','ignore','inherit']});process.exit(0)\"";
    for (const event of ['PreToolUse', 'Stop']) {
      for (const entry of settings.hooks[event]) for (const hook of entry.hooks) if (/owner-guard\.cjs/.test(hook.command)) hook.command = dropping;
    }
    fs.writeFileSync(settingsFile(), JSON.stringify(settings));
    expect(checkInstall(dir).join('\n')).not.toMatch(/owner-guard/); // still registered once each
    const result = runHookSelftest({ dir });
    expect(result.exitCode).toBe(1);
    expect(result.lines).toContain('FAIL .claude/settings.json PreToolUse owner-guard (registered command): a header without a class is denied (expected deny, got allow)');
    expect(result.lines).toContain('FAIL .claude/settings.json Stop owner-guard (registered command): Stop asking the user to run a command is blocked (expected block, got allow)');
    expect(result.lines.filter((l) => l.startsWith('FAIL .claude/hooks/owner-guard.cjs'))).toEqual([]); // the body itself is fine
  }, 120000);

  test('command-guard (3.11.0): a missing registration and one that misses PowerShell fail; switched off, it says so', () => {
    // Break: the wrapper is fail-open, so a product would lose the guard without a word.
    initHere();
    const settings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    const isGuard = (e) => e.hooks.some((h) => /command-guard\.cjs/.test(h.command));
    settings.hooks.PermissionRequest = settings.hooks.PermissionRequest.filter((e) => !isGuard(e));
    settings.hooks.PreToolUse.find(isGuard).matcher = '^Bash$';
    fs.writeFileSync(settingsFile(), JSON.stringify(settings));
    const failures = checkInstall(dir).join('\n');
    expect(failures).toMatch(/\.claude\/settings\.json PermissionRequest runs command-guard\.cjs 0 time\(s\), expected 1/);
    expect(failures).toMatch(/\.claude\/settings\.json PreToolUse command-guard\.cjs: its matcher does not reach Bash and PowerShell/);
    vi.stubEnv('AI_DEV_HELM_COMMAND_GUARD', 'off');
    try {
      const lines = runHookSelftest({ dir }).lines;
      expect(lines.join('\n')).toMatch(/^WARNING: AI_DEV_HELM_COMMAND_GUARD=off/m);
      expect(lines.join('\n')).not.toMatch(/^FAIL .*command-guard: /m); // the table still runs
      // on, with no command to ask: everything it would ask about is stopped, so it says so
      vi.unstubAllEnvs();
      const gitOnly = require('child_process').execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
      for (const [name, value] of Object.entries({ PATH: gitOnly, CLAUDE_CODE_EXECPATH: '', AI_DEV_HELM_GUARD_JUDGE_COMMAND: '', HOME: dir, USERPROFILE: dir })) vi.stubEnv(name, value);
      expect(runHookSelftest({ dir }).lines.join('\n')).toMatch(/^WARNING: command-guard: the claude command was not found on PATH/m);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 60000);

  test('a duplicated or missing registration fails', () => {
    initHere();
    expect(checkInstall(dir)).toEqual([]);
    const settings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    settings.hooks.PreToolUse.push(settings.hooks.PreToolUse.find((e) => e.hooks.some((h) => /quality-gate/.test(h.command))));
    settings.hooks.PostToolUse = [];
    fs.writeFileSync(settingsFile(), JSON.stringify(settings));
    const failures = checkInstall(dir).join('\n');
    expect(failures).toMatch(/PreToolUse runs quality-gate\.cjs 2 time\(s\)/);
    expect(failures).toMatch(/PostToolUse runs review-budget\.cjs 0 time\(s\)/);
  });

  test('a Codex registration running a missing file, an edited hook copy and differing skill copies fail', () => {
    initHere();
    fs.rmSync(path.join(dir, '.codex', 'hooks', 'review-budget.cjs'));
    fs.appendFileSync(path.join(dir, '.claude', 'hooks', 'quality-gate.cjs'), '\n// local patch\n');
    const manifestFile = path.join(dir, '.ai-dev-helm.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    fs.writeFileSync(manifestFile, JSON.stringify({ ...manifest, skillTargets: { project: ['a/skills', 'b/skills'] } }));
    fs.mkdirSync(path.join(dir, 'a', 'skills', 'x'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'b', 'skills', 'x'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'a', 'skills', 'x', 'SKILL.md'), 'one\n');
    fs.writeFileSync(path.join(dir, 'b', 'skills', 'x', 'SKILL.md'), 'two\n');
    const failures = checkInstall(dir).join('\n');
    expect(failures).toMatch(/runs \.codex\/hooks\/review-budget\.cjs, which does not exist/);
    expect(failures).toMatch(/\.claude\/hooks\/quality-gate\.cjs differs/);
    expect(failures).toMatch(/skill copies of "project" differ between a\/skills and b\/skills \(x\/SKILL\.md\)/);
    fs.writeFileSync(path.join(dir, 'b', 'skills', 'x', 'SKILL.md'), 'one\n');
    const passed = [];
    checkInstall(dir, passed);
    expect(passed).toContain('ok install: skill copies of "project" are the same in a/skills and b/skills');
  });

  test('skill copies skip managed link excludes and still compare product .gitignore files', () => {
    const targets = ['.claude/skills', 'copy/skills'];
    fs.writeFileSync(path.join(dir, '.ai-dev-helm.json'), JSON.stringify({ skillTargets: { project: targets } }));
    for (const root of targets) {
      const skill = path.join(dir, root, 'helper');
      fs.mkdirSync(skill, { recursive: true });
      fs.writeFileSync(path.join(skill, 'SKILL.md'), 'same skill\n');
    }
    const ignore = path.join(dir, targets[0], '.gitignore');
    fs.writeFileSync(ignore, '# ai-dev-helm: local skill links\n/.gitignore\n/project\n');
    expect(checkInstall(dir)).toEqual([]);

    fs.writeFileSync(ignore, '# product rules\n/product\n');
    expect(checkInstall(dir)).toContain('FAIL install: skill copies of "project" differ between .claude/skills and copy/skills (.gitignore)');
  });

  test('Codex context-handoff (3.7.1): registered once on each of its three events, running a file that exists', () => {
    initHere();
    const codexFile = path.join(dir, '.codex', 'hooks.json');
    const codex = JSON.parse(fs.readFileSync(codexFile, 'utf8'));
    expect(fs.existsSync(path.join(dir, '.codex', 'hooks', 'context-handoff.cjs'))).toBe(true);
    delete codex.hooks.PreCompact;
    codex.hooks.Stop.push(codex.hooks.Stop[0]);
    fs.writeFileSync(codexFile, JSON.stringify(codex));
    fs.rmSync(path.join(dir, '.codex', 'hooks', 'context-handoff.cjs'));
    const failures = checkInstall(dir).join('\n');
    expect(failures).toMatch(/\.codex\/hooks\.json PreCompact runs context-handoff\.cjs 0 time\(s\), expected 1/);
    expect(failures).toMatch(/\.codex\/hooks\.json Stop runs context-handoff\.cjs 2 time\(s\), expected 1/);
    expect(failures).toMatch(/runs \.codex\/hooks\/context-handoff\.cjs, which does not exist/);
    expect(failures).not.toMatch(/SessionStart runs context-handoff/);
  });

  test('3.7.2 (G2): the Codex gate registration of 3.3.0-3.7.1 (fail-open) fails; the 3.7.2 one passes and says so', () => {
    initHere();
    const { hookCommand, failOpenCodexGates } = require('./runtime-hooks');
    const passed = [];
    expect(checkInstall(dir, passed)).toEqual([]);
    expect(passed).toContain('ok install: .codex/hooks.json PreToolUse quality-gate.cjs registration stops the command when the gate cannot run');
    const codexFile = path.join(dir, '.codex', 'hooks.json');
    const codex = JSON.parse(fs.readFileSync(codexFile, 'utf8'));
    const [old] = [...failOpenCodexGates({}).keys()];
    const entry = codex.hooks.PreToolUse.find((e) => e.hooks.some((h) => h.command === hookCommand('codex', 'quality-gate.cjs')));
    entry.hooks[0].command = old;
    fs.writeFileSync(codexFile, JSON.stringify(codex));
    expect(checkInstall(dir).join('\n')).toMatch(/\.codex\/hooks\.json PreToolUse runs quality-gate\.cjs through the 3\.3\.0-3\.7\.1 wrapper, which lets the command through when the gate cannot run; run npx @crearize\/ai-dev-helm upgrade, then trust the hook again in Codex/);
    // A product's own command is not judged.
    entry.hooks[0].command = 'node .codex/hooks/quality-gate.cjs';
    fs.writeFileSync(codexFile, JSON.stringify(codex));
    expect(checkInstall(dir)).toEqual([]);
  });

  // 3.7.3 (#241, C1): a product's own fail-open Codex gate registration (the 3.3.0 wrapper of another gate file) is a
  // warning, not a failure (upgrade leaves it as it is); review-budget's is neither (44-5).
  test('3.7.3 (C1): a product\'s own 3.3.0-wrapper Codex gate registration is a WARNING install: line and does not fail', () => {
    initHere();
    const { hookCommand, LEGACY_CLAUDE_COMMANDS } = require('./runtime-hooks');
    const [ownGate] = LEGACY_CLAUDE_COMMANDS['quality-gate.cjs'];
    const [ownReview] = LEGACY_CLAUDE_COMMANDS['review-budget.cjs'];
    expect(ownGate).toContain("p.join(r,'.claude','hooks','quality-gate.cjs')");
    const codexFile = path.join(dir, '.codex', 'hooks.json');
    const codex = JSON.parse(fs.readFileSync(codexFile, 'utf8'));
    const index = codex.hooks.PreToolUse.findIndex((e) => e.hooks.some((h) => h.command === hookCommand('codex', 'quality-gate.cjs')));
    codex.hooks.PreToolUse[index].hooks[0].command = ownGate;
    for (const event of ['PreToolUse', 'PostToolUse']) {
      for (const e of codex.hooks[event]) for (const h of e.hooks) if (h.command === hookCommand('codex', 'review-budget.cjs')) h.command = ownReview;
    }
    fs.writeFileSync(codexFile, JSON.stringify(codex));
    const warned = [];
    expect(checkInstall(dir, [], warned)).toEqual([]);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatch(new RegExp(`^WARNING install: \\.codex/hooks\\.json PreToolUse\\[${index}\\]\\.hooks\\[0\\] runs \\.claude/hooks/quality-gate\\.cjs through the 3\\.3\\.0 wrapper, which lets the command through when the gate cannot run`));
    expect(warned[0]).toMatch(/same position/);
    const result = runHookSelftest({ dir });
    expect(result.lines).toContain(warned[0]);
    expect(result.exitCode).toBe(0);
    expect(result.lines[result.lines.length - 1]).toBe('hook-selftest: all cases passed');
  }, 60000);
});
