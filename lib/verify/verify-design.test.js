'use strict';

// #270: the command end to end - one process per model, its results, and the models the design was tried on.
// Z3 itself (a 9 MB download) runs only where AI_DEV_HELM_TEST_Z3 is set (two legs of the CI); elsewhere the paths
// around it are tested with a stand-in.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { verifyDesign } = require('./index');
const { runExplore } = require('./explore');
const { ensureZ3, entryName, lockedVersion } = require('./z3-cache');

const FIXTURES = path.join(__dirname, '..', '..', 'test', 'fixtures', 'verify');
const CLI = path.join(__dirname, '..', '..', 'bin', 'cli.js');
const PLAIN = ['double-submit.mjs', 'shapes.mjs', 'stale-save.mjs', 'stuck.mjs'];
const WITH_Z3 = ['amount.mjs', 'anycount.mjs', 'rules.mjs'];
const noZ3 = async () => ({ error: 'offline' });

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-verify-design-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const copy = (...names) => names.map((name) => {
  fs.copyFileSync(path.join(FIXTURES, name), path.join(dir, name));
  return path.join(dir, name);
});
const model = (body, name = 'model.mjs') => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  return file;
};
const call = (name, rule = '() => true') => `enumerate({ name: '${name}', scope: 's', notCovered: 'n', cases: [1, 2], rules: { r: ${rule} }, reach: { two: (c) => c === 2 }, broken: [{ name: 'b', breaks: ['r'], cases: [3] }] })`;
const holds = '(c) => c !== 3';

