// 3.11.0 (#267): what `ai-dev-helm leftovers` does with Docker. Docker is a function that answers from a list and
// refuses what the real one refuses; the repository is a real one.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { leftovers } = require('./index');
const { localPath } = require('./docker');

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

let made; // after the worktree was made; compose makes the volume and then its container, and Docker writes the first to the second
const soon = () => made;
const container = (name, labels, extra = {}) => world.container.push({
  Id: `c-${name}`, Name: `/${name}`, Image: extra.image || 'i-base', Created: extra.created || soon(), Config: { Labels: labels },
  State: { Running: false, StartedAt: soon(), FinishedAt: '0001-01-01T00:00:00Z', ...(extra.running ? { Running: true } : {}), ...extra.state },
  Mounts: [...(extra.volumes || []).map((v) => ({ Type: 'volume', Name: v })), ...(extra.binds || []).map((b) => ({ Type: 'bind', Source: b }))],
  NetworkSettings: { Networks: Object.fromEntries((extra.networks || []).map((n) => [n, { NetworkID: `n-${n}` }])) },
});
const volume = (name, labels = {}, CreatedAt = soon().replace(/\.\d+/, '')) => world.volume.push({ Name: name, Labels: labels, CreatedAt });
const network = (name, labels = {}) => world.network.push({ Id: `n-${name}`, Name: name, Labels: labels, Created: soon() });
const image = (id, labels, tags) => world.image.push({ Id: id, RepoTags: tags, Created: soon(), Config: { Labels: labels } });

