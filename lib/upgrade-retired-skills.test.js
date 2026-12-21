'use strict';

// 3.9.0 (#256): the 11 skills nobody used leave the distribution, and `upgrade` takes them out of the products too -
// the files (as any file gone from the release) and the folders that held them. The old release is a copy of this
// package with the 11 skills and the old wording put back, at a version of its own: no network.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { isGeneratedSkillIgnore } = require('./link-skills');

const ROOT = path.resolve(__dirname, '..');
const OLD_VERSION = '3.7.99';
const RETIRED = [
  ...['dispatching-parallel-agents', 'executing-plans', 'receiving-code-review', 'requesting-code-review',
    'systematic-debugging', 'test-driven-development', 'using-git-worktrees', 'using-superpowers',
    'verification-before-completion', 'writing-skills'].map((name) => ['superpowers', name]),
  ['project', 'log-design'],
];
// 3.9.0 also stops syncing superpowers: the scripts of a skill that stays go, with their folder.
const SDD_SCRIPTS = 'subagent-driven-development/scripts';
const OLD_LINK = 'If the link is missing (a new worktree, for example), run `link-skills` (the `using-git-worktrees` skill) or read `skills/<same relative path>/SKILL.md` directly.';
const NEW_LINK = OLD_LINK.replace('using-git-worktrees', 'worktree-parallel');
const KEPT = 'kept (gone from the release, edited by the product)';

let workspace;
let oldPackage;
let runUpgrade;
let removeEmptySkillDirs;

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
const at = (dir, rel) => path.join(dir, ...rel.split('/'));
const read = (dir, rel) => fs.readFileSync(at(dir, rel), 'utf8');
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(at(dir, rel)), { recursive: true }); fs.writeFileSync(at(dir, rel), text); };
const exists = (dir, rel) => fs.existsSync(at(dir, rel));
const upgrade = (dir, opts = {}) => runUpgrade({ dir, baseDir: oldPackage, ...opts });
const actionsOf = (result, rel) => result.record.actions.filter((a) => a.path === rel).map((a) => a.action);

/** A product the old release installed; with skillTargets its skills are real copies at the targets, not links. */
function product(name, manifest = {}) {
  const dir = path.join(workspace, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  const r = spawnSync(process.execPath, [path.join(oldPackage, 'bin', 'cli.js'), 'init', '--project-name', 'Demo', '--tools', 'claude-code,codex,cursor', '--stacks', 'nextjs-react', '--skills', 'all'], {
    cwd: dir, encoding: 'utf8', input: '', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') },
  });
  if (r.status !== 0) throw new Error(r.stderr + r.stdout);
  const file = path.join(dir, '.ai-dev-helm.json');
  fs.writeFileSync(file, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...manifest }, null, 2)}\n`);
  if (manifest.skillTargets) {
    // Rebuild the old layout before adding the fixture's real, tracked copies.
    for (const tool of ['.claude', '.codex', '.cursor']) {
      const localIgnore = tool + '/.gitignore';
      if (exists(dir, localIgnore) && isGeneratedSkillIgnore(localIgnore, read(dir, localIgnore))) {
        fs.unlinkSync(at(dir, localIgnore));
      }
      const root = path.join(dir, tool, 'skills');
      const stats = fs.lstatSync(root, { throwIfNoEntry: false });
      if (stats?.isSymbolicLink()) fs.unlinkSync(root);
      else if (stats?.isDirectory()) {
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
          const rel = `${tool}/skills/${entry.name}`;
          expect(entry.isSymbolicLink() || (entry.isFile() && isGeneratedSkillIgnore(rel, read(dir, rel)))).toBe(true);
          fs.unlinkSync(at(dir, rel));
        }
      }
    }
    for (const [tree, targets] of Object.entries(manifest.skillTargets)) {
      for (const target of targets) fs.cpSync(path.join(dir, 'skills', tree), at(dir, target), { recursive: true });
      fs.rmSync(path.join(dir, 'skills', tree), { recursive: true });
    }
    // Declared targets are tracked: the link entries init wrote to .gitignore go.
    write(dir, '.gitignore', read(dir, '.gitignore').split(/\r?\n/).filter((line) => !/^\/\.(claude|codex|cursor)\/skills$/.test(line)).join('\n'));
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'install old release');
  return dir;
}

beforeAll(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-retired-'));
  process.env.AI_DEV_HELM_CACHE_DIR = path.join(workspace, 'cache');
  oldPackage = path.join(workspace, 'old', 'package');
  for (const entry of ['bin', 'lib', 'skills', 'stacks', 'shared', 'templates', 'configs', 'package.json']) {
    fs.cpSync(path.join(ROOT, entry), path.join(oldPackage, entry), { recursive: true, filter: (src) => !/\.test\.js$/.test(src) });
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(oldPackage, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(oldPackage, 'package.json'), JSON.stringify({ ...pkg, version: OLD_VERSION }, null, 2));
  for (const [tree, name] of RETIRED) {
    write(oldPackage, `skills/${tree}/${name}/SKILL.md`, `---\nname: ${name}\ndescription: retired\n---\n\n# ${name}\n`);
    write(oldPackage, `skills/${tree}/${name}/references/deep/guide.md`, 'a file further down\n');
  }
  for (const name of ['review-package', 'sdd-repo', 'sdd-workspace', 'task-brief']) write(oldPackage, `skills/superpowers/${SDD_SCRIPTS}/${name}`, '#!/usr/bin/env bash\n');
  for (const file of ['CLAUDE.md.template', 'AGENTS.md.template', 'cursorrules.template']) {
    const rel = `templates/${file}`;
    write(oldPackage, rel, read(oldPackage, rel).split(NEW_LINK).join(OLD_LINK));
    expect(read(oldPackage, rel)).toContain(OLD_LINK);
  }
  ({ runUpgrade, removeEmptySkillDirs } = require('./upgrade'));
}, 120000);

