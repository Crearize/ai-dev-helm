'use strict';

// 3.11.1 (#279, design G1): another quality-check on a branch where one already passed takes the full roster again.
// The flag that proves the pass is removed in Step 0, so `recheck` records it in the ledger first.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const budget = require('../templates/hooks/review-budget.cjs');

const SCRIPT = path.resolve(__dirname, '../templates/hooks/review-budget.cjs');
const LIMIT = 5;
const FULL = ['integrated-reviewer', 'falsification-qa'];
const CHECK = ['verification-reviewer'];
const WHOLE = ['verification-reviewer', 'falsification-qa']; // the way when the record was forgotten
let dir;
const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args],
  { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
const flagFile = () => path.join(dir, '.quality-check-passed');
const pass = (flag = {}) => fs.writeFileSync(flagFile(), JSON.stringify({ branch: 'feature', commit: git('rev-parse', 'HEAD'), ...flag }) + '\n');
const unflag = () => fs.rmSync(flagFile(), { force: true });
const commit = () => git('commit', '-q', '--allow-empty', '-m', 'change');
const begin = (roles, options = {}) => budget.beginRound({ cwd: dir, phase: 'quality', roles, ...options });
const recheck = (phase = 'quality') => budget.recheckRound({ cwd: dir, phase });
const ledger = () => budget.status({ cwd: dir });
const bytes = () => fs.readFileSync(ledger().statePath, 'utf8');
const accepts = (roles) => { try { begin(roles); return true; } catch { return false; } };
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8' });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-recheck-'));
  git('init', '-q', '-b', 'feature');
  commit();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

// The table the design was checked with: what may happen next, and what each step leaves. `ticket` is the round the
// record opens, `redone` the flag recorded last, `over` the owner asked.
const START = { used: 0, check: 'none', open: false, flag: 0, head: 1, redone: 0, ticket: 0, over: false };
function actions(s) {
  const room = s.used < LIMIT;
  const stale = s.check === 'passed' && s.flag !== s.head;
  const reserve = [
    ...(room && s.used === 0 ? ['full (first)'] : []),
    ...(room && s.used > 0 && s.ticket === s.used + 1 ? ['full (again)'] : []),
    ...(room && s.check === 'reviewing' && s.open ? ['check the fixes'] : []),
    ...(room && s.check === 'started' && s.ticket === 0 ? ['whole change by two'] : []),
  ];
  return [
    ...(stale && room && s.redone !== s.flag ? ['record, then remove the flag'] : []),
    ...(stale && room ? ['remove the flag without the record'] : []),
    ...reserve.flatMap((a) => [`${a}: clean`, `${a}: fixed a high`]),
    ...(s.check === 'reviewing' && !s.open ? ['pass'] : []),
    ...(s.check === 'passed' && !stale ? ['commit'] : []),
    ...(!room && !s.over && (s.open || stale) ? ['ask the owner'] : []),
  ];
}
function step(s, a) {
  const fixed = a.endsWith('fixed a high');
  const t = { ...s, used: s.used + 1, open: fixed, head: s.head + (fixed ? 1 : 0), check: 'reviewing' };
  if (a.startsWith('full')) return { ...t, ticket: 0 };
  if (a.startsWith('whole') || a.startsWith('check')) return t;
  if (a.startsWith('record')) return { ...s, check: 'started', flag: 0, redone: s.flag, ticket: s.used + 1 };
  if (a.startsWith('remove')) return { ...s, check: 'started', flag: 0, ticket: 0 };
  if (a === 'pass') return { ...s, check: 'passed', flag: s.head };
  if (a === 'commit') return { ...s, head: s.head + 1 };
  return { ...s, over: true };
}
const ROSTER = { full: FULL, check: CHECK, whole: WHOLE };

