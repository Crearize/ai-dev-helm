'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { buildContextPack, checkReviewedMergeOnly, checkUntrackedReviewGap } = require('./quality-check-context');

const CLI = path.resolve(__dirname, '../bin/cli.js');
const LEDGER = 'documents/development/test-recommendation-ledger.md';
let tmp, dir, outDir, cycleDir, options;
const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false',
  '-c', 'user.email=test@example.com', '-c', 'user.name=Test', ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
const write = (file, data) => {
  const full = path.resolve(dir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, data);
};
const commit = (file, data) => {
  write(file, data);
  git('add', '--', file);
  git('commit', '-q', '-m', file);
  return git('rev-parse', 'HEAD');
};
const artifact = (name) => path.join(cycleDir, name);
const read = (name) => JSON.parse(fs.readFileSync(artifact(name), 'utf8'));
const save = (report) => write('.quality-check-report.json', JSON.stringify(report));
const check = () => checkReviewedMergeOnly(options);
const gap = () => checkUntrackedReviewGap(options);
const cli = (...args) => spawnSync(process.execPath, [CLI, 'quality-context', '--cycle', '1', '--out', outDir, ...args], { cwd: dir, encoding: 'utf8' });

function review() {
  buildContextPack(options);
  const record = read('review-context.json');
  const personas = ['統合レビュアー', 'QAエンジニア（ファルシフィケーション型）'];
  const report = {
    total_cycles: 1, cycle_abort_reason: null, gate_override: null,
    cycles: [{
      cycle_number: 1, personas, findings: [], review_mode: 'full',
      reviewed_context: { ...record, result: 'passed', received: [...personas] },
    }],
  };
  save(report);
  return report;
}

function advance(operation = 'rebase', file = 'upstream.txt') {
  git('checkout', '-q', 'main');
  const base = commit(file, 'on main\n');
  git('checkout', '-q', 'feat');
  if (operation === 'merge') git('merge', '-q', '--no-edit', 'main');
  else git('rebase', '-q', 'main');
  return base;
}

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'qc-reviewed-')));
  dir = path.join(tmp, 'repo');
  outDir = path.join(tmp, 'out');
  cycleDir = path.join(outDir, 'cycle-1');
  options = { dir, cycle: 1, outDir };
  fs.mkdirSync(dir);
  git('init', '-q', '-b', 'main');
  commit('base.txt', 'old\n');
  git('checkout', '-q', '-b', 'feat');
  commit('app.js', 'const value = 1;\n');
  write('private note.txt', 'private\n');
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

test.each([' ', '\r'])('review evidence belongs to the exact checkout for suffix %j', (suffix) => {
  const spaced = dir + suffix;
  git('worktree', 'add', '-q', '-b', 'spaced', spaced);
  buildContextPack({ ...options, dir: spaced });
  expect(read('meta.json')).toMatchObject({ repo: fs.realpathSync.native(spaced), branch: 'spaced' });
});

test('records the clean review identity and original untracked list before any flag', () => {
  review();
  const meta = read('meta.json');
  const expected = {
    cycle: 1, repo: fs.realpathSync.native(dir), branch: 'feat', baseRef: 'main', base: git('rev-parse', 'main'),
    mergeBase: git('merge-base', 'main', 'HEAD'), head: git('rev-parse', 'HEAD'), dirty: false, integrityOk: true,
  };
  expect(meta).toMatchObject({ ...expected, untracked: ['private note.txt'], baseRefFull: 'refs/heads/main' });
  expect(read('review-context.json')).toEqual({
    ...expected, metaSha256: createHash('sha256').update(fs.readFileSync(artifact('meta.json'))).digest('hex'),
  });
  expect(() => checkReviewedMergeOnly({ dir, cycle: 1 })).toThrow(/--out/);
});

