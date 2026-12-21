const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');
const { linkSkills } = require('./link-skills');
const { ensureGitignoreEntries } = require('./init');
const { inventoryHarness } = require('./harness-diagnostics');
const cli = path.resolve(__dirname, '../bin/cli.js');
let dir;
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Probe', '-c', 'user.email=t@example.test',
  '-c', 'commit.gpgSign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const write = (rel, content) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), content);
};
const link = (rel, source) => {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.symlinkSync(path.join(dir, source), file, 'dir');
};
const skill = (parent, name) => write(parent + '/' + name + '/SKILL.md', '---\nname: ' + name + '\n---\n');
const standard = () => { skill('skills/project', 'project-one'); skill('skills/superpowers', 'helper'); };
function setup(targets) {
  write('.ai-dev-helm.json', JSON.stringify({ skillTargets: targets, tools: ['claude-code', 'codex'] }));
  for (const [tree, paths] of Object.entries(targets)) for (const folder of paths) skill(folder, tree === 'project' ? 'project-one' : 'helper');
}
function verifyLink(rel, source, root = dir) {
  const file = path.join(root, rel);
  expect(fs.lstatSync(file).isSymbolicLink(), rel).toBe(true);
  expect(fs.realpathSync(file)).toBe(fs.realpathSync(path.join(root, source)));
  expect(path.isAbsolute(fs.readlinkSync(file))).toBe(false);
}

function mockDirectoryLinks(entries) {
  // Node reports these paths as links; Git still reads real directories from disk.
  const targets = new Map(entries.map(([rel, source]) => [path.join(dir, rel), path.join(dir, source)]));
  const lstat = fs.lstatSync;
  const readlink = fs.readlinkSync;
  const realpath = fs.realpathSync.native;
  vi.spyOn(fs, 'lstatSync').mockImplementation((file, ...args) => {
    const entry = lstat(file, ...args);
    if (entry && targets.has(file)) entry.isSymbolicLink = () => true;
    return entry;
  });
  vi.spyOn(fs, 'readlinkSync').mockImplementation((file, ...args) => targets.get(file) ?? readlink(file, ...args));
  vi.spyOn(fs.realpathSync, 'native').mockImplementation((file, ...args) => realpath(targets.get(file) ?? file, ...args));
}
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'helm skill discovery ')));
  git(dir, 'init', '-q', '-b', 'base');
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the default Claude layout is flat and has compatible tree links, Codex discovers its existing link once', () => {
  standard();
  link('.claude/skills', 'skills');
  link('.codex/skills', 'skills');
  const codex = path.join(dir, '.codex/skills');
  const original = fs.readlinkSync(codex);
  const before = linkSkills({ dir, dryRun: true });
  expect(before.changes).toContain('.claude/skills/helper');
  expect(fs.lstatSync(path.join(dir, '.claude/skills')).isSymbolicLink()).toBe(true);
  const result = linkSkills({ dir });
  expect(result.problems).toEqual([]);
  expect(result.changes).toEqual(before.changes);
  verifyLink('.claude/skills/project', 'skills/project');
  verifyLink('.claude/skills/superpowers', 'skills/superpowers');
  verifyLink('.claude/skills/project-one', 'skills/project/project-one');
  verifyLink('.claude/skills/helper', 'skills/superpowers/helper');
  // New links must be relative on POSIX, but the pre-existing absolute link must be preserved.
  expect(fs.readlinkSync(codex)).toBe(original);
  expect(fs.realpathSync(codex)).toBe(fs.realpathSync(path.join(dir, 'skills')));
  expect(fs.existsSync(path.join(dir, '.agents'))).toBe(false);
  expect(linkSkills({ dir }).changes).toEqual([]);
  expect(inventoryHarness({ projectDir: dir }).warnings).toEqual([]);
});