test('every state of the design table: the ledger accepts, records and refuses exactly what the table says', () => {
  // Break: a record kept after its round (two full rounds in one check), rounds counted afresh, a flag recorded twice.
  for (let n = 0; n < 20; n++) commit();
  const commits = git('rev-list', '--reverse', 'HEAD').split('\n');
  const ref = path.join(dir, '.git', 'refs', 'heads', 'feature');
  const file = ledger().statePath;
  const restore = (node) => {
    fs.writeFileSync(ref, commits[node.s.head] + '\n');
    if (node.text === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, node.text);
    if (node.s.flag) pass({ commit: commits[node.s.flag] }); else unflag();
  };
  const text = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  // Whether the flag is the head, whether it was recorded, and whether the ledger holds a record - not how many commits there are.
  const key = ({ head, flag, redone, ...s }) => JSON.stringify([s, flag === head, flag !== 0 && flag === redone, redone > 0]);
  const queue = [{ s: START, text: null, path: [] }];
  const seen = new Set([key(START)]);
  const ends = { redone: 0, forgotten: 0, asked: 0 };
  while (queue.length) {
    const node = queue.shift();
    const { s } = node;
    const next = actions(s);
    const where = node.path.join(' / ');
    restore(node);
    expect([where, accepts(FULL)]).toEqual([where, next.some((a) => a.startsWith('full'))]);
    restore(node);
    const recorded = recheck().recorded !== false;
    expect([where, recorded]).toEqual([where, next.some((a) => a.startsWith('record'))]);
    if (!recorded) expect([where, text()]).toEqual([where, node.text]);
    for (const a of next) {
      restore(node);
      if (a.startsWith('record')) {
        recheck();
        const once = text();
        expect([where, recheck().recorded, text() === once]).toEqual([where, false, true]); // the same flag, twice
      } else {
        const roles = ROSTER[a.split(' ')[0].replace(':', '')];
        if (roles) expect([where, a, accepts(roles)]).toEqual([where, a, true]); // never stuck
      }
      const to = step(s, a);
      const rounds = fs.existsSync(file) ? ledger().phases.quality?.rounds.length ?? 0 : 0; // the ledger stays readable
      expect([where, a, rounds]).toEqual([where, a, to.used]);
      expect(rounds).toBeLessThanOrEqual(LIMIT);
      if (to.over) ends.asked += 1;
      if (to.check === 'passed' && to.redone) ends.redone += 1;
      if (to.check === 'passed' && !to.redone && to.used > 1) ends.forgotten += 1;
      if (!seen.has(key(to))) { seen.add(key(to)); queue.push({ s: to, text: text(), path: [...node.path, a] }); }
    }
  }
  expect(seen.size).toBe(52); // the whole table was walked
  for (const [name, count] of Object.entries(ends)) expect([name, count > 0]).toEqual([name, true]);
}, 240000);