test.each(['merge', 'rebase'])('%s creates a separate, repeatable record and retains the original list through Step 5', (operation) => {
  const report = review();
  const original = fs.readFileSync(artifact('meta.json'));
  const base = advance(operation);
  const head = git('rev-parse', 'HEAD');
  if (operation === 'rebase') expect(gap).toThrow(/not an ancestor/);
  expect(check()).toMatchObject({ same: true, head, baseCommit: base });
  expect(read('reviewed-merge.json')).toMatchObject({ head, base, mergeBase: base });
  expect(check().same).toBe(true);
  expect(gap()).toMatchObject({ ok: true, untrackedAtReview: 1 });
  const ledger = commit(LEDGER, 'Step 5\n');
  expect(gap).toThrow(/Step 5/);
  report.cycles[0].step5_commits = [{ commit: ledger, paths: [LEDGER], reason: 'ledger' }];
  save(report);
  expect(gap().ok).toBe(true);
  expect(gap().ok).toBe(true); // first push and first flag
  expect(fs.readFileSync(artifact('meta.json'))).toEqual(original);
  expect(() => buildContextPack(options)).toThrow(/new cycle/);
  expect(fs.readFileSync(artifact('meta.json'))).toEqual(original);
  expect(git('rev-parse', 'HEAD')).toBe(ledger);
}, 60000);

test('stacked change rebased after its parent lands, with the full review recovered by verification and QA', () => {
  git('branch', 'parent', 'HEAD');
  commit('child.js', 'child\n');
  const report = review();
  const cycle = report.cycles[0];
  cycle.personas[0] = '検証レビュアー';
  cycle.reviewed_context.received = [...cycle.personas];
  save(report);
  git('switch', '-q', 'main');
  git('merge', '-q', '--squash', 'parent');
  git('commit', '-q', '-m', 'squashed parent');
  git('switch', '-q', 'feat');
  git('rebase', '-q', '--onto', 'main', 'parent');
  expect(check().same).toBe(true);
  expect(gap().ok).toBe(true);
  git('commit', '-q', '--amend', '-m', 'rewritten again');
  expect(gap).toThrow(/ancestor/);
  expect(check).toThrow(/already|another|different/);
});

test('an unreviewed file that would be pushed in history stays visible even after it was removed', () => {
  review();
  advance();
  commit('private note.txt', 'private\n');
  git('rm', '-q', 'private note.txt');
  git('commit', '-q', '-m', 'remove note');
  expect(check()).toMatchObject({ same: false, paths: ['private note.txt'] });
  expect(fs.existsSync(artifact('reviewed-merge.json'))).toBe(false);
});

test('history-only rewrite with the same base passes, then a moved base or a different branch invalidates the record', () => {
  review();
  git('commit', '-q', '--amend', '-m', 'same content');
  expect(check().same).toBe(true);
  git('checkout', '-q', '-b', 'other');
  expect(gap).toThrow(/branch/);
  git('checkout', '-q', 'feat');
  git('branch', '-f', 'main', 'HEAD');
  expect(gap).toThrow(/base/);
});

test('an upstream addition is separate from a private file entering the feature in Step 5', () => {
  write('both.txt', 'local copy\n');
  const report = review();
  fs.unlinkSync(path.join(dir, 'both.txt'));
  advance('rebase', 'both.txt');
  expect(check().same).toBe(true);
  expect(gap()).toMatchObject({ ok: true, untrackedAtReview: 2 });
  const id = commit('private note.txt', 'unreviewed\n');
  report.cycles[0].step5_commits = [{ commit: id, paths: ['private note.txt'], reason: 'test' }];
  report.mutation = { user_decision: 'executed' };
  save(report);
  expect(gap()).toMatchObject({ ok: false, gap: ['private note.txt'] });
  expect(cli('--check-untracked').status).toBe(1);
});