test.each([
  ['flat', { project: ['.claude/skills'], superpowers: ['.claude/skills/superpowers'] }, [
    ['.claude/skills/helper', '.claude/skills/superpowers/helper'],
    ['.agents/skills/project-one', '.claude/skills/project-one'],
    ['.agents/skills/helper', '.claude/skills/superpowers/helper']]],
  ['nested copies', { project: ['.claude/skills/project', '.codex/skills/project', '.cursor/skills/project'],
    superpowers: ['.claude/skills/superpowers', '.codex/skills/superpowers', '.cursor/skills/superpowers'] },
  [['.claude/skills/project-one', '.claude/skills/project/project-one'], ['.claude/skills/helper', '.claude/skills/superpowers/helper']]],
  ['mixed roots', { project: ['.claude/skills', '.agents/skills'], superpowers: ['.cursor/skills/superpowers'] },
  [['.claude/skills/helper', '.cursor/skills/superpowers/helper'], ['.agents/skills/helper', '.cursor/skills/superpowers/helper']]],
])('%s keeps all declared trees and fills just the missing discovery paths', (_, targets, expected) => {
  setup(targets);
  git(dir, 'add', '-A');
  const result = linkSkills({ dir });
  expect(result.problems).toEqual([]);
  expect(result.changes.sort()).toEqual(expected.map(([p]) => p).sort());
  for (const [rel, target] of expected) {
    verifyLink(rel, target);
    expect(fs.readFileSync(path.join(dir, rel, 'SKILL.md'), 'utf8')).toContain('name: ' + path.basename(rel));
  }
  expect(linkSkills({ dir }).changes).toEqual([]);
  expect(fs.existsSync(path.join(dir, 'skills'))).toBe(false);
  expect(git(dir, 'ls-files', '--others', '--exclude-standard')).toBe('');
  expect(git(dir, 'diff', '--name-only')).toBe('');
});

test('local links can be recreated immediately after a local clone and after worktree add, with no tracked changes', () => {
  setup({ project: ['.claude/skills'], superpowers: ['.claude/skills/superpowers'] });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'canonical skills');
  const clone = path.join(dir, 'clone');
  git(dir, 'clone', '--no-local', '-q', dir, clone);
  const worktree = path.join(dir, 'linked');
  git(dir, 'worktree', 'add', '-b', 'other', worktree);
  for (const cwd of [dir, clone, worktree]) {
    const result = spawnSync(process.execPath, [cli, 'link-skills'], { cwd, encoding: 'utf8' });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    verifyLink('.agents/skills/helper', '.claude/skills/superpowers/helper', cwd);
    verifyLink('.claude/skills/helper', '.claude/skills/superpowers/helper', cwd);
    expect(git(cwd, 'status', '--short', '--', '.agents', '.claude')).toBe('');
    expect(linkSkills({ dir: cwd, dryRun: true }).changes).toEqual([]);
  }
});

test('only generated links are ignored, including after migrating the released whole-link rule', () => {
  standard();
  write('.gitignore', '# product\n/kept\n# ai-dev-helm: local workflow artifacts (do not commit)\n/.claude/skills\n/.codex/skills\n');
  ensureGitignoreEntries(dir);
  expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')).not.toContain('/.claude/skills\n');
  expect(linkSkills({ dir, tools: ['claude'] }).problems).toEqual([]);
  skill('.claude/skills', 'own');
  const untracked = git(dir, 'ls-files', '--others', '--exclude-standard', '--', '.claude');
  expect(untracked.trim()).toBe('.claude/skills/own/SKILL.md');
  expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')).toContain('# product\n/kept\n');
});

test('a product file, a conflicting skill name or a different link is preserved and reported', () => {
  standard();
  skill('.claude/skills', 'helper');
  link('.claude/skills/project-one', 'skills/superpowers/helper');
  git(dir, 'add', '-f', '.claude/skills/helper');
  const result = linkSkills({ dir, tools: ['claude'] });
  expect(result.exitCode).toBe(1);
  expect(result.lines.join('\n')).toContain('.claude/skills/helper');
  expect(result.lines.join('\n')).toContain('.claude/skills/project-one');
  expect(fs.lstatSync(path.join(dir, '.claude/skills/helper')).isDirectory()).toBe(true);
  expect(fs.realpathSync(path.join(dir, '.claude/skills/project-one'))).toBe(path.join(dir, 'skills/superpowers/helper'));
  expect(git(dir, 'diff', '--name-only')).toBe('');
});

