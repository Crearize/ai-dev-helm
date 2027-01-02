// 3.12.0 (#286): a product whose default branch is not main. Real repositories and the real hook: develop is ahead of
// main, feat is cut from develop, release is declared too.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { execFileSync, spawnSync } = require('child_process');
const { resolveBaseRef } = require('./quality-check-context');
const commitMessage = require('./lint/checks/commit-message');

const HOOK = path.join(__dirname, '..', 'templates', 'hooks', 'quality-gate.cjs');
vi.setConfig({ testTimeout: 60000 });

let root;
beforeAll(() => { root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'helm-trunk-'))); });
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

let count = 0;
const repo = ({ declared = ['develop', 'release'], head = 'develop' } = {}) => {
  const dir = path.join(root, String(count += 1));
  fs.mkdirSync(dir);
  const g = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (file, message = 'feat: x') => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.appendFileSync(path.join(dir, file), 'x\n');
    g('add', '-f', file);
    g('commit', '-q', '-m', message);
  };
  const publish = (...names) => names.forEach((name) => g('update-ref', `refs/remotes/origin/${name}`, `refs/heads/${name}`));
  const flag = (mode) => fs.writeFileSync(path.join(dir, '.quality-check-passed'), JSON.stringify({ branch: g('branch', '--show-current'), commit: g('rev-parse', 'HEAD'), ...(mode ? { mode } : {}) }));
  const run = (command) => {
    const r = spawnSync(process.execPath, [HOOK], { cwd: dir, input: JSON.stringify({ cwd: dir, tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8', timeout: 30000 });
    return r.stdout.trim() ? JSON.parse(r.stdout) : { decision: 'allow' };
  };
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, '.ai-dev-helm.json'), JSON.stringify({ version: '3.12.0', ...(declared ? { workflow: { protectedBranches: declared } } : {}) }));
  g('add', '-A');
  commit('app.js');
  g('branch', 'release');
  g('checkout', '-q', '-b', 'develop');
  commit('dev.js');
  publish('main', 'develop', 'release');
  if (head) g('symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${head}`);
  g('checkout', '-q', '-b', 'feat');
  return { dir, g, commit, publish, flag, run, says: (commands) => Object.fromEntries(commands.map((c) => [c, run(c).decision])) };
};
const TO = { gh: 'gh pr merge 1 --merge', develop: 'git push origin HEAD:develop', main: 'git push origin HEAD:main', release: 'git push origin HEAD:release' };
const verdicts = (r) => Object.fromEntries(Object.entries(TO).map(([name, command]) => [name, r.run(command).decision]));
const only = (...allowed) => Object.fromEntries(Object.keys(TO).map((name) => [name, allowed.includes(name) ? 'allow' : 'block']));

describe('the gate', () => {
  test('harness documents go to develop without a flag, as to main in a main product; not to main or release', () => {
    const r = repo();
    r.commit('CLAUDE.md');
    expect(verdicts(r)).toEqual(only('gh', 'develop'));
    expect(r.run('git push origin HEAD:develop HEAD:release').decision).toBe('block');
    expect(r.run('git push origin HEAD:develop HEAD:main').decision).toBe('block');
  });

  test('product code and the gate control plane need a flag everywhere; the refusal is the flag\'s', () => {
    const code = repo();
    code.commit('code.js');
    expect(verdicts(code)).toEqual(only());
    expect(code.run(TO.develop).reason).toMatch(/Quality check not passed/);
    code.flag();
    expect(verdicts(code)).toEqual(only('gh', 'develop', 'main', 'release'));
    // Documents after the flag: main's exemption on develop, none on release.
    code.commit('CLAUDE.md');
    expect(verdicts(code)).toEqual(only('gh', 'develop', 'main'));
    code.commit('more.js');
    expect(verdicts(code)).toEqual(only());

    const control = repo();
    control.commit('.claude/hooks/x.cjs');
    expect(verdicts(control)).toEqual(only());
    expect(control.run(TO.gh).reason).toMatch(/Gate control-plane changed: \.claude\/hooks\/x\.cjs/);
  });

  test('on develop: what it holds goes to release without a flag, not to main; its own pull request needs one', () => {
    const r = repo();
    r.g('checkout', '-q', 'develop');
    expect(r.run('git push origin develop:release').decision).toBe('allow');
    expect(r.run('git push origin origin/develop:release').decision).toBe('allow');
    expect(r.run(TO.main).decision).toBe('block');
    expect(r.run(TO.gh).decision).toBe('block');
    // A trunk move: documents need no flag, code does.
    r.g('checkout', '-q', 'feat');
    r.commit('CLAUDE.md');
    r.g('checkout', '-q', 'develop');
    expect(r.run('git merge feat').decision).toBe('allow');
    r.g('checkout', '-q', 'feat');
    r.commit('code.js');
    r.g('checkout', '-q', 'develop');
    expect(r.run('git merge feat').decision).toBe('block');
    // A commit develop has not published is not what origin/develop holds.
    r.commit('local.js');
    expect(r.run('git push origin develop:release').decision).toBe('block');
    r.g('checkout', '-q', 'release');
    expect(r.run('git merge origin/develop').decision).toBe('allow');
    expect(r.run('git merge feat').decision).toBe('block');
    r.commit('hotfix.js');
    expect(r.run('git merge origin/develop').decision).toBe('block');
  });

  test('a speed-mode flag: a harness change develop already holds does not count there, one of this branch does', () => {
    const r = repo();
    r.g('checkout', '-q', 'develop');
    r.commit('.claude/hooks/x.cjs');
    r.publish('develop');
    r.g('checkout', '-q', '-B', 'feat');
    r.commit('code.js');
    r.flag('speed');
    expect(verdicts(r)).toEqual(only('gh', 'develop'));
    expect(r.run(TO.main).reason).toMatch(/Speed-mode flag cannot take in harness changes/);
    r.commit('.claude/hooks/y.cjs');
    r.flag('speed');
    expect(verdicts(r)).toEqual(only());
    expect(r.run(TO.develop).reason).toMatch(/Speed-mode flag cannot take in harness changes[^]*origin\/develop/);
  });

  test('what main holds still goes back to develop without a flag', () => {
    const r = repo();
    r.g('checkout', '-q', 'main');
    r.commit('hotfix.js');
    r.publish('main');
    expect(r.run('git push origin main:develop').decision).toBe('allow');
  });

  test('not declared, or no origin/HEAD, or one that names nothing: as in 3.11.1', () => {
    const plain = repo({ declared: null });
    plain.commit('CLAUDE.md');
    expect(verdicts(plain)).toEqual({ gh: 'block', develop: 'allow', main: 'block', release: 'allow' });
    for (const head of [null, 'gone']) {
      const r = repo({ head });
      r.commit('CLAUDE.md');
      expect(verdicts(r), String(head)).toEqual(only());
    }
  });

  test('a main product that declares release: main\'s route is main\'s', () => {
    const r = repo({ declared: ['release'], head: 'main' });
    r.g('checkout', '-q', '-B', 'feat', 'main');
    r.commit('CLAUDE.md');
    expect(verdicts(r)).toEqual(only('gh', 'develop', 'main')); // develop is an ordinary branch here
  });
});

describe('the default base', () => {
  const ranges = () => import(pathToFileURL(path.join(__dirname, '..', 'stacks', 'nextjs-react', 'lint', 'mutation', 'changed-ranges.mjs')).href);
  const bases = async (r) => [resolveBaseRef(r.dir), (await ranges()).resolveBaseRef({ cwd: r.dir, baseRef: '' })];
  const messages = (r) => commitMessage.run({
    options: { pattern: '^nothing$' },
    git: (args) => { const o = spawnSync('git', args, { cwd: r.dir, encoding: 'utf8' }); return o.status === 0 ? o.stdout.trim() : null; },
  }).length;

  test('origin/develop off develop; on develop origin/main, so the check before main is not empty', async () => {
    const r = repo();
    r.commit('code.js');
    expect(await bases(r)).toEqual(['origin/develop', 'origin/develop']);
    expect(messages(r)).toBe(1); // the one of feat, not develop's
    r.g('checkout', '-q', 'develop');
    expect(await bases(r)).toEqual(['origin/main', 'origin/main']);
    r.g('update-ref', '-d', 'refs/remotes/origin/main');
    r.g('update-ref', '-d', 'refs/heads/main');
    expect(await bases(r)).toEqual(['origin/develop', 'origin/develop']);
  });

  test.each([[{ declared: null }], [{ declared: ['release'] }], [{ head: 'main' }], [{ head: null }], [{ head: 'gone' }]])('%j: origin/main as before', async (given) => {
    const r = repo(given);
    r.commit('code.js');
    expect(await bases(r)).toEqual(['origin/main', 'origin/main']);
    expect(messages(r)).toBe(2);
  });
});