test('recorded only for a readable flag of this branch on an older commit, with a round reserved and room left', () => {
  const old = git('rev-parse', 'HEAD');
  commit();
  const FLAGS = {
    none: () => unflag(), 'not JSON': () => fs.writeFileSync(flagFile(), '{'), empty: () => fs.writeFileSync(flagFile(), ''),
    'JSON null': () => fs.writeFileSync(flagFile(), 'null'), 'no commit': () => pass({ commit: undefined }), 'no branch': () => pass({ branch: undefined }),
    'a short commit': () => pass({ commit: old.slice(0, 12) }), 'a commit in an array': () => pass({ commit: [old] }), 'another branch': () => pass({ commit: old, branch: 'other' }),
    'the current commit': () => pass(), 'an older commit': () => pass({ commit: old }),
    'an older commit, with a BOM': () => fs.writeFileSync(flagFile(), '\uFEFF' + JSON.stringify({ branch: 'feature', commit: old })),
  };
  const roster = (n) => (n ? CHECK : FULL);
  for (const phase of ['quality', 'production']) {
    const { statePath } = ledger();
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
    for (const used of [0, 1, LIMIT - 1, LIMIT]) {
      while ((ledger().phases[phase]?.rounds.length ?? 0) < used) begin(roster(ledger().phases[phase]?.rounds.length), { phase });
      // The spaces at the end would go if the ledger were written again, even with the same records.
      const before = used ? `${fs.readFileSync(statePath, 'utf8').trimEnd()}   \n` : null;
      if (used) fs.writeFileSync(statePath, before);
      for (const [name, write] of Object.entries(FLAGS)) {
        write();
        const result = recheck(phase);
        const want = name.startsWith('an older') && used > 0 && used < LIMIT;
        expect([phase, used, name, result.recorded !== false]).toEqual([phase, used, name, want]);
        if (want) {
          expect(result).toMatchObject({ phase, of: old, used, limit: LIMIT, fullRound: used + 1 });
          expect(ledger().rechecks).toEqual([{ phase, of: old, after: used, at: expect.any(String) }]);
          fs.writeFileSync(statePath, before);
        } else {
          expect(result.reason).toMatch(/^[^\n]+$/);
          expect(fs.existsSync(statePath) ? fs.readFileSync(statePath, 'utf8') : null).toBe(before);
          if (!used) expect(fs.existsSync(path.dirname(statePath))).toBe(false);
        }
        expect(fs.existsSync(flagFile())).toBe(name !== 'none'); // the flag is the caller's to remove
      }
    }
  }
}, 120000);