test('a tracked path missing from disk does not become a generated link', () => {
  standard();
  skill('.claude/skills', 'helper');
  git(dir, 'add', '.claude');
  fs.rmSync(path.join(dir, '.claude/skills/helper'), { recursive: true });
  const result = linkSkills({ dir, tools: ['claude'] });
  expect(result.exitCode).toBe(1);
  expect(result.lines.join('\n')).toMatch(/tracked/);
  expect(fs.existsSync(path.join(dir, '.claude/skills/helper'))).toBe(false);
});

test('a tracked whole link missing on disk is never replaced by a directory of local links', () => {
  standard();
  git(dir, 'update-index', '--add', '--cacheinfo', '120000,' + git(dir, 'hash-object', '-w', 'skills/project/project-one/SKILL.md').trim() + ',.claude/skills');
  const result = linkSkills({ dir, tools: ['claude'] });
  expect(result.exitCode).toBe(1);
  expect(fs.existsSync(path.join(dir, '.claude/skills'))).toBe(false);
});

test('a visible individual Codex link is not duplicated in .agents/skills', () => {
  setup({ project: ['.claude/skills'], superpowers: ['.claude/skills/superpowers'] });
  link('.codex/skills/project-one', '.claude/skills/project-one');
  const result = linkSkills({ dir, tools: ['codex'] });
  expect(result.changes).toEqual(['.agents/skills/helper']);
  expect(fs.existsSync(path.join(dir, '.agents/skills/project-one'))).toBe(false);
});

test.each(['product skill', 'other worktree', '.agents', '.agents/skills'])(
  'Codex reports a conflicting %s even when the whole skills tree is discoverable', (kind) => {
    standard();
    const rel = '.agents/skills/helper';
    if (kind === 'product skill') {
      link('.codex/skills', 'skills');
      skill('.agents/skills', 'helper');
    } else if (kind === 'other worktree') {
      git(dir, 'add', 'skills');
      git(dir, 'commit', '-qm', 'canonical skills');
      git(dir, 'worktree', 'add', '-b', 'other', path.join(dir, 'linked'));
      link(rel, 'linked/skills/superpowers/helper');
    } else {
      fs.mkdirSync(path.join(dir, 'kept'));
      link(kind, 'kept');
    }
    const codex = path.join(dir, '.codex/skills');
    const before = fs.existsSync(codex) ? fs.readlinkSync(codex) : null;
    const existing = path.join(dir, kind.startsWith('.') ? kind : rel);
    const target = fs.realpathSync(existing);
    const exclude = path.join(dir, '.git/info/exclude');
    const excludeBefore = fs.readFileSync(exclude, 'utf8');

    const result = linkSkills({ dir, tools: ['codex'] });

    expect(result.exitCode).toBe(1);
    expect(result.lines.join('\n')).toContain(kind.startsWith('.') ? '.agents/skills' : rel);
    expect(result.changes).toEqual([]);
    expect(before ? fs.readlinkSync(codex) : fs.existsSync(codex)).toBe(before ?? false);
    expect(fs.realpathSync(existing)).toBe(target);
    expect(fs.readFileSync(exclude, 'utf8')).toBe(excludeBefore);
  });

test('Codex preserves declared copies and compatible existing links in both discovery directories', () => {
  standard();
  link('.agents/skills/project-one', 'skills/project/project-one');
  skill('.agents/skills', 'helper');
  const manifest = { skillTargets: { superpowers: ['skills/superpowers', '.agents/skills'] } };
  const result = linkSkills({ dir, tools: ['codex'], manifest });
  expect(result.problems).toEqual([]);
  expect(result.changes).toEqual(['.codex/skills']);
  expect(linkSkills({ dir, tools: ['codex'], manifest }).changes).toEqual([]);
  expect(fs.lstatSync(path.join(dir, '.agents/skills/helper')).isDirectory()).toBe(true);
  expect(fs.realpathSync(path.join(dir, '.agents/skills/project-one'))).toBe(path.join(dir, 'skills/project/project-one'));
});

