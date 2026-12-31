// 3.11.0 (#266): `ai-dev-helm leftovers` on real repositories. GitHub is a function that answers from a list.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn, spawnSync } = require('child_process');
const { leftovers } = require('./index');
const { writeOwner } = require('./owner');

const CLI = path.join(__dirname, '..', '..', 'bin', 'cli.js');
const DAY = 24 * 60 * 60 * 1000;
vi.setConfig({ testTimeout: 120000 });

let root;
let main;
let tmp;
let pulls;
const gitIn = (dir) => (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args],
  { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (dir, file, text = `${file}\n`) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const commit = (dir, file, text) => {
  put(dir, file, text);
  gitIn(dir)('add', '-f', '--', file);
  gitIn(dir)('commit', '-q', '-m', file);
};
const tree = (name) => path.join(main, '.worktrees', name);
/** A worktree with one commit on `feat/<name>`. */
const start = (name) => {
  gitIn(main)('worktree', 'add', '-q', '-b', `feat/${name}`, tree(name));
  commit(tree(name), `${name}.js`);
  return tree(name);
};
/** Squash-merged: a merged pull request has the tip as its head, and the trunk another commit. */
const merge = (name) => pulls.push({ number: pulls.length + 1, headRefName: `feat/${name}`, headRefOid: gitIn(main)('rev-parse', `feat/${name}`) });
const gh = (cwd, args) => (args[0] === 'pr' ? JSON.stringify(pulls) : 'true\n');
const run = (options = {}) => leftovers({ dir: main, gh, tmp, now: Date.now() + 2 * DAY, ...options });
const branches = () => gitIn(main)('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
const resultOf = (r, kind, name) => (r.items.find((item) => item.kind === kind && item.name.endsWith(name)) || {}).result;
const pack = (name, meta) => {
  const dir = path.join(tmp, `ai-dev-helm-qc-${name}`);
  put(dir, 'quality-check/cycle-1/meta.json', JSON.stringify(meta));
  return dir;
};

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'helm-leftovers-')));
  main = path.join(root, 'main');
  tmp = path.join(root, 'tmp');
  pulls = [];
  fs.mkdirSync(main);
  fs.mkdirSync(tmp);
  gitIn(main)('init', '-q', '-b', 'main');
  gitIn(main)('config', 'core.autocrlf', 'false');
  commit(main, '.gitignore', '.worktrees/\nnode_modules/\n.env\n.quality-check-*\ndocs/superpowers/\nlocal\n');
  commit(main, 'app.js');
  // GitHub is only asked where there is a remote.
  gitIn(main)('remote', 'add', 'origin', path.join(root, 'none.git'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

describe('leftovers lists and changes nothing', () => {
  test('integrated, in progress, just made, open in the main checkout', () => {
    start('done');
    merge('done');
    start('doing');
    gitIn(main)('branch', 'feat/new');
    gitIn(main)('switch', '-q', '-c', 'feat/here');
    commit(main, 'here.js');
    merge('here');
    const before = gitIn(main)('worktree', 'list') + branches();
    const r = run();
    expect(resultOf(r, 'worktree', 'done')).toBe('keep'); // only by name
    expect(r.lines.join('\n')).toContain('leftovers --clean --branch feat/done');
    expect(resultOf(r, 'worktree', 'doing')).toBe('keep');
    expect(resultOf(r, 'branch', 'feat/new')).toBe('keep');
    expect(r.items.find((item) => item.name === 'feat/here')).toMatchObject({ result: 'keep', why: expect.stringContaining('main へ切り替える') });
    expect(run({ branch: 'feat/done' }).items.map((item) => item.result)).toEqual(['remove', 'remove']);
    expect(gitIn(main)('worktree', 'list') + branches()).toBe(before);
    expect(r.exitCode).toBe(0);
  });

  test('without an answer from GitHub, a squash-merged branch cannot be told from an open one', () => {
    start('done');
    expect(run({ gh: () => null }).items.find((item) => item.name === 'feat/done').result).toBe('unknown');
  });

  test('the command line: an unknown branch, the trunk, JSON', () => {
    const cli = (...args) => spawnSync(process.execPath, [CLI, 'leftovers', '--dir', main, ...args], { encoding: 'utf8', env: { ...process.env, TMP: tmp, TEMP: tmp, TMPDIR: tmp } });
    expect(cli('--branch', 'feat/none')).toMatchObject({ status: 0, stdout: expect.stringContaining('feat/none の残り物は無い') });
    expect(cli('--branch', 'main').status).toBe(2);
    expect(JSON.parse(cli('--json').stdout).items).toEqual([]);
  });
});

describe('leftovers --clean', () => {
  test('without a name: an integrated branch goes, everything open or unfinished stays', () => {
    gitIn(main)('switch', '-q', '-c', 'feat/plain');
    commit(main, 'plain.js');
    gitIn(main)('switch', '-q', 'main');
    gitIn(main)('merge', '-q', '--no-ff', '--no-edit', 'feat/plain');
    gitIn(main)('branch', 'feat/new');
    gitIn(main)('branch', 'develop', 'main~1');
    start('done');
    merge('done');
    start('doing');
    expect(run({ clean: true, now: Date.now() }).removed).toEqual([]); // touched within 24 hours
    const r = run({ clean: true });
    expect(r.removed.map((item) => item.name)).toEqual(['feat/plain']);
    expect(branches()).toEqual(['develop', 'feat/doing', 'feat/done', 'feat/new', 'main']);
    expect(fs.existsSync(path.join(tree('done'), 'done.js'))).toBe(true);
  });

  test('a named one: worktree, branch, port, review pack - links are not followed and a design record is kept', () => {
    const at = start('done');
    const pr = merge('done');
    put(root, 'shared/kept.txt');
    fs.symlinkSync(path.join(root, 'shared'), path.join(at, 'local'), 'junction');
    put(at, `node_modules/${'a-long-directory-name-to-pass-260/'.repeat(9)}x.js`);
    put(main, '.env', 'A=1\n');
    put(at, '.env', 'A=1\n');
    put(at, '.quality-check-passed', '{}');
    put(at, 'docs/superpowers/specs/design.md');
    put(at, 'docs/superpowers/plans/plan.md');
    put(main, '.worktrees/.ports.json', JSON.stringify({ base: { web: 3000 }, allocations: { done: { slot: 2 }, gone: { slot: 3 }, 'feat-other': { slot: 4 } } }));
    fs.mkdirSync(tree('feat-other'));
    const dir = pack('done-1', { repo: at, branch: 'feat/done', head: gitIn(at)('rev-parse', 'HEAD') });
    const r = run({ clean: true, branch: 'feat/done', now: Date.now() });
    expect(r.failed).toBe(null);
    expect(r.removed.map((item) => item.kind)).toEqual(['worktree', 'branch', 'port', 'temp']);
    expect([fs.existsSync(at), fs.existsSync(dir), branches().includes('feat/done')]).toEqual([false, false, false]);
    expect(fs.existsSync(path.join(root, 'shared', 'kept.txt'))).toBe(true);
    expect(fs.existsSync(path.join(main, 'docs/superpowers/specs/design.md'))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(main, '.worktrees/.ports.json'), 'utf8'))).toEqual({ base: { web: 3000 }, allocations: { gone: { slot: 3 }, 'feat-other': { slot: 4 } } });
    expect(pr).toBe(1);
  });

  test.each([
    ['an uncommitted change', (at) => put(at, 'done.js', 'changed\n'), 'done.js'],
    ['an untracked file', (at) => put(at, 'memo.txt'), 'memo.txt'],
    ['settings changed in the worktree', (at) => put(at, '.env', 'A=2\n'), '.env'],
    ['an ignored folder that is not on the list', (at) => put(at, 'local/data.csv'), 'local/data.csv'],
    ['another repository inside', (at) => { fs.mkdirSync(path.join(at, 'local')); gitIn(path.join(at, 'local'))('init', '-q'); }, 'local/'],
    ['a design record that differs', (at) => { put(at, 'docs/superpowers/specs/d.md', 'new\n'); put(main, 'docs/superpowers/specs/d.md', 'old\n'); }, 'docs/superpowers/specs/d.md'],
  ])('a named worktree with %s stays, and so does all that belongs to it', (name, change, file) => {
    const at = start('done');
    merge('done');
    put(main, '.env', 'A=1\n');
    const dir = pack('done-1', { repo: at, branch: 'feat/done' });
    change(at);
    const r = run({ clean: true, branch: 'feat/done' });
    expect(r.removed).toEqual([]);
    expect(r.items.find((item) => item.kind === 'worktree')).toMatchObject({ result: 'ask', files: [file] });
    expect([fs.existsSync(at), fs.existsSync(dir), branches().includes('feat/done')]).toEqual([true, true, true]);
  });

  test('a named worktree with a hidden edit (assume-unchanged) stays', () => {
    const at = start('done');
    merge('done');
    gitIn(at)('update-index', '--assume-unchanged', 'done.js');
    put(at, 'done.js', 'hidden\n');
    expect(run({ clean: true, branch: 'feat/done' }).items.find((item) => item.kind === 'worktree')).toMatchObject({ result: 'ask', files: ['done.js'] });
    expect(fs.readFileSync(path.join(at, 'done.js'), 'utf8')).toBe('hidden\n');
  });

  test('a named worktree somebody works in keeps its files and its registration', async () => {
    const at = start('done');
    merge('done');
    const other = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], { cwd: at });
    try {
      await new Promise((resolve) => { other.stdout.once('data', resolve); });
      const r = run({ clean: true, branch: 'feat/done' });
      expect(r.removed).toEqual([]);
      expect(r.items.find((item) => item.kind === 'worktree')).toMatchObject({ result: 'keep', why: '使用中' });
      expect(fs.existsSync(path.join(at, 'done.js'))).toBe(true);
      expect(gitIn(main)('worktree', 'list')).toContain('feat/done');
    } finally {
      const ended = new Promise((resolve) => { other.once('exit', resolve); });
      other.kill();
      await ended;
    }
    expect(run({ clean: true, branch: 'feat/done' }).removed).toHaveLength(2);
  });

  // Needs root to start a process of somebody else: the Linux job of CI has it.
  const sudo = process.platform === 'linux' && spawnSync('sudo', ['-n', 'setpriv', '--version']).status === 0;
  test.skipIf(!sudo)('a named worktree stays while another person runs a process whose place cannot be read', async () => {
    start('done');
    merge('done');
    const other = spawn('sudo', ['-n', 'setpriv', '--reuid=1500', '--regid=1500', '--clear-groups', 'sh', '-c', 'echo 1; exec sleep 60'], { cwd: '/' });
    try {
      await new Promise((resolve) => { other.stdout.once('data', resolve); });
      const r = run({ clean: true, branch: 'feat/done' });
      expect(r.removed).toEqual([]);
      expect(r.items.find((item) => item.kind === 'worktree')).toMatchObject({ result: 'unknown', why: '使用中かを調べられない' });
    } finally {
      const ended = new Promise((resolve) => { other.once('exit', resolve); });
      spawnSync('sudo', ['-n', 'pkill', '-U', '1500']);
      await ended;
    }
    expect(run({ clean: true, branch: 'feat/done' }).removed).toHaveLength(2);
  });

  test('locked, mid-rebase, without a branch, outside .worktrees/, current: all stay', () => {
    const g = gitIn(main);
    for (const name of ['locked', 'rebase', 'detached', 'current']) { start(name); merge(name); }
    g('worktree', 'lock', tree('locked'));
    commit(main, 'rebase.js', 'other\n');
    expect(() => gitIn(tree('rebase'))('rebase', 'main')).toThrow();
    gitIn(tree('detached'))('switch', '-q', '--detach');
    g('worktree', 'add', '-q', '-b', 'feat/outside', path.join(root, 'outside'));
    commit(path.join(root, 'outside'), 'outside.js');
    merge('outside');
    for (const name of ['locked', 'rebase', 'outside']) expect(run({ clean: true, branch: `feat/${name}` }).removed).toEqual([]);
    expect(run({ clean: true, branch: 'feat/current', dir: tree('current') }).removed).toEqual([]);
    const r = run({ clean: true });
    expect(resultOf(r, 'worktree', 'detached')).toBe('unknown');
    expect(resultOf(r, 'worktree', 'rebase')).toBe('unknown');
    expect(branches()).toEqual(expect.arrayContaining(['feat/locked', 'feat/rebase', 'feat/outside', 'feat/current']));
  });

  test('a worktree with a compose file stays while Docker is not looked at', () => {
    const at = start('done');
    commit(at, 'infra/docker-compose.yml', 'services: {}\n');
    merge('done');
    expect(run({ clean: true, branch: 'feat/done' })).toMatchObject({ removed: [], items: [{ kind: 'worktree', result: 'keep' }, { kind: 'branch', result: 'keep' }] });
  });

  test('goes on where an earlier run stopped: the worktree is gone, the rest is not', () => {
    const at = start('done');
    merge('done');
    const dir = pack('done-1', { repo: at, branch: 'feat/done' });
    gitIn(main)('worktree', 'remove', at);
    expect(run({ clean: true, branch: 'feat/done' }).removed.map((item) => item.kind)).toEqual(['branch', 'temp']);
    expect(fs.existsSync(dir)).toBe(false);
  });

  test('stops at the first failure and exits 1', () => {
    start('done');
    merge('done');
    fs.writeFileSync(path.join(main, '.git', 'refs', 'heads', 'feat', 'done.lock'), '');
    const r = run({ clean: true, branch: 'feat/done' });
    expect(r).toMatchObject({ exitCode: 1, failed: { kind: 'branch', name: 'feat/done' } });
    fs.rmSync(path.join(main, '.git', 'refs', 'heads', 'feat', 'done.lock'));
    expect(run({ clean: true, branch: 'feat/done' })).toMatchObject({ exitCode: 0, removed: [{ kind: 'branch' }] });
  });
});