describe('verify-design', () => {
  it('passes the good designs, each within 5 seconds, and writes what was checked', async () => {
    const files = copy(...PLAIN);
    const result = await verifyDesign(files, { z3: noZ3 });
    expect(result.lines.join('\n')).not.toMatch(/ ! /);
    expect(result.exitCode).toBe(0);
    for (const file of result.files) expect(file.ms).toBeLessThan(5000);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'double-submit.result.json'), 'utf8'));
    expect(saved).toMatchObject({ model: 'double-submit.mjs', code: 0, version: require('../../package.json').version });
    expect(saved.sha256).toMatch(/^[0-9a-f]{64}$/);
    // The number of states of the same design, counted by the independent checker it was first tried with.
    expect(saved.calls[0].covered).toBe(13084);
    const text = fs.readFileSync(path.join(dir, 'double-submit.result.md'), 'utf8');
    for (const part of [saved.sha256, '確認なしの記録は 1 件まで', '決済会社からの通知の経路', '範囲内で違反なし']) expect(text).toContain(part);
  });

  // The defects the design check has to find, as the main design. The steps are the ones known from the real cases.
  it.each([
    ['stale-save.mjs', '全部書くが、取り消し済みは断る', 'メモの保存で、段階が前に戻らない', ['担当者が編集画面を開く', '利用者が回答して、段階が進む', '担当者がメモを直して保存する']],
    ['stale-save.mjs', '画面の値を全部書く', '取り消しは、保存で元に戻らない', ['担当者が編集画面を開く', '別の担当者が取り消す', '担当者がメモを直して保存する']],
    ['stuck.mjs', '放置の回収なし', '止まったままにならない', ['処理を始める', '処理中にサーバーが落ちる']],
  ])('%s: finds what "%s" does wrong', async (file, name, rule, steps) => {
    let spec;
    (await import(pathToFileURL(path.join(FIXTURES, file)).href)).default({ explore: (given) => { spec = given; } });
    const { breaks: _breaks, name: _name, ...swap } = spec.broken.find((b) => b.name === name);
    const found = runExplore({ ...spec, ...swap }, { deadline: Infinity, maxStates: 200000 }).rules.find((r) => r.name === rule);
    expect(found).toMatchObject({ verdict: 'violated', steps });
  });

  it('1 for a violation, whatever else went wrong; 2 for anything short of a pass', async () => {
    const bad = model(`export default ({ enumerate }) => [${call('bad', '(c) => c === 1')}]`, 'bad.mjs');
    const good = model(`export default ({ enumerate }) => [${call('good', holds)}]`, 'good.mjs');
    const crash = model('throw new Error("boom")', 'crash.mjs');
    expect((await verifyDesign([good])).exitCode).toBe(0);
    expect((await verifyDesign([good, crash])).exitCode).toBe(2);
    expect((await verifyDesign([good, bad, crash])).exitCode).toBe(1);
  });

  it.each([
    ['an empty list', 'export default () => []', /1 つもありません/],
    ['no default function', 'export default []', /export default/],
    ['a call that is not returned', `export default ({ enumerate }) => { ${call('a', holds)}; return [${call('b', holds)}]; }`, /返していないもの/],
    ['the same call twice', `export default ({ enumerate }) => { const a = ${call('a', holds)}; return [a, a]; }`, /2 回返したもの/],
    ['something that is no call', 'export default () => [{ kind: "explore", spec: {} }]', /だけを入れてください/],
    ['two calls of one name', `export default ({ enumerate }) => [${call('a', holds)}, ${call('a', holds)}]`, /名前が重なっています/],
    ['a syntax error', 'export default (', /SyntaxError/],
    ['a process that ends itself', `export default ({ enumerate }) => { process.exit(0); }`, /途中で終わりました/],
    ['a rule nothing breaks', `export default ({ enumerate }) => [${call('a')}]`, /が破れません/],
  ])('%s is a mistake in the model (2)', async (_name, body, message) => {
    const result = await verifyDesign([model(body)]);
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toMatch(message);
  });

  it('keeps the calls that finished when a model is stopped at the time limit', async () => {
    const endless = 'enumerate({ name: "endless", scope: "s", notCovered: "n", cases: () => { for (;;); }, rules: { r: () => true }, reach: { x: () => true }, broken: [{ name: "b", breaks: ["r"], cases: [1] }] })';
    const result = await verifyDesign([model(`export default ({ enumerate }) => [${call('first', holds)}, ${endless}]`)], { timeoutMs: 1500 });
    expect(result.exitCode).toBe(2);
    expect(result.files[0].calls.map((c) => [c.name, c.rules[0].verdict])).toEqual([['first', 'bounded'], ['endless', 'unknown']]);
  });

  it('without Z3 only the calls that need it stay undecided', async () => {
    const body = `export default ({ enumerate, prove }) => [${call('plain', holds)}, prove({ name: 'z', notCovered: 'n', model: () => { throw new Error('must not run'); } })]`;
    const result = await verifyDesign([model(body)], { z3: noZ3 });
    expect(result.exitCode).toBe(2);
    expect(result.files[0].calls.map((c) => c.rules[0].verdict)).toEqual(['bounded', 'unknown']);
    expect(result.files[0].calls[1].rules[0].detail).toContain('offline');
  });

  // The model's own time is 1 second here (the limit less the margin); waiting for Z3 takes longer than that.
  const proveFirst = `export default ({ enumerate, prove }) => [prove({ name: 'z', notCovered: 'n', model: () => { throw new Error('ran'); } }), ${call('after', holds)}]`;
  const slowly = (answer) => async () => { await new Promise((resolve) => { setTimeout(resolve, 1500); }); return answer; };
  it('does not count the wait for Z3 as the time of the model, whether it comes or not', async () => {
    const place = path.join(dir, 'place');
    fs.mkdirSync(path.join(place, 'node_modules', 'z3-solver'), { recursive: true });
    fs.writeFileSync(path.join(place, 'node_modules', 'z3-solver', 'index.js'), 'exports.init = async () => ({ Context: class {} });');
    const run = async (answer) => (await verifyDesign([model(proveFirst)], { z3: slowly(answer), timeoutMs: 4000 })).files[0].calls;
    const failed = await run({ error: 'offline' });
    expect(failed[0].rules[0]).toMatchObject({ verdict: 'unknown', detail: 'Z3 を使えません: offline' });
    expect(failed[1].rules[0].verdict).toBe('bounded');
    const came = await run({ dir: place, temporary: false });
    expect(came[0].problems.join()).toMatch(/ran/); // the model was given Z3
    expect(came[1].rules[0].verdict).toBe('bounded');
  });

  it('a place of Z3 that cannot be loaded leaves only its calls undecided, and one of this run alone is removed', async () => {
    const place = path.join(dir, 'place');
    fs.mkdirSync(place);
    const result = await verifyDesign([model(proveFirst)], { z3: async () => ({ dir: place, temporary: true }) });
    const [z, after] = result.files[0].calls.map((c) => c.rules[0]);
    expect(z).toMatchObject({ verdict: 'unknown', detail: expect.stringContaining('入れ直します') });
    expect(after.verdict).toBe('bounded');
    expect(fs.existsSync(place)).toBe(false);
  });

  it('what is left when the time of the model is up is undecided, not a mistake in the model', async () => {
    const slow = `explore({ name: 'slow', scope: 's', notCovered: 'n', initial: [0], actions: () => ['a'], step: (s) => { const until = Date.now() + 5; while (Date.now() < until); return s + 1; }, done: null, noEnd: 'x',
      rules: { r: (s) => s >= 0 }, reach: { one: (s) => s === 1 }, broken: [{ name: 'b', breaks: ['r'], step: () => -1 }] })`;
    const result = await verifyDesign([model(`export default ({ explore, enumerate }) => [${slow}, ${call('after', holds)}]`)], { timeoutMs: 4000 });
    expect(result.exitCode).toBe(2);
    expect(result.files[0].calls.map((c) => [c.problems, c.rules[0].verdict, c.rules[0].detail])).toEqual(Array(2).fill([[], 'unknown', '時間の上限で打ち切り']));
  });

  it('asks for Z3 once for all models, and only when a model needs it', async () => {
    let asked = 0;
    const z3 = async () => { asked += 1; return { error: 'offline' }; };
    await verifyDesign(copy('shapes.mjs'), { z3 });
    expect(asked).toBe(0);
    await verifyDesign(copy(...WITH_Z3), { z3 });
    expect(asked).toBe(1);
  });

  it('an earlier result does not stand for a run that could not start', async () => {
    const file = model(`export default ({ enumerate }) => [${call('a', holds)}]`);
    await verifyDesign([file]);
    fs.writeFileSync(file, 'throw new Error("boom")');
    await verifyDesign([file]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'model.result.json'), 'utf8')).code).toBe(2);
  });

  it('the command ends with 2, never 1, when it cannot run', () => {
    const run = (...args) => spawnSync(process.execPath, [CLI, 'verify-design', ...args], { cwd: dir, encoding: 'utf8' });
    expect(run('missing.mjs')).toMatchObject({ status: 2, stderr: expect.stringContaining('ファイルがありません') });
    // PowerShell and cmd hand a pattern over as it is written.
    expect(run('none/*.mjs')).toMatchObject({ status: 2, stderr: expect.stringContaining('合うファイルがありません') });
    expect(run(model('', 'model.js')).status).toBe(2);
    expect(run().status).toBe(2);
    const file = model(`export default ({ enumerate }) => [${call('bad', '(c) => c === 1')}]`);
    expect(run(path.basename(file))).toMatchObject({ status: 1, stdout: expect.stringContaining('違反: r') });
    // Every file the pattern stands for is looked at, not the first one only.
    model(`export default ({ enumerate }) => [${call('a', holds)}]`, 'a.mjs');
    const all = run('*.mjs');
    expect(all).toMatchObject({ status: 1, stdout: expect.stringContaining('違反: r') });
    expect(all.stdout.match(/^■ .+$/gm)).toHaveLength(2);
    fs.rmSync(path.join(dir, 'a.mjs'));
    // A result that cannot be written: a directory stands in its place.
    fs.rmSync(path.join(dir, 'model.result.json'));
    fs.mkdirSync(path.join(dir, 'model.result.json'));
    expect(run(path.basename(file)).status).toBe(2);
  });
});