const docker = (args) => {
  world.calls.push(args.join(' '));
  const ok = (stdout) => ({ status: 0, stdout, stderr: '' });
  const [a, b] = args;
  if (world.missing) return { status: null, stdout: '', stderr: '', missing: true };
  if (a === 'context') return ok(`${world.host}\n`);
  if (a === 'version') return world.down ? { status: 1, stdout: '', stderr: 'Cannot connect' } : ok('29.0.0\n');
  if (world.fails === a || world.fails === `${a} ${b}`) return { status: 1, stdout: b === 'inspect' ? '[]' : '', stderr: 'daemon error' };
  if (a === 'ps') return ok(world.container.map((c) => c.Id).join('\n'));
  if (a === 'images') return ok(world.image.filter((i) => args[args.length - 1].slice('label='.length) in i.Config.Labels).map((i) => i.Id).join('\n'));
  if (b === 'ls') return ok(world[a].map((x) => x.Id || x.Name).join('\n'));
  if (b === 'inspect') return ok(JSON.stringify(world[a].filter((x) => args.includes(x.Id || x.Name))));
  const [kind, ref] = a === 'rm' ? ['container', args[args.length - 1]] : [a, args[2]];
  // Nothing else is ever run. `-v` takes the unnamed volumes of the container with it.
  expect(args).toEqual(kind === 'container' ? ['rm', ...(args.includes('-v') ? ['-v'] : []), args[args.length - 1]] : [kind, 'rm', args[2]]);
  const found = world[kind].find((x) => [x.Id, x.Name, ...(x.RepoTags || [])].includes(ref));
  const inUse = kind === 'container' ? found.State.Running : world.container.some((c) => c.Image === found.Id || c.Mounts.some((m) => m.Name === found.Name)
    || (c.State.Running && Object.values(c.NetworkSettings.Networks).some((n) => n.NetworkID === found.Id)));
  if (inUse || world.stuck === ref) return { status: 1, stdout: '', stderr: `${ref} is in use` };
  world[kind].splice(world[kind].indexOf(found), 1);
  if (args.includes('-v')) world.volume = world.volume.filter((v) => !(/^[0-9a-f]{64}$/.test(v.Name) && found.Mounts.some((m) => m.Name === v.Name)));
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
  made = new Date(Date.now() + 60000).toISOString();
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

  test('its folder is gone: nothing tells which of them was made first', () => {
    project();
    merge();
    fs.rmSync(at, { recursive: true });
    expect(clean().removed.map((item) => item.kind)).toEqual(['container', 'network', 'image', 'worktree', 'branch']);
    expect(names()).toEqual(['done_data']);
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

test('stops at the first thing Docker refuses, with the commands for what nothing leads to any more, and goes on from there', () => {
  project();
  merge();
  world.stuck = 'done_data';
  const r = clean();
  expect(r).toMatchObject({ exitCode: 1, failed: { kind: 'volume', error: 'done_data is in use' } });
  expect(r.lines).toEqual(expect.arrayContaining(['      docker volume rm done_data', '      docker image rm done-app:latest']));
  expect(fs.existsSync(at)).toBe(true);
  expect(clean().removed.map((item) => item.kind)).toEqual(['worktree', 'branch']);
  expect(names()).toEqual(['done_data', 'done-app:latest']);
});

describe('while a container of a work stays, nothing else of that work goes', () => {
  const marked = (tree, branch) => ({ [LABEL]: tree, [BRANCH]: branch });
  const goneTree = () => git(main, 'worktree', 'remove', at);

  test('running, no branch named: the rest of the clean-up goes on', () => {
    project({ running: true });
    container('done-cache-1', compose('done', path.join(at, 'infra')));
    volume('free', { ...marked(at, 'feat/done'), 'ai-dev-helm.disposable': 'true' });
    container('of-other', marked(main, 'feat/other'));
    git(main, 'branch', 'feat/other', 'feat/done');
    world.pulls.push({ number: 2, headRefName: 'feat/other', headRefOid: git(main, 'rev-parse', 'feat/other') });
    merge();
    const r = run({ clean: true });
    expect(r).toMatchObject({ exitCode: 0, failed: null });
    expect(r.removed.map((item) => item.name)).toEqual(['of-other', 'feat/other']);
    expect(names()).toHaveLength(6);
    expect(run().items.filter((item) => item.result === 'remove')).toEqual([]);
  });

  test('touched within 24 hours', () => {
    const old = new Date(Date.now() - 5 * DAY).toISOString();
    project({ created: old, state: { StartedAt: new Date(Date.now() - DAY / 24).toISOString() } });
    world.network[0].Created = old;
    world.image[0].Created = old;
    merge();
    expect(run({ clean: true, now: Date.now() })).toMatchObject({ exitCode: 0, removed: [] });
    expect(names()).toHaveLength(4);
  });

  test('a network or an image a container of the last 24 hours uses is as young as that', () => {
    const old = new Date(Date.now() - 5 * DAY).toISOString();
    container('of-open', marked(main, 'feat/open'), { networks: ['shared'], image: 'i-shared', state: { StartedAt: new Date().toISOString() } });
    network('shared', marked(main, 'feat/open'));
    image('i-shared', marked(main, 'feat/open'), ['shared:1']);
    world.network[0].Created = old;
    world.image[0].Created = old;
    git(main, 'branch', 'feat/open', 'feat/done');
    world.pulls.push({ number: 2, headRefName: 'feat/open', headRefOid: git(main, 'rev-parse', 'feat/open') });
    const why = Object.fromEntries(run({ now: Date.now() }).items.map((item) => [item.name, item.why]));
    expect(why).toMatchObject({ shared: '24 時間以内に動いている', 'shared:1': '24 時間以内に動いている' });
  });

  test.each([
    ['its worktree is gone already', () => { goneTree(); return at; }],
    ['work done in the main checkout', () => { goneTree(); return main; }],
  ])('%s: the branch stays too', (name, where) => {
    const tree = where();
    merge();
    container('app', marked(tree, 'feat/done'), { running: true, networks: ['net'] });
    container('db', marked(tree, 'feat/done'));
    network('net', marked(tree, 'feat/done'));
    const r = clean();
    expect(r).toMatchObject({ exitCode: 0, removed: [] });
    expect(git(main, 'branch', '--list', 'feat/done')).not.toBe('');
    expect(run({ clean: true })).toMatchObject({ exitCode: 0, removed: [] });
    world.container[0].State.Running = false;
    expect(clean().removed.map((item) => item.name)).toEqual(['app', 'db', 'net', 'feat/done']);
  });

  test('the port of the named work stays with it', () => {
    goneTree();
    merge();
    put(main, '.worktrees/.ports.json', JSON.stringify({ allocations: { 'feat-done': { offset: 1 } } }));
    container('app', marked(at, 'feat/done'), { running: true });
    expect(clean().removed).toEqual([]);
    expect(run({ clean: true }).removed).toEqual([]);
    world.container = [];
    expect(clean().removed.map((item) => item.kind)).toEqual(['branch', 'port']);
  });

  test('a compose project whose worktree is gone keeps the branch the folder was named after', () => {
    git(main, 'worktree', 'move', at, path.join(main, '.worktrees', 'feat-done'));
    at = path.join(main, '.worktrees', 'feat-done');
    goneTree();
    merge();
    project({ running: true });
    expect(clean().removed).toEqual([]);
    expect(run().lines.join('\n')).toContain('作業ツリー .worktrees/feat-done');
  });

  test.each(['Restarting', 'Paused'])('%s counts as running', (state) => {
    project({ state: { [state]: true } });
    merge();
    expect(clean().removed).toEqual([]);
  });

  test('a branch no label names, by the folder: no branch named either', () => {
    git(main, 'worktree', 'move', at, path.join(main, '.worktrees', 'feat-done'));
    at = path.join(main, '.worktrees', 'feat-done');
    goneTree();
    merge();
    project({ running: true });
    expect(run({ clean: true })).toMatchObject({ exitCode: 0, removed: [] });
  });

  test('a container marked for another branch keeps the worktree it is in, and says why', () => {
    container('stale', marked(at, 'feat/old'));
    merge();
    const r = clean();
    expect(r.removed).toEqual([]);
    expect(r.items.find((item) => item.kind === 'worktree').why).toMatch(/印の枝 feat\/old が、作業ツリーの今の枝と違う/);
  });

  test('a volume that stays in the main checkout does not hold the work done there', () => {
    goneTree();
    merge();
    container('app', marked(main, 'feat/done'), { volumes: ['data'] });
    volume('data', marked(main, 'feat/done'));
    expect(clean().removed.map((item) => item.kind)).toEqual(['container', 'branch']);
  });

  test('when a container cannot be removed, what others have left without one is told', () => {
    project();
    container('zz', marked(main, 'feat/other'));
    git(main, 'branch', 'feat/other', 'feat/done');
    world.pulls.push({ number: 2, headRefName: 'feat/other', headRefOid: git(main, 'rev-parse', 'feat/other') });
    merge();
    world.stuck = 'c-zz';
    const r = run({ clean: true });
    expect(r.failed).toMatchObject({ kind: 'container', name: 'zz' });
    expect(r.lines).toEqual(expect.arrayContaining(['      docker network rm n-done_default', '      docker volume rm done_data']));
  });

  test('the command given stops no container of other work', () => {
    project({ running: true });
    container('done-db-2', compose('done', main), { running: true });
    merge();
    expect(run().lines.join('\n')).toContain('止め方: docker stop done-db-1');
  });
});

describe('a compose volume others may have used is not this work\'s alone', () => {
  const infra = (project, folder = path.join(at, 'infra')) => {
    container(`${project}-db-1`, compose(project, folder), { volumes: [`${project}_pgdata`] });
    volume(`${project}_pgdata`, { 'com.docker.compose.project': project });
  };
  const stays = () => { merge(); expect(clean().removed).toEqual([]); expect(world.volume).toHaveLength(1); };

  test('a project named after a folder every checkout has', () => { infra('infra'); stays(); });
  test('the worktree has the name of that folder', () => {
    git(main, 'worktree', 'move', at, path.join(main, '.worktrees', 'infra'));
    infra('infra', path.join(main, '.worktrees', 'infra', 'infra'));
    stays();
  });
  test('the worktree has a name the main checkout has too', () => {
    git(main, 'worktree', 'move', at, path.join(main, '.worktrees', 'main'));
    infra('main', path.join(main, '.worktrees', 'main'));
    stays();
  });
  test('it was there before the container that uses it was made', () => {
    infra('done');
    world.container[0].Created = new Date(Date.now() + 11 * 60000).toISOString();
    stays();
  });
  test('it was made after the container that uses it', () => {
    infra('done');
    world.volume[0].CreatedAt = new Date(Date.now() + 11 * 60000).toISOString();
    stays();
  });
  test('one of the containers that use it was made again', () => {
    infra('done');
    container('done-app-1', compose('done', at), { volumes: ['done_pgdata'], created: new Date(Date.now() + 3 * 60 * 60000).toISOString() });
    stays();
  });
  test('older than the worktree, even under a name nobody else has', () => {
    infra('main-done');
    world.volume[0].CreatedAt = new Date(Date.now() - DAY).toISOString();
    stays();
  });
  test('a name with that of the main checkout and of the worktree is enough: containers may have been made again', () => {
    infra('main-done');
    world.container[0].Created = new Date(Date.now() + 60 * 60000).toISOString();
    merge();
    expect(clean().removed.map((item) => item.kind)).toEqual(['container', 'volume', 'worktree', 'branch']);
  });
  test('the worktree\'s name does not count for both', () => {
    git(main, 'worktree', 'move', at, path.join(main, '.worktrees', 'main-fix'));
    infra('main-fix', path.join(main, '.worktrees', 'main-fix', 'infra'));
    world.container[0].Created = new Date(Date.now() + 60 * 60000).toISOString();
    stays();
  });

  describe('an unnamed one goes with its container only on the same terms', () => {
    const unnamed = 'a'.repeat(64);
    const start = (project, labels = compose(project, path.join(at, 'infra')), extra = {}) => { container(`${project}-db-1`, labels, { volumes: [unnamed], ...extra }); volume(unnamed); };
    test.each([
      ['a project every checkout has', () => start('infra'), true],
      ['taken over from an earlier container', () => { start('done', undefined, { created: new Date(Date.now() + 60 * 60000).toISOString() }); }, true],
      ['made with its container', () => start('done'), false],
      ['of a container with a label', () => start('x', { [LABEL]: at, [BRANCH]: 'feat/done' }), false],
      ['of a container with a label, from another one', () => { start('x', { [LABEL]: at, [BRANCH]: 'feat/done' }, { created: new Date(Date.now() + 60 * 60000).toISOString() }); }, true],
    ])('%s', (name, make, kept) => {
      make();
      merge();
      expect(clean().removed.map((item) => item.kind)).toEqual(['container', 'worktree', 'branch']);
      expect(names()).toEqual(kept ? [unnamed] : []);
    });
  });

  test('the name may hold more than that of the worktree', () => {
    infra('app-done');
    merge();
    expect(clean().removed.map((item) => item.kind)).toEqual(['container', 'volume', 'worktree', 'branch']);
  });
  test('what to do is said', () => { infra('infra'); merge(); expect(clean().items.find((item) => item.kind === 'worktree').why).toMatch(/docker compose -p infra down --rmi local.*docker volume rm infra_pgdata/); });
});

describe('whose something is', () => {
  const free = { 'ai-dev-helm.disposable': 'true' };
  test.each(['.', '.worktrees/login', '', '/home'])('a label that is no full path here, or not of this repository (%j): not ours', (tree) => {
    container('x', { [LABEL]: tree, [BRANCH]: 'feat/done' });
    volume('v', { [LABEL]: tree, [BRANCH]: 'feat/done', ...free });
    merge();
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(main);
    try {
      expect(run({ clean: true }).removed.filter((item) => ['container', 'volume'].includes(item.kind))).toEqual([]);
    } finally { cwd.mockRestore(); }
    expect(names()).toEqual(['x', 'v']);
  });

  test('a label with another branch than the worktree has now, or with one that stays: not known to be finished', () => {
    git(at, 'checkout', '-q', '-b', 'feat/next');
    merge();
    container('stale', { [LABEL]: at, [BRANCH]: 'feat/done' });
    container('trunk', { [LABEL]: main, [BRANCH]: 'main' });
    run({ clean: true });
    expect(names()).toEqual(['stale', 'trunk']);
  });

  test('only "true" makes a volume disposable', () => {
    merge();
    git(main, 'worktree', 'remove', at);
    volume('v', { [LABEL]: at, [BRANCH]: 'feat/done', 'ai-dev-helm.disposable': 'false' });
    expect(clean().removed.map((item) => item.kind)).toEqual(['branch']);
  });

  test('used by other work: stays', () => {
    const mine = { [LABEL]: main, [BRANCH]: 'feat/done' };
    merge();
    git(main, 'worktree', 'remove', at);
    network('n', mine);
    image('i', mine, []);
    container('theirs', { [LABEL]: main, [BRANCH]: 'feat/open' }, { networks: ['n'], image: 'i' });
    expect(clean().removed.map((item) => item.kind)).toEqual(['branch']);
    world.container = [];
    expect(run({ clean: true, branch: 'feat/done' }).removed.map((item) => item.name)).toEqual(['n', 'i']);
  });

  test('the networks Docker makes itself are not told', () => {
    network('bridge');
    expect(run().lines.join('\n')).not.toMatch(/ネットワーク/);
  });

  test.each([
    ['win32', '/run/desktop/mnt/host/c/Users/x', 'c:/Users/x'], ['win32', '/mnt/c/Users/x', 'c:/Users/x'], ['win32', '/host_mnt/c/Users/x', 'c:/Users/x'],
    ['win32', '/c/Users/x', 'c:/Users/x'], ['win32', 'C:\\Users\\x', 'C:\\Users\\x'],
    ['win32', '/home/x', null], ['win32', 'x/y', null], ['win32', 'C:x', null],
    ['linux', 'C:\\Users\\x', '/mnt/c/Users/x'], ['linux', '/run/desktop/mnt/host/c/Users/x', '/mnt/c/Users/x'], ['linux', '/home/x', '/home/x'], ['linux', 'x/y', null],
    ['darwin', '/host_mnt/Users/x', '/Users/x'], ['darwin', '/Users/x', '/Users/x'],
  ])('on %s, %s is %s', (platform, written, expected) => expect(localPath(written, platform)).toBe(expected));
});

test('a worktree a running container has mounted stays, however Docker writes the folder', () => {
  fs.rmSync(path.join(at, 'infra'), { recursive: true });
  git(at, 'commit', '-qam', 'no compose');
  merge();
  container('tool', {}, { running: true, binds: [process.platform === 'win32' ? path.join(at, 'src').replace(/^([A-Za-z]):/, (m, d) => `/run/desktop/mnt/host/${d.toLowerCase()}`).replace(/\\/g, '/') : path.join(at, 'src')] });
  expect(clean().removed).toEqual([]);
});

test.each([
  ['container', 'No such container: c-gone'],
  ['volume', 'get c-gone: no such volume'],
  ['network', 'network c-gone not found'],
])('a %s that has gone since the list was made does not stop the look at the others', (type, says) => {
  project();
  merge();
  const r = run({ docker: (args) => {
    const answer = docker(args);
    return args[0] === type && args[1] === 'inspect' ? { ...answer, status: 1, stderr: `Error response from daemon: ${says}` } : answer;
  } });
  expect(r.noDocker).toBe(null);
  expect(r.items.some((item) => item.kind === 'container')).toBe(true);
});

test.each(['ps', 'container inspect', 'volume ls'])('when `docker %s` fails, Docker counts as not looked at', (fails) => {
  project({ running: true });
  world.fails = fails;
  merge();
  expect(clean()).toMatchObject({ removed: [], noDocker: expect.stringContaining('daemon error') });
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
