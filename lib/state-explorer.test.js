// 3.12.0 (#286): the explorers a product copies for its exhaustive tests (skills/project/test-design/assets), and the
// examples of the guide that go with them, run as written.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { execFileSync, spawnSync } = require('child_process');
const ts = require('typescript');

const SKILL = path.join(__dirname, '..', 'skills', 'project', 'test-design');
const read = (...rel) => fs.readFileSync(path.join(SKILL, ...rel), 'utf8').replace(/\r\n/g, '\n');
const SOURCE = read('assets', 'state-explorer.ts.template');
const JAVA = read('assets', 'StateExplorer.java.template');
const GUIDE = read('references', 'exhaustive-tests.md');
const blocks = (lang) => [...GUIDE.matchAll(new RegExp(`^\`\`\`${lang}\\n([\\s\\S]*?)^\`\`\`$`, 'gm'))].map((m) => m[1]);
const OPTIONS = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, verbatimModuleSyntax: true };
vi.setConfig({ testTimeout: 120000 });

let dir;
let exploreAll;
beforeAll(async () => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'state-explorer-')));
  const file = path.join(dir, 'state-explorer.mjs');
  fs.writeFileSync(file, ts.transpileModule(SOURCE, { compilerOptions: OPTIONS }).outputText);
  ({ exploreAll } = await import(pathToFileURL(file).href));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

// A counter from 0 to 3.
const spec = (over = {}) => ({
  initial: [{ n: 0 }],
  actions: () => ['add', 'reset'],
  step: (s, a) => (a === 'reset' ? { n: 0 } : { n: Math.min(3, s.n + 1) }),
  rules: { small: (s) => s.n <= 3 },
  stepRules: { 'by one': (s, a, t) => a === 'reset' || t.n - s.n <= 1 },
  reach: { full: (s) => s.n === 3 },
  broken: [{ name: 'no limit', breaks: ['small'], step: (s) => ({ n: Math.min(9, s.n + 1) }) }, { name: 'jumps', breaks: ['by one'], step: () => ({ n: 3 }) }],
  ...over,
});
const failure = (over) => {
  try {
    exploreAll(spec(over));
  } catch (error) {
    return error.message;
  }
  return '';
};

