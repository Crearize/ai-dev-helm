'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { plainDirectory, skillSources, targetsOf } = require('./skill-targets');
const { gitLocationProblem } = require('./utils');

const TOOL_DIRS = { claude: '.claude', codex: '.codex', cursor: '.cursor' };

// What sits at <runtime>/skills right now. lstat first: a dangling link must
// read as "broken", not as "absent" (stat and existsSync follow the link).
// With expectedSource, a working link that resolves somewhere else (a project
// copied or moved with its junctions, or a pre-move junction) reads as
// 'stale_link'. Anything that is neither a link nor a directory (e.g. a
// committed symlink checked out as a plain file with core.symlinks=false)
// reads as 'not_directory'.
function inspectSkillLink(linkPath, expectedSource) {
  let lst;
  try {
    lst = fs.lstatSync(linkPath);
  } catch {
    return 'missing';
  }
  try {
    fs.statSync(linkPath);
  } catch {
    return 'broken_link';
  }
  if (lst.isSymbolicLink()) {
    if (expectedSource && !sameRealPath(linkPath, expectedSource)) return 'stale_link';
    return 'link';
  }
  return lst.isDirectory() ? 'directory' : 'not_directory';
}

function sameRealPath(a, b) {
  try {
    const ra = fs.realpathSync.native(a);
    const rb = fs.realpathSync.native(b);
    return path.sep === '\\' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
  } catch {
    return false;
  }
}

const at = (dir, rel) => path.join(dir, ...rel.split('/'));
const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const identity = (file) => path.sep === '\\' ? file.toLowerCase() : file;
const inside = (p, root) => p === root || p.startsWith(root + '/');
function resolveTools(projectDir, tools) {
  if (tools?.length) {
    const chosen = tools.map((tool) => tool === 'claude-code' ? 'claude' : tool);
    const unknown = chosen.filter((t) => !Object.hasOwn(TOOL_DIRS, t));
    if (unknown.length) throw new Error(`unknown tool(s): ${unknown.join(', ')} (use claude, codex, cursor)`);
    return [...new Set(chosen)];
  }
  const present = Object.keys(TOOL_DIRS).filter((tool) => stat(path.join(projectDir, TOOL_DIRS[tool])));
  return present.length ? present : ['claude'];
}

// git tracks a symlink as the path itself, a real tree as its files. Even a path
// missing from this checkout may be tracked. A failed Git check cannot authorize replacement.
function repository(dir) {
  const problem = gitLocationProblem('link-skills');
  if (problem) throw new Error(problem);
  const metadata = stat(path.join(dir, '.git'));
  if (metadata?.isSymbolicLink()) throw new Error('Unsafe .git link');
  if (!metadata && !process.env.GIT_DIR) {
    // A nested --dir may still have tracked paths. Do not replace a link or
    // install root-relative excludes in the enclosing repository.
    for (let parent = path.dirname(dir); ; parent = path.dirname(parent)) {
      if (stat(path.join(parent, '.git'))) throw new Error('Run link-skills at the Git worktree root');
      if (parent === path.dirname(parent)) break;
    }
    return { tracked: () => false };
  }
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 10000,
    stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  const [top, common] = git('rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir').split(/\r?\n/);
  if (!sameRealPath(top, dir)) throw new Error('Git selected a different worktree');
  const files = git('ls-files', '-z', '--', '.claude', '.codex', '.agents', '.cursor')
    .split('\0').filter(Boolean).map(identity);
  return { common: fs.realpathSync(common), tracked: (rel) => files.some((f) => inside(f, identity(rel)) || inside(identity(rel), f)) };
}

// Linked worktrees share info/exclude. On POSIX, the directory-only exception
// keeps a real skill directory visible at the same path in another worktree.
// Git for Windows treats junctions as directories, so they need the plain rule.
function ignoreLinks(repo, links) {
  if (!repo.common || !links.length) return;
  const info = path.join(repo.common, 'info');
  const file = path.join(info, 'exclude');
  if (!plainDirectory(repo.common, 'info')) fs.mkdirSync(info);
  const entry = stat(file);
  if (entry && (!entry.isFile() || entry.nlink !== 1)) throw new Error('Unsafe Git info/exclude file');
  const previous = entry ? fs.readFileSync(file, 'utf8') : '';
  const eol = previous.includes('\r\n') ? '\r\n' : '\n';
  const existing = previous.split(/\r?\n/);
  const additions = [];
  for (const rel of new Set(links)) {
    const line = '/' + rel.replace(/[\\*?[\] ]/g, '\\$&');
    const index = existing.lastIndexOf(line);
    if (index === -1) additions.push(line);
    if (path.sep !== '\\') {
      const directory = '!' + line + '/';
      if (index === -1 || existing.lastIndexOf(directory) < index) additions.push(directory);
    }
  }
  if (additions.length) {
    const prefix = previous && !previous.endsWith('\n') ? eol : '';
    fs.appendFileSync(file, prefix + additions.join(eol) + eol);
  }
}

