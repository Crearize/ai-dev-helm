'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { plainDirectory, readSkillTargets, skillSources, targetsOf } = require('./skill-targets');
const { gitLocationProblem, readJsonFile } = require('./utils');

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
const slashed = (p) => identity(p.split(path.sep).join('/').replace(/\/$/, ''));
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
  const options = { cwd: dir, encoding: 'utf8', timeout: 10000, maxBuffer: 64 * 1024 * 1024 };
  const git = (...args) => execFileSync('git', args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  const top = git('rev-parse', '--show-toplevel').replace(/\n$/, '');
  if (!sameRealPath(top, dir)) throw new Error('Git selected a different worktree');
  const files = git('ls-files', '-z', '--', '.claude', '.codex', '.agents', '.cursor')
    .split('\0').filter(Boolean).map(identity);
  return {
    tracked: (rel) => files.some((f) => inside(f, identity(rel)) || inside(identity(rel), f)),
    ignored(paths) {
      try {
        const input = paths.join('\0') + '\0';
        const output = execFileSync('git', ['check-ignore', '--stdin', '-z'], { ...options, input, stdio: ['pipe', 'pipe', 'pipe'] });
        return new Set(output.split('\0').filter(Boolean).map(identity));
      } catch (error) {
        if (error.status === 1) return new Set();
        throw error;
      }
    },
  };
}

const LOCAL_LINK_EXCLUDES = '# ai-dev-helm: local skill links';
const SELF_EXCLUDE = '/.gitignore';
const LOCAL_IGNORE_FILES = new Set(['.claude/skills/.gitignore', '.codex/.gitignore', '.agents/skills/.gitignore', '.cursor/.gitignore']);
const excludePath = (rel) => '/' + rel.replace(/[\\*?[\] ]/g, '\\$&');

function isGeneratedSkillIgnore(rel, content) {
  if (!LOCAL_IGNORE_FILES.has(identity(rel))) return false;
  const [header, ...rules] = content.toString().split(/\r?\n/);
  return header === LOCAL_LINK_EXCLUDES && rules.includes(SELF_EXCLUDE);
}

/**
 * Is there nothing in a list of the worktree `dir` but what link-skills writes again? Every line names a link beside it
 * that leads to a skill of this repository, or is in the list of the main checkout as well. Else somebody added one.
 */
function holdsOnlySkillLinks(dir, rel, mainDir) {
  const content = fs.readFileSync(at(dir, rel), 'utf8');
  if (!isGeneratedSkillIgnore(rel, content)) return false;
  // A link whose skill the branch has dropped leads nowhere, but still to the place of one.
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
  const roots = [dir, mainDir].flatMap((root) => ['skills', ...readSkillTargets(root)].map((place) => slashed(real(at(root, place)))));
  const folder = path.dirname(at(dir, rel));
  const isSkillLink = (name) => {
    const link = path.join(folder, name);
    if (!stat(link).isSymbolicLink()) return false;
    const target = slashed(real(path.resolve(folder, fs.readlinkSync(link))));
    return roots.some((root) => inside(target, root));
  };
  const links = new Set(fs.readdirSync(folder).filter(isSkillLink).map(excludePath));
  const mainList = at(mainDir, rel);
  const inMain = new Set(stat(mainList)?.isFile() ? fs.readFileSync(mainList, 'utf8').split(/\r?\n/) : []);
  return content.split(/\r?\n/).slice(1).every((line) => !line || line === SELF_EXCLUDE || links.has(line) || inMain.has(line));
}

function readExcludes(file) {
  const entry = stat(file);
  if (entry && (!entry.isFile() || entry.nlink !== 1)) throw new Error(`Unsafe Git exclude file: ${file}`);
  return entry ? fs.readFileSync(file, 'utf8') : null;
}

function appendExcludes(writes) {
  const applied = [];
  try {
    for (const { file, previous, lines } of writes) {
      if (!lines.length) continue;
      const eol = previous?.includes('\r\n') ? '\r\n' : '\n';
      const prefix = previous && !previous.endsWith('\n') ? eol : '';
      const added = prefix + lines.join(eol) + eol;
      fs.appendFileSync(file, added, { flag: previous === null ? 'ax' : 'a' });
      applied.push({ file, previous, added });
    }
  } catch (error) {
    for (const { file, previous, added } of applied.reverse()) {
      if (readExcludes(file) !== (previous ?? '') + added) continue;
      if (previous === null) fs.unlinkSync(file);
      else fs.writeFileSync(file, previous);
    }
    throw error;
  }
}

// Reuse effective product rules and keep any added rules in this worktree.
function ignoreLinks(dir, repo, links) {
  if (!repo.ignored || !links.length) return;
  const paths = [...new Set(links)];
  const ignored = repo.ignored(paths);
  const parents = new Map();
  for (const rel of paths) {
    if (ignored.has(identity(rel))) continue;
    const parent = path.posix.dirname(rel);
    if (!parents.has(parent)) parents.set(parent, []);
    parents.get(parent).push(excludePath(path.posix.basename(rel)));
  }
  const writes = [];
  for (const [parent, rules] of parents) {
    const rel = parent + '/.gitignore';
    if (!plainDirectory(dir, parent)) throw new Error(`Skill discovery directory disappeared: ${parent}`);
    const destination = at(dir, rel);
    const content = readExcludes(destination);
    if (repo.tracked(rel) || (content !== null && !isGeneratedSkillIgnore(rel, content))) {
      throw new Error(`Cannot register local skill links in existing ${rel}`);
    }
    if (content === null) rules.unshift(LOCAL_LINK_EXCLUDES, SELF_EXCLUDE);
    writes.push({ file: destination, previous: content, lines: rules });
  }
  appendExcludes(writes);
}