test('the completed review must be the latest and fully received, and must match this pack, branch and base', () => {
  const report = review();
  const cycle = report.cycles[0];
  const proof = cycle.reviewed_context;
  for (const invalid of [
    {}, { ...report, mode: 'speed' }, { ...report, gate_override: { approved: true } },
    { ...report, cycle_abort_reason: 'cycle_limit' }, { ...report, total_cycles: 2 },
    { ...report, cycles: [cycle, { cycle_number: 2 }] },
    ...[{ personas: [] }, { review_mode: 'carried' }, { findings: [{ severity: '高', action: '未対応' }] },
      ...[{ result: 'pending' }, { received: [cycle.personas[0]] }, { head: proof.head.slice(0, 8) },
        { cycle: 2 }, { metaSha256: '0'.repeat(64) }].map((over) => ({ reviewed_context: { ...proof, ...over } }))]
      .map((over) => ({ ...report, cycles: [{ ...cycle, ...over }] })),
  ]) {
    save(invalid);
    expect(check, JSON.stringify(invalid)).toThrow();
  }
  save(report);
  git('branch', 'other-base', 'main');
  expect(() => checkReviewedMergeOnly({ ...options, baseRef: 'other-base' })).toThrow(/base/);
  git('switch', '-q', '-c', 'other');
  expect(check).toThrow(/branch/);
  git('switch', '-q', 'feat');
  write('.quality-check-passed', '{}');
  expect(check).toThrow(/flag/);
  fs.unlinkSync(path.join(dir, '.quality-check-passed'));
  write(artifact('meta.json'), JSON.stringify({ ...read('meta.json'), untracked: [] }));
  expect(check).toThrow(/meta|record/);
  expect(fs.existsSync(artifact('reviewed-merge.json'))).toBe(false);
}, 60000);

// 3.11.1 (#279, G2): report-example.md had no gate_override, and "no field" means "not overridden", as null does.
test.each([
  ['missing', undefined, true], ['null', null, true], ['an approval', { approved: true }, false], ['malformed', false, false],
])('a report whose gate_override is %s', (_name, value, passes) => {
  save({ ...review(), gate_override: value });
  advance();
  if (passes) expect(check().same).toBe(true);
  else expect(check).toThrow(/no completed review/);
});

test('the example report has every field the recheck reads', () => {
  const example = fs.readFileSync(path.resolve(__dirname, '../skills/project/quality-check/references/report-example.md'), 'utf8');
  const report = JSON.parse(/```json\r?\n([\s\S]*?)```/.exec(example)[1]);
  expect(report).toMatchObject({ gate_override: null, cycle_abort_reason: null, total_cycles: report.cycles.length });
});

test('requires clean tracked state both at review and now, complete metadata and the original objects', () => {
  write('app.js', 'not committed\n');
  review();
  expect(read('meta.json').dirty).toBe(true);
  git('restore', 'app.js');
  expect(check).toThrow(/dirty|clean/);
  const report = review();
  write('app.js', 'dirty now\n');
  expect(check).toThrow(/dirty|clean/);
  git('restore', 'app.js');
  const meta = read('meta.json');
  for (const invalid of [{ integrityOk: undefined }, { integrityOk: false }, { head: 'b'.repeat(40) }, { mergeBase: meta.head }]) {
    const contents = JSON.stringify({ ...meta, ...invalid });
    write(artifact('meta.json'), contents);
    const reviewed = { ...report.cycles[0].reviewed_context, ...invalid, metaSha256: createHash('sha256').update(contents).digest('hex') };
    save({ ...report, cycles: [{ ...report.cycles[0], reviewed_context: reviewed }] });
    expect(check).toThrow();
  }
});

test('the CLI gives NO on binary, mode or content differences, and no verdict when the report is missing', () => {
  review();
  advance();
  // Keep a clean working tree on filesystems where Git tracks the executable bit.
  fs.chmodSync(path.join(dir, 'app.js'), 0o755);
  git('update-index', '--chmod=+x', 'app.js');
  git('commit', '-q', '-m', 'mode');
  expect(check()).toMatchObject({ same: false, paths: ['app.js'] });
  commit('data.bin', Buffer.from([0, 12, 255]));
  expect(check()).toMatchObject({ same: false, paths: ['app.js', 'data.bin'] });
  const no = cli('--reviewed-merge-only');
  expect(no.status, no.stderr).toBe(1);
  expect(no.stdout).toContain('reviewed-merge-only: NO');
  expect(fs.existsSync(artifact('reviewed-merge.json'))).toBe(false);
  fs.unlinkSync(path.join(dir, '.quality-check-report.json'));
  expect(cli('--reviewed-merge-only').status).toBe(2);
});

