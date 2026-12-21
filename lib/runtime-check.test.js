'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { runRuntimeCheck } = require('./runtime-check');
const { setupRuntimeHooks } = require('./runtime-hooks');
const { codexHookHash } = require('./codex-trust');
const { linkSkills } = require('./link-skills');
const version = require('../package.json').version;
let root, main, work, probe;
const write = (dir, file, content) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), typeof content === 'string' ? content : JSON.stringify(content));
};
const git = (...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=test', '-c', 'commit.gpgsign=false', ...args], { cwd: main, stdio: 'ignore' });
const skill = 'skills/project/demo/SKILL.md';
const manifest = { version, tools: ['codex'] };
function response(dir) {
  const file = path.join(main, '.codex/hooks.json');
  const hooks = Object.entries(JSON.parse(fs.readFileSync(file)).hooks).flatMap(([event, groups]) =>
    groups.flatMap((g) => g.hooks.map((h) => ({
      eventName: event[0].toLowerCase() + event.slice(1), sourcePath: file, source: 'project', enabled: true,
      trustStatus: 'trusted', currentHash: codexHookHash(event, g.matcher, h),
    }))));
  return { version: '0.179.0', hooks: { cwd: dir, hooks, errors: [] },
    skills: { cwd: dir, skills: [{ name: 'demo', scope: 'repo', path: path.join(dir, skill), enabled: true }], errors: [] },
    config: { approval_policy: 'on-request', sandbox_mode: 'workspace-write', project_doc_max_bytes: 65536 },
    models: ['gpt-6.3-astra', 'gpt-6.2-sol'].map((model) => ({ model, supportedReasoningEfforts: (model === 'gpt-6.3-astra' ? ['xhigh', 'max'] : ['low', 'medium', 'high']).map((reasoningEffort) => ({ reasoningEffort })) })),
  };
}
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'helm-runtime-check ')));
  main = path.join(root, 'main');
  work = path.join(root, 'linked');
  write(main, '.ai-dev-helm.json', manifest);
  write(main, 'AGENTS.md', 'a'.repeat(33000));
  write(main, skill, '---\nname: demo\ndescription: Test\n---\n');
  write(main, '.codex/hooks.json', {});
  fs.mkdirSync(path.join(main, '.codex/hooks'));
  fs.copyFileSync(path.resolve(__dirname, '../templates/hooks/quality-gate.cjs'), path.join(main, '.codex/hooks/quality-gate.cjs'));
  setupRuntimeHooks(main, 'codex');
  git('init', '-b', 'main');
  git('add', '.');
  git('commit', '-m', 'test');
  git('worktree', 'add', '-b', 'feature', work);
  for (const dir of [main, work]) expect(linkSkills({ dir }).exitCode).toBe(0);
  probe = async (dir) => response(dir);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const run = (opts) => runRuntimeCheck({ dir: work, probe, ...opts });