test('checked again twice on one branch: a full round each time, and the limit of the branch still holds', () => {
  const again = (after) => { pass(); commit(); expect(recheck()).toMatchObject({ used: after, fullRound: after + 1 }); unflag(); };
  begin(FULL);
  begin(CHECK);
  again(2);
  expect(() => begin(CHECK)).toThrow(/Invalid full-round review role roster/);
  expect(begin(['integrated-reviewer', 'falsification-qa', 'security-engineer'])).toMatchObject({ round: 3, limit: LIMIT, full: true });
  expect(() => begin(FULL)).toThrow(/Later review roles must be verification-reviewer/); // one record, one full round
  again(3);
  expect(begin(['integrated-reviewer'])).toMatchObject({ round: 4, full: true });
  again(4); // just below the limit
  expect(begin(FULL)).toMatchObject({ round: LIMIT, full: true });
  pass();
  commit();
  const before = bytes();
  expect(recheck()).toMatchObject({ recorded: false, reason: expect.stringMatching(/limit is reached \(5\/5\).*owner's approval/) });
  expect(bytes()).toBe(before);
  expect(() => begin(FULL)).toThrow(/Review limit reached \(5\/5\); report the remaining findings to the owner/);
  // After the owner's extend the same flag can be recorded, as long as it has not been removed: there is room again.
  budget.extendLimit({ cwd: dir, phase: 'quality', rounds: 1, reason: 'オーナー承認: 「もう 1 巡どうぞ」' });
  expect(recheck()).toMatchObject({ used: LIMIT, limit: LIMIT + 1, fullRound: LIMIT + 1 });
  expect(begin(FULL)).toMatchObject({ round: LIMIT + 1, full: true });
});

test('a record of one phase opens no round of the other, and both can use the same flag', () => {
  begin(FULL);
  begin(FULL, { phase: 'production' });
  pass();
  commit();
  recheck('production');
  expect(() => begin(FULL)).toThrow(/Later review roles/);
  expect(begin(FULL, { phase: 'production' })).toMatchObject({ round: 2, full: true });
  expect(recheck('quality')).toMatchObject({ fullRound: 2 });
  expect(begin(FULL)).toMatchObject({ round: 2, full: true });
});

test('the refusals name recheck, and the way left when the flag is already gone', () => {
  begin(FULL);
  for (const phase of ['quality', 'production']) {
    if (phase === 'production') begin(FULL, { phase });
    expect(() => begin(FULL, { phase })).toThrow(new RegExp(`extend --full; .*recheck --phase ${phase} before its flag is removed.*reserve verification-reviewer,falsification-qa and have both review the whole change`));
  }
  expect(() => budget.extendLimit({ cwd: dir, phase: 'quality', rounds: 1, full: true, reason: 'オーナー承認: 「全員でもう 1 巡」' })).toThrow(/not reached.*use recheck/);
  expect(begin(WHOLE).round).toBe(2);
});

test('a second loss of the full round a recheck opened names the verification roster', () => {
  const reason = 'the session ended before the full round returned';
  const call = (ticket) => budget.checkReview({ cwd: dir, tool_name: 'Agent', tool_input: { name: 'reviewer', prompt: ticket.markers['integrated-reviewer'] } });
  begin(FULL);
  pass();
  commit();
  recheck();
  expect(call(begin(FULL)).allowed).toBe(true);
  budget.retakeRound({ cwd: dir, phase: 'quality', round: 2, reason });
  expect(() => budget.retakeRound({ cwd: dir, phase: 'quality', round: 2, reason })).toThrow(/its roster is verification-reviewer/);
});

// Once its round is reserved, the roster of that round shows most misplaced records; before that, only the record's own checks do.
test.each(['unused', 'used'])('a malformed or misplaced record makes the ledger invalid (the record is %s)', (when) => {
  begin(['document-reviewer'], { phase: 'design', limit: 3 });
  begin(FULL);
  pass();
  commit();
  recheck();
  if (when === 'used') begin(FULL);
  const file = ledger().statePath;
  const good = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const mutate of [
    ...(when === 'used' ? [(s) => { delete s.rechecks; }] : []), // round 2's full roster without its record
    (s) => { s.rechecks = {}; },
    (s) => { s.rechecks[0] = null; },
    (s) => { s.rechecks.push({ ...s.rechecks[0] }); }, // one flag recorded twice
    ...[{ phase: 'design' }, { phase: 'production' }, { of: 'abc' }, { of: [good.rechecks[0].of] }, { of: undefined }, { at: 1 },
      { after: 0 }, { after: 2 }, { after: 3 }, { after: '1' }].map((over) => (s) => { Object.assign(s.rechecks[0], over); }),
    (s) => { // at the limit
      s.phases.quality.limit = s.phases.quality.rounds.length;
      s.rechecks.push({ ...s.rechecks[0], of: 'a'.repeat(40), after: s.phases.quality.limit });
    },
  ]) {
    const copy = structuredClone(good);
    mutate(copy);
    fs.writeFileSync(file, JSON.stringify(copy));
    expect(ledger, mutate.toString() + JSON.stringify(copy.rechecks)).toThrow(/Invalid review budget state/);
  }
  fs.writeFileSync(file, JSON.stringify(good));
  expect(ledger).not.toThrow();
});

test('extend --full and a recheck that open the same round give one full round', () => {
  begin(FULL);
  while (ledger().phases.quality.rounds.length < LIMIT) begin(CHECK);
  pass();
  commit();
  budget.extendLimit({ cwd: dir, phase: 'quality', rounds: 2, full: true, reason: 'オーナー承認: 「全員でもう 1 巡」' });
  expect(recheck()).toMatchObject({ used: LIMIT, fullRound: LIMIT + 1 });
  expect(begin(FULL)).toMatchObject({ round: LIMIT + 1, full: true });
  expect(() => begin(FULL)).toThrow(/Later review roles/);
  expect(begin(CHECK).round).toBe(LIMIT + 2);
});

test('a limit lowered while a record is unused neither breaks the ledger nor takes the full round away', () => {
  begin(FULL);
  pass();
  commit();
  recheck();
  const before = bytes();
  expect(() => begin(FULL, { limit: 1 })).toThrow(/Review limit reached \(1\/1\)/);
  expect(bytes()).toBe(before);
  expect(begin(FULL, { limit: 2 })).toMatchObject({ round: 2, limit: 2, full: true });
  expect(() => begin(CHECK)).toThrow(/Review limit reached \(2\/2\)/);
});

test('a retake after the record keeps the round, and the full round that follows', () => {
  const reason = 'the session ended before the round returned';
  const first = begin(FULL);
  budget.checkReview({ cwd: dir, tool_name: 'Agent', tool_input: { name: 'reviewer', prompt: first.markers['integrated-reviewer'] } });
  pass();
  commit();
  recheck();
  const retake = () => budget.retakeRound({ cwd: dir, phase: 'quality', round: 1, reason });
  expect(retake()).toMatchObject({ round: 1, retake: 1 });
  let refusal = '';
  try { retake(); } catch (error) { refusal = error.message; }
  expect(refusal).toMatch(/reserve the next round with begin/);
  expect(refusal).not.toMatch(/its roster is/); // the next round is a full one
  expect(begin(FULL)).toMatchObject({ round: 2, full: true });
});

test('the command: JSON when recorded, one line and exit 0 when not, exit 1 when it cannot judge', () => {
  const none = run('recheck', '--phase', 'quality');
  expect([none.status, none.stderr, none.stdout]).toEqual([0, '', expect.stringMatching(/^Not recorded: no quality round is reserved[^\n]*\n$/)]);
  begin(FULL);
  pass();
  commit();
  // From a folder inside the checkout; the flag is the one at its top.
  const sub = path.join(dir, 'src');
  fs.mkdirSync(sub);
  const yes = spawnSync(process.execPath, [SCRIPT, 'recheck', '--phase', 'quality'], { cwd: sub, encoding: 'utf8' });
  expect([yes.status, JSON.parse(yes.stdout)]).toEqual([0, expect.objectContaining({ phase: 'quality', used: 1, fullRound: 2 })]);
  // Another worktree of the repository has its own flag and its own branch.
  git('worktree', 'add', '-q', '-b', 'topic', path.join(dir, 'wt'));
  budget.beginRound({ cwd: path.join(dir, 'wt'), phase: 'quality', roles: FULL });
  expect(budget.recheckRound({ cwd: path.join(dir, 'wt'), phase: 'quality' })).toMatchObject({ recorded: false, reason: expect.stringMatching(/no readable/) });
  for (const args of [[], ['--phase', 'design'], ['--phase']]) expect([args, run('recheck', ...args).status]).toEqual([args, 1]);
  git('switch', '-q', '--detach');
  expect(run('recheck', '--phase', 'quality')).toMatchObject({ status: 0, stdout: 'Not recorded: HEAD is detached\n' });
  git('switch', '-q', 'feature');
  fs.writeFileSync(ledger().statePath, '{');
  expect(run('recheck', '--phase', 'quality').status).toBe(1);
});

test.each([
  ['the full roster', FULL, 2],
  ['the verification roster', CHECK, 1], // one at a time, so that two turns stay below the limit
])('recheck and begin (%s) at the same time: one record, at most one full round, the ledger stays valid', async (_name, roles, count) => {
  const invoke = (args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: dir, stdio: 'ignore' });
    child.on('error', reject);
    child.on('exit', resolve);
  });
  begin(FULL);
  const begins = Array(count).fill(['begin', '--phase', 'quality', '--roles', roles.join(',')]);
  const rechecks = Array(2).fill(['recheck', '--phase', 'quality']);
  for (let turn = 1; turn <= 2; turn++) {
    const before = ledger().phases.quality.rounds.length;
    pass();
    commit();
    const codes = await Promise.all([...rechecks, ...begins].map(invoke));
    const state = ledger();
    const added = state.phases.quality.rounds.slice(before);
    expect(codes.slice(0, 2)).toEqual([0, 0]);
    expect(state.rechecks).toHaveLength(turn);
    expect(added).toHaveLength(codes.slice(2).filter((code) => code === 0).length);
    if (roles === FULL) expect(added.length).toBeLessThanOrEqual(1);
    if (state.rechecks.at(-1).after === state.phases.quality.rounds.length) begin(FULL); // the record is still unused
  }
}, 60000);
