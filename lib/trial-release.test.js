'use strict';

// 3.11.1 (#279): scripts/trial-release.cjs tries a release on copies of the products. What it reads from an upgrade is
// checked here; the whole run needs real products, and is made before each release (CONTRIBUTING.md).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { VERSION, summary, linesOf, lostLines, documentCommands, parseArgs } = require('../scripts/trial-release.cjs');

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
  put('copy/gone.md', '製品の文書\n');
  const manifest = (gate) => JSON.stringify({ version: '1', gate, files: { a: '1' } });
  put('copy/.ai-dev-helm.json', manifest({ harness: ['x'] }));
  git('init', '-q');
  const tree = () => { git('add', '-A'); return git('write-tree'); };
  const before = tree();
  put('copy/.codex/config.toml', '# 新しい版の注記\n  keep = 1\n');
  fs.rmSync(path.join(root, 'copy/gone.md'));
  put('copy/.ai-dev-helm.json', manifest(undefined));
  expect(lostLines(path.join(root, 'copy'), before, tree(), has).sort()).toEqual(['.ai-dev-helm.json: gate', '.codex/config.toml: # 製品の注記', 'gone.md: 製品の文書']);
});

test('the commands of the documents, with a name that holds a gate word for each placeholder', () => {
  put('copy/.claude/skills/x/SKILL.md', '`npx -y @crearize/ai-dev-helm@<版> leftovers --clean --branch <枝>` と\n```bash\nnode .claude/hooks/review-budget.cjs status # 見る\nnpm test\n```\n');
  put('copy/docs/other.md', '`npx @crearize/ai-dev-helm lint`\n');
  git('init', '-q');
  expect(documentCommands(path.join(root, 'copy')).sort()).toEqual(['node .claude/hooks/review-budget.cjs status', `npx -y @crearize/ai-dev-helm@${VERSION} leftovers --clean --branch feat/push-notice`]);
});

test('what `leftovers` keeps of this product, by reason', () => {
  const item = (kind, result, why) => ({ kind, result, why });
  const items = [item('temp', 'remove', '統合済み'), item('branch', 'remove', '統合済み'), item('worktree', 'keep', '統合していない'), item('temp', 'unknown', '持ち主が分からない'),
    item('temp', 'unknown', 'ほかのリポジトリのもの'), item('volume', 'unknown', 'データが入っているかもしれないボリューム'), item('worktree', 'unknown', 'ほかに無いファイルがある: .env'), item('worktree', 'unknown', 'ほかに無いファイルがある（2 個）')];
  expect(summary({ items })).toBe('2 would go; kept: worktree ほかに無いファイルがある 2');
  expect(summary({ items: [] })).toBe('0 would go; kept: none');
});

test('the arguments', () => {
  expect(parseArgs(['--jobs', '2', '--lint', 'npm run lint', 'a', 'b'])).toMatchObject({ jobs: 2, lint: 'npm run lint', keep: false, products: [path.resolve('a'), path.resolve('b')] });
  for (const bad of [[], ['--lint'], ['--unknown', 'a'], ['--jobs', '0', 'a']]) expect(() => parseArgs(bad)).toThrow();
});
