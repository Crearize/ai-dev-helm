const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const hook = path.resolve(__dirname, '../templates/hooks/review-budget.cjs');
const budget = require(hook);

const initial = 'integrated-reviewer';
const next = 'verification-reviewer';
const qa = 'falsification-qa';
const tools = ['spawn_agent', 'followup_task', 'send_message', 'send_input', 'resume_agent'];
const prefixes = ['', 'collaboration', 'collaboration.'];
let sandbox, main, linked;
let delivery = 0;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });
function addWorktree(branch) {
  const dir = path.join(sandbox, 'tree ' + branch);
  git(main, 'worktree', 'add', '-b', branch, dir);
  return dir;
}
beforeEach(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'helm worktree '));
  main = path.join(sandbox, 'main tree');
  git(sandbox, 'init', '-b', 'base', main);
  git(main, '-c', 'user.name=Probe', '-c', 'user.email=probe@example.test', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'seed');
  linked = addWorktree('feature');
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(sandbox, { recursive: true, force: true });
});

const begin = (cwd = linked, roles = [initial]) => budget.beginRound({ cwd, phase: 'quality', roles });
const used = (ticket) => JSON.parse(fs.readFileSync(ticket.statePath, 'utf8')).phases.quality.rounds[ticket.round - 1].used;
const tag = (branch) => crypto.createHash('sha256').update('refs/heads/' + branch).digest('hex').slice(0, 16);
const short = (ticket, role = initial) => 'helm_review_' + ticket.markers[role].split(':')[1] + '_' + role.replaceAll('-', '_');
const task = (ticket, role = initial, branch = 'feature') => short(ticket, role) + '_wt_' + tag(branch);
const pre = (tool_input, tool_name = 'collaborationspawn_agent', cwd = main) =>
  ({ hook_event_name: 'PreToolUse', session_id: 'parent', tool_use_id: 'delivery-' + ++delivery, tool_name, tool_input, cwd });
const post = (input, tool_response) => ({ ...input, hook_event_name: 'PostToolUse', tool_response });
const follow = (target, message, cwd = main) => pre({ target, message }, 'collaboration.followup_task', cwd);
const allow = (input) => expect(budget.checkReview(input)).toEqual({ allowed: true, review: true });
const deny = (input) => expect(budget.checkReview(input)).toMatchObject({ allowed: false, review: true, reason: expect.any(String) });
const ordinary = (input) => expect(budget.checkReview(input)).toMatchObject({ allowed: true, review: false });

test('begin and a partial retake return the same marker format and one scoped name per reserved role', () => {
  const first = budget.runCommand(['begin', '--phase', 'quality', '--roles', [initial, qa, 'performance-engineer'].join(',')], linked);
  for (const role of [initial, qa, 'performance-engineer']) {
    expect(first.markers[role]).toMatch(new RegExp('^HELM_REVIEW:[a-f0-9]{32}:' + role + '$'));
    expect(first.task_names[role]).toBe(task(first, role));
  }
  allow(pre({ task_name: first.task_names[qa] }));
  allow(pre({ task_name: first.task_names[initial] }));
  const again = budget.runCommand(['retake', '--phase', 'quality', '--round', '1', '--roles', qa, '--reason', 'lost only the QA result'], linked);
  expect(again.task_names).toEqual({ [qa]: task(again, qa) });
  expect(again.task_names[qa]).not.toBe(first.task_names[qa]);
  deny(pre({ task_name: first.task_names[qa] }));
  allow(pre({ task_name: again.task_names[qa] }));
  allow(pre({ task_name: first.task_names['performance-engineer'] }));
  const rounds = budget.status({ cwd: linked }).phases.quality.rounds;
  expect(rounds).toHaveLength(1);
  expect(Object.keys(rounds[0].retakes[0].used)).toEqual([qa]);
});

test('the v1 client reports an unprefixed spawn but a namespaced send_input on the same opaque id', () => {
  const first = begin(main);
  const run = pre({ message: first.markers[initial] }, 'spawn_agent');
  allow(run);
  budget.recordAgent(post(run, { agent_id: 'old-client-id' }));
  for (const name of ['multi_agent_v1send_input', 'multi_agent_v1.send_input', 'multi_agent_v1resume_agent']) {
    deny(pre({ id: 'old-client-id', message: 'Inspect again' }, name));
    ordinary(pre({ id: 'some-other-worker' }, name));
  }
});