describe('the TypeScript explorer', () => {
  test('visits every state once and says how many', () => {
    expect(exploreAll(spec())).toEqual({ states: 4, transitions: 8 });
    // The order of the keys makes no second state.
    expect(exploreAll(spec({ step: (s, a) => (a === 'reset' ? { n: 0, m: 1 } : { m: 1, n: Math.min(3, s.n + 1) }), initial: [{ n: 0, m: 1 }], broken: spec().broken.map((b) => ({ ...b, initial: [{ n: 0 }] })) })).states).toBe(4);
  });

  test('a broken rule comes with a shortest way to it', () => {
    const message = failure({ step: (s, a) => (a === 'reset' ? { n: 0 } : { n: s.n + 1 > 5 ? 5 : s.n + 1 }) });
    expect(message).toMatch(/決まりが破れました: small\n {4}1\. add\n {4}2\. add\n {4}3\. add\n {4}4\. add\n {4}状態: \{"n":4\}/);
    expect(failure({ initial: [{ n: 8 }] })).toMatch(/決まりが破れました: small\n {4}（始まりの状態）/);
    expect(failure({ step: (s, a) => (a === 'reset' ? { n: 0 } : { n: 3 }) })).toMatch(/決まりが破れました: by one\n {4}1\. add/);
    expect(failure({ actions: () => [{ b: 1, a: 'x' }], step: (s) => ({ n: s.n + 4 > 4 ? 4 : s.n + 4 }) })).toContain('1. {"a":"x","b":1}');
  });

  test.each([
    ['cut off by the number of states', { step: (s) => ({ n: s.n + 1 }), rules: undefined, stepRules: { 'by one': () => true }, broken: [{ name: 'x', breaks: ['by one'], step: () => ({ n: 3 }) }], maxStates: 10 }, /10 状態で打ち切りました。全部は調べていません/],
    ['a state that is never reached', { reach: { nine: (s) => s.n === 9 } }, /届くはずの状態に届きません: nine/],
    ['a rule that cannot fail', { broken: [{ name: 'x', breaks: ['small', 'by one'], step: () => ({ n: 3 }) }] }, /broken「x」で「small」が破れません/],
    ['a rule no broken design names', { broken: [spec().broken[0]] }, /どの broken の breaks にも入っていない決まりがあります: by one/],
    ['a broken design that names no such rule', { broken: [...spec().broken, { name: 'x', breaks: ['typo'] }] }, /無い決まりがあります: typo/],
    ['a broken design that names nothing', { broken: [...spec().broken, { name: 'x', breaks: [] }] }, /breaks が空です/],
    ['no rules', { rules: {}, stepRules: {} }, /決まり（rules・stepRules）がありません/],
    ['no reach', { reach: {} }, /届くはずの状態（reach）がありません/],
    ['no broken', { broken: [] }, /わざと壊した動き（broken）がありません/],
    ['no start', { initial: [] }, /始まりの状態（initial）がありません/],
    ['one name for two rules', { stepRules: { small: () => true } }, /名前が重なっています/],
    ['an exception in step', { step: () => { throw new Error('db'); } }, /step の中で例外が起きました: Error: db\n {4}1\. add/],
    ['an exception in a rule', { rules: { small: () => { throw new Error('bad rule'); } } }, /bad rule/],
    ['a rule that answers no boolean', { rules: { small: async () => false } }, /true か false を返してください/],
    ['a state that is written into', { step: (s, a) => { if (a === 'add' && s.n < 3) s.n += 1; return s; } }, /渡された状態を書き換えました[^\n]*\n {4}1\. add/],
  ])('fails on %s', (_, over, message) => expect(failure(over)).toMatch(message));

  test('cut off by time, with no violation', () => {
    const always = { rules: { any: (s) => s.n >= 0 }, stepRules: {}, broken: [{ name: 'x', breaks: ['any'], step: () => ({ n: -1 }) }], reach: { full: (s) => s.n === 3 } };
    expect(failure({ ...always, step: (s) => ({ n: s.n + 1 }), maxStates: 1e9, timeLimitMs: 30 })).toMatch(/時間の上限で打ち切りました/);
    // ... and a broken design that is cut off proves nothing.
    expect(failure({ ...always, broken: [{ name: 'x', breaks: ['any'], step: (s) => ({ n: s.n + 1 }) }], maxStates: 50 })).toMatch(/broken「x」を50 状態で打ち切り、「any」が破れるか分かりません/);
  });

  test.each([
    ['Map', { m: new Map([[1, 2]]) }], ['Set', { m: new Set([1]) }], ['NaN', { m: NaN }], ['undefined', { m: undefined }], ['Date', { m: new Date(0) }], ['a hole in an array', { m: [, 1] }], // eslint-disable-line no-sparse-arrays
  ])('a state with %s fails without a key', (_, extra) => {
    const initial = [{ n: 0, ...extra }];
    expect(failure({ initial })).toMatch(/状態\.m.* に JSON で表せない値があります/);
    const step = (s, a) => ({ ...s, n: a === 'reset' ? 0 : Math.min(3, s.n + 1) });
    const broken = spec().broken.map((b) => ({ ...b, step: (s, a) => ({ ...s, ...b.step(s, a) }) }));
    expect(exploreAll(spec({ initial, step, broken, key: (s) => String(s.n) })).states).toBe(4);
  });

  test('with a key, a Map written into is seen', () => {
    const over = {
      initial: [{ n: new Map([['a', 0]]) }], key: (s) => JSON.stringify([...s.n]), actions: () => ['add'],
      rules: { small: (s) => s.n.get('a') < 3 }, stepRules: {}, reach: { one: (s) => s.n.get('a') === 1 }, broken: [{ name: 'x', breaks: ['small'], step: () => ({ n: new Map([['a', 9]]) }) }],
    };
    expect(failure({ ...over, step: (s) => { s.n.set('a', 1); return s; } })).toMatch(/書き換えました/);
    expect(failure({ ...over, step: () => ({ n: new Map([['a', 1]]) }) })).toBe('');
  });
});

