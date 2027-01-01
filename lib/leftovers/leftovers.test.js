// 3.11.0 (#266): `ai-dev-helm leftovers` on real repositories. GitHub is a function that answers from a list.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn, spawnSync } = require('child_process');
const { leftovers } = require('./index');
const { writeOwner } = require('./owner');
const { worktreeFiles } = require('./files');
const { git } = require('./collect');
const { linkSkills } = require('../link-skills');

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
const docker = (args) => ({ status: 0, stdout: args[0] === 'version' ? '29.0.0' : '', stderr: '' }); // running, with nothing in it
// The real look at the processes of this machine is left to the tests that ask for it (probe: undefined).
const run = (options = {}) => leftovers({ dir: main, gh, docker, tmp, now: Date.now() + 2 * DAY, probe: () => ({ use: 'no' }), ...options });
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
    const cli = (...args) => spawnSync(process.execPath, [CLI, 'leftovers', '--dir', main, ...args], { encoding: 'utf8', env: { ...process.env, TMP: tmp, TEMP: tmp, TMPDIR: tmp, DOCKER_HOST: 'ssh://nobody@example.invalid' } });
    expect(cli('--branch', 'feat/none')).toMatchObject({ status: 0, stdout: expect.stringContaining('feat/none の残り物は無い') });
    expect(cli('--branch', 'main').status).toBe(2);
    expect(JSON.parse(cli('--json').stdout)).toMatchObject({ items: [], noDocker: expect.stringContaining('別のマシン') });
  });
});