test.each([
  [{ project: ['.codex/skills/team'] }, [['.codex/skills/team', 'team']]],
  [{ project: ['.agents/skills/helper'], superpowers: ['.codex/skills/superpowers'] },
    [['.agents/skills/helper', 'project-one'], ['.codex/skills/superpowers', 'helper']]],
])('a declared skill root may have the same name as a discoverable skill', (skillTargets, skills) => {
  for (const [root, name] of skills) skill(root, name);
  const result = linkSkills({ dir, tools: ['codex'], manifest: { skillTargets } });
  expect(result.problems).toEqual([]);
  expect(result.changes).toEqual([]);
});

test('a declared skill root with its own SKILL.md still conflicts with the same name', () => {
  skill('.codex/skills/team', 'team');
  skill('.codex/skills', 'team');
  const manifest = { skillTargets: { project: ['.codex/skills/team'] } };
  const result = linkSkills({ dir, tools: ['codex'], manifest });
  expect(result.exitCode).toBe(1);
  expect(result.lines.join('\n')).toContain('.codex/skills/team');
});

test.each([
  ['.codex/skills', '.agents/skills', []],
  ['.claude/skills', '.codex/skills', ['.agents/skills/project-one']],
])('an undeclared category is not a conflicting skill (%s, %s)', (source, discovery, changes) => {
  skill(source, 'project-one');
  skill(discovery + '/project-one', 'product');
  const manifest = { skillTargets: { project: [source] } };
  const result = linkSkills({ dir, tools: ['codex'], manifest });
  expect(result.problems).toEqual([]);
  expect(result.changes).toEqual(changes);
});

test('a category still cannot be replaced when it occupies the required link destination', () => {
  setup({ project: ['.claude/skills'] });
  skill('.agents/skills/project-one', 'product');
  const result = linkSkills({ dir, tools: ['codex'] });
  expect(result.exitCode).toBe(1);
  expect(result.lines.join('\n')).toContain('.agents/skills/project-one');
  expect(fs.lstatSync(path.join(dir, '.agents/skills/project-one')).isDirectory()).toBe(true);
});

test.each(['symlinks', 'directories'])('links seen by Git as %s are excluded only in their worktree', (kind) => {
  standard();
  skill('.claude/skills/superpowers', 'helper');
  const manifest = { skillTargets: { superpowers: ['.claude/skills/superpowers'] } };
  git(dir, 'add', 'skills', '.claude');
  git(dir, 'commit', '-qm', 'canonical skills');
  const other = path.join(dir, 'linked');
  git(dir, 'worktree', 'add', '-b', 'other', other);
  const links = [['.codex/skills', 'skills'], ['.agents/skills/helper', '.claude/skills/superpowers/helper']];
  for (const [rel] of links) {
    if (kind === 'directories') write(rel + '/SKILL.md', 'simulated directory link\n');
    write('linked/' + rel + '/product/SKILL.md', 'product skill\n');
  }
  const exclude = path.join(dir, '.git/info/exclude');
  const sharedRules = '# product rules\n/elsewhere\n';
  fs.writeFileSync(exclude, sharedRules);
  if (kind === 'directories') mockDirectoryLinks(links);

  const opts = { dir, tools: ['codex'], manifest };
  expect(linkSkills(opts).problems).toEqual([]);
  expect(git(dir, 'status', '--short', '--', '.codex', '.agents')).toBe('');
  expect(git(dir, 'status', '--porcelain', '-unormal', '--ignored', '--', '.codex', '.agents').trim().split('\n'))
    .toEqual(['!! .agents/', '!! .codex/']);
  const suffix = kind === 'directories' ? '/SKILL.md' : '';
  expect(git(dir, 'status', '--porcelain', '-uall', '--ignored', '--', '.codex', '.agents').trim().split('\n')).toEqual([
    '!! .agents/skills/.gitignore', '!! .agents/skills/helper' + suffix,
    '!! .codex/.gitignore', '!! .codex/skills' + suffix,
  ]);
  expect(git(other, 'ls-files', '--others', '--exclude-standard', '--', '.codex', '.agents').trim().split('\n')).toEqual([
    '.agents/skills/helper/product/SKILL.md', '.codex/skills/product/SKILL.md',
  ]);
  const ignores = ['.codex/.gitignore', '.agents/skills/.gitignore'];
  const readRules = () => ignores.map((rel) => fs.readFileSync(path.join(dir, rel), 'utf8'));
  const expectedRules = ['# ai-dev-helm: local skill links\n/.gitignore\n/skills\n',
    '# ai-dev-helm: local skill links\n/.gitignore\n/helper\n'];
  expect(readRules()).toEqual(expectedRules);
  expect(linkSkills(opts).changes).toEqual([]);
  expect(readRules()).toEqual(expectedRules);
  expect(fs.readFileSync(exclude, 'utf8')).toBe(sharedRules);
});