test('the exact Codex tool names reach the same admission check, including hidden messages', () => {
  const first = begin(linked, [initial, qa, 'requirements-analyst']);
  for (const [i, prefix] of prefixes.entries()) {
    const role = [initial, qa, 'requirements-analyst'][i];
    const input = pre({ task_name: task(first, role) }, prefix + 'spawn_agent');
    allow(input);
    allow(input);
    deny({ ...input, tool_use_id: 'again' });
    deny({ ...input, tool_input: { ...input.tool_input, message: 'different' } });
    for (const tool of tools.slice(1)) deny(pre({ target: '/root/' + task(first, role) }, prefix + tool));
  }
  for (const name of ['other.spawn_agent', 'collaborationXspawn_agent', 'other.collaborationspawn_agent', 'collaboration.Agent',
    'collaboration.spawn_agent.extra', 'collaboration.wait_agent', 'wait_agent', 'list_agents']) {
    ordinary(pre({ task_name: task(first), message: first.markers[initial] }, name));
  }
  for (const name of ['explorer', 'fixes', 'implementation']) ordinary(pre({ task_name: name, message: 'Implement the change' }));
  ordinary(pre({ target: '/root', message: 'Results received' }, 'collaborationsend_message'));
  expect(Object.keys(used(first))).toHaveLength(3);
});

test('inconsistent, truncated or misplaced tickets and role conflicts do not consume a seat', () => {
  const first = begin(linked, [initial, qa]);
  const valid = { task_name: task(first), message: first.markers[initial] + '\r\nInspect' };
  for (const change of [
    { message: first.markers[qa] }, { prompt: first.markers[qa] }, { message: 'inspect\n' + first.markers[initial] },
    { task_name: task(first).slice(0, -1) }, { task_name: task(first, initial, 'base') },
    { task_name: task(first).replace('integrated_reviewer', 'verification_reviewer') },
    { task_name: task(first).replace(first.markers[initial].split(':')[1], '0'.repeat(32)) },
    { agent_type: qa }, { agent_name: 'falsification_qa' },
  ]) deny(pre({ ...valid, ...change }, 'spawn_agent', linked));
  expect(used(first)).toEqual({});
  const firstDelivery = pre(valid);
  allow(firstDelivery);
  deny({ ...firstDelivery, tool_input: { task_name: task(first, qa) } });
  deny({ ...firstDelivery, session_id: 'new-session' });
  begin(linked, [next]);
  deny(pre({ task_name: task(first, qa) }));
  expect(Object.keys(used(first))).toEqual([initial]);
});

test('only scoped names cross worktrees, even when both branches have an active reservation', () => {
  const one = begin(main);
  const two = begin();
  const child = path.join(main, 'subdir');
  fs.mkdirSync(child);
  for (const tool_input of [{ task_name: short(two) }, { message: two.markers[initial] },
    { task_name: short(two), cwd: linked, worktree: linked, path: linked }]) deny(pre(tool_input, 'spawn_agent', child));
  expect(used(one)).toEqual({});
  expect(used(two)).toEqual({});
  allow(pre({ task_name: task(two), cwd: main }, 'collaboration.spawn_agent', child));
  expect(used(one)).toEqual({});
  allow(pre({ task_name: short(one) }, 'spawn_agent', child));
  expect(Object.keys(used(two))).toEqual([initial]);
  expect(Object.keys(used(one))).toEqual([initial]);
});

test.each(['different branch', 'gone', 'duplicate checkout', 'unrelated repository', 'corrupt ledger', 'incorrect branch in ledger'])(
  'scoped names do not fall back to another reservation if the target is %s', (problem) => {
    const first = begin();
    const run = pre({ task_name: task(first) });
    if (problem === 'different branch') git(linked, 'switch', '-c', 'other');
    if (problem === 'gone') git(main, 'worktree', 'remove', linked);
    if (problem === 'duplicate checkout') git(main, 'worktree', 'add', '--force', path.join(sandbox, 'duplicate'), 'feature');
    if (problem === 'unrelated repository') {
      run.cwd = path.join(sandbox, 'other');
      git(sandbox, 'init', '-b', 'feature', run.cwd);
      run.tool_input.cwd = linked;
    }
    if (problem === 'corrupt ledger') fs.writeFileSync(first.statePath, '{');
    if (problem === 'incorrect branch in ledger') {
      const data = JSON.parse(fs.readFileSync(first.statePath, 'utf8'));
      data.branch = 'refs/heads/other';
      fs.writeFileSync(first.statePath, JSON.stringify(data));
    }
    const before = fs.readFileSync(first.statePath, 'utf8');
    deny(run);
    expect(fs.readFileSync(first.statePath, 'utf8')).toBe(before);
  });