test('reports loaded scope, thresholds and unverified execution without writing project files', async () => {
  for (const dir of [main, work]) {
    const r = await run({ dir });
    expect(r.lines.join('\n')).toMatch(/33000.*32768.*65536/);
    expect(r.lines.join('\n')).toContain('session: unverified');
    expect(r.exitCode, r.lines.join('\n')).toBe(0);
  }
  git('diff', '--exit-code');
});
test('keeps line breaks in the worktree path returned by Git', async () => {
  const dir = path.join(root, 'linked\npart');
  git('worktree', 'add', '-b', 'marked', dir);
  expect(linkSkills({ dir }).exitCode).toBe(0);
  const result = await run({ dir });
  expect(result.exitCode, result.lines.join('\n')).toBe(0);
});
test('reports missing xhigh even when Astra max is available', async () => {
  const state = response(work);
  state.models[0].supportedReasoningEfforts = [{ reasoningEffort: 'max' }];
  const result = await run({ probe: async () => state });
  expect(result.exitCode).toBe(1);
  expect(result.lines.join('\n')).toContain('unavailable: gpt-6.3-astra xhigh. Do not silently downgrade.');
});
test.skipIf(process.platform !== 'linux')('checks Codex hook trust using the requested worktree spelling', async () => {
  const alias = path.join(root, 'linked-alias');
  fs.symlinkSync(work, alias, 'dir');
  const codex = path.join(root, 'bin/codex');
  write(root, 'bin/codex', `#!/usr/bin/env node
const readline = require('node:readline');
const state = ${JSON.stringify(response(work))};
const replies = {
  initialize: () => ({ userAgent: 'helm_runtime/' + state.version }),
  'config/read': () => ({ config: state.config }),
  'hooks/list': ({ cwds: [cwd] }) => ({ data: [{ ...state.hooks, cwd,
    hooks: state.hooks.hooks.map((hook) => ({ ...hook,
      trustStatus: cwd === state.hooks.cwd ? 'trusted' : 'untrusted',
    })),
  }] }),
  'skills/list': () => ({ data: [state.skills] }),
  'model/list': () => ({ data: state.models }),
};
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id) console.log(JSON.stringify({ id, result: replies[method](params) }));
});
`);
  fs.chmodSync(codex, 0o755);
  vi.stubEnv('PATH', path.dirname(codex) + path.delimiter + process.env.PATH);
  try {
    const direct = await runRuntimeCheck({ dir: work });
    expect(direct.exitCode, direct.lines.join('\n')).toBe(0);
    const throughAlias = await runRuntimeCheck({ dir: alias });
    expect(throughAlias.exitCode, throughAlias.lines.join('\n')).toBe(1);
    expect(throughAlias.lines.join('\n')).toContain('hook missing, changed, disabled or untrusted');
  } finally {
    vi.unstubAllEnvs();
  }
});
test('rejects both directions of version skew and missing or different hook bodies', async () => {
  for (const dir of [main, work]) {
    write(dir, '.ai-dev-helm.json', { ...manifest, version: '3.5.0' });
    expect((await run()).exitCode).toBe(1);
    write(dir, '.ai-dev-helm.json', manifest);
  }
  write(work, '.codex/hooks/owner-guard.cjs', '// stale');
  expect((await run()).lines.join('\n')).toMatch(/owner-guard.cjs/);
  fs.unlinkSync(path.join(work, '.codex/hooks/owner-guard.cjs'));
  expect((await run()).exitCode).toBe(1);
});
test('rejects wrong roots, stale hashes, unavailable models, missing hooks, disabled skills and unrelated sources', async () => {
  for (const alter of [
    (r) => { r.hooks.cwd = main; }, (r) => { r.skills.cwd = main; },
    (r) => { r.hooks.hooks[0].enabled = false; }, (r) => { r.hooks.hooks[1].trustStatus = 'untrusted'; },
    (r) => { r.hooks.hooks[0].currentHash = 'sha256:stale'; }, (r) => { r.hooks.hooks.pop(); },
    (r) => { r.hooks.hooks[0].sourcePath = path.join(work, '.codex/hooks.json'); },
    (r) => { r.skills.skills[0].name = 'other'; },
    (r) => { r.skills.skills.push({ ...r.skills.skills[0], path: path.join(main, skill) }); },
    (r) => { r.skills.skills[0].enabled = false; }, (r) => { r.skills.skills[0].path = path.join(main, skill); },
    (r) => { r.skills.errors.push({ message: 'PRIVATE' }); }, (r) => { r.models[0].supportedReasoningEfforts.pop(); },
  ]) {
    const r = await run({ probe: async (dir) => { const s = response(dir); alter(s); return s; } });
    expect(r.exitCode, String(alter)).toBe(1);
    expect(r.lines.join('\n')).not.toContain('PRIVATE');
  }
});
test('reads only an explicitly selected rollout and never displays its conversation', async () => {
  const session = path.join(root, 'rollout.jsonl');
  const save = (cwd) => write(root, 'rollout.jsonl', [
    { type: 'session_meta', payload: { cwd, cli_version: '0.179.0' } },
    { type: 'turn_context', payload: { cwd, approval_policy: 'never', sandbox_policy: { type: 'danger-full-access' } } },
    { type: 'compacted', payload: {} },
    { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ text: '[context-handoff] 直前のコンパクトの前の会話の記録です（会話記録からプログラムで抜き出したもの。要約ではありません）。\n記録の全文: PRIVATE.md\n' }] } },
  ].map((r) => JSON.stringify(r)).join('\n'));
  save(work);
  const r = await run({ session });
  expect(r.exitCode).toBe(1);
  expect(r.lines.join('\n')).toMatch(/never.*danger-full-access/);
  expect(r.lines.join('\n')).toContain('handoff: 1/1');
  expect(r.lines.join('\n')).not.toContain('PRIVATE');
  save(main);
  expect((await run({ session })).lines.join('\n')).toMatch(/session.*root/);
  expect((await run({ probe: async () => { throw Error('PRIVATE'); } })).exitCode).toBe(2);
});
test('does not probe a Claude-only checkout', async () => {
  write(work, '.ai-dev-helm.json', { ...manifest, tools: ['claude-code'] });
  write(main, '.ai-dev-helm.json', { ...manifest, tools: ['claude-code'] });
  for (const dir of [main, work]) fs.unlinkSync(path.join(dir, '.codex/hooks.json'));
  const result = await run({ probe: async () => { throw Error('not expected'); } });
  expect(result.lines.join('\n')).toContain('NOT APPLICABLE');
});