test('product rules can already ignore some or all generated links', () => {
  standard();
  write('.codex/.gitignore', '# product\n/skills\n');
  write('.gitignore', '/.claude/skills/helper\n');
  const exclude = path.join(dir, '.git/info/exclude');
  const sharedRules = '/.claude/skills/project\n';
  fs.writeFileSync(exclude, sharedRules);
  const result = linkSkills({ dir, tools: ['claude', 'codex'] });
  expect(result.problems).toEqual([]);
  expect(fs.readFileSync(path.join(dir, '.codex/.gitignore'), 'utf8')).toBe('# product\n/skills\n');
  expect(fs.readFileSync(path.join(dir, '.claude/skills/.gitignore'), 'utf8')).toBe(
    '# ai-dev-helm: local skill links\n/.gitignore\n/superpowers\n/project-one\n');
  expect(fs.readFileSync(exclude, 'utf8')).toBe(sharedRules);
  expect(git(dir, 'ls-files', '--others', '--exclude-standard', '--', '.claude/skills', '.codex/skills')).toBe('');
});

test.each([false, true])('a local directory link preserves a product .gitignore (tracked: %s)', (tracked) => {
  standard();
  skill('.claude/skills/superpowers', 'helper');
  const manifest = { skillTargets: { superpowers: ['.claude/skills/superpowers'] } };
  write('.codex/skills/SKILL.md', 'simulated directory link\n');
  write('.codex/.gitignore', '# owned by the product\n/product\n');
  if (tracked) git(dir, 'add', '.codex/.gitignore');
  mockDirectoryLinks([['.codex/skills', 'skills']]);

  const result = linkSkills({ dir, tools: ['codex'], manifest });
  expect(result.exitCode).toBe(1);
  expect(result.lines.join('\n')).toContain('.codex/.gitignore');
  expect(fs.readFileSync(path.join(dir, '.codex/.gitignore'), 'utf8')).toBe('# owned by the product\n/product\n');
  expect(fs.existsSync(path.join(dir, '.agents/skills/helper'))).toBe(false);
});

test('a source with a declared name that collides with a native Codex skill is not duplicated', () => {
  setup({ project: ['.claude/skills'] });
  skill('.codex/skills', 'project-one');
  const result = linkSkills({ dir, tools: ['codex'] });
  expect(result.exitCode).toBe(1);
  expect(result.lines.join('\n')).toContain('.codex/skills/project-one');
  expect(fs.existsSync(path.join(dir, '.agents/skills/project-one'))).toBe(false);
});

test('a duplicate name from two source trees prevents replacing the old Claude link', () => {
  standard();
  skill('skills/superpowers', 'project-one');
  link('.claude/skills', 'skills');
  const result = linkSkills({ dir });
  expect(result.exitCode).toBe(1);
  expect(result.lines.join('\n')).toContain('project-one');
  expect(fs.realpathSync(path.join(dir, '.claude/skills'))).toBe(path.join(dir, 'skills'));
});