test.each(['PreToolUse', 'PostToolUse'])('the branch is rechecked under the %s lock', (event) => {
  const first = begin();
  const run = pre({ task_name: task(first) });
  if (event === 'PostToolUse') allow(run);
  const before = fs.readFileSync(first.statePath, 'utf8');
  const open = fs.openSync;
  let switched = false;
  vi.spyOn(fs, 'openSync').mockImplementation((file, flags, ...args) => {
    const fd = open(file, flags, ...args);
    if (!switched && file === first.statePath + '.lock' && flags === 'wx') {
      switched = true;
      git(linked, 'switch', '-c', 'other');
    }
    return fd;
  });
  if (event === 'PreToolUse') deny(run);
  else expect(() => budget.recordAgent(post(run, { agent_id: 'new-id' }))).toThrow();
  expect(switched).toBe(true);
  expect(fs.readFileSync(first.statePath, 'utf8')).toBe(before);
  expect(fs.existsSync(first.statePath + '.lock')).toBe(false);
});

test('a real linked directory replaced with another Git repository cannot receive Pre or Post', () => {
  const first = begin(linked, [initial, qa]);
  const run = pre({ task_name: task(first) });
  allow(run);
  const before = fs.readFileSync(first.statePath, 'utf8');
  fs.renameSync(linked, path.join(sandbox, 'moved'));
  git(sandbox, 'init', '-b', 'feature', linked);
  const other = begin(linked);
  const otherBefore = fs.readFileSync(other.statePath, 'utf8');
  deny(pre({ task_name: task(first, qa) }));
  expect(() => budget.recordAgent(post(run, { agent_id: 'wrong-tree' }))).toThrow();
  expect(fs.readFileSync(first.statePath, 'utf8')).toBe(before);
  expect(fs.readFileSync(other.statePath, 'utf8')).toBe(otherBefore);
});

test('successful Post records exact response IDs and canonical names through explicit wrappers only', () => {
  const ticket = begin();
  const run = pre({ task_name: task(ticket) });
  allow(run);
  budget.recordAgent(post(run, JSON.stringify({ success: true, output: [
    { type: 'input_text', text: JSON.stringify({ agent_id: 'id-one', task_name: '/root/opaque' }) },
    { result: { structuredContent: { content: [{ text: '{"agentId":"id-two"}' }] } } },
    { metadata: { agent_id: 'not-an-agent' } },
  ] })));
  const state = budget.status({ cwd: linked });
  for (const target of ['id-one', 'id-two', '/root/opaque']) {
    expect(state.agents[target]).toBe(true);
    deny(follow(target));
  }
  for (const target of ['not-an-agent', 'id-', 'id-one-extra', 'opaque', 'unknown']) ordinary(follow(target));
  expect(budget.status({ cwd: main }).agents).toEqual({});
  // Claude's historical tracking stays local to its own branch.
  ordinary(pre({ resume: 'id-one', prompt: 'Continue' }, 'Agent'));
  deny(pre({ resume: 'id-one', prompt: 'Continue' }, 'Agent', linked));
});

test('Post does not register IDs from a failed call, another delivery or an unadmitted role', () => {
  const ticket = begin(linked, [initial, qa]);
  const run = pre({ task_name: task(ticket) });
  allow(run);
  for (const response of [{ success: false, agent_id: 'failed' }, { isError: true, content: [{ text: '{"agent_id":"failed"}' }] },
    { output: '{"error":"no worker","agent_id":"failed"}' }]) {
    budget.recordAgent(post(run, response));
  }
  expect(() => budget.recordAgent(post({ ...run, tool_use_id: 'other' }, { agent_id: 'another' }))).toThrow();
  expect(() => budget.recordAgent(post(pre({ task_name: task(ticket, qa) }), { agent_id: 'unadmitted' }))).toThrow();
  for (const target of ['failed', 'another', 'unadmitted']) ordinary(follow(target));
  expect(Object.keys(used(ticket))).toEqual([initial]);
});