describe('a folder under .worktrees/ that is not registered', () => {
  test('goes when every file is in a commit or can be made again, and stays otherwise', () => {
    const at = start('left');
    merge('left');
    fs.cpSync(at, tree('copy'), { recursive: true });
    put(tree('copy'), 'node_modules/x/index.js');
    fs.cpSync(at, tree('edited'), { recursive: true });
    put(tree('edited'), 'left.js', 'only here\n');
    gitIn(main)('worktree', 'remove', at);
    const r = run({ clean: true });
    expect(resultOf(r, 'folder', 'edited')).toBe('ask');
    expect(fs.existsSync(tree('copy'))).toBe(false);
    expect(fs.readFileSync(path.join(tree('edited'), 'left.js'), 'utf8')).toBe('only here\n');
  });

  test('registered by another system\'s path, or a repository of its own: stays', () => {
    const at = start('left');
    fs.cpSync(at, tree('other-path'), { recursive: true }); // its .git file names a registration that exists
    fs.mkdirSync(tree('clone'));
    gitIn(tree('clone'))('init', '-q');
    const r = run({ clean: true });
    expect([resultOf(r, 'folder', 'other-path'), resultOf(r, 'folder', 'clone')]).toEqual(['unknown', 'ask']);
  });

  test('a name left over from the check for use is put back', () => {
    const at = start('doing');
    fs.renameSync(at, `${at}.leftovers-probe`);
    expect(run().notes.join()).toContain('--clean で元に戻す');
    run({ clean: true });
    expect(fs.existsSync(path.join(at, 'doing.js'))).toBe(true);
  });
});

