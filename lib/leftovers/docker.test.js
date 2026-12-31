// 3.11.0 (#267): what `ai-dev-helm leftovers` does with Docker. Docker is a function that answers from a list and
// refuses what the real one refuses; the repository is a real one.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { leftovers } = require('./index');

const DAY = 24 * 60 * 60 * 1000;
vi.setConfig({ testTimeout: 60000 });

let root;
let main;
let at;
let world;
const git = (dir, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args],
  { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (dir, file, text = `${file}\n`) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const LABEL = 'ai-dev-helm.worktree';
const BRANCH = 'ai-dev-helm.branch';
const compose = (project, folder) => ({ 'com.docker.compose.project': project, 'com.docker.compose.project.working_dir': folder });

const soon = () => new Date(Date.now() + 60000).toISOString(); // after the worktree was made
const container = (name, labels, extra = {}) => world.container.push({
  Id: `c-${name}`, Name: `/${name}`, Image: extra.image || 'i-base', Created: soon(), Config: { Labels: labels },
  State: { Running: Boolean(extra.running), StartedAt: soon(), FinishedAt: '0001-01-01T00:00:00Z' },
  Mounts: (extra.volumes || []).map((v) => ({ Type: 'volume', Name: v })),
  NetworkSettings: { Networks: Object.fromEntries((extra.networks || []).map((n) => [n, { NetworkID: `n-${n}` }])) },
});
const volume = (name, labels = {}, CreatedAt = soon()) => world.volume.push({ Name: name, Labels: labels, CreatedAt });
const network = (name, labels = {}) => world.network.push({ Id: `n-${name}`, Name: name, Labels: labels, Created: soon() });
const image = (id, labels, tags) => world.image.push({ Id: id, RepoTags: tags, Created: soon(), Config: { Labels: labels } });

const docker = (args) => {
  world.calls.push(args.join(' '));
  const ok = (stdout) => ({ status: 0, stdout, stderr: '' });
  const [a, b] = args;
  if (world.missing) return { status: null, stdout: '', stderr: '', missing: true };
  if (a === 'context') return ok(`${world.host}\n`);
  if (a === 'version') return world.down ? { status: 1, stdout: '', stderr: 'Cannot connect' } : ok('29.0.0\n');
  if (a === 'ps') return ok(world.container.map((c) => c.Id).join('\n'));
  if (a === 'images') return ok(world.image.filter((i) => args[args.length - 1].slice('label='.length) in i.Config.Labels).map((i) => i.Id).join('\n'));
  if (b === 'ls') return ok(world[a].map((x) => x.Id || x.Name).join('\n'));
  if (b === 'inspect') return ok(JSON.stringify(world[a].filter((x) => args.includes(x.Id || x.Name))));
  const [kind, ref] = a === 'rm' ? ['container', args[2]] : [a, args[2]];
  expect([a, b]).toEqual(kind === 'container' ? ['rm', '-v'] : [kind, 'rm']); // nothing else is ever run
  const found = world[kind].find((x) => [x.Id, x.Name, ...(x.RepoTags || [])].includes(ref));
  const inUse = kind === 'container' ? found.State.Running : world.container.some((c) => c.Image === found.Id || c.Mounts.some((m) => m.Name === found.Name) || Object.values(c.NetworkSettings.Networks).some((n) => n.NetworkID === found.Id));
  if (inUse || world.stuck === ref) return { status: 1, stdout: '', stderr: `${ref} is in use` };
  world[kind].splice(world[kind].indexOf(found), 1);
  return ok(ref);
};
const names = () => ['container', 'network', 'volume', 'image'].flatMap((kind) => world[kind].map((x) => (x.Name || x.RepoTags[0]).replace(/^\//, '')));
const run = (options = {}) => leftovers({
  dir: main, docker, tmp: path.join(root, 'tmp'), now: Date.now() + 2 * DAY,
  gh: (cwd, args) => (args[0] === 'pr' ? JSON.stringify(world.pulls) : 'true'), ...options,
});
const clean = () => run({ clean: true, branch: 'feat/done' });
const merge = () => world.pulls.push({ number: 1, headRefName: 'feat/done', headRefOid: git(main, 'rev-parse', 'feat/done') });

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'helm-leftovers-docker-')));
  main = path.join(root, 'main');
  at = path.join(main, '.worktrees', 'done');
  world = { container: [], network: [], volume: [], image: [], calls: [], pulls: [], host: 'unix:///var/run/docker.sock' };
  fs.mkdirSync(path.join(root, 'tmp'));
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  put(main, '.gitignore', '.worktrees/\n');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  git(main, 'remote', 'add', 'origin', path.join(root, 'none.git'));
  git(main, 'worktree', 'add', '-q', '-b', 'feat/done', at);
  put(at, 'infra/docker-compose.yml', 'services: {}\n');
  git(at, 'add', '.');
  git(at, 'commit', '-q', '-m', 'work');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

/** A compose project started in the worktree: a database with its volume, network and built image. */
const project = (extra) => {
  const labels = compose('done', path.join(at, 'infra'));
  container('done-db-1', labels, { volumes: ['done_data'], networks: ['done_default'], image: 'i-done', ...extra });
  volume('done_data', { 'com.docker.compose.project': 'done' });
  network('done_default', { 'com.docker.compose.project': 'done' });
  image('i-done', { 'com.docker.compose.project': 'done' }, ['done-app:latest']);
};

test('finished work: the project goes first, then the worktree and its branch', () => {
  project();
  merge();
  const r = clean();
  expect(r.failed).toBe(null);
  expect(r.removed.map((item) => item.kind)).toEqual(['container', 'network', 'volume', 'image', 'worktree', 'branch']);
  expect(names()).toEqual([]);
  expect(fs.existsSync(at)).toBe(false);
  expect(world.calls.filter((c) => /prune|-f\b|--force/.test(c))).toEqual([]);
});

test('without --clean, and for work that is not integrated, nothing goes', () => {
  project();
  expect(clean().removed).toEqual([]);
  merge();
  expect(run({ branch: 'feat/done' }).items.map((item) => item.result)).toEqual(Array(6).fill('remove'));
  expect(names()).toHaveLength(4);
});

test('a running container keeps everything, with the command that stops it', () => {
  project({ running: true });
  merge();
  const r = clean();
  expect(r.removed).toEqual([]);
  expect(r.lines.join('\n')).toContain('docker compose -p done stop');
  expect(fs.existsSync(at)).toBe(true);
});

describe('a volume that may hold data stays, and the worktree with it', () => {
  test.each([
    ['older than the worktree', () => { world.volume[0].CreatedAt = new Date(Date.now() - DAY).toISOString(); }],
    ['not named after the project', () => { world.volume[0].Name = 'shared'; world.container[0].Mounts[0].Name = 'shared'; }],
    ['used by a container of other work', () => container('other', {}, { volumes: ['done_data'] })],
  ])('%s', (name, change) => {
    project();
    merge();
    change();
    const r = clean();
    expect(r.removed).toEqual([]);
    expect(r.items.find((item) => item.kind === 'worktree').why).toMatch(/^ボリューム/);
    expect(world.volume).toHaveLength(1);
  });

  test('a project the main checkout uses under the same name', () => {
    project();
    container('done-db-2', compose('done', main));
    merge();
    clean();
    expect(names()).toEqual(expect.arrayContaining(['done-db-2', 'done_data', 'done_default', 'done-app:latest']));
  });

  test('no container left of its project: nothing tells whose it is', () => {
    volume('done_data', { 'com.docker.compose.project': 'done' });
    merge();
    expect(clean().removed.map((item) => item.kind)).toEqual(['worktree', 'branch']);
    expect(names()).toEqual(['done_data']);
  });
});

test('what is marked: by its labels, in the main checkout and after the worktree is gone', () => {
  const marked = (tree, branch) => ({ [LABEL]: tree, [BRANCH]: branch });
  merge();
  git(main, 'worktree', 'remove', at);
  container('of-gone', marked(at, 'feat/done'));
  container('of-main', marked(main, 'feat/done'));
  container('of-open', marked(main, 'feat/open'));
  volume('kept', marked(at, 'feat/done'));
  volume('thrown-away', { ...marked(at, 'feat/done'), 'ai-dev-helm.disposable': 'true' });
  container('everyday', compose('app', main));
  container('elsewhere', marked(path.join(root, 'other', '.worktrees', 'done'), 'feat/done'));
  container('nobody', {});
  image('i-two', marked(at, 'feat/done'), ['a:1', 'a:prod']);
  const r = clean();
  expect(r.removed.map((item) => item.name)).toEqual(['of-gone', 'of-main', 'thrown-away', 'feat/done']);
  expect(names()).toEqual(['of-open', 'everyday', 'elsewhere', 'nobody', 'kept', 'a:1']);
  expect(run().lines.join('\n')).toMatch(/持ち主の分からない Docker のもの: コンテナ 1、イメージ 1/);
});

test('stops at the first thing Docker refuses, and goes on from there', () => {
  project();
  merge();
  world.stuck = 'done_data';
  expect(clean()).toMatchObject({ exitCode: 1, failed: { kind: 'volume', error: 'done_data is in use' } });
  expect(fs.existsSync(at)).toBe(true);
});

test.each([
  ['stopped', { down: true }, 'Docker が動いていない'],
  ['missing', { missing: true }, 'docker コマンドが無い'],
  ['of another machine', { host: 'ssh://user@server' }, '別のマシンの Docker につながっている（ssh）'],
])('Docker %s: never started or touched, a worktree with a compose file stays, the rest is cleaned', (name, state, why) => {
  Object.assign(world, state);
  merge();
  const r = clean();
  expect(r).toMatchObject({ removed: [], noDocker: why });
  expect(r.items[0]).toMatchObject({ kind: 'worktree', result: 'keep', why: expect.stringContaining('compose') });
  expect(world.calls.filter((c) => !/^(context|version)/.test(c))).toEqual([]);
  git(main, 'worktree', 'remove', at);
  expect(clean().removed.map((item) => item.kind)).toEqual(['branch']);
});