test('follow-ups use a fresh round from the target branch, never the previous name or another seat', () => {
  const ticket = begin(linked, [initial, qa]);
  const run = pre({ task_name: task(ticket) });
  allow(run);
  const named = '/root/' + task(ticket);
  budget.recordAgent(post(run, { agent_id: 'agent-id', task_name: named }));
  for (const target of [named, 'agent-id']) {
    deny(follow(target, ticket.markers[qa]));
    deny(follow(target));
  }
  const second = begin(linked, [next, qa]);
  const unrelated = begin(main);
  deny(follow('agent-id', unrelated.markers[initial]));
  deny(follow(named, unrelated.markers[initial]));
  deny(pre({ target: named, task_name: task(second, next) }, 'collaborationfollowup_task'));
  expect(used(unrelated)).toEqual({});
  expect(used(second)).toEqual({});
  const assigned = follow('agent-id', second.markers[next] + '\nCheck the fix');
  allow(assigned);
  allow(assigned);
  deny(follow('agent-id', second.markers[next]));
  deny(follow('agent-id', second.markers[qa]));
  deny(follow(named, second.markers[qa]));
  budget.recordAgent(post(assigned, { agent_id: 'resumed' }));
  deny(pre({ id: 'resumed' }, 'collaborationsend_input'));
  const third = begin(linked, [next]);
  allow(follow(named, third.markers[next]));
  expect(Object.keys(used(second))).toEqual([next]);
  expect(Object.keys(used(third))).toEqual([next]);
});

test('a cross-branch opaque ID comes only from a valid Post in one open worktree', () => {
  const sibling = addWorktree('sibling');
  const branches = [linked, sibling];
  for (const [i, cwd] of branches.entries()) {
    const ticket = begin(cwd);
    const run = pre({ task_name: task(ticket, initial, i ? 'sibling' : 'feature'), agent_name: 'pre-only' });
    allow(run);
    budget.recordAgent(post(run, { agent_id: 'shared-id' }));
  }
  ordinary(follow('pre-only'));
  const nextTicket = begin(linked, [next]);
  deny(follow('shared-id', nextTicket.markers[next]));
  deny(follow('shared-id'));
  expect(used(nextTicket)).toEqual({});
  git(main, 'worktree', 'remove', sibling);
  allow(follow('shared-id', nextTicket.markers[next]));
  git(main, 'worktree', 'remove', linked);
  ordinary(follow('shared-id'));
});

test('independent Pre and Post hook processes can admit parallel seats in two worktrees', async () => {
  const other = addWorktree('second');
  const tickets = [begin(linked, [initial, qa]), begin(other, [initial, qa])];
  const inputs = tickets.flatMap((ticket, index) => [initial, qa].map((role) =>
    pre({ task_name: task(ticket, role, index ? 'second' : 'feature') })));
  const invoke = (input) => new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [hook], { cwd: main }, (error, stdout, stderr) =>
      error ? reject(error) : resolve({ stdout, stderr }));
    child.stdin.end(JSON.stringify(input));
  });
  for (const group of [inputs, inputs.map((input, i) => post(input, { agent_id: 'id-' + i }))]) {
    for (const result of await Promise.all(group.map(invoke))) expect(result).toEqual({ stdout: '', stderr: '' });
  }
  for (const [i, ticket] of tickets.entries()) {
    expect(Object.keys(used(ticket)).sort()).toEqual([qa, initial]);
    const { agents } = budget.status({ cwd: i ? other : linked });
    expect(Object.keys(agents).filter((k) => k.startsWith('id-')).sort()).toEqual(['id-' + (i * 2), 'id-' + (i * 2 + 1)]);
  }
}, 60000);