test('a failed flat migration leaves the existing link and every source intact', () => {
  standard();
  link('.claude/skills', 'skills');
  const original = fs.symlinkSync;
  let count = 0;
  vi.spyOn(fs, 'symlinkSync').mockImplementation((...args) => {
    if (++count === 2) throw Object.assign(new Error('cannot link'), { code: 'EPERM' });
    return original(...args);
  });
  expect(linkSkills({ dir, tools: ['claude'] }).exitCode).toBe(1);
  expect(fs.realpathSync(path.join(dir, '.claude/skills'))).toBe(path.join(dir, 'skills'));
  expect(fs.readdirSync(path.join(dir, '.claude'))).toEqual(['skills']);
  expect(fs.readdirSync(path.join(dir, 'skills')).sort()).toEqual(['project', 'superpowers']);
});

test.each(['source', 'destination', 'escaping target', 'worktree boundary', 'linked manifest target'])(
  'a %s cannot redirect a write through a parent link or outside the worktree', (kind) => {
    fs.mkdirSync(path.join(dir, 'kept'));
    if (kind === 'source') link('skills', 'kept');
    else if (kind === 'escaping target') write('.ai-dev-helm.json', '{"skillTargets":{"project":["../kept"]}}');
    else if (kind === 'linked manifest target') {
      link('declared', 'kept');
      write('.ai-dev-helm.json', '{"skillTargets":{"project":["declared/project"]}}');
    } else {
      standard();
      if (kind === 'destination') link('.claude', 'kept');
      else git(dir, 'init', '-q', 'skills/project');
    }
    const result = linkSkills({ dir, tools: ['claude'] });
    expect(result.exitCode).toBe(1);
    expect(fs.readdirSync(path.join(dir, 'kept'))).toEqual([]);
    expect(fs.existsSync(path.join(dir, '.claude', 'skills'))).toBe(false);
  });

test('init uses the same discovery paths without tracking or ignoring product skills', () => {
  const result = spawnSync(process.execPath, [cli, 'init', '--project-name', 'Probe', '--tools', 'claude-code,codex',
    '--stacks', '', '--skills', 'quality-check'], { cwd: dir, encoding: 'utf8', input: '' });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  verifyLink('.claude/skills/quality-check', 'skills/project/quality-check');
  verifyLink('.claude/skills/brainstorming', 'skills/superpowers/brainstorming');
  verifyLink('.codex/skills', 'skills');
  expect(linkSkills({ dir, dryRun: true }).changes).toEqual([]);
  skill('.claude/skills', 'own');
  expect(git(dir, 'ls-files', '--others', '--exclude-standard', '--', '.claude/skills').trim()).toBe('.claude/skills/own/SKILL.md');
}, 60000);

test('migration preserves direct product skills from the previous whole-tree link', () => {
  standard();
  skill('skills', 'custom');
  link('.claude/skills', 'skills');
  expect(linkSkills({ dir }).exitCode).toBe(0);
  verifyLink('.claude/skills/custom', 'skills/custom');
  expect(linkSkills({ dir }).changes).toEqual([]);
});

test('two trees may share the same declared skill directory', () => {
  setup({ project: ['.claude/skills'], superpowers: ['.claude/skills'] });
  expect(linkSkills({ dir, tools: ['claude', 'codex'] }).exitCode).toBe(0);
  for (const name of ['project-one', 'helper']) verifyLink('.agents/skills/' + name, '.claude/skills/' + name);
});

test('a subdirectory of a repository must not replace a tracked Claude link', () => {
  skill('pkg/skills/project', 'one');
  link('pkg/.claude/skills', 'pkg/skills');
  // Mark the path tracked, including on Windows where Git sees a junction as a directory.
  const hash = git(dir, 'hash-object', '-w', 'pkg/skills/project/one/SKILL.md').trim();
  git(dir, 'update-index', '--add', '--cacheinfo', '120000,' + hash + ',pkg/.claude/skills');
  const result = linkSkills({ dir: path.join(dir, 'pkg'), tools: ['claude'] });
  expect(result.exitCode).toBe(1);
  expect(fs.lstatSync(path.join(dir, 'pkg/.claude/skills')).isSymbolicLink()).toBe(true);
});