describe('temporary directories', () => {
  test('ours, another repository\'s, nobody\'s, in progress, still used', () => {
    const at = start('doing');
    const doing = pack('doing', { repo: at, branch: 'feat/doing' });
    const gone = pack('gone', { repo: tree('gone'), branch: 'feat/gone' });
    const other = pack('other', { repo: path.join(root, 'elsewhere'), branch: 'feat/gone' });
    const nobody = path.join(tmp, 'ai-dev-helm-qc-nobody');
    put(nobody, 'quality-check/cycle-1/snapshot/a.js');
    const [used, ended] = ['ai-dev-helm-render-used', 'helm-hook-selftest-ended'].map((name) => path.join(tmp, name));
    fs.mkdirSync(used);
    writeOwner(used, { kind: 'render', dir: main });
    fs.mkdirSync(path.join(ended, '.git'), { recursive: true });
    writeOwner(ended, { kind: 'hook-selftest', dir: main });
    const file = path.join(ended, '.git', 'owner.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), pid: spawnSync(process.execPath, ['-e', '']).pid }));
    fs.mkdirSync(path.join(tmp, 'ai-dev-helm-other-tool'));
    const r = run({ clean: true });
    expect(r.removed.map((item) => item.path).sort()).toEqual([gone, ended].sort());
    for (const dir of [doing, other, nobody, used, path.join(tmp, 'ai-dev-helm-other-tool')]) expect(fs.existsSync(dir)).toBe(true);
    expect(r.lines.join('\n')).toMatch(/持ち主の分からない一時フォルダ 1 個[^]*ほかのリポジトリの一時フォルダ 1 個/);
  });

  test('of work done in the main checkout: goes with the branch, whatever the main checkout holds now', () => {
    gitIn(main)('switch', '-q', '-c', 'feat/here');
    commit(main, 'here.js');
    merge('here');
    const dir = pack('here', { repo: main, branch: 'feat/here' });
    gitIn(main)('switch', '-q', 'main');
    put(main, 'memo.txt');
    expect(run({ clean: true, branch: 'feat/here' }).removed.map((item) => item.kind)).toEqual(['branch', 'temp']);
    expect([fs.existsSync(dir), fs.existsSync(path.join(main, 'memo.txt'))]).toEqual([false, true]);
  });

  test('a link in the temporary directory is not touched', () => {
    put(root, 'target/a.txt');
    fs.symlinkSync(path.join(root, 'target'), path.join(tmp, 'ai-dev-helm-qc-link'), 'junction');
    expect(run({ clean: true }).items).toEqual([]);
    expect(fs.existsSync(path.join(root, 'target', 'a.txt'))).toBe(true);
  });

  test('quality-context names the owner of the directory it makes, and only of that one', () => {
    const at = start('doing');
    const context = (...args) => execFileSync(process.execPath, [CLI, 'quality-context', '--cycle', '1', '--base', 'main', ...args], { cwd: at, encoding: 'utf8', env: { ...process.env, TMP: tmp, TEMP: tmp, TMPDIR: tmp } });
    context();
    const [name] = fs.readdirSync(tmp);
    expect(JSON.parse(fs.readFileSync(path.join(tmp, name, 'owner.json'), 'utf8'))).toMatchObject({ kind: 'qc', worktree: at, commonDir: path.join(main, '.git'), branch: 'feat/doing' });
    expect(resultOf(run(), 'temp', name)).toBe('keep');
    const out = path.join(root, 'given', 'quality-check');
    context('--out', out);
    expect(fs.readdirSync(path.dirname(out))).toEqual(['quality-check']);
  });
});

test('refuses to guess the repository when GIT_DIR is set', () => {
  const run2 = spawnSync(process.execPath, [CLI, 'leftovers', '--dir', main], { encoding: 'utf8', env: { ...process.env, GIT_DIR: path.join(main, '.git') } });
  expect(run2).toMatchObject({ status: 2, stderr: expect.stringContaining('GIT_DIR') });
});