function pointsTo(file, source) {
  const link = path.resolve(path.dirname(file), fs.readlinkSync(file));
  return !path.relative(link, source) && sameRealPath(file, source);
}

function planLinks(dir, tool, layout, repo) {
  const base = TOOL_DIRS[tool];
  const root = base + '/skills';
  const file = at(dir, root);
  const additions = new Map();
  const links = [];
  const problems = [];
  const fail = (rel, why) => problems.push({ path: rel, why });
  plainDirectory(dir, base);
  const status = inspectSkillLink(file, path.join(dir, 'skills'));
  const whole = status === 'link' && pointsTo(file, path.join(dir, 'skills'));
  const migrate = whole && tool === 'claude';
  const defaults = layout.roots.filter((r) => r === 'skills/project' || r === 'skills/superpowers');
  if (status === 'not_directory') fail(root, 'is neither a link nor a directory');
  else if (['stale_link', 'broken_link'].includes(status) || (status === 'link' && !whole)) fail(root, 'existing link has the wrong target');
  else if (migrate && (repo.tracked(root) || !defaults.length)) fail(root, 'cannot replace a tracked or unrecognized link');
  else if (status === 'directory') plainDirectory(dir, root);
  if (problems.length) return { root, status, problems };

  function need(rel, source) {
    if (rel === source) return;
    if (additions.has(rel) && additions.get(rel) !== source) return fail(rel, 'conflicting skill name');
    const dest = at(dir, rel);
    const current = migrate ? null : stat(dest);
    if (current) {
      if (!current.isSymbolicLink() || !pointsTo(dest, at(dir, source))) {
        fail(rel, `existing skill or link conflicts with ${source}`);
      } else if (!repo.tracked(rel)) links.push(rel);
    } else if (repo.tracked(rel)) fail(rel, 'tracked path is missing or would be replaced');
    else {
      additions.set(rel, source);
      links.push(rel);
    }
  }

  if (tool === 'claude') {
    if (defaults.length) {
      // Direct product skills also need to be discoverable on the next clone.
      // Plan them on every run, including when re-registering local excludes.
      for (const entry of fs.readdirSync(path.join(dir, 'skills'), { withFileTypes: true })) {
        const source = 'skills/' + entry.name;
        if (defaults.some((tree) => tree === source || (tree === source.toLowerCase() &&
          entry.isDirectory() && sameRealPath(at(dir, source), at(dir, tree))))) continue;
        const rel = root + '/' + entry.name;
        if (!entry.isDirectory() || entry.isSymbolicLink()) {
          if (migrate) fail(source, 'cannot migrate a custom skill entry safely');
          continue;
        }
        if (!plainDirectory(dir, source)) continue;
        const skill = stat(path.join(dir, source, 'SKILL.md'));
        if (skill && (!skill.isFile() || skill.isSymbolicLink())) fail(source, 'unsafe custom skill source');
        else if (migrate || skill || stat(at(dir, rel))?.isSymbolicLink()) need(rel, source);
      }
    }
    for (const tree of defaults) need(root + '/' + path.posix.basename(tree), tree);
    for (const { name, sources } of layout.skills) {
      const rel = root + '/' + name;
      const source = sources.find((s) => s === rel) || sources.find((s) => inside(s, root)) || sources[0];
      need(rel, source);
    }
  } else {
    // Keep the usual .codex/skills (or .cursor/skills) path for explicit references.
    if (defaults.length && (status === 'missing' || whole)) need(root, 'skills');
    if (tool === 'codex') {
      const flat = '.agents/skills';
      plainDirectory(dir, flat);
      const wholeTree = whole || additions.has(root);

      function existingSkill(rel, actual, sources) {
        const dest = at(dir, actual);
        const current = stat(dest);
        if (!current) return false;
        if (current.isSymbolicLink() && sources.some((source) => pointsTo(dest, at(dir, source)))) {
          if (inside(rel, flat) && !repo.tracked(rel)) links.push(rel);
        } else if (!current.isDirectory() || !sources.includes(actual)) {
          fail(rel, 'existing Codex skill has a different source');
        }
        return true;
      }

      for (const { name, sources } of layout.skills) {
        const direct = root + '/' + name;
        const agent = flat + '/' + name;
        const native = existingSkill(direct, wholeTree ? 'skills/' + name : direct, sources);
        const shared = existingSkill(agent, agent, sources);
        const visible = sources.some((s) => inside(s, root) || inside(s, flat) ||
          (wholeTree && inside(s, 'skills')));
        if (!visible && !native && !shared) need(agent, sources[0]);
      }
    }
  }
  return { root, status, problems, migrate, additions, links };
}

