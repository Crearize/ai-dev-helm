'use strict';

// 3.11.1 (#279): scripts/trial-release.cjs tries a release on copies of the products. What it reads from an upgrade is
// checked here; the whole run needs real products, and is made before each release (CONTRIBUTING.md).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { VERSION, summary, linesOf, lostLines, documentCommands, gateOf, refusedBy, parseArgs } = require('../scripts/trial-release.cjs');

let root;
const put = (file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};
const git = (...args) => execFileSync('git', args, { cwd: path.join(root, 'copy'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-trial-test-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test('only a line that the product wrote counts as lost', () => {
  put('old/templates/config.toml', '# 前の版の注記\nname = "{{PROJECT_NAME}}"\n');
  put('new/templates/config.toml', '# 新しい版の注記\n');
  const known = [linesOf(path.join(root, 'old')), linesOf(path.join(root, 'new'))];
  const has = (line) => known.some((one) => one(line));
  expect(['# 前の版の注記', 'name = "shop"', '# 製品の注記'].map(has)).toEqual([true, true, false]);

  put('copy/.codex/config.toml', '# 前の版の注記\nname = "shop"\n# 製品の注記\nkeep = 1,\n\n}\n');
  put('copy/twice.md', '同じ行\n同じ行\n');
  put('copy/gone.md', '製品の文書\n');
  const manifest = (version, own) => JSON.stringify({ version, appliedAt: version, files: { a: version }, tools: ['codex'], ...own });
  put('copy/.ai-dev-helm.json', manifest('1', { gate: { harness: ['x'] }, exclude: [{ path: 'a' }], owned: ['b'] }));
  git('init', '-q');
  const tree = () => { git('add', '-A'); return git('write-tree'); };
  const before = tree();
  put('copy/.codex/config.toml', '# 新しい版の注記\n  keep = 1\n');
  fs.rmSync(path.join(root, 'copy/gone.md'));
  put('copy/twice.md', '同じ行\n');
  put('copy/.ai-dev-helm.json', manifest('2', { owned: ['b'], exclude: [] }));
  expect(lostLines(path.join(root, 'copy'), before, tree(), has).sort()).toEqual(['.ai-dev-helm.json: exclude', '.ai-dev-helm.json: gate', '.codex/config.toml: # 製品の注記', 'gone.md: 製品の文書', 'twice.md: 同じ行']);
});

test('the commands of the documents, with a name that holds a gate word for each placeholder', () => {
  put('copy/.claude/skills/x/SKILL.md', '`npx -y @crearize/ai-dev-helm@<版> leftovers --clean --branch <枝>` と\n```bash\nnode .claude/hooks/review-budget.cjs status # 見る\nnpm test\n```\n');
  put('copy/documents/development/harness-upgrade.md', '`cd <導入先> && npx @crearize/ai-dev-helm codex-trust [--json]`、`npx @crearize/ai-dev-helm upgrade …`\n');
  put('copy/docs/other.md', '`npx @crearize/ai-dev-helm lint`\n');
  git('init', '-q');
  expect(documentCommands(path.join(root, 'copy')).sort()).toEqual(['cd feat/push-notice && npx @crearize/ai-dev-helm codex-trust --json', 'node .claude/hooks/review-budget.cjs status', `npx -y @crearize/ai-dev-helm@${VERSION} leftovers --clean --branch feat/push-notice`]);
});

test('the gate is the one the product runs, and one that cannot answer is no pass', () => {
  put('copy/.ai-dev-helm.json', '{"version":"1"}');
  expect(gateOf(path.join(root, 'copy'))).toBeUndefined();
  put('copy/.cursor/hooks/quality-gate.cjs', 'exports.classify = (c) => ({ decision: /stop/.test(c) ? "block" : "allow" });\n');
  const gate = gateOf(path.join(root, 'copy'));
  expect(refusedBy(gate, ['a', 'b'])).toEqual({ refused: [] });
  expect(refusedBy(gate, ['a', 'stop b'])).toEqual({ refused: ['stop b'] });
  put('copy/tools/gate.cjs', 'exports.classify = () => { throw new Error("broken gate"); };\n');
  put('copy/.ai-dev-helm.json', '{"version":"1","gate":{"script":"tools/gate.cjs"}}');
  expect(gateOf(path.join(root, 'copy'))).toBe(path.join(root, 'copy', 'tools/gate.cjs'));
  const { refused, error } = refusedBy(gateOf(path.join(root, 'copy')), ['a']);
  expect(refused).toBeUndefined();
  expect(error).toBeTruthy();
});

test('a product that cannot be tried is a failure, and leaves no folder behind', () => {
  const script = path.join(__dirname, '..', 'scripts', 'trial-release.cjs');
  const tmp = path.join(root, 'tmp');
  fs.mkdirSync(tmp);
  const go = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp } });
  expect(go(path.join(root, 'nowhere')).status).toBe(2);
  // A version that is no release's never reaches npm, and this release itself has nothing to try.
  for (const [version, code, text] of [['9.9.9&mkdir made', 2, 'not a release version'], [VERSION, 1, `already has ${VERSION}`]]) {
    fs.rmSync(path.join(root, 'copy'), { recursive: true, force: true });
    put('copy/.ai-dev-helm.json', JSON.stringify({ version }));
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'x');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const { status, stdout, stderr } = go(path.join(root, 'copy'));
    expect([status, stdout + stderr]).toEqual([code, expect.stringContaining(text)]);
  }
  expect(fs.readdirSync(tmp)).toEqual([]);
}, 60000);

test('what `leftovers` keeps of this product, by reason', () => {
  const item = (kind, result, why) => ({ kind, result, why });
  const items = [item('temp', 'remove', '統合済み'), item('branch', 'remove', '統合済み'), item('worktree', 'keep', '統合していない'), item('temp', 'unknown', '持ち主が分からない'),
    item('temp', 'unknown', 'ほかのリポジトリのもの'), item('volume', 'unknown', 'データが入っているかもしれないボリューム'), item('worktree', 'unknown', 'ほかに無いファイルがある: .env'), item('worktree', 'unknown', 'ほかに無いファイルがある（2 個）')];
  expect(summary({ items })).toBe('2 would go; kept: worktree ほかに無いファイルがある 2');
  expect(summary({ items: [] })).toBe('0 would go; kept: none');
});

test('the arguments', () => {
  expect(parseArgs(['--jobs', '2', '--lint', 'npm run lint', 'a', 'b'])).toMatchObject({ jobs: 2, lint: 'npm run lint', keep: false, products: [path.resolve('a'), path.resolve('b')] });
  for (const bad of [[], ['--lint'], ['--unknown', 'a'], ['--jobs', '0', 'a'], ['--jobs', '0.5', 'a'], ['x/a', 'y/a']]) expect(() => parseArgs(bad)).toThrow();
});