test.skipIf(process.platform === 'win32')('the Git root may end in a newline', () => {
  const rel = 'repository\n';
  skill(rel + '/skills/project', 'project-one');
  const repository = path.join(dir, rel);
  git(repository, 'init', '-q', '-b', 'base');
  const result = linkSkills({ dir: repository, tools: ['claude'] });
  expect(result.problems).toEqual([]);
  expect(result.changes).toContain('.claude/skills/project-one');
});

test('a fresh checkout and re-registration preserve custom discovery and local excludes', () => {
  standard();
  skill('skills', 'custom');
  const result = linkSkills({ dir, tools: ['claude'] });
  expect(result.exitCode).toBe(0);
  verifyLink('.claude/skills/custom', 'skills/custom');
  fs.unlinkSync(path.join(dir, '.claude/skills/.gitignore'));
  expect(linkSkills({ dir, tools: ['claude'] }).changes).toEqual([]);
  expect(fs.readFileSync(path.join(dir, '.claude/skills/.gitignore'), 'utf8')).toContain('/custom\n');
});

test('two differently cased spellings of the same root are scanned just once', () => {
  standard();
  if (!fs.existsSync(path.join(dir, 'SKILLS/PROJECT'))) return;
  const targets = { project: ['skills/project'], superpowers: ['SKILLS/PROJECT'] };
  const r = linkSkills({ dir, manifest: { skillTargets: targets }, tools: ['claude'] });
  expect(r.exitCode, r.lines.join('\n')).toBe(0);
  verifyLink('.claude/skills/project-one', 'skills/project/project-one');
});

test('the physical spelling of a default root cannot change the discovery layout', () => {
  skill('Skills/project', 'one');
  skill('Skills/superpowers', 'two');
  skill('Skills', 'custom');
  if (!fs.existsSync(path.join(dir, 'skills'))) return;
  const r = linkSkills({ dir, tools: ['claude','codex','cursor'] });
  expect(r.exitCode, r.lines.join('\n')).toBe(0);
  for (const rel of ['.claude/skills/custom', '.codex/skills', '.cursor/skills']) {
    expect(fs.lstatSync(path.join(dir, rel)).isSymbolicLink()).toBe(true);
  }
  expect(linkSkills({ dir, tools: ['claude','codex','cursor'] }).changes).toEqual([]);
});

test('a case alias of a native Claude directory is still a real copy', () => {
  skill('.claude/Skills', 'native');
  if (!fs.existsSync(path.join(dir, '.claude/skills'))) return;
  for (const root of ['.claude/skills', '.claude/Skills', '.CLAUDE/SKILLS']) {
    const manifest = { skillTargets: { project: [root] } };
    const result = linkSkills({ dir, tools: ['claude'], manifest });
    expect(result.exitCode, result.lines.join('\n')).toBe(0);
    expect(result.changes).toEqual([]);
  }
});

test('a different lowercase link made by the first run does not invalidate a case-sensitive root', () => {
  skill('skills/project', 'one');
  skill('.codex/Skills', 'two');
  if (fs.existsSync(path.join(dir, '.codex/skills'))) return;
  const opts = { dir, tools: ['codex'], manifest: { skillTargets: { superpowers: ['.codex/Skills'] } } };
  const result = linkSkills(opts);
  expect(result.exitCode, result.lines.join('\n')).toBe(0);
  verifyLink('.codex/skills', 'skills');
  verifyLink('.agents/skills/two', '.codex/Skills/two');
  const again = linkSkills(opts);
  expect(again.exitCode, again.lines.join('\n')).toBe(0);
  expect(again.changes).toEqual([]);
});

test('nested custom roots within a native skills directory need no duplicate Codex link', () => {
  skill('.codex/skills/Team', 'one');
  if (!fs.existsSync(path.join(dir, '.CODEX/Skills'))) return;
  for (const root of ['.codex/Skills/Team', '.CODEX/skills/Team', '.codex/skills/Team']) {
    const manifest = { skillTargets: { project: [root] } };
    const r = linkSkills({ dir, tools: ['codex'], dryRun: true, manifest });
    expect(r.exitCode, r.lines.join('\n')).toBe(0);
    expect(r.changes).toEqual([]);
  }
});