test('a mention by the user is not evidence of an injected handoff', async () => {
  const session = path.join(root, 'rollout.jsonl');
  write(root, 'rollout.jsonl', [
    { type: 'session_meta', payload: { cwd: work, cli_version: '0.179.0' } },
    { type: 'turn_context', payload: { cwd: work, approval_policy: 'on-request', sandbox_policy: { type: 'workspace-write' } } },
    { type: 'compacted', payload: {} },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: 'Why is [context-handoff] missing?' }] } },
  ].map((x) => JSON.stringify(x)).join('\n'));
  const result = await run({ session });
  expect(result.lines.join('\n')).toContain('handoff: 0/1');
  expect(result.exitCode).toBe(1);
});

test.each(['../sibling', 'linked/skills'])('does not read skill copies outside the checkout through %s', (source) => {
  write(root, 'sibling/skills/PRIVATE.txt', 'private');
  if (source === 'linked/skills') fs.symlinkSync(path.join(root, 'sibling'), path.join(work, 'linked'));
  write(work, '.ai-dev-helm.json', { ...manifest, skillTargets: { project: [source, 'skills/project'] } });
  const reads = vi.spyOn(fs, 'readFileSync');
  try {
    const problems = require('./hook-selftest').checkInstall(work);
    expect(problems.join('\n')).not.toContain('PRIVATE');
    expect(problems.join('\n')).toMatch(/skillTargets/);
    expect(reads.mock.calls.some(([p]) => String(p).endsWith('PRIVATE.txt'))).toBe(false);
  } finally { reads.mockRestore(); }
});

test('a second enabled name for the same physical skill is ambiguous', async () => {
  const r = await run({ probe: async (dir) => {
    const state = response(dir);
    state.skills.skills.push({ ...state.skills.skills[0], name: 'alias' });
    return state;
  } });
  expect(r.exitCode).toBe(1);
});

test('a nested checkout is not a skill copy and its contents are not read', () => {
  write(work, 'other/child/.git/HEAD', 'private');
  write(work, 'other/child/PRIVATE.txt', 'private');
  write(work, '.ai-dev-helm.json', { ...manifest, skillTargets: { project: ['skills/project', 'other'] } });
  const reads = vi.spyOn(fs, 'readFileSync');
  try {
    const problems = require('./hook-selftest').checkInstall(work);
    expect(problems.join('\n')).toMatch(/skillTargets/);
    expect(problems.join('\n')).not.toMatch(/PRIVATE|\.git\/HEAD/);
    expect(reads.mock.calls.some(([p]) => String(p).endsWith('PRIVATE.txt'))).toBe(false);
  } finally { reads.mockRestore(); }
});

test('skill verification resolves each listing entry once regardless of the number of expected skills', async () => {
  for (let i = 0; i < 5; i++) write(work, 'skills/project/s' + i + '/SKILL.md', '---\nname: s' + i + '\n---\n');
  const extra = path.join(work, 'external/SKILL.md');
  write(work, 'external/SKILL.md', 'extra');
  const data = response(work);
  for (let i = 0; i < 5; i++) data.skills.skills.push({ ...data.skills.skills[0], name: 's' + i,
    path: path.join(work, 'skills/project/s' + i + '/SKILL.md') });
  data.skills.skills.push({ ...data.skills.skills[0], name: 'extra', path: extra });
  const spy = vi.spyOn(fs.realpathSync, 'native');
  try {
    const check = await run({ probe: async () => data });
    expect(check.exitCode, check.lines.join('\n')).toBe(0);
    expect(spy.mock.calls.filter(([file]) => file === extra)).toHaveLength(1);
  } finally { spy.mockRestore(); }
});