// Removing the scratch products takes over the 10 s hook default on Windows runners.
afterAll(() => {
  delete process.env.AI_DEV_HELM_CACHE_DIR;
  fs.rmSync(workspace, { recursive: true, force: true });
}, 120000);

describe('upgrade takes the retired skills out of a product (3.9.0, #256)', () => {
  test('the release no longer ships them', () => {
    expect(RETIRED.length).toBe(11);
    expect(RETIRED.filter(([tree, name]) => exists(ROOT, `skills/${tree}/${name}`))).toEqual([]);
    expect(exists(ROOT, `skills/superpowers/${SDD_SCRIPTS}`)).toBe(false);
  });

  const FLAT = { project: ['.claude/skills'], superpowers: ['.claude/skills/superpowers'] };
  const THREE = Object.fromEntries(['project', 'superpowers'].map((tree) => [tree, ['.claude', '.codex', '.cursor'].map((tool) => `${tool}/skills/${tree}`)]));
  test.each([
    ['links to skills/', undefined],
    ['project skills one level up in .claude/skills', FLAT],
    ['copies under the three tools', THREE],
  ])('%s: the folders go; an edited one stays and is listed; the product\'s own files and skills stay', (label, skillTargets) => {
    const dir = product(`retired-${label.replace(/\W+/g, '-')}`, skillTargets ? { skillTargets } : {});
    const places = (tree) => (skillTargets ? skillTargets[tree] : [`skills/${tree}`]);
    const everywhere = (tree, rest) => places(tree).map((place) => `${place}/${rest}`);
    const edited = everywhere('superpowers', 'test-driven-development/SKILL.md');
    const beside = everywhere('superpowers', 'writing-skills/references/our-notes.md');
    const own = [...everywhere('project', 'our-skill/SKILL.md'), ...everywhere('superpowers', 'our-process/SKILL.md')];
    for (const rel of edited) write(dir, rel, `${read(dir, rel)}\nThe product's own line.\n`);
    for (const rel of [...beside, ...own]) write(dir, rel, 'written by the product\n');
    // An empty folder the product keeps in a skill tree is not one this run emptied.
    for (const rel of everywhere('project', 'our-empty')) fs.mkdirSync(at(dir, rel), { recursive: true });
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'product changes');

    const plan = upgrade(dir, { mode: 'plan' });
    for (const rel of edited) expect(actionsOf(plan, rel), rel).toEqual([KEPT]);
    for (const [tree, name] of RETIRED) for (const rel of everywhere(tree, name)) expect(exists(dir, rel), `--plan: ${rel}`).toBe(true);

    const result = upgrade(dir);
    expect(result.record.pending).toEqual([]);
    expect(result.exitCode).toBe(0);
    const stay = { 'test-driven-development': ['SKILL.md'], 'writing-skills': ['references'] };
    for (const [tree, name] of RETIRED) {
      for (const rel of everywhere(tree, name)) {
        if (stay[name]) expect(fs.readdirSync(at(dir, rel)), rel).toEqual(stay[name]);
        else expect(exists(dir, rel), rel).toBe(false);
      }
    }
    for (const rel of edited) {
      expect(read(dir, rel)).toContain("The product's own line.");
      expect(actionsOf(result, rel), rel).toEqual([KEPT]);
    }
    for (const rel of everywhere('superpowers', 'writing-skills/references')) expect(fs.readdirSync(at(dir, rel)), rel).toEqual(['our-notes.md']);
    for (const rel of own) expect(read(dir, rel)).toBe('written by the product\n');
    for (const rel of everywhere('project', 'our-empty')) expect(exists(dir, rel), rel).toBe(true);
    for (const rel of everywhere('superpowers', 'brainstorming/SKILL.md')) expect(exists(dir, rel), rel).toBe(true);
    for (const rel of everywhere('superpowers', SDD_SCRIPTS)) expect(exists(dir, rel), rel).toBe(false);
    for (const rel of everywhere('superpowers', 'subagent-driven-development/SKILL.md')) expect(exists(dir, rel), rel).toBe(true);
    // The root rule files' sentence on the links moved to the new wording (or to the copies' one) without a conflict.
    for (const rel of ['CLAUDE.md', 'AGENTS.md', '.cursorrules']) {
      expect(read(dir, rel), rel).not.toContain('using-git-worktrees');
      expect(read(dir, rel), rel).toContain(skillTargets ? 'They are copies declared in `skillTargets`' : NEW_LINK);
    }
    expect(upgrade(dir, { mode: 'verify' }).exitCode).toBe(0);
  }, 300000);

  // Break: the parts an exclude may name came from the new release alone, so a product that had declared
  // { "part": "log-design" } could not upgrade to the release that dropped it ("unknown part").
  test('an exclude naming a retired skill does not stop the run, before or after the upgrade', () => {
    const dir = product('retired-exclude', { exclude: [{ part: 'log-design', reason: 'the product has its own' }] });
    const result = upgrade(dir);
    expect(result.exitCode).toBe(0);
    expect(exists(dir, 'skills/project/log-design/SKILL.md')).toBe(true);
    expect(upgrade(dir, { mode: 'verify' }).exitCode).toBe(0);
    const typo = path.join(dir, '.ai-dev-helm.json');
    fs.writeFileSync(typo, read(dir, '.ai-dev-helm.json').replace('"log-design"', '"log-desing"'));
    expect(() => upgrade(dir, { mode: 'verify' })).toThrow(/unknown part "log-desing"/);
  }, 240000);
});