function pointsTo(file, source) {
  const link = path.resolve(path.dirname(file), fs.readlinkSync(file));
  return !path.relative(link, source) && sameRealPath(file, source);
}

// 3.11.1 (#279): the whole link a migration set aside (applyLinks), left behind when that run was stopped. Only what
// the migration itself makes counts: the name, a link, and to this checkout's skills/.
const SET_ASIDE_RE = /^skills\.previous-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function setAsideLinks(dir, base) {
  if (!stat(at(dir, base))) return [];
  return fs.readdirSync(at(dir, base)).filter((name) => SET_ASIDE_RE.test(name)).map((name) => base + '/' + name)
    .filter((rel) => stat(at(dir, rel))?.isSymbolicLink() && pointsTo(at(dir, rel), path.join(dir, 'skills')));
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
  const setAside = tool === 'claude' ? setAsideLinks(dir, base) : [];
  const status = inspectSkillLink(file, path.join(dir, 'skills'));
  const whole = status === 'link' && pointsTo(file, path.join(dir, 'skills'));
  const migrate = whole && tool === 'claude';
  const defaults = layout.roots.filter((r) => r === 'skills/project' || r === 'skills/superpowers');
  if (status === 'not_directory') fail(root, 'is neither a link nor a directory');
  else if (['stale_link', 'broken_link'].includes(status) || (status === 'link' && !whole)) fail(root, 'existing link has the wrong target');
  else if (migrate && (repo.tracked(root) || !defaults.length)) fail(root, 'cannot replace a tracked or unrecognized link');
  else if (status === 'directory') plainDirectory(dir, root);
  if (problems.length) return { root, status, problems, setAside };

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
          // A plain file (README.md) is no skill: nothing to link, and the folders beside it still move.
          if (migrate && entry.isSymbolicLink()) fail(source, 'cannot migrate a custom skill entry safely');
          continue;
        }
        if (!plainDirectory(dir, source)) continue;
        const skill = stat(path.join(dir, source, 'SKILL.md'));
        if (skill && (!skill.isFile() || skill.isSymbolicLink())) fail(source, 'unsafe custom skill source');
        // A stopped migration is finished as it would have been: every folder gets its link.
        else if (migrate || skill || stat(at(dir, rel))?.isSymbolicLink() || (setAside.length && !stat(at(dir, rel)))) need(rel, source);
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
        if (!current) return 'missing';
        if (current.isSymbolicLink() && sources.some((source) => pointsTo(dest, at(dir, source)))) {
          if (inside(rel, flat) && !repo.tracked(rel)) links.push(rel);
          return 'skill';
        }
        if (current.isDirectory() && !current.isSymbolicLink()) {
          if (sources.includes(actual)) return 'skill';
          if (plainDirectory(dir, actual) && !stat(path.join(dest, 'SKILL.md'))) return 'category';
        }
        fail(rel, 'existing Codex skill has a different source');
        return 'conflict';
      }

      for (const { name, sources } of layout.skills) {
        const direct = root + '/' + name;
        const agent = flat + '/' + name;
        const native = existingSkill(direct, wholeTree ? 'skills/' + name : direct, sources);
        const shared = existingSkill(agent, agent, sources);
        const visible = sources.some((s) => inside(s, root) || inside(s, flat) ||
          (wholeTree && inside(s, 'skills')));
        if (visible || native === 'skill' || shared === 'skill' || native === 'conflict' || shared === 'conflict') continue;
        if (shared === 'category') fail(agent, 'existing Codex skill directory would be replaced');
        else need(agent, sources[0]);
      }
    }
  }
  return { root, status, problems, migrate, additions, links, setAside };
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
    ignoreLinks(dir, repo, plan.links);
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
  // Last, so a run stopped before this is finished by the next one too.
  for (const rel of plan.setAside) fs.unlinkSync(at(dir, rel));
}

function linkSkills({ dir = process.cwd(), tools, dryRun = false, manifest } = {}) {
  const projectDir = fs.realpathSync(path.resolve(dir));
  const results = [], problems = [], changes = [], lines = [], setAside = [];
  const file = path.join(projectDir, '.ai-dev-helm.json');
  if (!manifest && stat(file)) manifest = readJsonFile(file);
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
      const aside = plan.setAside.map((rel) => ({ path: rel, removed: false }));
      setAside.push(...aside);
      if (plan.problems.length) {
        problems.push(...plan.problems);
        result.status = plan.status === 'not_directory' ? 'not_directory' : 'failed';
        continue;
      }
      if (!dryRun) {
        applyLinks(projectDir, plan, repo);
        for (const item of aside) item.removed = true;
      }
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
  if (repo && !repo.ignored && changes.length) lines.push('After git init, run link-skills again to exclude the generated links locally before staging files.');
  for (const item of setAside) lines.push(`${item.path}: ${item.removed ? 'removed' : 'still there'} (the old link, left by a stopped run)`);
  for (const problem of problems) lines.push(`${problem.path}: ${problem.why}`);
  return { results, lines, exitCode: problems.length ? 1 : 0, changes, problems, setAside };
}

function ensureSkillLink({ projectDir, toolDir, dryRun = false }) {
  const tool = path.basename(toolDir).replace(/^\./, '');
  const outcome = linkSkills({ dir: projectDir, tools: [tool], dryRun });
  return { ...outcome.results[0], detail: outcome.lines.join('\n') };
}

module.exports = { linkSkills, ensureSkillLink, inspectSkillLink, isGeneratedSkillIgnore, holdsOnlySkillLinks, TOOL_DIRS };