test('a manual conflict resolution cannot establish the previous review', () => {
  commit('base.txt', 'change on feat\n');
  review();
  git('switch', '-q', 'main');
  commit('base.txt', 'change on main\n');
  git('switch', '-q', 'feat');
  expect(() => git('merge', '--no-edit', 'main')).toThrow();
  commit('base.txt', 'resolved manually\n');
  expect(check()).toMatchObject({ same: false, conflict: true, paths: ['base.txt'] });
});

test('the CLI revalidates the intermediate commit, each Step 5 path and the receipt before each use', () => {
  const report = review();
  advance();
  const yes = cli('--reviewed-merge-only');
  expect(yes.status, yes.stderr).toBe(0);
  expect(yes.stdout).toContain('reviewed-merge-only: YES');
  const original = read('reviewed-merge.json');
  const newHead = commit('unexpected.js', 'changed\n');
  report.cycles[0].step5_commits = [{ commit: newHead, paths: [LEDGER], reason: 'ledger' }];
  save(report);
  expect(gap).toThrow(/Step 5/);
  write(artifact('reviewed-merge.json'), JSON.stringify({ ...original, head: newHead }));
  expect(gap).toThrow();
  write(artifact('reviewed-merge.json'), JSON.stringify(original));
  report.cycles[0].reviewed_context.received = [];
  save(report);
  expect(gap).toThrow(/review|receiv/);
});

test.each(['preexisting', 'default-full'])('%s is compatible with the completion schema', (kind) => {
  const report = review();
  if (kind === 'preexisting') report.cycles[0].findings.push({ severity: '高', preexisting: true, action: 'PR に記録' });
  else delete report.cycles[0].review_mode;
  save(report);
  advance();
  expect(check().same).toBe(true);
});

test('a single verification reviewer cannot substitute for the first full review', () => {
  const report = review();
  const cycle = report.cycles[0];
  cycle.review_mode = 'verification';
  cycle.personas = cycle.reviewed_context.received = ['検証レビュアー'];
  save(report);
  advance();
  expect(check).toThrow(/no completed review/);
});

test.each(['missing', 'incomplete', 'duplicate', 'wrong-role', 'selection', 'verification-selection', 'prior-full'])('verification requires a coherent prior full review (%s)', (kind) => {
  const report = review();
  const first = report.cycles[0];
  if (kind === 'missing') delete first.findings;
  if (kind === 'duplicate') first.personas.push('統合レビュアー');
  if (kind === 'selection') first.personas.pop();
  if (kind === 'selection' || kind === 'prior-full') first.persona_selection_basis =
    ['統合レビュアー', 'QAエンジニア（ファルシフィケーション型）', '要件・仕様整合性レビュアー', 'パフォーマンスエンジニア', 'セキュリティエンジニア']
      .map((persona, i) => ({ persona, applied: i < 2, basis: 'example.js' }));
  if (kind === 'wrong-role') first.personas.push('検証レビュアー');
  if (kind === 'incomplete') first.reviewed_context = { result: 'incomplete', received: [] };
  else delete first.reviewed_context;
  fs.writeFileSync(artifact('findings.json'), '[]');
  options.cycle = 2;
  buildContextPack(options);
  cycleDir = path.join(outDir, 'cycle-2');
  const personas = ['検証レビュアー'];
  report.total_cycles = 2;
  report.cycles.push({ cycle_number: 2, review_mode: 'verification', personas, findings: [],
    reviewed_context: { ...read('review-context.json'), result: 'passed', received: personas } });
  if (kind === 'verification-selection') report.cycles[1].persona_selection_basis =
    [...personas, 'QAエンジニア（ファルシフィケーション型）'].map((persona) => ({ persona, applied: true, basis: 'example.js' }));
  save(report);
  advance();
  if (kind === 'prior-full') expect(check().same).toBe(true);
  else expect(check).toThrow(/no completed review/);
});