describe('removeEmptySkillDirs (3.9.0, #256)', () => {
  const tree = (name) => { const dir = path.join(workspace, `dirs-${name}`); fs.mkdirSync(dir, { recursive: true }); return dir; };

  test('a tree\'s root stays though it is empty, one inside another tree\'s root too; nothing outside the trees goes', () => {
    const dir = tree('roots');
    for (const rel of ['skills/superpowers/a/b', '.claude/skills/superpowers/c', '.claude/skills/d', 'documents/old', 'skills/other/e']) fs.mkdirSync(at(dir, rel), { recursive: true });
    removeEmptySkillDirs(dir, ['skills/superpowers/a/b/x.md', '.claude/skills/superpowers/c/x.md', '.claude/skills/d/x.md', 'documents/old/x.md', 'skills/other/e/x.md'],
      { project: ['.claude/skills/'], superpowers: ['.claude/skills/superpowers'] });
    expect(exists(dir, 'skills/superpowers/a')).toBe(false);
    expect(exists(dir, '.claude/skills/superpowers/c')).toBe(false);
    expect(exists(dir, '.claude/skills/d')).toBe(false);
    for (const rel of ['skills/superpowers', '.claude/skills/superpowers', 'documents/old', 'skills/other/e']) expect(exists(dir, rel), rel).toBe(true);
  });

  test('a folder that holds anything stays', () => {
    const dir = tree('holds');
    write(dir, 'skills/project/a/own.md', 'own\n');
    fs.mkdirSync(at(dir, 'skills/project/a/references'));
    removeEmptySkillDirs(dir, ['skills/project/a/references/x.md'], undefined);
    expect(fs.readdirSync(at(dir, 'skills/project/a'))).toEqual(['own.md']);
  });

  test('nothing is removed through a link: a linked skill, a linked folder on the way, a linked root', () => {
    const dir = tree('links');
    for (const rel of ['elsewhere/skill/references', 'elsewhere/claude/skills/project/s']) fs.mkdirSync(at(dir, rel), { recursive: true });
    fs.mkdirSync(at(dir, 'skills/project'), { recursive: true });
    fs.symlinkSync(at(dir, 'elsewhere/skill'), at(dir, 'skills/project/linked'));
    fs.symlinkSync(at(dir, 'elsewhere/claude'), at(dir, '.claude'));
    removeEmptySkillDirs(dir, ['skills/project/linked/references/x.md', 'skills/project/linked/x.md', '.claude/skills/project/s/x.md'], { project: ['.claude/skills/project'] });
    for (const rel of ['elsewhere/skill/references', 'elsewhere/claude/skills/project/s']) expect(exists(dir, rel), rel).toBe(true);
    expect(fs.lstatSync(at(dir, 'skills/project/linked')).isSymbolicLink()).toBe(true);
  });
});