function applyLinks(dir, plan, repo) {
  const created = [];
  const madeDirs = new Set();
  const root = at(dir, plan.root);
  let backup;
  try {
    if (plan.migrate) {
      // Move the link itself. Never mkdir, write or remove anything through it.
      const original = root + '.previous-' + randomUUID();
      if (!pointsTo(root, path.join(dir, 'skills'))) throw new Error('Legacy skill link changed');
      fs.renameSync(root, original);
      backup = original;
    }
    for (const [rel, from] of plan.additions) {
      const source = at(dir, from);
      const dest = at(dir, rel);
      const parent = path.posix.dirname(rel);
      if (!plainDirectory(dir, from)) throw new Error(`Skill source disappeared: ${from}`);
      if (!plainDirectory(dir, parent)) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        madeDirs.add(path.dirname(dest));
      }
      if (path.sep === '\\') fs.symlinkSync(source, dest, 'junction');
      else fs.symlinkSync(path.relative(path.dirname(dest), source), dest, 'dir');
      created.push({ dest, source });
      if (!pointsTo(dest, source)) throw new Error(`Wrong skill link target: ${rel}`);
    }
    ignoreLinks(repo, plan.links);
    if (backup) fs.unlinkSync(backup);
  } catch (error) {
    for (const { dest, source } of created.reverse()) {
      if (stat(dest)?.isSymbolicLink() && pointsTo(dest, source)) fs.unlinkSync(dest);
    }
    for (const folder of madeDirs) {
      if (stat(folder)?.isDirectory() && !fs.readdirSync(folder).length) fs.rmdirSync(folder);
    }
    if (backup) fs.renameSync(backup, root);
    throw error;
  }
}

function linkSkills({ dir = process.cwd(), tools, dryRun = false, manifest } = {}) {
  const projectDir = fs.realpathSync(path.resolve(dir));
  const results = [], problems = [], changes = [], lines = [];
  const file = path.join(projectDir, '.ai-dev-helm.json');
  if (!manifest && stat(file)) manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  const selected = resolveTools(projectDir, tools?.length ? tools : manifest?.tools);
  let repo, layout;
  try {
    layout = skillSources(projectDir, manifest);
    repo = repository(projectDir);
  } catch (e) { problems.push({ path: 'skills', why: e.message }); }
  for (const tool of selected) {
    const root = TOOL_DIRS[tool] + '/skills';
    const result = { tool, path: at(projectDir, root) };
    results.push(result);
    if (!repo) { result.status = 'failed'; continue; }
    if (!layout.roots.length) {
      result.status = 'no_source';
      problems.push({ path: root, why: 'no skill source found in skills/ or skillTargets' });
      continue;
    }
    let plan;
    try {
      plan = planLinks(projectDir, tool, layout, repo);
      if (plan.problems.length) {
        problems.push(...plan.problems);
        result.status = plan.status === 'not_directory' ? 'not_directory' : 'failed';
        continue;
      }
      if (!dryRun) applyLinks(projectDir, plan, repo);
      if (plan.migrate) changes.push(root);
      changes.push(...plan.additions.keys());
      const created = plan.additions.size > 0;
      const held = targetsOf(manifest).some((s) => inside(s, root));
      const existing = plan.status === 'directory' && !plan.migrate;
      result.status = existing && (held || created) ? 'directory' : created ? (dryRun ? 'would_create' : 'created') : 'link';
      const action = created ? (dryRun ? 'would create' : 'created') + ` ${plan.additions.size} skill link(s)` : 'already linked (unchanged)';
      const detail = held ? 'declared skillTargets copy' : existing ? 'real directory' : '';
      lines.push(`${tool}: ${root} ${detail ? detail + ', ' : ''}${action}`);
    } catch (error) {
      result.status = 'failed';
      result.copySafe = plan?.status === 'missing' && !targetsOf(manifest).length && !stat(result.path) &&
        ['EPERM', 'EACCES', 'ENOSYS'].includes(error.code);
      problems.push({ path: root, why: error.message });
    }
  }
  if (repo && !repo.common && changes.length) lines.push('After git init, run link-skills again to exclude the generated links locally before staging files.');
  for (const problem of problems) lines.push(`${problem.path}: ${problem.why}`);
  return { results, lines, exitCode: problems.length ? 1 : 0, changes, problems };
}

function ensureSkillLink({ projectDir, toolDir, dryRun = false }) {
  const tool = path.basename(toolDir).replace(/^\./, '');
  const outcome = linkSkills({ dir: projectDir, tools: [tool], dryRun });
  return { ...outcome.results[0], detail: outcome.lines.join('\n') };
}

module.exports = { linkSkills, ensureSkillLink, inspectSkillLink, TOOL_DIRS };