describe('the TypeScript files', () => {
  /** Errors of a strict compile, with only type syntax that can be taken out (Node, Bun and Vitest run it as it is). */
  const errors = (files) => {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
    const program = ts.createProgram(Object.keys(files).map((name) => path.join(dir, name)), {
      ...OPTIONS, noEmit: true, strict: true, noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true, noUnusedLocals: true, noUnusedParameters: true,
      noImplicitReturns: true, erasableSyntaxOnly: true, isolatedModules: true, types: [], lib: ['lib.es2022.d.ts'],
    });
    return ts.getPreEmitDiagnostics(program).map((d) => `${d.file && path.basename(d.file.fileName)}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
  };

  test('the explorer and the example compile under the strict options', () => {
    const [production, example] = blocks('ts');
    expect(errors({
      'src/stock.ts': production,
      'tests/state-explorer.ts': SOURCE,
      'tests/stock.test.ts': example,
      'node_modules/vitest/package.json': '{"name":"vitest","types":"index.d.ts"}',
      'node_modules/vitest/index.d.ts': 'export declare function test(name: string, run: () => void): void;',
    }).filter((e) => !e.startsWith('package.json'))).toEqual([]);
  });

  test('the example passes, and finds the fault when the production function has one', async () => {
    const [production, example] = blocks('ts');
    const run = async (name, code) => {
      const at = path.join(dir, name);
      fs.mkdirSync(at, { recursive: true });
      const out = (text) => ts.transpileModule(text, { compilerOptions: OPTIONS }).outputText;
      fs.writeFileSync(path.join(at, 'stock.mjs'), out(code));
      fs.writeFileSync(path.join(at, 'test.mjs'), out(example).replace("import { test } from 'vitest';", 'const test = (_, run) => run();').replace("'./state-explorer'", "'../state-explorer.mjs'").replace("'../src/stock'", "'./stock.mjs'"));
      return import(pathToFileURL(path.join(at, 'test.mjs')).href).then(() => '', (error) => error.message);
    };
    expect(await run('right', production)).toBe('');
    const faulty = production.replace("return now === 'reserved' ? move('cancelled', 1)", "return now !== 'new' ? move('cancelled', 1)");
    expect(faulty).not.toBe(production);
    expect(await run('wrong', faulty)).toMatch(/決まりが破れました: 出荷した注文は変わらない\n {4}1\. .*reserve.*\n {4}2\. .*ship.*\n {4}3\. .*cancel/);
  });

  // The Node that runs the suite may be older than the one that reads types by itself.
  test.skipIf(!process.features.typescript)('Node reads it as it is', () => {
    const file = path.join(dir, 'plain.ts');
    fs.writeFileSync(file, SOURCE);
    expect(execFileSync(process.execPath, ['--input-type=module', '-e', `import { exploreAll } from ${JSON.stringify(pathToFileURL(file).href)}; console.log(typeof exploreAll)`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()).toBe('function');
  });
});

// CI runs this where it installs Java 21 (test.yml, `gradle`), and a missing javac fails there.
const javac = !spawnSync('javac', ['-version']).error;
describe.skipIf(!javac && !process.env.AI_DEV_HELM_TEST_JAVA)('the Java explorer', () => {
  const run = (name, files) => {
    const at = path.join(dir, name);
    fs.mkdirSync(at);
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(at, file), text);
    const built = spawnSync('javac', ['--release', '21', '-encoding', 'UTF-8', '-Xlint:all', '-Werror', '-d', 'out', ...Object.keys(files)], { cwd: at, encoding: 'utf8' });
    expect(built.stderr).toBe('');
    const r = spawnSync('java', ['-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8', '-cp', 'out', path.parse(Object.keys(files)[0]).name], { cwd: at, encoding: 'utf8' });
    return { code: r.status, out: r.stdout.trim(), error: r.stderr };
  };

  test('the example passes, and finds the fault when the production function has one', () => {
    const [example] = blocks('java');
    expect(run('java-right', { 'StockExhaustiveTest.java': example, 'StateExplorer.java': JAVA })).toEqual({ code: 0, out: '56 状態・504 手', error: '' }); // 4 ^ 3 less the 8 with all three held, 9 commands each
    const faulty = example.replace('case CANCEL -> now == Status.RESERVED', 'case CANCEL -> now != Status.NEW');
    expect(faulty).not.toBe(example);
    const r = run('java-wrong', { 'StockExhaustiveTest.java': faulty, 'StateExplorer.java': JAVA });
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/決まりが破れました: 出荷した注文は変わらない\n {4}1\. .*RESERVE.*\n {4}2\. .*SHIP.*\n {4}3\. .*CANCEL/);
  });

  test('fails on each of the problems', () => {
    const cases = {
      limit: ['.rule("r", s -> s >= 0).reach("1", s -> s == 1).broken("b", (s, a) -> -1, "r").maxStates(5)', '(s, a) -> s + 1'],
      time: ['.rule("r", s -> s >= 0).reach("1", s -> s == 1).broken("b", (s, a) -> -1, "r").maxStates(Integer.MAX_VALUE).timeLimitMs(20)', '(s, a) -> s + 1'],
      unreached: ['.rule("r", s -> s >= 0).reach("9", s -> s == 9).broken("b", (s, a) -> -1, "r")', '(s, a) -> 1'],
      toothless: ['.rule("r", s -> s >= 0).reach("1", s -> s == 1).broken("b", (s, a) -> 1, "r")', '(s, a) -> 1'],
      uncovered: ['.rule("r", s -> s >= 0).rule("q", s -> true).reach("1", s -> s == 1).broken("b", (s, a) -> -1, "r")', '(s, a) -> 1'],
      unknown: ['.rule("r", s -> s >= 0).reach("1", s -> s == 1).broken("b", (s, a) -> -1, "r", "typo")', '(s, a) -> 1'],
      twice: ['.rule("r", s -> s >= 0).stepRule("r", (s, a, t) -> true).reach("1", s -> s == 1).broken("b", (s, a) -> -1, "r")', '(s, a) -> 1'],
      empty: ['', '(s, a) -> 1'],
      thrown: ['.rule("r", s -> s >= 0).reach("1", s -> s == 1).broken("b", (s, a) -> -1, "r")', '(s, a) -> { throw new IllegalStateException("db"); }'],
      fine: ['.rule("r", s -> s >= 0).reach("1", s -> s == 1).broken("b", (s, a) -> -1, "r")', '(s, a) -> 1'],
    };
    const body = Object.entries(cases).map(([name, [chain, step]]) => `show("${name}", () -> StateExplorer.<Integer, String>of(List.of(0), s -> List.of("go"), ${step})${chain}.check());`).join('\n');
    const main = `import java.util.ArrayList;\nimport java.util.List;\npublic class Cases {
static void show(String name, Runnable run) { try { run.run(); System.out.println(name + ": ok"); } catch (AssertionError e) { System.out.println(name + ": " + e.getMessage().replace("\\n", " / ")); } }
public static void main(String[] args) {\n${body}
show("written", () -> StateExplorer.<List<Integer>, String>of(List.of(new ArrayList<>(List.of(0))), s -> List.of("go"), (s, a) -> { s.set(0, 1); return s; }).rule("r", s -> true).reach("1", s -> true).broken("b", (s, a) -> s, "r").check());
}}\n`;
    const lines = Object.fromEntries(run('java-cases', { 'Cases.java': main, 'StateExplorer.java': JAVA }).out.split(/\r?\n/).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 2)]));
    expect(lines.limit).toMatch(/5 状態で打ち切りました/);
    expect(lines.time).toMatch(/時間の上限で打ち切りました/);
    expect(lines.unreached).toMatch(/届くはずの状態に届きません: 9/);
    expect(lines.toothless).toMatch(/broken「b」で「r」が破れません/);
    expect(lines.uncovered).toMatch(/入っていない決まりがあります: q/);
    expect(lines.unknown).toMatch(/無い決まりがあります: typo/);
    expect(lines.twice).toMatch(/名前が重なっています: r/);
    expect(lines.empty).toMatch(/決まり（rule・stepRule）がありません.*reach.*broken/);
    expect(lines.thrown).toMatch(/step の中で例外が起きました: java\.lang\.IllegalStateException: db \/ {5}1\. go/);
    expect(lines.written).toMatch(/書き換えました/);
    expect(lines.fine).toBe('ok');
  });
});