describe('leftovers --clean', () => {
  test('without a name: an integrated branch goes, everything open or unfinished stays', () => {
    for (const name of ['feat/plain', 'develop', 'Dev', 'release/1.0', 'declared']) {
      gitIn(main)('switch', '-q', '-c', name);
      commit(main, `${name}.js`);
      gitIn(main)('switch', '-q', 'main');
      gitIn(main)('merge', '-q', '--no-ff', '--no-edit', name);
    }
    gitIn(main)('branch', 'feat/new');
    put(main, '.ai-dev-helm.json', `\uFEFF${JSON.stringify({ workflow: { protectedBranches: ['declared'] } })}`);
    start('done');
    merge('done');
    start('doing');
    expect(run({ clean: true, now: Date.now() }).removed).toEqual([]); // touched within 24 hours
    const r = run({ clean: true });
    expect(r.removed.map((item) => item.name)).toEqual(['feat/plain']);
    expect(branches().sort()).toEqual(['Dev', 'declared', 'develop', 'feat/doing', 'feat/done', 'feat/new', 'main', 'release/1.0']);
    expect(fs.existsSync(path.join(tree('done'), 'done.js'))).toBe(true);
  });

  test('a named one: worktree, branch, port, review pack - links are not followed and a design record is kept', () => {
    const at = start('done');
    merge('done');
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
      const r = run({ clean: true, branch: 'feat/done', probe: undefined });
      expect(r.removed).toEqual([]);
      expect(r.items.find((item) => item.kind === 'worktree')).toMatchObject({ result: 'keep', why: '使用中' });
      expect(fs.existsSync(path.join(at, 'done.js'))).toBe(true);
      expect(gitIn(main)('worktree', 'list')).toContain('feat/done');
    } finally {
      const ended = new Promise((resolve) => { other.once('exit', resolve); });
      other.kill();
      await ended;
    }
    expect(run({ clean: true, branch: 'feat/done', probe: undefined }).removed).toHaveLength(2);
  });

  // Needs root to start a process of somebody else: the Linux job of CI has it.
  const sudo = process.platform === 'linux' && spawnSync('sudo', ['-n', 'setpriv', '--version']).status === 0;
  test.skipIf(!sudo)('a named worktree stays while another person runs a process whose place cannot be read', async () => {
    start('done');
    merge('done');
    const other = spawn('sudo', ['-n', 'setpriv', '--reuid=1500', '--regid=1500', '--clear-groups', 'sh', '-c', 'echo $$; exec sleep 60'], { cwd: '/' });
    let pid;
    try {
      pid = await new Promise((resolve) => { other.stdout.once('data', (out) => resolve(String(out).trim())); });
      fs.chmodSync(root, 0o755);
      const r = run({ clean: true, branch: 'feat/done', probe: undefined });
      expect(r.removed).toEqual([]);
      expect(r.items.find((item) => item.kind === 'worktree')).toMatchObject({ result: 'unknown', why: `使用中かを調べられない（プロセス ${pid} の作業場所を読めない）` });
      // Where that person cannot enter, they do not work.
      fs.chmodSync(root, 0o700);
      expect(run({ clean: true, branch: 'feat/done', probe: undefined }).removed).toHaveLength(2);
    } finally {
      const ended = new Promise((resolve) => { other.once('exit', resolve); });
      spawnSync('sudo', ['-n', 'kill', pid]);
      await ended;
    }
  });

  const agent = process.platform === 'linux' && spawnSync('ssh-agent', ['true']).status === 0;
  test.skipIf(!agent)('a process of our own that hides itself, as ssh-agent does, does not stop it', async () => {
    start('done');
    merge('done');
    const hidden = spawn('ssh-agent', ['-D', '-a', path.join(root, 'agent')], { cwd: '/' });
    try {
      await new Promise((resolve) => { hidden.stdout.once('data', resolve); });
      expect(() => fs.readlinkSync(`/proc/${hidden.pid}/cwd`)).toThrow();
      expect(run({ clean: true, branch: 'feat/done', probe: undefined }).removed).toHaveLength(2);
    } finally {
      const ended = new Promise((resolve) => { hidden.once('exit', resolve); });
      hidden.kill();
      await ended;
    }
  });

  test('a file added after the check stops it, and so does a commit made after the check', () => {
    const at = start('done');
    merge('done');
    const addAt = (call) => { let n = 0; return () => { n += 1; if (n === call) put(at, 'memo.txt'); return { use: 'no' }; }; };
    // Seen before anything of the work goes, it is asked about; once the removal has begun, it stops it.
    expect(run({ clean: true, branch: 'feat/done', probe: addAt(1) })).toMatchObject({ removed: [], exitCode: 0, items: [{ kind: 'worktree', result: 'ask', files: ['memo.txt'] }, { kind: 'branch', result: 'keep' }] });
    fs.rmSync(path.join(at, 'memo.txt'));
    expect(run({ clean: true, branch: 'feat/done', probe: addAt(2) })).toMatchObject({ removed: [], exitCode: 1, failed: { kind: 'worktree', error: expect.stringContaining('memo.txt') } });
    expect(fs.existsSync(path.join(at, 'memo.txt'))).toBe(true);
    fs.rmSync(path.join(at, 'memo.txt'));
    let made = false;
    const moved = run({ clean: true, branch: 'feat/done', probe: () => { if (!made) commit(at, 'late.js'); made = true; return { use: 'no' }; } });
    expect(moved).toMatchObject({ exitCode: 1, failed: { kind: 'branch' } });
    expect(gitIn(main)('ls-tree', '--name-only', 'feat/done')).toContain('late.js');
  });

  test('a commit made after the pull request was merged: not integrated', () => {
    const at = start('done');
    merge('done');
    commit(at, 'more.js');
    expect(run({ clean: true, branch: 'feat/done' })).toMatchObject({ removed: [], items: [{ kind: 'worktree', result: 'keep', why: '統合していない' }, { kind: 'branch', result: 'keep' }] });
  });

  test('a registration whose folder was moved away stays while its branch is not integrated', () => {
    const at = start('doing');
    const dir = pack('doing-1', { repo: at, branch: 'feat/doing' });
    fs.renameSync(at, path.join(root, 'moved'));
    expect(run({ clean: true }).removed).toEqual([]);
    expect(fs.existsSync(dir)).toBe(true);
    const r = run({ clean: true, branch: 'feat/doing' });
    expect(r.removed).toEqual([]);
    expect(r.items.find((item) => item.kind === 'worktree')).toMatchObject({ result: 'unknown', why: expect.stringContaining('git worktree repair') });
    expect(gitIn(main)('worktree', 'list')).toContain('feat/doing');
  });

  test('a folder a running container has mounted stays, whoever started the container', () => {
    const at = start('done');
    merge('done');
    const container = (running, source) => ({ Id: 'c1', Name: '/shell', Created: '2020-01-01T00:00:00Z', Config: { Labels: {} }, State: { Running: running }, Mounts: [{ Type: 'bind', Source: source }], NetworkSettings: {} });
    const withOne = (one) => (args) => ({ status: 0, stderr: '', stdout: args[0] === 'version' ? '29.0.0' : args[0] === 'ps' ? 'c1' : args[0] === 'container' ? JSON.stringify([one]) : '' });
    const r = run({ clean: true, branch: 'feat/done', docker: withOne(container(true, path.join(at, 'src'))) });
    expect(r).toMatchObject({ removed: [], items: [{ kind: 'worktree', result: 'keep', why: 'コンテナ shell が、このフォルダをマウントして動いている' }, { kind: 'branch', result: 'keep' }] });
    expect(run({ clean: true, branch: 'feat/done', docker: withOne(container(false, at)) }).removed).toHaveLength(2);
  });

  test('a worktree with a submodule in it stays whole: git removes none of those', () => {
    const at = start('done');
    const lib = path.join(root, 'lib');
    fs.mkdirSync(lib);
    gitIn(lib)('init', '-q');
    commit(lib, 'a.txt');
    gitIn(at)('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, 'vendor/lib');
    gitIn(at)('commit', '-q', '-m', 'submodule');
    merge('done');
    put(at, 'node_modules/x.js');
    expect(run({ clean: true, branch: 'feat/done' })).toMatchObject({ removed: [], exitCode: 0, items: [{ kind: 'worktree', result: 'keep', why: expect.stringContaining('サブモジュール') }, { kind: 'branch', result: 'keep' }] });
    // Git refuses for what is left of it in the git folder as well.
    gitIn(at)('submodule', '--quiet', 'deinit', '-f', 'vendor/lib');
    expect(run({ clean: true, branch: 'feat/done' })).toMatchObject({ removed: [], exitCode: 0 });
    expect(fs.existsSync(path.join(at, 'node_modules/x.js'))).toBe(true);
  });

  test('a worktree of a long-lived branch: no command that would be refused', () => {
    gitIn(main)('worktree', 'add', '-q', '-b', 'release/1.0', tree('release'));
    commit(tree('release'), 'release.js');
    pulls.push({ number: 1, headRefName: 'release/1.0', headRefOid: gitIn(main)('rev-parse', 'release/1.0') });
    const r = run();
    expect(r.items).toMatchObject([{ kind: 'worktree', result: 'keep', why: '長く残る枝の作業ツリー。要らなければ手で消す' }]);
    expect(r.lines.join('\n')).not.toContain('--branch release/1.0');
  });

  test('a branch name a shell would read is not put into a command', () => {
    gitIn(main)('worktree', 'add', '-q', '-b', 'feat/a;b', tree('odd'));
    commit(tree('odd'), 'odd.js');
    pulls.push({ number: 1, headRefName: 'feat/a;b', headRefOid: gitIn(main)('rev-parse', 'feat/a;b') });
    const text = run().lines.join('\n');
    expect(text).toContain('枝 feat/a;b');
    expect(text).not.toContain('--branch feat/a;b');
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

// 3.11.1 (#279): the cases the design was checked with, in real repositories.
describe('what the steps of the harness leave in a worktree', () => {
  /** A worktree of finished work, set up as worktree-parallel has it. */
  const setUp = () => {
    commit(main, 'skills/project/one/SKILL.md');
    commit(main, '.claude/settings.json', '{}\n');
    commit(main, '.codex/config.toml', '');
    commit(main, '.gitignore', `${fs.readFileSync(path.join(main, '.gitignore'), 'utf8')}.env.*\n.worktree-setup-done\ntest-results-*/\n`);
    const at = start('done');
    merge('done');
    expect(linkSkills({ dir: at, tools: ['claude', 'codex', 'cursor'] }).exitCode).toBe(0);
    put(main, '.env', 'TOKEN=abc\nWEB_PORT=3000\n');
    put(at, '.env', 'TOKEN=abc\nWEB_PORT=3010\n');
    put(main, 'web/.env.local', 'DB=postgres://u:p@localhost:5432/app\n');
    put(at, 'web/.env.local', 'DB=postgres://u:p@localhost:5433/app_done\n');
    put(at, '.worktree-setup-done', '');
    put(at, 'web/test-results-a11y/1/trace.zip');
    return at;
  };

  test('goes without a question', () => {
    const at = setUp();
    expect(gitIn(at)('status', '--porcelain')).toBe('');
    const r = run({ clean: true, branch: 'feat/done' });
    expect(r).toMatchObject({ failed: null, items: [] });
    expect(r.removed.map((item) => item.kind)).toEqual(['worktree', 'branch']);
    expect(fs.existsSync(at)).toBe(false);
    expect(fs.readdirSync(path.join(main, 'skills/project'))).toEqual(['one']);
  });

  test.each([
    ['a value somebody changed', (at) => fs.appendFileSync(path.join(at, '.env'), 'TOKEN=changed-by-hand\n'), '.env'],
    ['a line somebody added to the list of links', (at) => fs.appendFileSync(path.join(at, '.claude/skills/.gitignore'), '/notes.txt\n'), '.claude/skills/.gitignore'],
  ])('%s stays, is named, and its text is not shown', (name, change, file) => {
    const at = setUp();
    change(at);
    const r = run({ clean: true, branch: 'feat/done' });
    expect(r).toMatchObject({ removed: [], items: [{ kind: 'worktree', result: 'ask', files: [file] }, { kind: 'branch', result: 'ask' }] });
    expect(/changed-by-hand|notes\.txt/.test(JSON.stringify(r))).toBe(false);
    expect(fs.existsSync(path.join(at, file))).toBe(true);
  });

  test.each([[1, 0], [2, 1]])('a value changed after the check (at look %i) is not lost, nor told', (call, exitCode) => {
    const at = setUp();
    let n = 0;
    const r = run({ clean: true, branch: 'feat/done', probe: () => { n += 1; if (n === call) fs.appendFileSync(path.join(at, '.env'), 'TOKEN=changed-by-hand\n'); return { use: 'no' }; } });
    expect(r).toMatchObject({ removed: [], exitCode });
    expect(JSON.stringify(r).includes('changed-by-hand')).toBe(false);
    expect(fs.readFileSync(path.join(at, '.env'), 'utf8').endsWith('TOKEN=changed-by-hand\n')).toBe(true);
    expect(branches()).toContain('feat/done');
  });

  // Between the links of one folder and the list beside them a stop leaves what the next run asks about; nothing is lost.
  test('stopped after the removal of any entry but the last links, the next run has nothing to ask about', () => {
    const at = setUp();
    const { ignored } = worktreeFiles(git, at, main);
    expect(ignored.length).toBeGreaterThan(5);
    // The links and the lists that name them go last, one right after the other.
    const last = ignored.findIndex((rel) => fs.lstatSync(path.join(at, rel)).isSymbolicLink());
    expect(ignored.slice(last).map((rel) => path.basename(rel)).filter((name) => name !== 'skills')).toEqual(['.gitignore']);
    ignored.forEach((rel, i) => {
      fs.rmSync(path.join(at, rel), { recursive: true });
      if (i < last || i === ignored.length - 1) expect([rel, worktreeFiles(git, at, main).unique]).toEqual([rel, []]);
    });
  });

  test('a removal that fails is finished by the next run', () => {
    const at = setUp();
    let n = 0;
    const failing = run({ clean: true, branch: 'feat/done', probe: () => { n += 1; if (n === 2) gitIn(main)('worktree', 'lock', at); return { use: 'no' }; } });
    expect(failing).toMatchObject({ removed: [], exitCode: 1, failed: { kind: 'worktree' } });
    expect(branches()).toContain('feat/done');
    gitIn(main)('worktree', 'unlock', at);
    expect(run({ clean: true, branch: 'feat/done' })).toMatchObject({ failed: null, items: [], removed: [{ kind: 'worktree' }, { kind: 'branch' }] });
  });

  test('two sessions at once: the second tells that it is gone, and nothing of others is lost', () => {
    const at = setUp();
    start('doing');
    put(tree('doing'), 'memo.txt');
    let inner;
    const outer = run({ clean: true, branch: 'feat/done', probe: () => { inner ||= run({ clean: true, branch: 'feat/done' }); return { use: 'no' }; } });
    expect(inner).toMatchObject({ failed: null, removed: [{ kind: 'worktree' }, { kind: 'branch' }] });
    expect(outer).toMatchObject({ removed: [], exitCode: 1, failed: { kind: 'worktree' } });
    expect(run({ clean: true, branch: 'feat/done' })).toMatchObject({ items: [], removed: [], exitCode: 0 });
    expect([fs.existsSync(at), fs.existsSync(path.join(tree('doing'), 'memo.txt')), branches()]).toEqual([false, true, ['feat/doing', 'main']]);
  });

  test('two sessions at once, and somebody adds a file after the first has looked: it stays', () => {
    const at = setUp();
    let inner;
    run({ clean: true, branch: 'feat/done', probe: () => { if (!inner) { put(at, 'memo.txt'); inner = run({ clean: true, branch: 'feat/done' }); } return { use: 'no' }; } });
    expect(inner.removed).toEqual([]);
    expect([fs.existsSync(path.join(at, 'memo.txt')), branches().includes('feat/done')]).toEqual([true, true]);
  });
});

test('whether a branch had commits of its own, by what its reflog holds', () => {
  const g = gitIn(main);
  const on = (name, from, work) => { g('switch', '-q', '-c', name, from); work(name); g('switch', '-q', 'main'); };
  const own = (name) => commit(main, `${name}.js`);
  const LOG = {
    作ったまま: { own: false, work: () => {} },
    コミットした: { own: true, work: own },
    コミットしてリベースした: { own: true, work: (name, onto) => { own(name); g('rebase', '-q', onto); } },
    'コミットして取り込みながらリベースした': { own: true, work: (name, onto) => { own(name); g('pull', '-q', '--rebase', '.', onto); } },
    自分のコミットが無いままリベースした: { own: false, work: (name, onto) => g('rebase', '-q', onto) },
    'コミットを捨てて（reset）既定の枝に合わせた': { own: false, work: (name, onto) => { own(name); g('reset', '-q', '--hard', onto); } },
    'リベースした後に、コミットを捨てた': { own: false, work: (name, onto) => { own(name); g('rebase', '-q', onto); g('reset', '-q', '--hard', onto); } },
  };
  const old = g('rev-parse', 'main');
  commit(main, 'moved.js');
  // `side` is where the branches that are not in the trunk went onto.
  on('side', 'main', own);
  const cases = Object.entries(LOG).flatMap(([log, { own: had, work }], i) => [true, false].map((contained) => ({ log, had, work, contained, name: `feat/${contained ? 'in' : 'out'}-${i}` })));
  for (const { name, work, contained } of cases) on(name, contained || !['feat/out-0'].includes(name) ? old : 'side', () => work(name, contained ? 'main' : 'side'));
  for (const { name, contained } of cases) if (contained) g('merge', '-q', '--no-edit', name);
  const { items } = run();
  const why = (name) => items.find((item) => item.kind === 'branch' && item.name === name).why;
  expect(Object.fromEntries(cases.map(({ name, log, contained }) => [`${log} ${contained}`, why(name)])))
    .toEqual(Object.fromEntries(cases.map(({ log, had, contained }) => [`${log} ${contained}`, !contained ? '統合していない' : had ? '統合済み' : 'まだコミットの無い枝'])));
});

describe('a port allocation, by whether a folder is left, whether the work is named and integrated, and where its worktree is', () => {
  const g = (...args) => gitIn(main)(...args);
  const outside = (name) => path.join(root, 'outside', name);
  const TREE = {
    '.worktrees/ の下にある': { here: true, make: (id) => { start(id); } },
    '別の場所にあり、フォルダ名が同じ': { same: true, make: (id) => g('worktree', 'add', '-q', '-b', `feat/${id}`, outside(`other-${id}`)), port: (id) => `other-${id}` },
    '別の場所にあり、枝名から作った名前が同じ': { same: true, make: (id) => g('worktree', 'add', '-q', '-b', `feat/${id}`, outside(`x-${id}`)) },
    '登録だけあり、フォルダが無い': { here: true, make: (id) => { fs.rmSync(start(id), { recursive: true }); } },
    無い: { make: (id) => g('branch', `feat/${id}`) },
  };
  const casesOf = (t) => [true, false].filter((folder) => !(t.here && folder)) // the place is taken
    .flatMap((folder) => [true, false].map((merged) => ({ folder, merged, ...t, id: `c${Number(folder)}${Number(merged)}` })));
  const portOf = (c) => (c.port ? c.port(c.id) : `feat-${c.id}`);
  test.each(Object.keys(TREE))('%s', (where) => {
    const cases = casesOf(TREE[where]);
    const allocations = {};
    for (const c of cases) {
      c.make(c.id);
      if (c.merged) merge(c.id);
      // worktree-parallel names the folder after the branch; `start` does not.
      if (c.here) c.port = () => (c.merged ? c.id : `feat-${c.id}`);
      allocations[portOf(c)] = { slot: 2 };
      if (c.folder) put(tree(portOf(c)), 'app.js');
    }
    put(main, '.worktrees/.ports.json', JSON.stringify({ allocations }));
    const all = run().items;
    const resultsOf = (c, named) => {
      const items = named ? run({ branch: `feat/${c.id}` }).items : all;
      return { port: (items.find((item) => item.kind === 'port' && item.name === portOf(c)) || {}).result, folder: resultOf({ items }, 'folder', portOf(c)) };
    };
    const wrong = [];
    for (const c of cases) {
      const live = Boolean(c.here || c.same);
      for (const named of [true, false]) {
        const { port, folder } = resultsOf(c, named);
        // Used by a worktree: only with it. With a folder that is left: only with that, when its work is named. Else it goes.
        const goes = live ? named && c.merged && Boolean(c.here) : c.folder ? named && folder === 'remove' : true;
        if ((port === 'remove') !== goes) wrong.push([{ folder: c.folder, merged: c.merged, named }, port, folder]);
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('port allocations', () => {
  const ports = () => Object.keys(JSON.parse(fs.readFileSync(path.join(main, '.worktrees/.ports.json'), 'utf8')).allocations);

  test('that of a worktree another tool made stays, also in the middle of a rebase', () => {
    const at = path.join(main, '.claude/worktrees/active-9');
    gitIn(main)('worktree', 'add', '-q', '-b', 'fix/active-9', at);
    const going = path.join(root, 'going');
    gitIn(main)('worktree', 'add', '-q', '-b', 'feat/going', going);
    commit(going, 'app.js', 'theirs\n');
    commit(main, 'app.js', 'ours\n');
    expect(() => gitIn(going)('rebase', 'main')).toThrow();
    put(main, '.worktrees/.ports.json', JSON.stringify({ allocations: { 'active-9': {}, 'fix-active-9': {}, 'feat-going': {}, gone: {} } }));
    expect(run({ clean: true }).removed.map((item) => item.name)).toEqual(['gone']);
    expect(ports()).toEqual(['active-9', 'fix-active-9', 'feat-going']);
  });

  test('that of two worktrees stays while one of them does', () => {
    start('done');
    merge('done');
    gitIn(main)('worktree', 'add', '-q', '-b', 'fix/other', path.join(root, 'outside', 'done'));
    put(main, '.worktrees/.ports.json', JSON.stringify({ allocations: { done: { slot: 2 } } }));
    expect(run({ clean: true, branch: 'feat/done' }).removed.map((item) => item.kind)).toEqual(['worktree', 'branch']);
    expect(ports()).toEqual(['done']);
  });

  test('that of a folder the named work has left goes with the folder, and stays with it', () => {
    const at = start('left');
    merge('left');
    fs.cpSync(at, tree('feat-left'), { recursive: true });
    gitIn(main)('worktree', 'remove', at);
    put(main, '.worktrees/.ports.json', JSON.stringify({ allocations: { 'feat-left': { slot: 2 } } }));
    put(tree('feat-left'), 'memo.txt');
    expect(run({ clean: true, branch: 'feat/left' }).removed).toEqual([]);
    expect(ports()).toEqual(['feat-left']);
    fs.rmSync(path.join(tree('feat-left'), 'memo.txt'));
    expect(run({ clean: true, branch: 'feat/left' }).removed.map((item) => item.kind)).toEqual(['folder', 'branch', 'port']);
    expect(ports()).toEqual([]);
  });
});

test('a temporary directory: by what its worktree has open now, whether the work is integrated, what the worktree holds', () => {
  const OPENS = ['同じ枝', '別の枝', '無い', '登録だけあり、フォルダが無い'];
  const cases = OPENS.flatMap((opens, i) => [true, false].flatMap((mergedWork) => [true, false]
    .filter((unique) => !unique || i < 2).map((unique) => ({ opens, mergedWork, unique, id: `t${i}${Number(mergedWork)}${Number(unique)}` }))));
  for (const c of cases) {
    const at = start(c.id);
    if (c.mergedWork) merge(c.id);
    c.dir = pack(c.id, { repo: at, branch: `feat/${c.id}`, head: gitIn(at)('rev-parse', 'HEAD') });
    if (c.opens === '別の枝') gitIn(at)('switch', '-q', '-c', `next/${c.id}`);
    if (c.unique) put(at, 'memo.txt');
    if (c.opens === '無い') gitIn(main)('worktree', 'remove', at);
    if (c.opens === '登録だけあり、フォルダが無い') fs.rmSync(at, { recursive: true });
  }
  const { items } = run();
  const wrong = cases.map((c) => {
    const want = !c.mergedWork ? ['keep', 'unknown'] : c.unique && c.opens === '同じ枝' ? ['ask'] : ['remove'];
    return [c.opens, c.mergedWork, c.unique, items.find((item) => item.path === c.dir).result, want];
  }).filter(([, , , got, want]) => !want.includes(got));
  expect(wrong).toEqual([]);
  expect(cases).toHaveLength(12);
});

describe('a folder the named work has left, when a file comes into it', () => {
  const left = () => {
    const at = start('left');
    merge('left');
    fs.cpSync(at, tree('feat-left'), { recursive: true });
    gitIn(main)('worktree', 'remove', at);
  };
  const addAt = (call) => { let n = 0; return () => { n += 1; if (n === call) put(tree('feat-left'), 'memo.txt'); return { use: 'no' }; }; };
  test.each([
    ['before anything goes: asked about', { branch: 'feat/left' }, 1, 0],
    ['once the removal has begun: it stops', { branch: 'feat/left' }, 2, 1],
    ['without a name: asked about', {}, 1, 0],
  ])('%s', (name, options, call, exitCode) => {
    left();
    const r = run({ clean: true, ...options, probe: addAt(call) });
    expect(r.exitCode).toBe(exitCode);
    expect(r.removed.filter((item) => item.kind === 'folder')).toEqual([]);
    expect(fs.existsSync(path.join(tree('feat-left'), 'memo.txt'))).toBe(true);
    if (options.branch) expect(branches()).toContain('feat/left');
  });
});

test('without an answer from GitHub, the review packs of a branch that is still here stay', () => {
  const at = start('doing');
  const dir = pack('doing', { repo: at, branch: 'feat/doing', head: gitIn(at)('rev-parse', 'HEAD') });
  gitIn(main)('worktree', 'remove', at);
  expect(run({ clean: true, gh: () => null }).items.find((item) => item.path === dir).result).toBe('unknown');
  expect(fs.existsSync(dir)).toBe(true);
  gitIn(main)('branch', '-D', 'feat/doing');
  expect(run({ clean: true, gh: () => null }).removed.map((item) => item.path)).toEqual([dir]);
});

test('a worktree whose `.git` is gone is told of with the way out, and nothing of it is removed', () => {
  const at = start('done');
  merge('done');
  fs.rmSync(path.join(at, '.git'));
  const r = run({ clean: true, branch: 'feat/done' });
  expect(r).toMatchObject({ removed: [], items: [{ kind: 'worktree', result: 'unknown', why: expect.stringMatching(/`\.git` が無い.*`git worktree prune`/) }, { kind: 'branch' }] });
  expect(fs.existsSync(path.join(at, 'done.js'))).toBe(true);
});

describe('what is looked at', () => {
  test('with a name only that work, and the list says where the rest is', () => {
    start('done');
    merge('done');
    const other = start('other');
    merge('other');
    put(other, 'memo.txt');
    const looks = vi.spyOn(require('./files'), 'worktreeFiles');
    const r = run({ branch: 'feat/done' });
    expect(new Set(looks.mock.calls.map(([, at]) => at))).toEqual(new Set([tree('done')]));
    looks.mockRestore();
    expect(r.items.map((item) => item.name)).toEqual(['.worktrees/done', 'feat/done']);
    expect(r.lines.join('\n')).toContain('ほかの作業の分は、--branch なしで出る');
  });

  test('20 files that exist nowhere else are enough, and the list says so', () => {
    const at = start('done');
    merge('done');
    for (let i = 0; i < 25; i += 1) put(at, `local/${i}.csv`);
    const r = run({ branch: 'feat/done' });
    expect(r.items[0]).toMatchObject({ result: 'ask', more: true });
    expect(r.items[0].files).toHaveLength(20);
    expect(r.lines.join('\n')).toContain('20 件以上');
  });

  test('files that are in a commit do not use up the count', () => {
    for (let i = 0; i < 25; i += 1) put(main, `data/${String(i).padStart(2, '0')}`, `${i}\n`);
    gitIn(main)('add', 'data');
    gitIn(main)('commit', '-q', '-m', 'data');
    const at = start('left');
    fs.cpSync(at, tree('copy'), { recursive: true });
    gitIn(main)('worktree', 'remove', at);
    for (let i = 0; i < 25; i += 1) put(main, `data/${String(i).padStart(2, '0')}`, 'changed since\n');
    expect(resultOf(run(), 'folder', 'copy')).toBe('remove');
    put(tree('copy'), 'z.txt', 'only here\n');
    expect(run().items.find((item) => item.kind === 'folder')).toMatchObject({ result: 'ask', files: ['z.txt'] });
  });

  test('a directory of nobody is measured, and one that is not says so', () => {
    for (const name of ['a', 'b']) put(tmp, `ai-dev-helm-qc-${name}/quality-check/cycle-1/snapshot/a.js`);
    const text = (options) => run(options).lines.join('\n');
    expect(text()).toMatch(/一時フォルダ 2 個、0\.0MB/);
    const clock = vi.spyOn(Date, 'now');
    let t = 1e12;
    clock.mockImplementation(() => { t += 6000; return t; });
    try { expect(text({ now: 2e12 })).toMatch(/一時フォルダ 2 個、測った分（1 個）0\.0MB/); } finally { clock.mockRestore(); }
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

  test('a tracked file under a name such as build/ counts as any other', () => {
    commit(main, 'build/installer.cfg');
    commit(main, 'coverage/kept.txt');
    commit(main, '.gitignore', `${fs.readFileSync(path.join(main, '.gitignore'), 'utf8')}coverage/\n`);
    for (const [name, file] of [['edited', 'build/installer.cfg'], ['added', 'build/new.txt'], ['ignored-but-tracked', 'coverage/kept.txt']]) {
      fs.cpSync(start(name), tree(`${name}-left`), { recursive: true });
      merge(name);
      gitIn(main)('worktree', 'remove', tree(name));
      put(tree(`${name}-left`), file, 'only here\n');
      expect(run({ clean: true }).items.find((item) => item.kind === 'folder' && item.name.endsWith(`${name}-left`))).toMatchObject({ result: 'ask', files: [file] });
      expect(fs.existsSync(path.join(tree(`${name}-left`), file))).toBe(true);
    }
  });

  test('so does one only its own branch tracks, under a folder the main checkout ignores', () => {
    const at = start('own');
    commit(at, 'node_modules/patched/index.js');
    fs.cpSync(at, tree('own-left'), { recursive: true });
    gitIn(main)('worktree', 'remove', at);
    put(tree('own-left'), 'node_modules/patched/index.js', 'only here\n');
    expect(run({ clean: true }).items.find((item) => item.kind === 'folder')).toMatchObject({ result: 'ask', files: ['node_modules/patched/index.js'] });
  });

  test.each([
    ['its own .gitignore no longer names', (at) => commit(at, '.gitignore', '.worktrees/\nnode_modules/\n'), 'build/new.js'],
    ['a .gitignore below takes out again', (at) => commit(at, 'tools/.gitignore', '!build/\n'), 'tools/build/new.js'],
    ['nothing ignores', () => {}, 'out/new.js'],
    ['is ignored but for one file', (at) => commit(at, '.gitignore', '.worktrees/\nbuild/*\n!build/new.js\n'), 'build/new.js'],
    ['holds a .gitignore of its own', (at) => { commit(at, '.gitignore', '.worktrees/\ncoverage/*\n'); put(at, 'coverage/.gitignore', '!new.js\n'); }, 'coverage/new.js'],
    ['another ignored folder holds beside it', (at) => commit(at, '.gitignore', '.worktrees/\n**/build/*\n!**/build/new.js\n'), 'a/build/new.js'],
    ['holds another repository', (at) => { fs.mkdirSync(path.join(at, 'build/lib'), { recursive: true }); gitIn(path.join(at, 'build/lib'))('init', '-q'); commit(at, '.gitignore', '.worktrees/\n'); }, 'build/lib/'],
  ])('a new file is asked about in a folder such as build/ that %s', (name, change, file) => {
    commit(main, '.gitignore', `${fs.readFileSync(path.join(main, '.gitignore'), 'utf8')}build/\n`);
    const at = start('own');
    change(at);
    if (!file.endsWith('/')) put(at, file);
    fs.cpSync(at, tree('own-left'), { recursive: true });
    gitIn(main)('worktree', 'remove', '--force', at);
    expect(run({ clean: true }).items.find((item) => item.kind === 'folder')).toMatchObject({ result: 'ask', files: expect.arrayContaining([file]) });
    expect(fs.existsSync(path.join(tree('own-left'), file))).toBe(true);
  });

  test.each([
    ['changed, in a folder whose name differs in case from the commit', () => commit(main, 'Tools/Build/keep.js'), 'tools/build/keep.js', ''],
    ['changed, tracked by its own branch only, in a folder whose name differs in case', () => {}, 'tools/build/own.js', 'build/\n', 'Tools/Build/own.js'],
    ['new, where the commit has a submodule', () => gitIn(main)('update-index', '--add', '--cacheinfo', `160000,${gitIn(main)('rev-parse', 'HEAD')},libs/foo`), 'libs/foo/build/new.js', ''],
    ['only staged in the main checkout', () => { put(main, 'dist/a.js', 'staged\n'); gitIn(main)('add', '-f', 'dist/a.js'); }, 'dist/a.js', 'dist/\n'],
  ])('asks about a file %s', (name, before, file, rules, own) => {
    if (rules) commit(main, '.gitignore', `${fs.readFileSync(path.join(main, '.gitignore'), 'utf8')}${rules}`);
    before();
    const at = start('own');
    if (own) commit(at, own);
    const left = tree('own-left');
    fs.cpSync(at, left, { recursive: true });
    gitIn(main)('worktree', 'remove', '--force', at);
    const top = file.split('/')[0];
    if (own || name.startsWith('changed')) fs.renameSync(path.join(left, 'Tools'), path.join(left, 'moved'));
    if (own || name.startsWith('changed')) { fs.renameSync(path.join(left, 'moved'), path.join(left, top)); fs.renameSync(path.join(left, top, 'Build'), path.join(left, top, 'b')); fs.renameSync(path.join(left, top, 'b'), path.join(left, top, 'build')); }
    put(left, file, 'only here\n');
    expect(run({ clean: true }).items.find((item) => item.kind === 'folder')).toMatchObject({ result: 'ask', files: expect.arrayContaining([file]) });
    expect(fs.readFileSync(path.join(left, file), 'utf8')).toBe('only here\n');
  });

  test.each([
    ['', 'libs/foo', []],
    [', named in another case', 'Libs/Foo', []],
    [', where git is told not to show submodules', 'libs/foo', ['diff.ignoreSubmodules', 'all']],
  ])('asks about a `build/` inside what a branch has as a submodule%s', (name, place, setting) => {
    commit(main, '.gitignore', `${fs.readFileSync(path.join(main, '.gitignore'), 'utf8')}build/\n`);
    const at = start('own');
    gitIn(at)('update-index', '--add', '--cacheinfo', `160000,${gitIn(at)('rev-parse', 'HEAD')},${place}`);
    gitIn(at)('commit', '-q', '-m', 'submodule');
    if (setting.length) gitIn(main)('config', ...setting); // after the commit: an older git refuses one it does not show
    const left = tree('own-left');
    fs.cpSync(at, left, { recursive: true });
    gitIn(main)('worktree', 'remove', '--force', at);
    put(left, 'libs/foo/build/new.js', 'only here\n');
    expect(run({ clean: true }).items.find((item) => item.kind === 'folder')).toMatchObject({ result: 'ask', files: ['libs/foo/build/new.js'] });
    expect(fs.existsSync(path.join(left, 'libs/foo/build/new.js'))).toBe(true);
  });

  test('a folder that holds a registered worktree is no leftover', () => {
    const at = tree('feat/build');
    gitIn(main)('worktree', 'add', '-q', '-b', 'feat/build', at);
    commit(at, 'x.js');
    put(at, 'memo.txt');
    const r = run({ clean: true });
    expect(r.removed).toEqual([]);
    expect(r.items.filter((item) => item.kind === 'folder')).toEqual([]);
    expect(fs.existsSync(path.join(at, 'memo.txt'))).toBe(true);
  });

  test('of the named branch: while it stays, the branch does', () => {
    const at = start('left');
    merge('left');
    fs.cpSync(at, tree('feat-left'), { recursive: true });
    gitIn(main)('worktree', 'remove', at);
    put(tree('feat-left'), 'memo.txt');
    expect(run({ clean: true, branch: 'feat/left' })).toMatchObject({ removed: [], items: [{ kind: 'branch', result: 'keep' }, { kind: 'folder', result: 'ask', files: ['memo.txt'] }] });
  });

  test.each([['yes', 'keep'], ['unknown', 'unknown']])('in use: %s - stays', (use, result) => {
    const at = start('left');
    merge('left');
    fs.cpSync(at, tree('copy'), { recursive: true });
    gitIn(main)('worktree', 'remove', at);
    expect(resultOf(run({ clean: true, probe: () => ({ use }) }), 'folder', 'copy')).toBe(result);
    expect(fs.existsSync(tree('copy'))).toBe(true);
  });

  test('touched within 24 hours: stays', () => {
    const at = start('left');
    merge('left');
    fs.cpSync(at, tree('copy'), { recursive: true });
    gitIn(main)('worktree', 'remove', at);
    expect(resultOf(run({ clean: true, now: Date.now() }), 'folder', 'copy')).toBe('keep');
  });

  test('registered by another system\'s path, or a repository of its own: stays', () => {
    const at = start('left');
    fs.cpSync(at, tree('other-path'), { recursive: true }); // its .git file names a registration that exists
    fs.mkdirSync(tree('clone'));
    gitIn(tree('clone'))('init', '-q');
    const r = run({ clean: true });
    expect([resultOf(r, 'folder', 'other-path'), resultOf(r, 'folder', 'clone')]).toEqual(['unknown', 'ask']);
    expect(r.lines.join('\n')).toContain('登録の無いフォルダ .worktrees/other-path');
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
    expect(r.lines.join('\n')).toMatch(/持ち主の分からない一時フォルダ 1 個[^]*ほかのリポジトリのものと、本体で起こした compose のもの: 一時フォルダ 1/);
    expect(r.items.find((item) => item.path === nobody)).toMatchObject({ bytes: expect.any(Number), lastChange: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
  });

  test('just made: stays; a process number from before the last start of the machine is not the maker', () => {
    const fresh = pack('gone', { repo: tree('gone'), branch: 'feat/gone' });
    expect(run({ clean: true, now: Date.now() }).removed).toEqual([]);
    const before = path.join(tmp, 'ai-dev-helm-render-before');
    fs.mkdirSync(before);
    writeOwner(before, { kind: 'render', dir: main });
    const file = path.join(before, 'owner.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), createdAt: '2020-01-01T00:00:00.000Z' }));
    expect(run({ clean: true }).removed.map((item) => item.path).sort()).toEqual([fresh, before].sort());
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

test.skipIf(process.platform === 'win32')('whose process may hide its folder: people, not the accounts of the system, and only where they may enter', () => {
  const { isPerson, mayEnter } = require('./files');
  expect([0, 33, 499, 61184, 65534, 4294967294].filter(isPerson)).toEqual([]);
  expect([1000, 1500, 60000, 61183, 65535, 1200000].filter((uid) => !isPerson(uid))).toEqual([]);
  // Nobody else may enter the temporary directory of a user on macOS.
  const top = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/private/tmp' : os.tmpdir(), 'helm-enter-'));
  try {
    const at = path.join(top, 'home', 'work');
    fs.mkdirSync(at, { recursive: true });
    fs.chmodSync(top, 0o755);
    const enters = (mode) => { fs.chmodSync(path.join(top, 'home'), mode); return mayEnter(54321, at); };
    expect([0o700, 0o744, 0o710, 0o701, 0o755].map(enters)).toEqual([false, false, true, true, true]);
  } finally { fs.rmSync(top, { recursive: true, force: true }); }
});

test('refuses to guess the repository when GIT_DIR is set', () => {
  const run2 = spawnSync(process.execPath, [CLI, 'leftovers', '--dir', main], { encoding: 'utf8', env: { ...process.env, GIT_DIR: path.join(main, '.git') } });
  expect(run2).toMatchObject({ status: 2, stderr: expect.stringContaining('GIT_DIR') });
});