test.each(['relative', 'absolute', 'id', 'delayed'])('one reviewer cannot fill two roles using a different alias (%s)', (form) => {
  const ticket = begin();
  const run = pre({ task_name: task(ticket) });
  allow(run);
  const name = task(ticket);
  const absolute = '/root/' + name;
  const response = { agent_id: 'review-id', ...(form === 'relative' ? { task_name: absolute } : {}) };
  if (form !== 'delayed') budget.recordAgent(post(run, response));
  const second = begin(linked, [next, qa]);
  const byId = form === 'relative' || form === 'absolute';
  allow(follow(byId ? 'review-id' : absolute, second.markers[next]));
  if (form === 'delayed') budget.recordAgent(post(run, response));
  for (const alias of [name, absolute, 'review-id']) deny(follow(alias, second.markers[qa]));
  expect(Object.keys(used(second))).toEqual([next]);
});

test.each(['reviewer', 'integrated_reviewer', 'helper'])('legacy %s stays local and shares one identity across aliases', (name) => {
  const first = begin(linked);
  const run = pre({ task_name: name, message: first.markers[initial] }, 'spawn_agent', linked);
  allow(run);
  budget.recordAgent(post(run, { agent_id: 'review-id' }));
  if (name === 'helper') ordinary(follow(name));
  const second = begin(linked, [next, qa]);
  allow(follow('review-id', second.markers[next], linked));
  deny(follow(name, second.markers[qa], linked));
  deny(follow('/root/' + name, second.markers[qa], linked));
  expect(Object.keys(used(second))).toEqual([next]);
});

test('a late ID for a legacy name follows the same reassignment as its canonical path', () => {
  const first = begin(linked);
  const run = pre({ task_name: 'reviewer', message: first.markers[initial] }, 'spawn_agent', linked);
  allow(run);
  const second = begin(linked, [next, qa]);
  allow(follow('/root/reviewer', second.markers[next], linked));
  budget.recordAgent(post(run, { agent_id: 'delayed-id' }));
  deny(follow('delayed-id', second.markers[qa]));
  deny(follow('reviewer', second.markers[qa], linked));
  expect(Object.keys(used(second))).toEqual([next]);
});

test('a later round remains current on every delivery order of the older follow-up', () => {
  const first = begin(linked);
  const run = pre({ task_name: task(first) });
  allow(run);
  budget.recordAgent(post(run, { agent_id: 'A' }));
  const second = begin(linked, [next]);
  const reassigned = follow('A', second.markers[next]);
  allow(reassigned);
  const third = begin(linked, [next, qa]);
  allow(follow('A', third.markers[next]));
  budget.recordAgent(post(reassigned, { agent_id: 'A', agentId: 'delayed' }));
  for (const target of ['A', 'delayed', task(first), '/root/' + task(first)]) deny(follow(target, third.markers[qa]));
  expect(Object.keys(used(third))).toEqual([next]);
});

test('a marked request to an unidentified ID is not a confirmed reassignment', () => {
  const first = begin(linked);
  allow(pre({ task_name: task(first) }));
  const second = begin(linked, [next]);
  const input = follow('unknown-before-Post', second.markers[next], linked);
  deny(input);
  expect(used(second)).toEqual({});
  ordinary(follow('unknown-before-Post', 'regular message', linked));
});

test.each(['task_name', 'agent_name', 'name'])('a registered %s remains usable for a reserved legacy follow-up', (property) => {
  const first = begin(linked);
  const run = pre({ [property]: 'helper-one', message: first.markers[initial] }, 'spawn_agent', linked);
  allow(run);
  budget.recordAgent(post(run, { agent_id: 'worker-reference' }));
  ordinary(follow('helper-one'));
  const second = begin(linked, [next, qa]);
  allow(follow('helper-one', second.markers[next], linked));
  deny(follow('worker-reference', second.markers[qa]));
  deny(follow('/root/helper-one', second.markers[qa], linked));
});

test('Post echoing a local task name only confirms the returned ID across branches', () => {
  const first = begin(linked);
  const run = pre({ task_name: 'helper', message: first.markers[initial] }, 'spawn_agent', linked);
  allow(run);
  budget.recordAgent(post(run, { task_name: 'helper', agent_id: 'confirmed-id' }));
  ordinary(follow('helper'));
  deny(follow('confirmed-id'));
  const second = begin(linked, [next, qa]);
  deny(follow('helper', second.markers[next]));
  allow(follow('confirmed-id', second.markers[next]));
  deny(follow('helper', second.markers[qa], linked));
});