describe('the Z3 cache', () => {
  let saved;
  beforeEach(() => { saved = process.env.AI_DEV_HELM_CACHE_DIR; process.env.AI_DEV_HELM_CACHE_DIR = path.join(dir, 'cache'); });
  afterEach(() => { if (saved === undefined) delete process.env.AI_DEV_HELM_CACHE_DIR; else process.env.AI_DEV_HELM_CACHE_DIR = saved; });
  const root = () => path.join(dir, 'cache', 'z3');
  // Stands in for npm: records how it was called and installs a package of the given version.
  const npm = (version = lockedVersion(), exit = 0) => {
    const script = path.join(dir, 'npm.js');
    fs.writeFileSync(script, `
      const fs = require('fs'), path = require('path');
      fs.appendFileSync(${JSON.stringify(path.join(dir, 'npm.log'))}, JSON.stringify({ args: process.argv.slice(2), files: fs.readdirSync('.').sort() }) + '\\n');
      if (${exit}) {
        // As npm does: nothing at all with --silent, and a line about its log at the end.
        if (!process.argv.includes('--silent')) console.error('npm error code ENOTCACHED\\nnpm error request failed: offline\\nnpm error Log files were not written due to the config logs-max=0');
        process.exit(${exit});
      }
      fs.mkdirSync('node_modules/z3-solver', { recursive: true });
      fs.writeFileSync('node_modules/z3-solver/package.json', JSON.stringify({ version: ${JSON.stringify(version)} }));`);
    return { file: process.execPath, pre: [script], shell: false };
  };
  const log = () => fs.readFileSync(path.join(dir, 'npm.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));

  it('installs what the lock file records, without install scripts, once', () => {
    const first = ensureZ3({ npm: npm() });
    expect(first).toEqual({ dir: path.join(root(), entryName()), temporary: false });
    expect(ensureZ3({ npm: npm() })).toEqual(first);
    expect(log()).toEqual([{ args: ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], files: ['package-lock.json', 'package.json'] }]);
    expect(fs.readdirSync(root())).toEqual([entryName()]);
  });

  it('leaves nothing behind when the download fails or brings another version', () => {
    expect(() => ensureZ3({ npm: npm(undefined, 1) })).toThrow('を取得できません（code ENOTCACHED / request failed: offline）');
    expect(() => ensureZ3({ npm: npm('0.0.1') })).toThrow(/ではありません/);
    expect(fs.readdirSync(root())).toEqual([]);
  });

  it('two runs at the same time end with one entry, which both use', async () => {
    const script = `const { ensureZ3 } = require(${JSON.stringify(path.join(__dirname, 'z3-cache.js'))}); process.stdout.write(ensureZ3({ npm: ${JSON.stringify(npm())} }).dir);`;
    const run = () => new Promise((resolve) => {
      const child = spawn(process.execPath, ['-e', script], { windowsHide: true });
      let out = '';
      child.stdout.on('data', (part) => { out += part; });
      child.on('close', () => resolve(out));
    });
    expect(await Promise.all([run(), run()])).toEqual(Array(2).fill(path.join(root(), entryName())));
    expect(fs.readdirSync(root())).toEqual([entryName()]);
  });

  it('does not use or replace an unfinished entry: this run gets its own copy', () => {
    const entry = path.join(root(), entryName());
    fs.mkdirSync(entry, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(entry, 'half'), '');
    const result = ensureZ3({ npm: npm(), waitMs: 0 });
    expect(result.temporary).toBe(true);
    expect(result.dir).not.toBe(entry);
    expect(fs.readdirSync(entry)).toEqual(['half']);
  });

  it('the lock file pins exactly the version asked for, with its integrity', () => {
    const lock = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'shared', 'verify', 'z3', 'package-lock.json'), 'utf8'));
    expect(lockedVersion()).toMatch(/^\d+\.\d+\.\d+$/);
    for (const [name, entry] of Object.entries(lock.packages)) if (name) expect(entry).toMatchObject({ integrity: expect.stringMatching(/^sha512-/), resolved: expect.stringMatching(/^https:\/\/registry\.npmjs\.org\//) });
    expect(lock.packages['node_modules/z3-solver'].version).toBe(lockedVersion());
  });
});

// Z3 counts its own limit in processor time: on a machine short of it, the time limit of the file can come first and the
// reason reads differently, or a violation behind an undecided case is not reached and stays undecided (never a pass).
// Only the questions Z3 cannot decide are tried again.
const SLOW = { timeout: 60000, retry: 2 };
const LONG = { timeout: 60000 };
describe.skipIf(!process.env.AI_DEV_HELM_TEST_Z3)('with the real Z3', () => {
  const prove = (body) => model(`export default ({ prove, compatible }) => [${body}]`);
  const about = (rest) => `prove({ name: 'p', notCovered: 'n', model: ({ Int, And, Not, Bool }) => { const x = Int.const('x'); return { assume: [x.ge(0)], noCases: 'one', claim: x.ge(0), broken: [{ name: 'b', claim: x.gt(0) }], ${rest} }; } })`;

  it('proves the good designs, each within 5 seconds', async () => {
    await verifyDesign([prove(about(''))]); // the first download is not counted
    const result = await verifyDesign(copy(...WITH_Z3));
    expect(result.lines.join('\n')).not.toMatch(/ ! /);
    expect(result.exitCode).toBe(0);
    for (const file of result.files) expect(file.ms).toBeLessThan(5000);
  }, 120000);

  const check = async (_name, rest, code, message) => {
    const result = await verifyDesign([prove(about(rest))], { timeoutMs: 9000 });
    expect(result.lines.join('\n')).toMatch(message);
    expect(result.exitCode).toBe(code);
    if (message.source === '未確認') expect(result.files[0].calls[0]).toMatchObject({ problems: [], rules: [{ verdict: 'unknown', detail: expect.stringContaining('Z3 が判定できません') }] });
  };
  it.each([
    ['a claim that fails, with the value', "claim: x.lt(100)", 1, /成り立ちません: x = \d{3,}/],
    ['cases that leave a value out', "noCases: undefined, cases: { zero: x.eq(0), more: x.gt(1) }", 1, /当てはまらない値があります: x = 1$/m],
    ['a claim that fails in one case', "noCases: undefined, cases: { zero: x.eq(0), more: x.gt(0) }, claim: x.eq(0)", 1, /場合「more」で成り立ちません/],
    ['assumptions no value meets', 'assume: [x.gt(0), x.lt(0)]', 2, /assume（前提）どうしが矛盾/],
    ['a JavaScript comparison as the claim', 'claim: x === x', 2, /Z3 の式で書きます/],
    ['a broken design that holds', "broken: [{ name: 'b', claim: x.ge(0) }]", 2, /違反が出ません/],
    ['no broken design', 'broken: []', 2, /broken/],
    ['neither cases nor a reason', 'noCases: undefined', 2, /noCases/],
    ['cases that overlap: a remark, not a violation', "noCases: undefined, cases: { low: x.le(1), high: x.ge(1) }", 0, /注: 場合「low」と「high」は重なります: x = 1$/m],
  ])('%s', LONG, check);
  it.each([
    // x^3 + y^3 = z^3: no solution, and Z3 does not find that out.
    ['a question Z3 cannot decide', "claim: Not(And(x.gt(0), Int.const('y').gt(0), Int.const('z').gt(0), x.mul(x).mul(x).add(Int.const('y').mul(Int.const('y')).mul(Int.const('y'))).eq(Int.const('z').mul(Int.const('z')).mul(Int.const('z')))))", 2, /未確認/],
    // The same question in one case, a plain violation in the next.
    ['a violation behind a case Z3 cannot decide', "noCases: undefined, cases: { cubes: And(x.gt(0), Int.const('y').gt(0), Int.const('z').gt(0), x.mul(x).mul(x).add(Int.const('y').mul(Int.const('y')).mul(Int.const('y'))).eq(Int.const('z').mul(Int.const('z')).mul(Int.const('z')))), any: x.ge(0) }, claim: x.lt(5)", 1, /場合「any」で成り立ちません/],
  ])('%s', SLOW, check);

  it('a broken design Z3 cannot decide leaves the claim undecided, not mistaken', SLOW, async () => {
    const cubes = "Not(And(x.gt(0), Int.const('y').gt(0), Int.const('z').gt(0), x.mul(x).mul(x).add(Int.const('y').mul(Int.const('y')).mul(Int.const('y'))).eq(Int.const('z').mul(Int.const('z')).mul(Int.const('z')))))";
    const [found] = (await verifyDesign([prove(about(`broken: [{ name: 'cubes', claim: ${cubes} }]`))], { timeoutMs: 9000 })).files[0].calls;
    expect(found).toMatchObject({ problems: [], rules: [{ verdict: 'unknown', detail: expect.stringContaining('わざと壊した設計「cubes」を調べ切れません') }] });
  });

  const rulesOf = (rest) => `compatible({ name: 'c', notCovered: 'n', model: ({ Bool, Implies, Not, And }) => {
    const [admin, closed, edit] = ['admin', 'closed', 'edit'].map((v) => Bool.const(v));
    return { assume: [], outcomes: [edit], situations: { any: Bool.val(true) }, rules: { a: Implies(admin, edit), b: Implies(closed, Not(edit)), c: Implies(admin, admin) },
      broken: [{ name: 'x', rules: { yes: edit, no: Not(edit) } }], ${rest} }; } })`;
  it('finds rules that cannot be kept together in some situation, and names only those', async () => {
    const result = await verifyDesign([prove(rulesOf(''))]);
    expect(result.exitCode).toBe(1);
    expect(result.files[0].calls[0].rules[0].example).toBe('場面「any」で、「a」と「b」を同時に守れる結果がありません: admin = true, closed = true');
    expect((await verifyDesign([prove(rulesOf('assume: [Not(And(admin, closed))]'))])).exitCode).toBe(0);
    const never = await verifyDesign([prove(rulesOf('situations: { never: And(admin, Not(admin)) }'))]);
    expect(never.exitCode).toBe(2);
    expect(never.lines.join('\n')).toMatch(/起こり得ません/);
  }, 60000);
});
