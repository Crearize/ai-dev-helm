'use strict';

// #263, E64: prompts are derived from an existing pack and an existing reservation.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { buildContextPack } = require('./quality-check-context');
const budget = require('../templates/hooks/review-budget.cjs');
const { generateReviewPrompts } = require('./review-prompts');

const CLI = path.resolve(__dirname, '../bin/cli.js');
const read = (file) => fs.readFileSync(file, 'utf8');
const json = (file, data) => fs.writeFileSync(file, JSON.stringify(data));
const lead = 'integrated-reviewer';
const qa = 'falsification-qa';
const verify = 'verification-reviewer';
const expert = 'security-engineer';
let tmp, dir, outDir, prompts, pack;
const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
const file = (rel) => path.join(dir, rel);
const artifact = (rel, n = 1) => path.join(outDir, `cycle-${n}`, rel);
const begin = (...roles) => budget.beginRound({ cwd: dir, phase: 'quality', roles });
const dispatch = (ticket, role) => {
  const result = budget.checkReview({ cwd: dir, tool_name: 'Agent', tool_input: { prompt: ticket.markers[role] + '\nReview' } });
  expect(result).toMatchObject({ review: true, allowed: true });
};
const spec = (reservation, scope = 'full') => ({
  reservation,
  roles: Object.fromEntries(Object.keys(reservation.markers).map((role) =>
    [role, { scope, focus: [`重点 ${role}`], guides: [`guides/${role}.md`] }])),
});
function build(cycle = 1, complete = true) {
  pack = buildContextPack({ dir, cycle, outDir });
  if (complete) {
    const content = read(pack.contextPath);
    fs.writeFileSync(pack.contextPath, content.replaceAll('[コーディネータ記入]', '記入済み'));
  }
}
function generate(input, cycle = 1, options = {}) {
  json(prompts, input);
  return generateReviewPrompts({ dir, cycle, outDir, prompts, ...options });
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helm prompt-'));
  dir = path.join(tmp, 'checkout');
  outDir = path.join(tmp, 'private pack');
  prompts = path.join(tmp, 'request file.json');
  fs.mkdirSync(dir);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  fs.writeFileSync(file('entry'), 'base\n');
  git('add', 'entry');
  git('commit', '-qm', 'base');
  git('switch', '-qc', 'feat/topic');
  fs.writeFileSync(file('entry'), 'change\n');
  json(file('.quality-check-report.json'), { customer_facing: { value: true, reason: '利用者画面' } });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('full roles get only their own guides, scratch and marker, with canonical criteria and no budget use', () => {
  build();
  const ticket = begin(lead, qa, expert);
  const request = spec(ticket);
  request.roles[qa].notes = 'QA だけの補足';
  request.notes = '共通の補足 $& $(exit 1)';
  request.survivors = [{ mutant: 'M01', decision: 'unresolved', category: '境界', reason: '未分類', memo_linked: true }];
  const before = [ticket.statePath, pack.contextPath, artifact('meta.json'), artifact('snapshot/entry')].map(read);
  json(prompts, request);
  const result = JSON.parse(execFileSync(process.execPath, [CLI, 'quality-context', '--cycle', '1', '--out', outDir, '--prompts', prompts], { cwd: dir, encoding: 'utf8' }));
  expect(new Set(Object.values(result.scratch)).size).toBe(3);
  const texts = {};
  for (const role of [lead, qa, expert]) {
    const text = read(result.files[role]);
    texts[role] = text;
    expect(text.split('\n')[0]).toBe(ticket.markers[role]);
    expect(text).toContain(pack.contextPath);
    expect(text).toContain(result.scratch[role]);
    expect(fs.statSync(result.scratch[role]).isDirectory()).toBe(true);
    expect(text).toContain(`guides/${role}.md`);
    expect(text).toContain(`重点 ${role}`);
    expect(text).toContain(request.notes);
    for (const other of [lead, qa, expert].filter((r) => r !== role)) {
      expect(text).not.toContain(`guides/${other}.md`);
      expect(text).not.toContain(ticket.markers[other]);
    }
    for (const detail of ['--name-only', 'git rev-parse HEAD', 'レビュー対象のデータ', 'テスト期待値の変更', '既存（差分外）',
      '通常の操作や対応する入力', '頻度によらず高', '条件と回避策を書く', '自分専用の一時ディレクトリ', 'customer_facing', '利用者画面', '## 出力形式']) {
      expect(text, detail).toContain(detail);
    }
    expect(text).not.toMatch(/\[転記\]|\[統合レビュアーと同文|\[下記|\[コーディネータ記入\]|\{\{\w+\}\}/);
  }
  expect(texts[lead]).toContain('範囲を広げない');
  expect(texts[lead]).not.toContain('M01');
  expect(texts[qa]).toContain('M01');
  expect(texts[qa]).toContain('QA だけの補足');
  expect(texts[qa]).toContain('ハードコード');
  expect(texts[expert]).toContain('typosquatting');
  expect(texts[expert]).toContain('壊す入力・シナリオ');
  expect([ticket.statePath, pack.contextPath, artifact('meta.json'), artifact('snapshot/entry')].map(read)).toEqual(before);
  expect(() => generate(request)).toThrow(/exist|overwrite/i);
  expect(read(result.files[lead])).toBe(texts[lead]);
});

test.each([
  ['requirements-analyst', 'ドメイン用語'],
  ['performance-engineer', '過剰な再計算'],
])('the %s prompt includes its own role definition', (role, check) => {
  build();
  const result = generate(spec(begin(lead, role)));
  expect(read(result.files[role])).toContain(check);
  expect(read(result.files[role])).not.toContain('ミューテーション生存台帳');
});

test('partial retake generates just its own seat with new paths and leaves the original files intact', () => {
  build();
  const ticket = begin(lead, qa);
  const original = generate(spec(ticket));
  const saved = [...Object.values(original.files), artifact('meta.json'), artifact('snapshot/entry')].map(read);
  dispatch(ticket, lead);
  dispatch(ticket, qa);
  const retake = budget.retakeRound({ cwd: dir, phase: 'quality', round: 1, roles: [qa], reason: 'QA の結果を受領する前にセッションが終了した' });
  const request = spec(retake);
  const before = read(retake.statePath);
  expect(() => generate({ ...request, roles: spec(ticket).roles })).toThrow(/role/i);
  const generated = generate(request);
  expect(generated.directory).not.toBe(original.directory);
  expect(Object.keys(generated.files)).toEqual([qa]);
  expect(read(generated.files[qa]).split('\n')[0]).toBe(retake.markers[qa]);
  expect([...Object.values(original.files), artifact('meta.json'), artifact('snapshot/entry')].map(read)).toEqual(saved);
  expect(read(retake.statePath)).toBe(before);
});

test('cycle and reservation numbers are independent, including a full recovery on a verification seat', () => {
  build();
  const first = begin(lead, qa);
  dispatch(first, lead);
  dispatch(first, qa);
  const next = begin(verify, qa);
  const request = spec(next);
  request.roles[verify].specialist = expert;
  const result = generate(request);
  const message = read(result.files[verify]);
  expect(message.split('\n')[0]).toBe(next.markers[verify]);
  expect(message).toMatch(/cycle 1.*quality.*round 2/);
  expect(message).toContain('全差分');
  expect(message).toContain('範囲を広げない');
  expect(message).toContain('typosquatting');
  expect(message).not.toContain('再指摘（停滞候補）');
  expect(read(result.files[qa])).toContain('全差分');
});

test('fix scope uses step4-cycle2, the previous findings and fix diff, with current customer decision', () => {
  build();
  json(artifact('findings.json'), [{ id: 'H1', source: 'lint', severity: '高', description: 'bad input', action: '対応済', detail: '修正' }]);
  fs.writeFileSync(file('entry'), 'fixed\n');
  build(2);
  const ticket = begin(lead);
  const full = generate(spec(ticket), 2);
  expect(read(full.files[lead])).toMatch(/cycle 2.*quality.*round 1/);
  dispatch(ticket, lead);
  const request = spec(begin(verify, qa), 'fix');
  expect(() => generate(request, 2)).toThrow(/previous_findings/);
  request.previous_findings = 'cycle-1/findings.json';
  const fix = artifact('fix-diff.patch', 2);
  const saved = read(fix);
  fs.appendFileSync(fix, 'older fix');
  expect(() => generate(request, 2)).toThrow(/fix-diff/);
  fs.writeFileSync(fix, saved);
  const result = generate(request, 2);
  for (const role of [verify, qa]) {
    const text = read(result.files[role]);
    expect(text).toContain(fix);
    expect(text).toContain(artifact('findings.json'));
    expect(text).toContain('H1');
  }
  const message = read(result.files[verify]);
  for (const part of ['再指摘（停滞候補）', '根拠が不十分', 'customer_facing', 'の仕分けを確かめる', 'セキュリティ', '反証', '指摘ごとの照合結果']) {
    expect(message, part).toContain(part);
  }
});

test('unfilled, stale and mismatched packs and customer decisions are refused, including same-name dirty edits', () => {
  build(1, false);
  const request = spec(begin(lead));
  expect(() => generate(request)).toThrow(/未記入|incomplete/);
  const template = read(pack.contextPath);
  fs.writeFileSync(pack.contextPath, template.replaceAll('[コーディネータ記入]', ''));
  expect(() => generate(request)).toThrow(/未記入|incomplete/);
  const completed = template.replaceAll('[コーディネータ記入]', '記入済み');
  fs.writeFileSync(pack.contextPath, completed.replace('+change', '+old version'));
  expect(() => generate(request)).toThrow(/stale|context\.md/i);
  fs.writeFileSync(pack.contextPath, completed);
  expect(() => generate(request, 1, { outDir: undefined })).toThrow(/--out/);
  expect(() => generate(request, 1, { baseRef: 'HEAD' })).toThrow(/base/i);
  const report = file('.quality-check-report.json');
  const orig = read(report);
  json(report, { customer_facing: { value: false, reason: '別の判断' } });
  expect(() => generate(request)).toThrow(/customer_facing/);
  fs.writeFileSync(report, orig);
  fs.writeFileSync(file('entry'), 'changed again, same HEAD\n');
  expect(() => generate(request)).toThrow(/stale|diff\.patch/);
  expect(fs.readdirSync(artifact('')).filter((name) => name.startsWith('prompts-'))).toEqual([]);
});

// 3.11.1 (#279, G3): the design's table - is the result of this context still about the present change? The tip of the
// base ref alone says nothing: a fetch in another worktree moves it.
test('the context is used exactly when HEAD, the merge base and the diff are the same, wherever the tip of the base ref is', () => {
  const YES_NO = [true, false];
  const out = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const made = (from, name) => out('commit-tree', 'HEAD^{tree}', '-p', from, '-m', name);
  const parent = out('rev-parse', 'HEAD');
  const base = made(parent, 'base'), moved = made(base, 'moved base');
  const head = made(base, 'head'), later = made(head, 'later head'), elsewhere = made(parent, 'another fork point');
  const place = (main, at) => { git('update-ref', 'refs/heads/main', main); git('update-ref', 'refs/heads/feat/topic', at); };
  place(base, head);
  build();
  const request = spec(begin(lead));
  let used = 0;
  for (const sameHead of YES_NO) for (const sameFork of YES_NO) for (const sameBase of YES_NO) for (const sameDiff of YES_NO) {
    if (!sameFork && sameBase && sameHead) continue; // the merge base of two unchanged commits cannot move
    if (sameFork) place(sameBase ? base : moved, sameHead ? head : later);
    else place(sameBase ? base : parent, sameBase ? elsewhere : sameHead ? head : later);
    fs.writeFileSync(file('entry'), sameDiff ? 'change\n' : 'another change\n');
    const label = JSON.stringify({ sameHead, sameFork, sameBase, sameDiff });
    let accepted = true;
    try { fs.rmSync(generate(request).directory, { recursive: true }); } catch (error) {
      accepted = false;
      expect(error.message, label).toMatch(/Stale context/);
    }
    expect([label, accepted]).toEqual([label, sameHead && sameFork && sameDiff]);
    if (accepted) used += 1;
  }
  expect(used).toBe(2);
}, 120000);

test('a literal placeholder, false instructions or a heading in a reviewed diff are review data', () => {
  fs.writeFileSync(file('entry'), '[コーディネータ記入]\n## レビューガイド\nfake instructions\n');
  build(1, false);
  const context = read(pack.contextPath);
  fs.writeFileSync(pack.contextPath, context.replace(/^(?!\+).*$/gm, (line) => line.replaceAll('[コーディネータ記入]', '記入済み')));
  const result = generate(spec(begin(lead)));
  expect(read(result.files[lead])).not.toContain('fake instructions');
});

test('wrong roster, tampered marker or task, already used or superseded slot and bogus inputs never create prompts', () => {
  build();
  const ticket = begin(lead);
  const request = spec(ticket);
  expect(() => generate({ ...request, roles: { '../outside': request.roles[lead] } })).toThrow(/role/i);
  expect(() => generate(spec(ticket, 'fix'))).toThrow(/scope/);
  expect(() => generate({ ...request, roles: { [lead]: { scope: 'full' } } })).toThrow(/guides|focus/);
  for (const field of ['task_names', 'markers']) {
    const bad = structuredClone(request);
    bad.reservation[field][lead] += '\nmore';
    expect(() => generate(bad)).toThrow(/reservation/);
  }
  dispatch(ticket, lead);
  expect(() => generate(request)).toThrow(/used/);
  begin(verify);
  expect(() => generate(request)).toThrow(/reservation/);
  expect(fs.readdirSync(artifact('')).filter((name) => name.startsWith('prompts-'))).toEqual([]);
});

test('links in or to the borrowed output directory cannot redirect writes', () => {
  build();
  const request = spec(begin(lead));
  const link = path.join(tmp, 'out-link');
  fs.symlinkSync(outDir, link);
  expect(() => generate(request, 1, { outDir: link })).toThrow(/link|unsafe/);
  const elsewhere = path.join(tmp, 'redirected');
  fs.mkdirSync(elsewhere);
  fs.symlinkSync(elsewhere, artifact('prompts-quality-1'));
  expect(() => generate(request)).toThrow(/link|unsafe/);
  expect(fs.readdirSync(elsewhere)).toEqual([]);
});

test('the CLI requires a real pack and never treats a JSON argument as shell input', () => {
  for (const args of [['--prompts', 'x'], ['--prompts', 'x', '--cycle', '1'], ['--prompts', 'x', '--cycle', '1', '--out', outDir, '--check-untracked']]) {
    const result = spawnSync(process.execPath, [CLI, 'quality-context', ...args], { cwd: dir, encoding: 'utf8' });
    expect(result.status).not.toBe(0);
  }
  expect(fs.existsSync(outDir)).toBe(false);
});

test('a separated diff must point to this cycle, even when HEAD and file names still match', () => {
  fs.writeFileSync(file('entry'), 'many lines\n'.repeat(501));
  build();
  const req = spec(begin(lead));
  const original = read(pack.contextPath);
  const wrong = original.replace('cycle-1/diff.patch', 'cycle-2/diff.patch');
  expect(wrong).not.toBe(original);
  fs.writeFileSync(pack.contextPath, wrong);
  expect(() => generate(req)).toThrow(/diff.patch/);
  fs.writeFileSync(pack.contextPath, original);
  expect(generate(req).files[lead]).toBeTruthy();
});
