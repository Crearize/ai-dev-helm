'use strict';

// 3.7.0 (C3): `ai-dev-helm upgrade` - bring a product from the release its manifest records to this one.
// The comparison base is the old release's own render (lib/render.js), so no per-version move table is kept.
// Every file of the new render ends in one state - up to date, merged with the product's changes, pending (a
// conflict, `<file>.ai-dev-helm-new` beside it), or left out by a declaration with a reason - and anything else is
// "not installed", which fails the run (C3n: an upgrade never leaves a harness file out silently).

const { isUtf8 } = require('buffer');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const render = require('./render');
const { scratchGitEnv, gitLocationProblem, readJsonFile, writeJsonFile } = require('./utils');
const blocks = require('./managed-blocks');
const localBlocks = require('./local-blocks');
const { setupRuntimeHooks, setupCursorHooks, isCursorGate, cursorGateTarget, calledHook, calledPath, declaredHooks, distributedCopiesCalled, matcherReaches, HANDOFF_FILE, HANDOFF_EVENTS, OWNER_GUARD_FILE, OWNER_GUARD_EVENTS, COMMAND_GUARD_FILE, COMMAND_GUARD_EVENTS, CODEX_HANDOFF_EVENTS, CLAUDE_GATE_TOOLS, ownFailOpenCodexGates } = require('./runtime-hooks');
const { mergeSettings } = require('./merge-settings');
const { setupCodexRuntime } = require('./codex-runtime');
const { EXECUTABLE_FILES } = require('./skill-targets');

const PACKAGE_ROOT = path.join(__dirname, '..');
const MANIFEST = '.ai-dev-helm.json';
const NEW_SUFFIX = '.ai-dev-helm-new';

// Files with their own merge (never three-way merged): settings and hook registrations (3.7.1: Cursor's too), Codex's
// config and agents, .gitignore. Each is brought up to date by re-applying init's merge for it (C3a).
const SPECIAL_RE = [/^\.claude\/settings\.json$/, /^\.codex\/hooks\.json$/, /^\.cursor\/hooks\.json$/, /^\.codex\/config\.toml$/, /^\.codex\/agents\/[^/]+$/, /^\.gitignore$/];
const SPECIAL_FILES = ['.claude/settings.json', '.codex/hooks.json', '.cursor/hooks.json', '.codex/config.toml', '.gitignore'];
// C3k: the distributed documents may hold ai-dev-helm:local blocks (the skills use the supplement files instead).
const LOCAL_BLOCK_RE = /^documents\/development\/.+\.md$/;
// 3.7.1 (D4): a Cursor-only product has its own copy of the gate under .cursor/hooks.
const HOOK_BODY_RE =/^\.(claude|codex|cursor)\/hooks\/([^/]+\.(?:cjs|mjs|js))$/;
// Templates the product writes into from the start: created when missing, never touched afterwards (C3c).
const DEFAULT_SEED = [
  { path: 'documents/development/error-codes.md', reason: 'product error-code table (template)' },
  { path: 'documents/development/naming-conventions.md', reason: 'product naming conventions (template)' },
  { path: 'documents/development/coding-rules/**', reason: 'product coding rules (templates)' },
  { path: 'documents/development/test-recommendation-ledger.md', reason: 'product test-recommendation history' },
  { path: 'documents/development/formal-verification-ledger.md', reason: 'product record of checking its existing features' },
];
// The product's supplements to the skills (C3k): the harness never writes there.
const DEFAULT_OWNED = [{ path: 'documents/development/project/**', reason: 'product supplements read by the skills (C3k)' }];
// 3.9.0 (#256): the project skills earlier releases shipped and this one does not. A product's exclude may still name
// one as a part: the release has nothing for it to keep out any more, and the declaration is no reason to stop.
const RETIRED_PROJECT_SKILLS = ['log-design'];
const PARTS = {
  lint: ['lint/**'],
  'review-guides': ['.github/review-*.md'],
  superpowers: ['skills/superpowers/**'],
};

// ---------------------------------------------------------------- small helpers

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const isBinary = (buf) => buf.includes(0);
/** Comparable form: BOM removed, CRLF -> LF (binary files compare by their bytes). */
function norm(buf) {
  if (buf === undefined || buf === null) return null;
  if (isBinary(buf)) return `\0binary:${sha(buf)}`;
  return blocks.toLf(buf.toString('utf8'));
}

function globRe(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i];
    // `**/` is zero or more whole directories, a `**` elsewhere anything (3.7.0 cycle 1: `documents/**/x.md` took in
    // `documents/development/max.md`).
    if (c === '*' && pattern[i + 1] === '*') { i += 1; if (pattern[i + 1] === '/') { i += 1; re += '(?:.*/)?'; } else re += '.*'; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}${pattern.endsWith('/') ? '.*' : ''}$`);
}
const matchesAny = (p, patterns) => patterns.some((pattern) => globRe(pattern).test(p));

function quiet(fn) {
  const saved = [console.log, console.warn];
  console.log = () => {};
  console.warn = () => {};
  try { return fn(); } finally { [console.log, console.warn] = saved; }
}

function readFileOrNull(file) {
  try { return fs.readFileSync(file); } catch { return null; }
}

/** Write LF `text` to `file` in the line endings and BOM of `like` (the file it replaces), or as rendered. */
function writeLike(file, text, like) {
  let out = text;
  if (like && !isBinary(like)) {
    const raw = like.toString('utf8');
    if (raw.includes('\r\n')) out = out.replace(/\r?\n/g, '\r\n');
    if (raw.startsWith('﻿')) out = `﻿${out}`;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, out);
}

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** git merge-file of LF texts: { clean, text }. */
function merge3(base, ours, theirs) {
  const dir = tmpDir('ai-dev-helm-merge-');
  try {
    const files = { ours: path.join(dir, 'ours'), base: path.join(dir, 'base'), theirs: path.join(dir, 'theirs') };
    fs.writeFileSync(files.ours, ours);
    fs.writeFileSync(files.base, base);
    fs.writeFileSync(files.theirs, theirs);
    const run = spawnSync('git', ['merge-file', '-p', '-L', 'product', '-L', 'old release', '-L', 'new release', files.ours, files.base, files.theirs], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: scratchGitEnv() });
    if (run.status === null || run.status < 0 || run.status > 127) throw new Error(`git merge-file failed: ${run.stderr || run.error}`);
    return { clean: run.status === 0, text: run.stdout };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Whether `now` holds the changes from release `old` to `next`: merging them in changes nothing. 3.9.0 (#256): where a
 * release rewrote most of a text, merging again into a right merge conflicts (the old lines around the product's edit
 * are gone), so the product's own text is taken back out of `now` first, and the merge made from it must be `now`.
 */
function holdsRelease(old, now, next) {
  const gives = (ours) => { const merged = merge3(old, ours, next); return merged.clean && merged.text === now; };
  if (gives(now)) return true;
  const product = merge3(next, now, old);
  return product.clean && gives(product.text);
}

// 3.11.1 (#279): a run that stopped before it recorded the release left some files merged. Merging the release in again
// put its sections there twice (or called them a conflict), so what already holds it is left as it is.
const HELD = 'kept (already holds the release)';

/** Unified diff of two LF texts (for the record of declared-out files the release changed). */
function unifiedDiff(label, before, after, context = 3) {
  const dir = tmpDir('ai-dev-helm-diff-');
  try {
    fs.writeFileSync(path.join(dir, 'a'), before || '');
    fs.writeFileSync(path.join(dir, 'b'), after || '');
    const run = spawnSync('git', ['diff', '--no-index', '--no-color', `-U${context}`, 'a', 'b'], { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: scratchGitEnv() });
    return (run.stdout || '').replace(/^diff --git a\/a b\/b\n/m, '').replace(/^--- a\/a$/m, `--- ${label} (old release)`).replace(/^\+\+\+ b\/b$/m, `+++ ${label} (new release)`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The files git tracks in the product (rule 2, utils: the product's repository, found as the user's git finds it). */
function trackedFiles(dir) {
  const run = spawnSync('git', ['ls-files', '-z'], { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return new Set(run.status === 0 ? run.stdout.split('\0').filter(Boolean) : []);
}

function backupIfUntracked(file, rel, tracked) {
  if (fs.existsSync(file) && !tracked.has(rel)) fs.copyFileSync(file, `${file}.backup.${new Date().toISOString().replace(/[-:.TZ]/g, '')}`);
}

/** Special files compared as structures: JSON parsed, with permissions.deny / allow as sets (init writes the template's
 * order, the merge sorts - 3.7.0 cycle 1). Anything else by its normalized text. */
function sameSpecial(rel, a, b) {
  if (/\.json$/.test(rel)) {
    const canon = (buf) => {
      try {
        const json = JSON.parse(norm(buf));
        if (json && json.permissions && typeof json.permissions === 'object') {
          for (const key of ['deny', 'allow']) if (Array.isArray(json.permissions[key])) json.permissions[key] = [...json.permissions[key]].sort();
        }
        return JSON.stringify(json);
      } catch { return null; }
    };
    const [x, y] = [canon(a), canon(b)];
    if (x !== null && y !== null) return x === y;
  }
  return norm(a) === norm(b);
}

/** A path from the manifest that is written under the product: relative, POSIX, no "..", not inside .git. */
function insideProject(projectDir, rel) {
  if (typeof rel !== 'string' || !rel || /^[\\/]/.test(rel) || /^[A-Za-z]:/.test(rel) || rel.includes('\\')) return false;
  const parts = rel.split('/');
  if (parts.some((p) => p === '..' || p === '.git')) return false;
  const full = path.resolve(projectDir, rel);
  return full === projectDir || full.startsWith(projectDir + path.sep);
}

function manifestPathErrors(projectDir, manifest) {
  const errors = [];
  const targets = manifest.skillTargets;
  if (targets !== undefined) {
    if (!targets || typeof targets !== 'object' || Array.isArray(targets)) errors.push('skillTargets must be an object of arrays');
    else {
      for (const [tree, list] of Object.entries(targets)) {
        if (!Array.isArray(list)) { errors.push(`skillTargets.${tree} must be an array`); continue; }
        for (const t of list) if (!insideProject(projectDir, String(t).replace(/\/$/, ''))) errors.push(`skillTargets.${tree}: "${t}" is not a relative path inside the product`);
      }
    }
  }
  for (const p of Array.isArray(manifest.pending) ? manifest.pending : []) {
    if (!p || !insideProject(projectDir, p.path)) errors.push(`pending: "${p && p.path}" is not a relative path inside the product`);
  }
  return errors;
}

// ---------------------------------------------------------------- manifest and configuration

function readManifest(dir) {
  const file = path.join(dir, MANIFEST);
  if (!fs.existsSync(file)) throw new Error(`${MANIFEST} not found in ${dir}: the harness is not installed there. Run \`npx @crearize/ai-dev-helm init\` first.`);
  try {
    const manifest = readJsonFile(file);
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('the root is not an object');
    return manifest;
  } catch (error) {
    throw new Error(`${file} could not be read: ${error.message}`);
  }
}

const TOOL_FILES = { 'claude-code': 'CLAUDE.md', codex: 'AGENTS.md', cursor: '.cursorrules' };
const TOOL_DIRS = { 'claude-code': '.claude', codex: '.codex', cursor: '.cursor' };
/** The tool a rendered path belongs to (its root rule file or its directory), or null for the files every tool shares. */
const toolOf = (rel) => Object.keys(TOOL_FILES).find((tool) => rel === TOOL_FILES[tool] || rel.startsWith(`${TOOL_DIRS[tool]}/`)) || null;

/**
 * The configuration to render (C3c): the manifest's values, overridden by arguments. A manifest written before
 * 3.7.0 has no projectName or skill list; they are inferred (CLAUDE.md's title or the directory name; the skills
 * found in the product) and reported in the plan.
 */
function resolveConfig(dir, manifest, overrides = {}) {
  const inferred = [];
  const config = {
    tools: overrides.tools || manifest.tools || ['claude-code'],
    stacks: overrides.stacks || manifest.stacks || [],
    skillScope: overrides.skillScope || manifest.skillScope || 'all',
  };
  let projectName = overrides.projectName || manifest.projectName;
  if (!projectName) {
    for (const file of Object.values(TOOL_FILES)) {
      const text = readFileOrNull(path.join(dir, file));
      const title = text && /^# (.+?) - (?:Claude Code Development Guide|Codex Development Guide|Cursor Development Rules)\s*$/m.exec(text.toString('utf8'));
      if (title) { projectName = title[1].trim(); break; }
    }
    if (!projectName) projectName = path.basename(path.resolve(dir));
    inferred.push(`projectName: "${projectName}" (inferred; record it in ${MANIFEST})`);
  }
  config.projectName = projectName;
  // 3.7.0 (C3j/C3g): workflow / apps / settings render with the product (protected branches, app globs, plugins).
  Object.assign(config, require('./workflow').extrasOf(manifest));
  // 3.7.1 (D6): apps.reason is the manifest's note, not the render's: kept out of the configuration, so a release that
  // does not know it (3.7.0 and earlier refuse unknown apps keys) renders, and the cache key does not change with it.
  if (config.apps) config.apps = Object.fromEntries(Object.entries(config.apps).filter(([key]) => key !== 'reason'));
  if (config.skillScope === 'custom') {
    let skills = overrides.skills || manifest.skills;
    if (!skills) {
      const roots = [path.join(dir, 'skills', 'project'), ...(((manifest.skillTargets || {}).project) || []).map((t) => path.join(dir, t))];
      skills = [...new Set(roots.flatMap((root) => {
        try { return fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(root, e.name, 'SKILL.md'))).map((e) => e.name); } catch { return []; }
      }))].sort();
      inferred.push(`skills: ${skills.join(', ') || '(none)'} (inferred from the product's skills; record them in ${MANIFEST})`);
    }
    config.skills = skills;
  }
  return { config, inferred };
}

function declarationErrors(manifest) {
  const errors = [...require('./workflow').extrasErrors(manifest)];
  for (const key of ['exclude', 'owned', 'seed']) {
    const list = manifest[key];
    if (list === undefined) continue;
    if (!Array.isArray(list)) { errors.push(`${key} must be an array`); continue; }
    list.forEach((item, i) => {
      if (!item || typeof item !== 'object') errors.push(`${key}[${i}] must be an object with a reason`);
      else if (typeof item.reason !== 'string' || !item.reason.trim()) errors.push(`${key}[${i}] has no reason (every declaration needs one - C3n)`);
      else if (key === 'exclude' ? !(typeof item.part === 'string' || typeof item.path === 'string') : typeof item.path !== 'string') {
        errors.push(`${key}[${i}] needs ${key === 'exclude' ? '"part" or "path"' : '"path"'}`);
      }
    });
  }
  return errors;
}

// ---------------------------------------------------------------- render, translated to the product's layout

/**
 * skillTargets (C3f): `skills/<tree>/...` of a render goes to each of the tree's targets, and the documents'
 * references to `skills/<tree>/` follow the first target, so the move is not a conflict on every upgrade.
 * Returns Map<path, { buf, origin }>.
 */
function layout(files, skillTargets, options = {}) {
  const out = new Map();
  const targets = skillTargets && typeof skillTargets === 'object' ? skillTargets : {};
  const rewrite = (buf, rel) => {
    if ((!Object.keys(targets).length && !options.reviewBudgetScript) || isBinary(buf)) return buf;
    const text = buf.toString('utf8');
    const moved = relayoutText(text, targets, rel, options);
    return moved === text ? buf : Buffer.from(moved, 'utf8');
  };
  for (const [rel, buf] of files) {
    const m = /^skills\/([^/]+)\/(.+)$/.exec(rel);
    const list = m && Array.isArray(targets[m[1]]) && targets[m[1]].length ? targets[m[1]] : null;
    if (list) for (const target of list) out.set(`${target.replace(/\/$/, '')}/${m[2]}`, { buf: rewrite(buf, rel), origin: rel });
    else out.set(rel, { buf: rewrite(buf, rel), origin: rel });
  }
  return out;
}

/**
 * The references to `skills/<tree>/` in a document (Markdown or a root rule file), read as the product's layout:
 * the tree's first target. Only a reference that starts the path is moved - `.codex/skills/project/` or an
 * already moved `.claude/skills/project/` stays - so it applies to both renders and to the product's copy alike
 * (a product that never rewrote its references is not a conflict on every upgrade - 3.7.0 4g).
 * 3.7.1 (D6): in the root rule files only, the tools' own paths `.codex/skills/<tree>/` and `.cursor/skills/<tree>/`
 * (AGENTS.md, .cursorrules) are read as the tree's target too - the one under the same tool directory when the tree
 * has one, else the first. 3.7.3 (U2): Claude's `.claude/skills/<tree>/` (CLAUDE.md) too, and a tool's directories are
 * those of TOOL_SKILL_DIRS (Codex's .agents/ as well as .codex/). And with `options.reviewBudgetScript` (the manifest's
 * reviewBudgetScript), the calls of the distributed review-budget hook read as calls of the declared file. Applying it
 * twice changes nothing.
 */
function relayoutText(text, skillTargets, rel, options = {}) {
  const targets = skillTargets && typeof skillTargets === 'object' && !Array.isArray(skillTargets) ? skillTargets : {};
  if (typeof text !== 'string' || text.startsWith('\0') || !(/\.md$/.test(rel) || blocks.ROOT_RULE_FILES.includes(rel))) return text;
  let out = text;
  const clean = (t) => t.replace(/\\/g, '/').replace(/\/+$/, '');
  for (const [tree, list] of Object.entries(targets)) {
    if (!/^[\w-]+$/.test(tree) || !Array.isArray(list) || typeof list[0] !== 'string' || !list[0]) continue;
    out = out.replace(new RegExp(`(?<![\\w./-])skills/${tree}/`, 'g'), `${clean(list[0])}/`);
    if (options.legacy || !blocks.ROOT_RULE_FILES.includes(rel)) continue;
    const places = list.filter((t) => typeof t === 'string' && t).map(clean);
    for (const tool of Object.keys(TOOL_SKILL_DIRS)) {
      out = out.replace(new RegExp(`(?<![\\w./-])\\.${tool}/skills/${tree}/`, 'g'), `${toolPlace(places, tool)}/`);
    }
  }
  if (options.legacy) return out;
  if (blocks.ROOT_RULE_FILES.includes(rel)) out = readSkillSentences(out, targets, rel);
  return require('./skill-targets').readReviewBudgetCalls(out, options.reviewBudgetScript);
}

// 3.7.2 (U1): the sentences of the root rule files that say where the skills are and that they are links to skills/
// (repaired by link-skills). A tree skillTargets declares is a real copy at its target that upgrade keeps, so these
// read as the layout too: the place is the tree's target (the one under the same tool directory when there is one, as
// for the paths), and a declared tree is said to be a copy. Exact sentences of the templates (lib/upgrade.test.js
// checks that the templates still hold them); applying it twice changes nothing.
const SKILL_TREES = ['project', 'superpowers'];
// 3.7.3 (U2): the directories each tool reads skills under, in the order a tree's target is looked for there (Codex
// reads .agents/skills as well as .codex/skills). A tree with no target under them is read at its first target.
const TOOL_SKILL_DIRS = { claude: ['.claude/'], codex: ['.codex/', '.agents/'], cursor: ['.cursor/'] };
function toolPlace(places, tool) {
  for (const dir of TOOL_SKILL_DIRS[tool]) {
    const place = places.find((t) => t.startsWith(dir));
    if (place) return place;
  }
  return places[0];
}
const linkSentence = (skill) => `If the link is missing (a new worktree, for example), run \`link-skills\` (the \`${skill}\` skill) or read \`skills/<same relative path>/SKILL.md\` directly.`;
// 3.9.0 (#256): the sentence names worktree-parallel; 3.8.0 and earlier named using-git-worktrees, which is gone. The
// old release's render and the product's copy still hold the old wording, so both are read - each kept as it is
// written, or a tree left as a link would show a change on one side of the merge only.
const LINK_SENTENCES = [linkSentence('worktree-parallel'), linkSentence('using-git-worktrees')];
const COPY_SENTENCE = 'They are copies declared in `skillTargets` (`.ai-dev-helm.json`) and kept up to date by `upgrade`. After cloning or adding a worktree, run `link-skills` there to create any missing discovery links.';
const OLD_COPY_SENTENCE = 'They are copies declared in `skillTargets` (`.ai-dev-helm.json`) and kept up to date by `upgrade` - not links, so there is nothing to re-link.';
const SKILL_SENTENCES = {
  agentsPlace: 'Located under `.codex/skills/`.',
  cursorPlace: 'Skills are installed under `.cursor/skills/` (symlink to `skills/`).',
  superpowersLink: 'read the local SKILL.md directly.',
  // 3.9.0 (#256): the one sentence of the skills block, the same in the three files; the older releases' stay above,
  // as their renders are read too.
  table: 'when a row applies, read the file before starting that work.',
};
function readSkillSentences(text, targets, rel) {
  const clean = (t) => t.replace(/\\/g, '/').replace(/\/+$/, '');
  const placeOf = (tree, tool) => {
    const list = Array.isArray(targets[tree]) ? targets[tree].filter((t) => typeof t === 'string' && t).map(clean) : [];
    return list.length ? toolPlace(list, tool) : null;
  };
  // The directories a tool's skills are under: each tree's target, or the tool's own link for a tree not declared;
  // a directory inside another listed one is left out. null when no tree is declared (the sentence stays).
  const placesFor = (tool) => {
    if (SKILL_TREES.every((tree) => !placeOf(tree, tool))) return null;
    const places = [...new Set(SKILL_TREES.map((tree) => placeOf(tree, tool) || `.${tool}/skills/${tree}`))];
    return places.filter((p) => !places.some((q) => q !== p && p.startsWith(`${q}/`))).map((p) => `\`${p}/\``).join(' and ');
  };
  const swap = (from, to) => { if (to !== null) text = text.split(from).join(to); };
  if (rel === 'AGENTS.md') {
    const places = placesFor('codex');
    swap(SKILL_SENTENCES.agentsPlace, places && `Located under ${places}.`);
  }
  const tool = { 'AGENTS.md': 'codex', '.cursorrules': 'cursor' }[rel] || 'claude';
  if (SKILL_TREES.some((tree) => placeOf(tree, tool))) swap(OLD_COPY_SENTENCE, COPY_SENTENCE);
  if (SKILL_TREES.every((tree) => placeOf(tree, tool))) {
    for (const link of LINK_SENTENCES) swap(`${SKILL_SENTENCES.table} ${link}`, `${SKILL_SENTENCES.table} ${COPY_SENTENCE}`);
  }
  if (rel === '.cursorrules') {
    const places = placesFor('cursor');
    const all = SKILL_TREES.every((tree) => placeOf(tree, 'cursor'));
    for (const link of LINK_SENTENCES) {
      swap(`${SKILL_SENTENCES.cursorPlace} ${link}`, places && (all ? `Skills are installed under ${places}. ${COPY_SENTENCE}`
        : `Skills are installed under ${places} (a tree not declared in \`skillTargets\` is a symlink to its tree under \`skills/\`). ${link}`));
    }
  }
  if (rel === 'AGENTS.md' || rel === 'CLAUDE.md') {
    for (const link of LINK_SENTENCES) {
      swap(`${SKILL_SENTENCES.superpowersLink} ${link}`, placeOf('superpowers', 'codex') ? `${SKILL_SENTENCES.superpowersLink} ${COPY_SENTENCE}` : null);
    }
  }
  return text;
}

/**
 * 3.7.1 (D6): "unchanged since the conflict". A conflict recorded by 3.7.0 hashed the content as 3.7.0 read the layout
 * (`skills/<tree>/` only, the `legacy` reading); this release hashes it in its own reading (`conflict`) and, beside it,
 * as the file holds it, read in no way (`conflictRaw`, cycle 3): a reading follows the manifest's declarations
 * (reviewBudgetScript, skillTargets), which may change between the conflict and its resolution. `conflictRaw` lists
 * every form the content was seen in while it was still the one that conflicted (cycle 4: 3.7.1 wrote a pending block
 * of a root rule file back in each run's reading; since 3.7.2 - plan C - a run leaves a pending block as it is, so a
 * conflict of this release keeps the one form it was recorded in, and the forms 3.7.1 recorded stay). A single string
 * (the first form, as cycle 3 recorded it) is read as a list of one. The content is compared in all three: `text`
 * (this reading), `legacyText` and `raw` (the file as it is).
 */
function conflictRawOf(entry) {
  const raw = entry && entry.conflictRaw;
  return (Array.isArray(raw) ? raw : [raw]).filter((h) => typeof h === 'string' && h);
}
function sameAsConflict(entry, { text, legacyText, raw }) {
  if (!entry) return false;
  if (entry.conflict && (sha(text) === entry.conflict || sha(legacyText) === entry.conflict)) return true;
  return typeof raw === 'string' && conflictRawOf(entry).includes(sha(raw));
}
/**
 * The hashes a pending conflict records. An earlier conflict keeps its hash (never re-hashed); while its content is
 * still the one that conflicted, conflictRaw gains the form this run saw it in (`raw`, the file as it is). A run
 * leaves a conflicting file or block as it is (3.7.2 plan C: a pending block of a root rule file too), so that is also
 * the form it leaves - 3.7.1 wrote a pending block back in its reading and recorded that form as well.
 */
function conflictHashes(pend, { text, legacyText, raw }) {
  const seen = pend && pend.conflict ? conflictRawOf(pend) : [];
  if (!pend || !pend.conflict || sameAsConflict(pend, { text, legacyText, raw })) {
    if (!seen.includes(sha(raw))) seen.push(sha(raw));
  }
  return { conflict: pend && pend.conflict ? pend.conflict : sha(text), ...(seen.length ? { conflictRaw: seen } : {}) };
}
/**
 * Cycle 5 (C4-H1): before any file changes, the forms this run leaves go into the conflictRaw of the conflicts already
 * pending, in the manifest as it is (nothing else in it changes). A run stopped between writing the files and
 * recording the manifest (a failed write, Ctrl+C) would otherwise leave a root rule file written in a reading no
 * hash knows, and the next run would not take it for the conflicting content. Since 3.7.2 (plan C) a run leaves a
 * pending block as it is, so this adds a form only where the record has not got it (a conflict recorded by 3.7.0).
 */
function recordConflictForms(projectDir, pendingAfter) {
  const manifest = readManifest(projectDir);
  if (!Array.isArray(manifest.pending)) return;
  let changed = false;
  for (const p of manifest.pending) {
    if (!p || typeof p.path !== 'string' || !p.conflict) continue;
    const q = pendingAfter.find((x) => x.path === p.path && (x.block || null) === (p.block || null) && x.conflict === p.conflict);
    const seen = conflictRawOf(p);
    const added = q ? conflictRawOf(q).filter((h) => !seen.includes(h)) : [];
    if (!added.length) continue;
    p.conflictRaw = [...seen, ...added];
    changed = true;
  }
  if (changed) writeJsonFile(path.join(projectDir, MANIFEST), manifest);
}

/** The layout options of a manifest: its declared review-budget file (C3h), when the declaration is valid. */
function layoutOptions(manifest) {
  return { reviewBudgetScript: declaredHooks(manifest).declared['review-budget.cjs'] };
}
/** The hash of the layout reading's input (skillTargets, the valid reviewBudgetScript) - layoutRead (U4). */
function layoutReadOf(manifest) {
  return sha(JSON.stringify([manifest.skillTargets || null, layoutOptions(manifest).reviewBudgetScript || null]));
}

/**
 * 3.7.2 (U4): a root rule file read as the layout inside its managed blocks only - each block the new release marks,
 * found as the run finds it (its markers, or in a file from before them its run of sections). The product's sections
 * outside them are its own text and are not rewritten (3.7.1 rewrote them too, and a sentence the product had written
 * about its layout lost its meaning; a hand correction was rewritten again by the next run). Returns { text, outside }:
 * `outside` lists the lines (1-based) outside the blocks that the reading would change, for the record.
 */
function relayBlocks(raw, rel, newText, relay, asIs = new Set()) {
  const regions = [];
  for (const name of blocks.BLOCK_NAMES) {
    const nb = blocks.blockOf(rel, name, newText, null);
    if (!nb || !nb.marked) continue;
    const at = blocks.blockOf(rel, name, raw, nb.body);
    if (at && !regions.some((r) => at.start < r.end && r.start < at.end)) regions.push({ ...at, asIs: asIs.has(name) });
  }
  regions.sort((a, b) => a.start - b.start);
  let text = '';
  let from = 0;
  const outside = [];
  const keep = (piece, offset) => {
    const first = raw.slice(0, offset).split('\n').length;
    piece.split('\n').forEach((line, i) => { if (relay(line, rel) !== line) outside.push(first + i); });
    text += piece;
  };
  for (const r of regions) {
    keep(raw.slice(from, r.start), from);
    text += r.asIs ? raw.slice(r.start, r.end) : relay(raw.slice(r.start, r.end), rel);
    from = r.end;
  }
  keep(raw.slice(from), from);
  return { text, outside };
}

/**
 * 3.7.1 (D6): a tool's files in the product while the manifest's tools leave the tool out - nothing reaches them
 * (no root rule file, rules, registrations), silently. Reported in --plan and the record; nothing is changed.
 */
function toolFileWarnings(projectDir, tools) {
  const out = [];
  const has = (rel) => fs.existsSync(path.join(projectDir, ...rel.split('/')));
  if (tools.includes('codex') && has('AGENTS.md')) {
    const info = fs.lstatSync(path.join(projectDir, 'AGENTS.md'));
    if (info.isFile() && info.size > 32768) out.push(`AGENTS.md is ${info.size} bytes, above the default 32 KiB Codex limit. Check project_doc_max_bytes and the instructions loaded in a fresh session.`);
  }
  const cursor = ['.cursorrules', '.cursor/rules'].filter(has);
  if (cursor.length && !tools.includes('cursor')) out.push(`${cursor.map((p) => (p === '.cursor/rules' ? '.cursor/rules/' : p)).join(' and ')} exist, but tools has no cursor: the Cursor rules are not installed or updated. Add cursor to tools (upgrade --tools <list>, then record it) when Cursor is used here.`);
  if (has('.codex') && !tools.includes('codex')) out.push('.codex/ exists, but tools has no codex: AGENTS.md, the Codex hooks and agents are not installed or updated. Add codex to tools (upgrade --tools <list>, then record it) when Codex is used here.');
  return out;
}

function excludePatterns(manifest, knownSkills) {
  const patterns = [];
  for (const item of manifest.exclude || []) {
    if (typeof item.path === 'string') patterns.push({ pattern: item.path, origin: false, reason: item.reason });
    if (typeof item.part === 'string') {
      const list = PARTS[item.part] || (knownSkills.includes(item.part) ? [`skills/project/${item.part}/**`] : null);
      if (!list) throw new Error(`exclude: unknown part "${item.part}" (known: ${[...Object.keys(PARTS), ...knownSkills].join(', ')})`);
      for (const pattern of list) patterns.push({ pattern, origin: true, reason: item.reason });
    }
  }
  return patterns;
}

// ---------------------------------------------------------------- the run

/**
 * mode: 'apply' (upgrade), 'plan' (--plan: write nothing), 'verify' (--verify: classify only).
 * Returns { exitCode, lines, record }.
 */
function runUpgrade({ dir = process.cwd(), mode = 'apply', baseDir, recordPath, resolve, overrides = {}, fetchOptions = {} } = {}) {
  const projectDir = path.resolve(dir);
  // Rule 3 (utils.gitLocationProblem): with only one of GIT_DIR / GIT_WORK_TREE, nothing is written; --plan and
  // --verify warn.
  const locationProblem = gitLocationProblem(null);
  if (locationProblem && mode === 'apply') throw new Error(gitLocationProblem(resolve ? 'upgrade --resolve' : 'upgrade'));
  const manifest = readManifest(projectDir);
  const lines = [];
  if (resolve) {
    if (mode !== 'apply') throw new Error('--resolve cannot be combined with --plan or --verify (it writes the manifest)');
    return resolvePending(projectDir, manifest, resolve, () => runUpgrade({ dir, mode: 'verify', baseDir, overrides, fetchOptions }).record.verdict);
  }

  const errors = declarationErrors(manifest);
  // C3h: gate.script / reviewBudgetScript - the product's own gate / review-budget, registered instead of the
  // distributed one, whose body is then not copied.
  const { declared, errors: declaredErrors } = declaredHooks(manifest);
  errors.push(...declaredErrors);
  if (errors.length) throw new Error(`${MANIFEST}: ${errors.join('; ')}`);
  const newVersion = render.packageVersion(PACKAGE_ROOT);
  const oldVersion = typeof manifest.version === 'string' ? manifest.version : null;
  if (!oldVersion) throw new Error(`${MANIFEST} records no version; run init --force once to record one`);
  // An older release never "upgrades" a newer install back (3.7.0 cycle 1).
  if (!render.versionAtLeast(newVersion, oldVersion)) {
    throw new Error(`this is @crearize/ai-dev-helm@${newVersion}, older than the ${oldVersion} recorded in ${MANIFEST}; run npx -y @crearize/ai-dev-helm@<${oldVersion} or later> upgrade`);
  }
  const pathErrors = manifestPathErrors(projectDir, manifest);
  if (pathErrors.length) throw new Error(`${MANIFEST}: ${pathErrors.join('; ')}`);
  const { config, inferred } = resolveConfig(projectDir, manifest, overrides);
  const warnings = toolFileWarnings(projectDir, config.tools);
  if (locationProblem) warnings.push(locationProblem);
  const layoutOpts = layoutOptions(manifest);
  const relay = (text, rel) => relayoutText(text, manifest.skillTargets, rel, layoutOpts);
  // 3.7.2 (U4): what the layout reading read, recorded by apply (layoutRead), so the first run after a declaration
  // changed names the product's text outside the blocks once.
  const layoutRead = layoutReadOf(manifest);
  const layoutChanged = manifest.layoutRead !== layoutRead;
  // 3.7.1 (D6): .gitignore never gains a link entry for a skills directory the product tracks.
  const ignoreSkips = require('./skill-targets').skippedLinkIgnores(manifest, projectDir);

  // Releases are rendered once per run (and the published ones once per version and configuration - render cache).
  const renders = new Map();
  const oldRoot = oldVersion === newVersion ? PACKAGE_ROOT : render.fetchPackage(oldVersion, { baseDir, ...fetchOptions });
  const common = render.commonConfig(config, [PACKAGE_ROOT, oldRoot]);
  const renderOf = (version) => {
    if (!renders.has(version)) {
      const files = version === newVersion ? render.renderPackage(PACKAGE_ROOT, common)
        : render.renderVersion(version, common, { baseDir, ...fetchOptions });
      renders.set(version, layout(files, manifest.skillTargets, layoutOpts));
    }
    return renders.get(version);
  };
  const next = renderOf(newVersion);
  const old = renderOf(oldVersion);
  // Check every managed skill path before the first read, write or retirement.
  // A declared destination can have a linked ancestor even when its own entry
  // is missing, and a default destination is subject to the same constraint.
  const { plainDirectory } = require('./skill-targets');
  const checked = new Set();
  for (const release of [old, next]) {
    for (const [rel, entry] of release) {
      if (!entry.origin.startsWith('skills/')) continue;
      const parent = path.posix.dirname(rel);
      if (!checked.has(parent)) {
        plainDirectory(projectDir, parent);
        checked.add(parent);
      }
      const file = fs.lstatSync(path.join(projectDir, rel), { throwIfNoEntry: false });
      if (file && (!file.isFile() || file.nlink !== 1)) throw new Error('Unsafe skill file: ' + rel);
    }
  }
  // 3.7.2 (U3): the tools this run renders that the manifest did not record (upgrade --tools added them) and of which
  // the product has none of the files the old release renders for the tool. With one there (installed while tools left
  // the tool out - toolFileWarnings), a missing file may have been deleted on purpose: told as before. Not counted:
  // the tool's root rule file (an AGENTS.md may be the product's own for other agents), the skills copies (their origin
  // is skills/<tree>/) and the settings files the tool itself or the product also writes (.claude/settings.json,
  // .codex/config.toml ...). A file the release never renders (.claude/settings.local.json, .cursor/mcp.json) is not one.
  const recordedTools = Array.isArray(manifest.tools) ? manifest.tools : ['claude-code'];
  const hasToolFiles = (tool) => [...old].some(([rel, f]) => toolOf(f.origin) === tool && f.origin !== TOOL_FILES[tool]
    && !SPECIAL_FILES.includes(f.origin) && fs.existsSync(path.join(projectDir, ...rel.split('/'))));
  const addedTools = config.tools.filter((tool) => !recordedTools.includes(tool) && !hasToolFiles(tool));
  // "merged" is judged against the release the product's copy came from: the recorded version while the product has
  // not been upgraded to this release, else the release the last upgrade came from (3.7.0 cycle 1).
  const fromVersion = oldVersion !== newVersion ? oldVersion : (manifest.upgradedFrom && manifest.upgradedFrom !== newVersion ? manifest.upgradedFrom : newVersion);
  const verifyBaseVersion = fromVersion;

  const knownSkills = [...render.knownProjectSkills(PACKAGE_ROOT), ...RETIRED_PROJECT_SKILLS];
  const excludes = excludePatterns(manifest, knownSkills);
  const owned = [...DEFAULT_OWNED, ...(manifest.owned || [])];
  const seed = [...DEFAULT_SEED, ...(manifest.seed || [])];
  const pendingList = Array.isArray(manifest.pending) ? manifest.pending.filter((p) => p && typeof p.path === 'string') : [];
  const pendingOf = (rel, block) => pendingList.find((p) => p.path === rel && (p.block || null) === (block || null));

  // owned / seed may not take a harness rule file (C3n): only templates the product fills (the default seeds) and
  // paths the release does not ship.
  const defaultSeedPatterns = DEFAULT_SEED.map((s) => s.path);
  const ruleFile = (rel) => !matchesAny(rel, defaultSeedPatterns) && !blocks.ROOT_RULE_FILES.includes(rel) ? true : blocks.ROOT_RULE_FILES.includes(rel);
  const declErrors = [];
  // Root rule files keep only their managed blocks and the special files have their own merge: a declaration over
  // them would be accepted and not honored, so it is refused (3.7.0 cycle 1).
  const undeclarable = [...new Set([MANIFEST, ...blocks.ROOT_RULE_FILES, ...SPECIAL_FILES,
    ...[...next.keys()].filter((rel) => SPECIAL_RE.some((re) => re.test(rel)))])];
  for (const [key, list] of [['exclude', (manifest.exclude || []).filter((i) => typeof i.path === 'string')], ['owned', manifest.owned || []], ['seed', manifest.seed || []]]) {
    for (const item of list) {
      const hits = undeclarable.filter((rel) => globRe(item.path).test(rel));
      if (hits.length) declErrors.push(`${key} "${item.path}" covers ${hits.join(', ')}, which cannot be declared (root rule files keep only their managed blocks - put product text outside them; settings and hook registrations have their own merge)`);
    }
  }
  for (const [key, list] of [['owned', manifest.owned || []], ['seed', manifest.seed || []]]) {
    for (const item of list) {
      const hits = [...next.keys()].filter((rel) => globRe(item.path).test(rel) && ruleFile(rel));
      if (hits.length) declErrors.push(`${key} "${item.path}" covers harness rule files (${hits.slice(0, 3).join(', ')}${hits.length > 3 ? ', ...' : ''}); put product content in documents/development/project/ or an ai-dev-helm:local block instead, or exclude the part with a reason`);
    }
  }
  // 3.11.0 (#270): a skill the Design Gate calls stays as long as the gate does. An exclude that names it is refused;
  // a wide one (skills/project/**), which older releases accepted, does not reach it, and that is told.
  const excludeOf = (rel, origin) => excludes.find((e) => globRe(e.pattern).test(e.origin ? origin : rel));
  const gate = [...next].find(([, file]) => file.origin === 'skills/superpowers/brainstorming/SKILL.md');
  const gateSkills = gate && !excludeOf(gate[0], gate[1].origin) ? require('./init').GATE_SKILLS : [];
  const gateSkillOf = (origin) => gateSkills.find((name) => origin.startsWith(`skills/project/${name}/`));
  const reaching = new Map();
  for (const [rel, { origin }] of next) {
    const name = gateSkillOf(origin);
    if (name) for (const e of excludes) if (globRe(e.pattern).test(e.origin ? origin : rel)) reaching.set(e.pattern, name);
  }
  for (const [pattern, name] of reaching) {
    if (pattern.includes(name)) declErrors.push(`exclude covers the skill ${name}: the Design Gate (brainstorming) calls it. Remove that declaration, or exclude the superpowers skills as well`);
    else warnings.push(`exclude "${pattern}" leaves ${name} in: the Design Gate (brainstorming) calls that skill. The rest of the declaration holds`);
  }
  if (declErrors.length) throw new Error(`${MANIFEST}: ${declErrors.join('; ')}`);

  const declaredOut = (rel, origin) => {
    const ex = gateSkillOf(origin) ? null : excludeOf(rel, origin);
    if (ex) return { kind: 'exclude', reason: ex.reason };
    const ow = owned.find((o) => globRe(o.path).test(rel));
    if (ow) return { kind: 'owned', reason: ow.reason };
    return null;
  };
  const seedOf = (rel) => seed.find((s) => globRe(s.path).test(rel)) || null;

  const tracked = trackedFiles(projectDir);
  const actions = [];
  const writes = [];
  const deletes = [];
  const newPending = [];
  const declaredChanges = [];
  const note = (action, rel, detail) => actions.push({ action, path: rel, ...(detail ? { detail } : {}) });

  // ---- 1. hook bodies that conflict keep their registrations (body and registration never drift apart).
  const keepHooks = { claude: new Set(), codex: new Set(), cursor: new Set() };
  const all = [...new Set([...old.keys(), ...next.keys()])].sort();
  const isSpecial = (rel) => SPECIAL_RE.some((re) => re.test(rel));

  // ---- 2. files
  const hookBodiesMissing = [];
  const copiesStillCalled = distributedCopiesCalled({
    claude: readJson(path.join(projectDir, '.claude', 'settings.json')),
    codex: readJson(path.join(projectDir, '.codex', 'hooks.json')),
  }, declared, config.tools.includes('claude-code') ? ['claude'] : []);
  for (const rel of all) {
    if (rel === MANIFEST || isSpecial(rel) || blocks.ROOT_RULE_FILES.includes(rel)) continue;
    // A pending file is compared with the release its conflict came from (baseVersion), until it merges cleanly:
    // it is never dropped from pending without its content holding the release's changes (3.7.0 cycle 1).
    const pend = pendingOf(rel);
    const baseVersion = pend && pend.baseVersion ? pend.baseVersion : oldVersion;
    const o = pend && pend.baseVersion && pend.baseVersion !== oldVersion ? renderOf(pend.baseVersion).get(rel) : old.get(rel);
    const n = next.get(rel);
    if (!n && !o) continue;
    const origin = (n || o).origin;
    const file = path.join(projectDir, ...rel.split('/'));
    const aBuf = readFileOrNull(file);
    // The product's own references to skills/<tree>/ read as its layout, as both renders do (C3f).
    const rawA = norm(aBuf);
    const [on, nn, an] = [o ? norm(o.buf) : null, n ? norm(n.buf) : null, relay(rawA, rel)];
    // 3.7.1 (D6): a copy equal to the release only once read as the layout (skillTargets, reviewBudgetScript) is
    // written in that form, so the product's text says what the layout means.
    const relaid = rawA !== null && rawA !== an;
    // What a conflict records (a conflicting file is not written: the file keeps rawA).
    const hashesOf = () => ({ text: an, legacyText: relayoutText(rawA, manifest.skillTargets, rel, { legacy: true }), raw: rawA });
    const keepHeld = () => {
      if (relaid) writes.push({ file, rel, text: an, like: aBuf });
      note(relaid ? 'references read as the layout' : HELD, rel);
    };
    const out = declaredOut(rel, origin);
    if (out) {
      if (on !== nn) declaredChanges.push({ path: rel, ...out, diff: on && nn && !on.startsWith('\0') ? unifiedDiff(rel, on, nn) : `${on === null ? 'added' : nn === null ? 'removed' : 'changed'} in the new release` });
      note(`declared-out (${out.kind})`, rel);
      continue;
    }
    const sd = seedOf(rel);
    if (sd) {
      if (an === null && n) { writes.push({ file, rel, buf: n.buf }); note('seed (created)', rel); }
      else if (on !== nn) declaredChanges.push({ path: rel, kind: 'seed', reason: sd.reason, diff: on && nn ? unifiedDiff(rel, on, nn) : 'changed in the new release' });
      continue;
    }
    const hook = HOOK_BODY_RE.exec(rel);
    if (!n) {
      // Gone from the distribution (removed or moved): removed when the product never changed it.
      if (an === null) continue;
      if (an === on) { deletes.push({ file, rel }); note('removed (gone from the release)', rel); }
      else note('kept (gone from the release, edited by the product)', rel);
      continue;
    }
    if (hook && declared[hook[2]] && !copiesStillCalled.has(rel)) {
      // C3h: the product declares its own file for this hook; the distributed body is not copied - unless a
      // registration upgrade leaves as it is (Codex) still runs it (cycle 1): then it is updated as any hook body.
      note(`declared-out (${hook[2] === 'quality-gate.cjs' ? 'gate.script' : 'reviewBudgetScript'}: ${declared[hook[2]]})`, rel);
      continue;
    }
    if (hook) {
      if (an === null) { hookBodiesMissing.push({ rel, file, n, tool: hook[1], name: hook[2] }); continue; }
      if (an === nn) { note('up to date', rel); continue; }
      if (an === on) { writes.push({ file, rel, buf: n.buf, like: aBuf }); note('replaced', rel); continue; }
      // A hook body is never three-way merged: a hand-edited copy is a conflict, and its registration stays.
      keepHooks[hook[1]].add(hook[2]);
      writes.push({ file: `${file}${NEW_SUFFIX}`, rel: `${rel}${NEW_SUFFIX}`, buf: n.buf, raw: true });
      newPending.push({ path: rel, baseVersion, ...conflictHashes(pend, hashesOf()) });
      note('conflict (hook body edited; registration left as it is)', rel);
      continue;
    }
    // 3.7.0 (C3k): the product's ai-dev-helm:local blocks (in neither release) sit out of the merge and go back
    // under the same place afterwards.
    const local = an !== null && LOCAL_BLOCK_RE.test(rel) && !localBlocks.mentions(on) && !localBlocks.mentions(nn) ? localBlocks.extract(an) : null;
    if (local) {
      const as = local.text;
      const putBack = (text, action) => {
        const r = localBlocks.restore(text, local.blocks);
        writes.push({ file, rel, text: r.text, like: aBuf });
        note(r.moved.length ? `${action}; local block not back after its line - check it: ${r.moved.map((m) => (m.includes('(end of the section') ? m : `${m} (heading gone from the release: end of the file)`)).join('; ')}` : `${action} (local blocks kept)`, rel);
      };
      if (as === nn) { if (relaid) putBack(nn, 'references read as the layout'); else note('up to date (local blocks kept)', rel); continue; }
      if (on !== null && as === on) { putBack(nn, 'replaced'); continue; }
      if (on !== null && on === nn) { note('kept (product changes; the release did not change it)', rel); continue; }
      if (!pend && on !== null && holdsRelease(on, as, nn)) { keepHeld(); continue; }
      const mergedLocal = merge3(on === null ? '' : on, as, nn);
      if (mergedLocal.clean) { putBack(mergedLocal.text, 'merged'); continue; }
      writes.push({ file: `${file}${NEW_SUFFIX}`, rel: `${rel}${NEW_SUFFIX}`, buf: n.buf, raw: true });
      newPending.push({ path: rel, baseVersion, ...conflictHashes(pend, hashesOf()) });
      note('conflict', rel);
      continue;
    }
    if (an === null) {
      writes.push({ file, rel, buf: n.buf });
      // 3.7.2 (U3): a file of a tool this run added to tools was never installed - not deleted by the product.
      const why = !o ? 'new in the release' : addedTools.includes(toolOf(origin)) ? 'new for the tool added to tools'
        : 'the product had deleted it; exclude it with a reason to keep it out';
      note(`added (${why})`, rel);
      continue;
    }
    if (an === nn) {
      if (relaid) { writes.push({ file, rel, buf: n.buf, like: aBuf }); note('references read as the layout', rel); } else note('up to date', rel);
      continue;
    }
    if (on !== null && an === on) { writes.push({ file, rel, buf: n.buf, like: aBuf }); note('replaced', rel); continue; }
    if (on !== null && on === nn) { note('kept (product changes; the release did not change it)', rel); continue; }
    if (an.startsWith('\0') || nn.startsWith('\0')) {
      writes.push({ file: `${file}${NEW_SUFFIX}`, rel: `${rel}${NEW_SUFFIX}`, buf: n.buf, raw: true });
      newPending.push({ path: rel, baseVersion, ...conflictHashes(pend, hashesOf()) });
      note('conflict (binary)', rel);
      continue;
    }
    if (!pend && on !== null && holdsRelease(on, an, nn)) { keepHeld(); continue; }
    const merged = merge3(on === null ? '' : on, an, nn);
    if (merged.clean) { writes.push({ file, rel, text: merged.text, like: aBuf }); note('merged', rel); continue; }
    writes.push({ file: `${file}${NEW_SUFFIX}`, rel: `${rel}${NEW_SUFFIX}`, buf: n.buf, raw: true });
    newPending.push({ path: rel, baseVersion, ...conflictHashes(pend, hashesOf()) });
    note('conflict', rel);
  }

  // ---- 3. root rule files: only the managed blocks (C3d)
  for (const rel of blocks.ROOT_RULE_FILES) {
    const n = next.get(rel);
    if (!n) continue;
    const file = path.join(projectDir, rel);
    const aBuf = readFileOrNull(file);
    if (aBuf === null) { writes.push({ file, rel, buf: n.buf }); note('added', rel); continue; }
    const o = old.get(rel);
    const nText = norm(n.buf);
    const oText = o ? norm(o.buf) : '';
    const raw = norm(aBuf);
    // 3.7.2 (U4): read as the layout inside the managed blocks only; the product's sections stay as it wrote them.
    const inBlocks = relayBlocks(raw, rel, nText, relay);
    let text = inBlocks.text;
    const legacyText = relayoutText(raw, manifest.skillTargets, rel, { legacy: true });
    // 3.7.2 (plan C - the 3.7.1 Q5-M1 path, C1-M3 of the quality-check): a block left pending is not rewritten - as a
    // conflicting file is not - so the content that conflicted keeps the one form its conflict recorded (conflictRaw):
    // neither a later declaration (a run used to write the block back in its reading, a form only that run's manifest
    // knew) nor a run cut short gives it another, and any manifest that has the conflict pending refuses the content
    // left unmerged. Its region goes back to the file's own text (read as the layout above for the comparisons only).
    const keptAsIs = [];
    const keepAsIs = (name, nbBody, ab) => {
      keptAsIs.push({ name, nbBody });
      const was = blocks.blockOf(rel, name, raw, nbBody);
      if (!ab || !was) return;
      const own = raw.slice(was.start, was.end);
      if (text.slice(ab.start, ab.end) === relay(own, rel)) text = text.slice(0, ab.start) + own + text.slice(ab.end);
    };
    // A conflicting block, recorded (conflictHashes): the file keeps the block as it is (keepAsIs), so the forms this
    // run sees and leaves are both the file's own (rb), compared in this reading too (ab).
    const blockPending = (pend, name, ab, baseVersion) => {
      if (pend && (!pend.conflict || !ab)) return pend;
      const lb = ab && blocks.blockOf(rel, name, legacyText, ab.body);
      const rb = ab && blocks.blockOf(rel, name, raw, ab.body);
      const hashes = ab ? conflictHashes(pend, { text: ab.body, legacyText: lb ? lb.body : ab.body, raw: rb ? rb.body : ab.body }) : {};
      return pend ? { ...pend, ...hashes } : { path: rel, block: name, baseVersion, ...hashes };
    };
    // 3.7.1 (D6): references read as the layout (the tools' skill paths, reviewBudgetScript) are written in that form
    // (3.7.2 U4: inside the managed blocks; plan C: not inside a pending one - noted after the blocks are known).
    const relayNoteAt = actions.length;
    let changed = text !== raw;
    for (const name of blocks.BLOCK_NAMES) {
      const nb = blocks.blockOf(rel, name, nText, null);
      if (!nb || !nb.marked) continue;
      const pend = pendingOf(rel, name);
      const blockBaseVersion = pend && pend.baseVersion ? pend.baseVersion : oldVersion;
      const baseFile = blockBaseVersion !== oldVersion ? renderOf(blockBaseVersion).get(rel) : o;
      const ob = blocks.blockOf(rel, name, baseFile ? norm(baseFile.buf) : '', nb.body);
      const ab = blocks.blockOf(rel, name, text, nb.body);
      const unwrapped = ab && !ab.marked;
      if (!ab || (unwrapped && ob && !ob.marked && ab.headings.join('\n') !== ob.headings.join('\n'))
        || (unwrapped && ob && ob.marked)) {
        if (name === 'runtime' && !ab) {
          // The runtime block was always appended at the end (updateRuntimeInstructions); keep doing so.
          text = `${text.trimEnd()}\n\n${blocks.marker(name, 'start')}\n${nb.body}${blocks.marker(name, 'end')}\n`;
          changed = true;
          note(`block ${name} added`, rel);
          continue;
        }
        newPending.push(blockPending(pend, name, ab, blockBaseVersion));
        keepAsIs(name, nb.body, ab);
        note(`block ${name} pending (its sections were not found as one run; wrap them in ${blocks.marker(name, 'start')} ... ${blocks.marker(name, 'end')} by hand once, then upgrade --resolve ${rel}#${name})`, rel);
        continue;
      }
      const base = ob ? ob.body : '';
      let body;
      if (ab.body === nb.body) body = nb.body;
      else if (ab.body === base) body = nb.body;
      else if (base === nb.body) body = ab.body;
      else if (!pend && ob && holdsRelease(base, ab.body, nb.body)) {
        body = ab.body;
        if (!unwrapped) note(`block ${name} ${HELD}`, rel);
      } else {
        const merged = merge3(base, ab.body, nb.body);
        if (!merged.clean) {
          newPending.push(blockPending(pend, name, ab, blockBaseVersion));
          keepAsIs(name, nb.body, ab);
          writes.push({ file: `${file}${NEW_SUFFIX}`, rel: `${rel}${NEW_SUFFIX}`, buf: n.buf, raw: true });
          note(`block ${name} conflict (see ${rel}${NEW_SUFFIX})`, rel);
          continue;
        }
        body = merged.text;
      }
      if (body !== ab.body || unwrapped) {
        text = blocks.replaceBlock(text, name, ab, body);
        changed = true;
        note(`block ${name} ${unwrapped ? 'wrapped and ' : ''}${body === nb.body ? 'updated' : 'merged'}`, rel);
      }
    }
    // Plan C, checked before writing: every pending block is in the text as the file had it - the same body (what its
    // conflict hashes) and the same markers. If one is not (found differently in the two, say), the file is not written
    // at all: kept, not rewritten.
    const sameAsWas = ({ name, nbBody }) => {
      const now = blocks.blockOf(rel, name, text, nbBody);
      const was = blocks.blockOf(rel, name, raw, nbBody);
      return now && was ? now.body === was.body && now.marked === was.marked : !now && !was;
    };
    // Not met (not seen with any real input - a guard): the run writes nothing at all, rather than leave the other blocks
    // of the file unwritten while the manifest moves on to this release (the 3.7.2 quality-check, cycle 9).
    if (mode !== 'verify' && keptAsIs.length > 0 && text !== raw && !keptAsIs.every(sameAsWas)) {
      throw new Error(`${rel}: the pending block ${keptAsIs.map((k) => k.name).join(', ')} could not be kept as it is, so nothing was written (a guard of upgrade: report it with the file).`);
    }
    changed = text !== raw;
    if (relayBlocks(raw, rel, nText, relay, new Set(keptAsIs.map((k) => k.name))).text !== raw) actions.splice(relayNoteAt, 0, { action: 'references read as the layout', path: rel });
    if (changed) writes.push({ file, rel, text, like: aBuf, backupUntracked: true });
    // 3.7.2 (U4): named by a run whose update PR has the file to look at or whose reading changed - a run that writes
    // the file (apply, and --plan for what it would write), one that leaves a conflict of the file pending (merged by
    // hand in that PR), or one whose layout declaration differs from the one the last apply read (layoutRead: the first
    // run after a declaration, which may change no block). Not --verify, nor a run that leaves the file as it is under
    // the same declaration, so the product is not told the same on every run (3.7.2 quality-check). The lines are
    // those of the file as this run leaves it (the blocks before them may have changed in length): as written when
    // apply writes it, else the file as it is. The product's text outside the blocks is the same.
    const named = mode !== 'verify' && (changed || layoutChanged || newPending.some((p) => p.path === rel));
    const asWritten = mode === 'apply' && changed;
    const outside = !named ? [] : asWritten ? relayBlocks(text, rel, nText, relay).outside : inBlocks.outside;
    if (outside.length) warnings.push(`${rel} line ${outside.join(', ')}${asWritten ? ' (as written)' : ''}: the product's text outside the managed blocks has references the layout reads (skillTargets / reviewBudgetScript). upgrade does not rewrite it - check that it says what the product means.`);
    // 3.7.2 (cycle 9 of the quality-check): inside the managed blocks the reading also rewrites lines the product added
    // (kept by a merge, a note of its own). The verification counts such a block as up to date, so the update PR would
    // not look at it: a line the file is written with that neither the release nor the file before had is one of them.
    if (changed && mode !== 'verify') {
      const known = new Set([...nText.split('\n'), ...raw.split('\n')]);
      const rewritten = text.split('\n').map((line, i) => (line.trim() && !known.has(line) ? i + 1 : 0)).filter(Boolean);
      if (rewritten.length) warnings.push(`${rel} line ${rewritten.join(', ')} (${mode === 'apply' ? 'as written' : 'as it would be written'}): lines of the product's own inside the managed blocks, read as the layout (skillTargets / reviewBudgetScript) - the release has no such line. Check in the update PR that they say what the product means.`);
    }
  }

  // ---- 4. files with their own merge, re-applied on a scratch copy (the plan shows them without writing)
  const scratch = tmpDir('ai-dev-helm-upgrade-special-');
  const specialChanges = [];
  const replacedRegistrations = [];
  try {
    for (const rel of SPECIAL_FILES) {
      const src = path.join(projectDir, rel);
      if (fs.existsSync(src)) { fs.mkdirSync(path.dirname(path.join(scratch, rel)), { recursive: true }); fs.copyFileSync(src, path.join(scratch, rel)); }
    }
    if (fs.existsSync(path.join(projectDir, '.codex', 'agents'))) fs.cpSync(path.join(projectDir, '.codex', 'agents'), path.join(scratch, '.codex', 'agents'), { recursive: true });
    inScratch(scratch, () => applySpecials(scratch, config, next, manifest, keepHooks, replacedRegistrations, declared, ignoreSkips, warnings));
    const scratchFiles = render.collectTree(scratch);
    for (const [rel, buf] of scratchFiles) {
      if (/\.backup\.\d+$/.test(rel)) continue;
      const before = readFileOrNull(path.join(projectDir, rel));
      if (before === null || !sameSpecial(rel, before, buf)) {
        specialChanges.push(rel);
        // 3.11.1 (#279): its characters are lost in the reading, so a copy is kept, also of a file git tracks.
        const lossy = before !== null && /\.json$/.test(rel) && !isUtf8(before);
        if (lossy) warnings.push(`ACTION REQUIRED: ${rel} is not UTF-8, so some of its characters ${mode === 'apply' ? 'were' : 'would be'} lost. Put them back from the copy beside it (${rel}.backup.<time>), and save it as UTF-8.`);
        writes.push({ file: path.join(projectDir, rel), rel, buf, raw: true, backupUntracked: true, backupAlways: lossy });
        note(before === null ? 'added' : 'merged (own merge)', rel);
      }
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  for (const command of replacedRegistrations) note('hand-edited registration replaced', '.claude/settings.json', command.slice(0, 120));
  for (const warning of duplicateRisks(projectDir, declared)) note('possible duplicate registration (a product hook on the same tools as the harness gate / review-budget; check it is not a second gate)', warning.file, warning.command.slice(0, 120));
  // 3.7.3 (C1): a product's own Codex gate registration in the 3.3.0 wrapper (fail-open) stays as it is - warned of,
  // with the fail-closed command for its place in the record (too long for the warning). Codex keys a hook's trust by
  // its position, so the fix is the command in place, never a removal (44-1).
  const codexGateFixes = ownFailOpenCodexGates(readJson(path.join(projectDir, '.codex', 'hooks.json')), declared);
  for (const own of codexGateFixes) {
    warnings.push(`.codex/hooks.json ${own.at} runs ${own.path} through the 3.3.0 wrapper, which lets the command through when the gate cannot run (git missing, the file missing, a crash). upgrade does not change a registration the product wrote. To stop the command instead, replace this command in place with the fail-closed wrapper of the same file (the record of --record has it; keep its position: Codex keys the trust of the hooks after it by their position), then trust it again in Codex (harness-hooks.md, Codex のフックの信頼).`);
  }

  // 3.11.1 (#279): the byte order mark of a file stays as the product has it, but Codex reads hooks.json strictly.
  if (config.tools.includes('codex') && hasBom(path.join(projectDir, '.codex', 'hooks.json'))) {
    warnings.push('.codex/hooks.json starts with a byte order mark: Codex cannot read it, so none of its hooks run. Save it as UTF-8 without one (upgrade leaves the mark as it is).');
  }

  // ---- 5. hook bodies the product does not have: added only where a registration runs the distributed copy
  const registrations = registrationTargets(projectDir, writes, declared);
  for (const item of hookBodiesMissing) {
    const runsHere = (registrations[item.tool] || []).some((c) => c.dir === item.tool && c.file === item.name);
    // A Cursor copy is rendered only for a Cursor-only product, whose Cursor wrapper runs it (3.7.1, D4).
    if ((item.tool === 'claude' && config.tools.includes('claude-code')) || (item.tool === 'cursor' && config.tools.includes('cursor'))) {
      writes.push({ file: item.file, rel: item.rel, buf: item.n.buf });
      note('added (hook body)', item.rel);
    } else if (runsHere) {
      writes.push({ file: item.file, rel: item.rel, buf: item.n.buf });
      note('added (hook body)', item.rel);
      // 3.7.3 (C2, 44-2): Codex's gate registration stops every command where its file is missing - and Codex reads
      // the main checkout's hooks.json in a linked worktree too.
      if (item.tool === 'codex' && item.name === 'quality-gate.cjs') {
        warnings.push(`${item.rel} is new here: Codex's gate registration stops every shell command where this file is missing - on branches cut before this change and in linked worktrees once the main checkout has it. Merge main into those branches, from outside Codex, before using Codex there.`);
      }
    } else {
      note('not added (the registrations run another copy; checked by --verify)', item.rel);
    }
  }

  // ---- 6. plan / apply
  const pendingAfter = dedupePending(newPending);
  // 3.7.3 (U1): where the release's executable scripts go in the product (not those a declaration leaves out).
  const executables = new Set([...next].filter(([rel, f]) => EXECUTABLE_FILES.includes(f.origin) && !declaredOut(rel, f.origin)).map(([rel]) => rel));
  if (mode === 'apply') {
    // Inspect actual planned destinations as well as the render. In particular
    // a conflict writes to a sibling file which is not part of either release.
    const stale = [...new Set(pendingList.map((p) => p.path))]
      .filter((rel) => !pendingAfter.some((q) => q.path === rel))
      .map((rel) => ({ rel: rel + NEW_SUFFIX, file: path.join(projectDir, ...rel.split('/')) + NEW_SUFFIX }));
    for (const { rel, file } of [...writes, ...deletes, ...stale]) {
      const parent = path.posix.dirname(rel);
      if (parent !== '.' && !checked.has(parent)) {
        plainDirectory(projectDir, parent);
        checked.add(parent);
      }
      const current = fs.lstatSync(file, { throwIfNoEntry: false });
      if (current && (!current.isFile() || current.nlink !== 1)) throw new Error('Unsafe upgrade destination: ' + rel);
    }
    recordConflictForms(projectDir, pendingAfter);
    for (const w of writes) applyWrite(w, tracked);
    // 3.7.3 (U1): the release's executable scripts are made executable where they are (POSIX; Windows has no mode
    // bits) - those this run wrote and those already in place (3.7.0-3.7.2 wrote new copies 0644), or a file added with
    // git add --chmod=+x would show a mode change that the next git add -A reverts. A file that is itself a link is left
    // as it is (a linked folder on the way is followed, as the writes follow it); the index is not changed. A file the
    // run cannot change (on POSIX one another user owns: EPERM) is warned of, and the run goes on.
    if (process.platform !== 'win32') {
      const failed = [];
      for (const rel of executables) {
        const file = path.join(projectDir, ...rel.split('/'));
        try {
          const stat = fs.lstatSync(file, { throwIfNoEntry: false });
          if (stat && stat.isFile() && (stat.mode & 0o111) !== 0o111) fs.chmodSync(file, stat.mode | 0o111);
        } catch (e) {
          failed.push({ rel, code: e.code || e.message });
        }
      }
      if (failed.length) warnings.push(`${failed.length} file(s) the release ships as executable could not be made executable (${[...new Set(failed.map((f) => f.code))].join(', ')}): ${failed.map((f) => f.rel).sort().join(', ')}. The run went on; make them executable yourself (chmod +x)`);
    }
    for (const d of deletes) fs.rmSync(d.file, { force: true });
    removeEmptySkillDirs(projectDir, deletes.map((d) => d.rel), manifest.skillTargets);
    // A .new left from a resolved conflict is stale.
    for (const { file } of stale) fs.rmSync(file, { force: true });
  }
  // 3.7.2 (U2): a file written where git ignores it (and does not track it) is not in a fresh checkout: the harness
  // would be missing there. Warned of (after the run's own .gitignore merge); nothing is stopped.
  if (mode !== 'verify') {
    const ignored = require('./utils').gitIgnoredPaths(projectDir, writes.map((w) => w.rel).filter((rel) => !rel.endsWith(NEW_SUFFIX)));
    if (ignored.length) warnings.push(`${ignored.length} file(s) ${mode === 'plan' ? 'to be written' : 'written'} where git ignores them and does not track them (a fresh checkout will not have them; track them with git add -f, or change the ignore rule): ${ignored.join(', ')}`);
  }
  const notExecutable = executableWarning(projectDir, executables, writes, mode);
  if (notExecutable) warnings.push(notExecutable);

  // Links are checkout-local. Never create them in a render cache or on --plan / --verify.
  const links = require('./link-skills').linkSkills({ dir: projectDir, tools: config.tools, manifest, dryRun: mode !== 'apply' });
  for (const { path: rel, removed } of links.setAside) {
    if (removed) note('removed (the old skill link, left by a stopped run)', rel);
    else warnings.push(`${rel}: the old skill link, left by a run that was stopped. ${mode === 'apply' ? 'Once the links are in place, upgrade or link-skills removes it' : 'upgrade (or link-skills) removes it'}.`);
  }
  if (mode !== 'verify') {
    for (const rel of links.changes) note('link skill', rel);
    for (const p of links.problems) warnings.push(p.path + ': ' + p.why + ' (check skillTargets and run link-skills here)');
  }
  // ---- 7. verify (C3n): after applying, or on its own
  let verdict = null;
  if (mode !== 'plan') {
    const base = renderOf(verifyBaseVersion);
    verdict = verifyInstall({ projectDir, config, manifest, next, base, baseIsNew: verifyBaseVersion === newVersion, declaredOut, seedOf, pending: mode === 'apply' ? pendingAfter : pendingList, keepHooks, ignoreSkips });
    verdict.missing.push(...links.problems);
    // --resolve records for the release the manifest names: after this run, or already.
    for (const m of verdict.missing) if (m.lacks && (mode === 'apply' || oldVersion === newVersion) && !notAnEdit(m.lacks)) m.resolvable = true;
    if (mode === 'verify') {
      for (const rel of links.changes) verdict.missing.push({ path: rel, why: 'skill link missing or outdated in this checkout (run link-skills)' });
    }
  }

  if (mode === 'apply') {
    writeManifest(projectDir, manifest, {
      version: newVersion,
      upgradedFrom: oldVersion !== newVersion ? oldVersion : manifest.upgradedFrom,
      projectName: config.projectName,
      tools: config.tools,
      stacks: config.stacks,
      skillScope: config.skillScope,
      skills: config.skillScope === 'custom' ? config.skills : manifest.skills,
      pending: pendingAfter,
      complete: verdict.missing.length === 0 && pendingAfter.length === 0,
      next,
      layoutRead,
    });
  }

  const record = { mode, from: oldVersion, to: newVersion, inferred, warnings, actions, declaredChanges, pending: mode === 'verify' ? pendingList : pendingAfter, verdict, codexGateFixes, notice: mode === 'plan' ? '' : require('./verify/ledger').ledgerNotice(projectDir) };
  lines.push(...formatRecord(record));
  if (recordPath) fs.writeFileSync(path.resolve(recordPath), `${formatRecord(record, { markdown: true }).join('\n')}\n`, 'utf8');
  const failed = verdict && (verdict.missing.length > 0 || record.pending.length > 0);
  return { exitCode: failed ? 1 : 0, lines, record };
}

/**
 * 3.7.3 (U1): the release's executable scripts (`rels`, product paths) that git does not have as executable - tracked
 * as 100644 (a checkout with core.fileMode=false, every Windows one, adds a new file so), or (not --verify) there or
 * to be written and not added yet. upgrade never changes the product's index (git update-index --chmod would also
 * stage the file's content): it names them with the `git --literal-pathspecs add --chmod=+x` that fixes them (a command
 * to run as printed only when every path is plain - plainPath; else the paths and how to add each). A file git ignores is told
 * by the ignore warning; outside a repository (or without git) nothing is said.
 */
function executableWarning(projectDir, rels, writes, mode) {
  const written = new Set(mode === 'plan' ? writes.map((w) => w.rel) : []);
  const present = [...rels].filter((rel) => written.has(rel) || fs.existsSync(path.join(projectDir, ...rel.split('/')))).sort();
  if (!present.length) return null;
  const run = spawnSync('git', ['ls-files', '-s', '-z', '--', ...present], { cwd: projectDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60000, env: { ...process.env, GIT_LITERAL_PATHSPECS: '1' } }); // rule 2 (utils): the product's repository
  if (run.error || run.status !== 0) return null;
  const modes = new Map(run.stdout.split('\0').filter(Boolean).map((entry) => [entry.slice(entry.indexOf('\t') + 1), entry.split(' ')[0]]));
  const added = present.filter((rel) => !modes.has(rel));
  const ignored = mode === 'verify' || !added.length ? [] : require('./utils').gitIgnoredPaths(projectDir, added);
  const list = present.filter((rel) => modes.get(rel) === '100644' || (mode !== 'verify' && !modes.has(rel) && !ignored.includes(rel)));
  if (!list.length) return null;
  const how = list.every(plainPath)
    ? `add them with git --literal-pathspecs add --chmod=+x -- ${list.join(' ')}`
    : 'add each one with git --literal-pathspecs add --chmod=+x -- <path>, the path quoted by the rules of your shell (no command is printed: a path holds characters a shell or git would read)';
  return `${list.length} file(s) the release ships as executable are not executable in git (100644${mode === 'verify' ? '' : ', or new and not added yet'}): ${list.join(', ')}. upgrade does not change the index; ${how}`;
}

/**
 * Whether a path can go into the command a warning prints as it is: ASCII letters, digits and `._-/@+` only, not
 * starting with `-`, `@` or `/`. A declared target is the product's own text, and no quoting reads the same in sh and
 * PowerShell (a quote in the path ends it in one of them, and `$(...)` then runs); git would read `[`, `*` or a leading
 * `:` as a pattern (the command also says --literal-pathspecs). Other paths are listed without a command.
 */
function plainPath(rel) {
  return /^[A-Za-z0-9_.+][A-Za-z0-9_./@+-]*$/.test(rel);
}

/** Whether every line of `release` is in `product`, in order (the product only added lines). */
function keepsAllLines(release, product) {
  const want = release.split('\n');
  const have = product.split('\n');
  let i = 0;
  for (const line of have) if (i < want.length && line === want[i]) i += 1;
  return i === want.length;
}

/**
 * 3.9.0 (#256): the folders a run emptied by removing files the release dropped (`rels`, product paths) - a skill gone
 * from the distribution left its empty `<name>/` behind. Only strictly inside a skill tree: `skills/<tree>` and the
 * declared targets, whose own directories stay (one may lie inside another tree's: .claude/skills/superpowers).
 * A folder that still holds anything stays, and nothing is removed at or beyond a link (its files are elsewhere).
 */
function removeEmptySkillDirs(projectDir, rels, skillTargets) {
  const declared = skillTargets && typeof skillTargets === 'object' && !Array.isArray(skillTargets) ? Object.values(skillTargets).filter(Array.isArray).flat() : [];
  const roots = new Set([...SKILL_TREES.map((tree) => `skills/${tree}`),
    ...declared.filter((t) => typeof t === 'string' && t).map((t) => t.replace(/\\/g, '/').replace(/\/+$/, ''))]);
  const linked = (rel) => rel.split('/').some((_, i, parts) => {
    const stat = fs.lstatSync(path.join(projectDir, ...parts.slice(0, i + 1)), { throwIfNoEntry: false });
    return !!stat && stat.isSymbolicLink();
  });
  for (const rel of rels) {
    if (![...roots].some((root) => rel.startsWith(`${root}/`))) continue;
    for (let dir = path.posix.dirname(rel); dir !== '.' && !roots.has(dir) && !linked(dir); dir = path.posix.dirname(dir)) {
      // rmdir refuses a folder that holds anything; one another program holds open (Windows) stays too - an empty
      // folder does no harm, and the run goes on.
      try { fs.rmdirSync(path.join(projectDir, ...dir.split('/'))); } catch (e) { if (e.code !== 'ENOENT') break; }
    }
  }
}

/** One planned write: a backup when asked and untracked, the product's line endings and BOM for text, bytes as they
 * are for binary content (3.7.0 cycle 1: a binary file was written as its comparison key). */
function applyWrite(w, tracked = new Set()) {
  if (w.backupUntracked) backupIfUntracked(w.file, w.rel, w.backupAlways ? new Set() : tracked);
  if (w.raw || w.buf) {
    if (!w.raw && w.like && !isBinary(w.buf)) writeLike(w.file, norm(w.buf), w.like);
    else { fs.mkdirSync(path.dirname(w.file), { recursive: true }); fs.writeFileSync(w.file, w.buf); }
  } else writeLike(w.file, w.text, w.like);
}

function dedupePending(list) {
  const seen = new Set();
  return list.filter((p) => {
    const key = `${p.path}#${p.block || ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Runs `fn` on the scratch copy; an error names the product's file, not the copy that is gone by then. */
function inScratch(scratch, fn) {
  try { return fn(); } catch (error) { throw new Error(error.message.split(scratch + path.sep).join('')); }
}

/** Re-apply init's merges for the special files in `dir` (the product, or a scratch copy of it). */
function applySpecials(dir, config, next, manifest, keepHooks, replaced = [], declared = declaredHooks(manifest).declared, ignoreSkips = require('./skill-targets').skippedLinkIgnores(manifest), told = []) {
  const put = (rel) => {
    const file = path.join(dir, rel);
    if (!fs.existsSync(file) && next.has(rel)) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, next.get(rel).buf); return true; }
    return false;
  };
  quiet(() => {
    if (config.tools.includes('claude-code')) {
      const settings = path.join(dir, '.claude', 'settings.json');
      if (!put('.claude/settings.json')) {
        mergeSettings(settings, path.join(PACKAGE_ROOT, 'templates', 'settings.json.template'), { mergeEnv: true, backup: false, mergeDeny: !(manifest.settings && manifest.settings.mergeDeny === false) });
      }
      // 3.7.0 (C3j/C3g): what init adds after the template (render has them too) - settings.mergeDeny: false keeps
      // the product's deny list as it is.
      const workflowLib = require('./workflow');
      if (!(manifest.settings && manifest.settings.mergeDeny === false)) workflowLib.addProtectedDenies(settings, config.workflow);
      workflowLib.applyEnabledPlugins(settings, config.settings);
      const report = {};
      setupRuntimeHooks(dir, 'claude', { copyScripts: false, keep: keepHooks.claude, backup: false, report, declared });
      replaced.push(...(report.replaced || []));
    }
    if (config.tools.includes('codex')) {
      put('.codex/hooks.json');
      put('.codex/config.toml');
      setupRuntimeHooks(dir, 'codex', { copyScripts: false, keep: keepHooks.codex, backup: false, preserveCodex: true, declared });
      // What it left as it is (a customized role file, a config.toml it cannot edit); an update is in the record already.
      told.push(...setupCodexRuntime(dir, { backup: false, rules: false }).filter((w) => !w.startsWith('Updated ')));
    }
    if (config.tools.includes('cursor')) {
      // 3.7.1 (D4): the Cursor gate registration, kept as Claude's is (the product's other registrations stay).
      put('.cursor/hooks.json');
      setupCursorHooks(dir, { backup: false, keep: (keepHooks && keepHooks.cursor) || new Set(), declared });
    }
    if (next.has('.gitignore')) {
      const { ensureGitignoreEntries } = require('./init');
      const warning = ensureGitignoreEntries(dir, { skipEntries: ignoreSkips });
      if (warning) told.push(warning);
    }
  });
  // Rendered agent files the product lacks (setupCodexRuntime manages their content).
  for (const rel of next.keys()) if (/^\.codex\/agents\//.test(rel)) put(rel);
}

function readJson(file) {
  try { return readJsonFile(file); } catch { return null; }
}

const hasBom = (file) => (readFileOrNull(file) || '').toString('utf8').startsWith('\uFEFF');

/** The hook files the registrations run, per tool, after the pending writes. */
function registrationTargets(projectDir, writes = [], declared = null) {
  const pendingWrite = (rel) => writes.find((w) => w.rel === rel && (w.buf || w.text));
  const load = (rel) => {
    const w = pendingWrite(rel);
    if (w) { try { return JSON.parse(w.buf ? norm(w.buf) : w.text); } catch { return null; } }
    return readJson(path.join(projectDir, rel));
  };
  const out = {};
  for (const [tool, rel] of [['claude', '.claude/settings.json'], ['codex', '.codex/hooks.json']]) {
    const json = load(rel);
    out[tool] = [];
    for (const entries of Object.values((json && json.hooks) || {})) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) for (const hook of (entry && Array.isArray(entry.hooks) ? entry.hooks : [])) {
        const called = calledHook(hook && hook.command, declared);
        if (called) out[tool].push(called);
      }
    }
  }
  return out;
}

/**
 * C3e: registrations the harness does not manage that sit where its own do - a PreToolUse matcher reaching Bash or
 * PowerShell, or the review-budget matcher. Judged by the matcher, never by a name (a product gate need not be
 * called "gate"). Reported in the record; nothing is changed.
 */
function duplicateRisks(projectDir, declared = null) {
  const out = [];
  const reaches = (matcher, tool) => {
    if (matcher === undefined || matcher === null || matcher === '' || matcher === '*') return true;
    try { return new RegExp(matcher).test(tool); } catch { return matcher === tool; }
  };
  for (const rel of ['.claude/settings.json', '.codex/hooks.json']) {
    const json = readJson(path.join(projectDir, rel));
    for (const entry of ((json && json.hooks && json.hooks.PreToolUse) || [])) {
      if (!entry || !Array.isArray(entry.hooks)) continue;
      const shell = CLAUDE_GATE_TOOLS.some((tool) => reaches(entry.matcher, tool));
      const review = reaches(entry.matcher, 'Agent') || reaches(entry.matcher, 'spawn_agent');
      if (!shell && !review) continue;
      for (const hook of entry.hooks) {
        if (hook && typeof hook.command === 'string' && !calledHook(hook.command, declared)) out.push({ file: rel, command: hook.command });
      }
    }
  }
  // 3.7.1 (D4): a Cursor shell hook beside the harness's Cursor gate (adopters' own adapters).
  const cursor = readJson(path.join(projectDir, '.cursor', 'hooks.json'));
  for (const entry of ((cursor && cursor.hooks && Array.isArray(cursor.hooks.beforeShellExecution) && cursor.hooks.beforeShellExecution) || [])) {
    if (entry && typeof entry.command === 'string' && !isCursorGate(entry.command)) out.push({ file: '.cursor/hooks.json', command: entry.command });
  }
  return out;
}

/** Registrations of `json` per event that run hook `name` (any harness tool directory), under a matcher that reaches
 * `reach` when given ({ all: [tools] } or { any: [tools] }). */
function countRuns(json, event, name, reach = null, declared = null) {
  const entries = (json && json.hooks && json.hooks[event]) || [];
  let n = 0;
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (reach && reach.all && !reach.all.every((tool) => matcherReaches(entry && entry.matcher, tool))) continue;
    if (reach && reach.any && !reach.any.some((tool) => matcherReaches(entry && entry.matcher, tool))) continue;
    for (const hook of (entry && Array.isArray(entry.hooks) ? entry.hooks : [])) {
      const called = calledHook(hook && hook.command, declared);
      if (called && called.file === name) n += 1;
    }
  }
  return n;
}

/**
 * C3n: classify every file of the new render and every expected registration. Returns
 * { match: [], merged: [], pending: [], declared: [], missing: [{ path, why, lacks }] }; `lacks` ({ base, next, text })
 * is set where the product's text lacks the release's changes (--resolve, notAnEdit).
 */
function verifyInstall({ projectDir, config, manifest, next, base, baseIsNew = false, declaredOut, seedOf, pending, keepHooks, ignoreSkips }) {
  const v = { match: [], merged: [], pending: [], declared: [], missing: [], resolved: [], kept: [] };
  const layoutOpts = layoutOptions(manifest);
  const version = render.packageVersion(PACKAGE_ROOT);
  const resolvedList = Array.isArray(manifest.resolved) ? manifest.resolved : [];
  const resolvedAt = (rel, block) => resolvedList.find((r) => r && r.path === rel && (r.block || null) === (block || null) && r.version === version) || null;
  const isPending = (rel, block) => pending.some((p) => p.path === rel && (p.block || null) === (block || null));
  // C3h: a hook the manifest declares (gate.script / reviewBudgetScript) is left out of the copy comparison; its
  // registrations are counted as that hook's.
  const { declared } = declaredHooks(manifest);
  const registrations = registrationTargets(projectDir, [], declared);
  // C3h (cycle 1): a distributed copy a registration still runs is verified as a hook body, declared or not.
  const copiesCalled = distributedCopiesCalled({
    claude: readJson(path.join(projectDir, '.claude', 'settings.json')),
    codex: readJson(path.join(projectDir, '.codex', 'hooks.json')),
  }, declared);
  for (const [rel, n] of next) {
    if (rel === MANIFEST || SPECIAL_RE.some((re) => re.test(rel)) || blocks.ROOT_RULE_FILES.includes(rel)) continue;
    if (declaredOut(rel, n.origin)) { v.declared.push(rel); continue; }
    const aBuf = readFileOrNull(path.join(projectDir, ...rel.split('/')));
    if (seedOf(rel)) { if (aBuf === null) v.missing.push({ path: rel, why: 'seed file missing' }); else v.declared.push(rel); continue; }
    if (isPending(rel)) { v.pending.push(rel); continue; }
    const nn = norm(n.buf);
    const hook = HOOK_BODY_RE.exec(rel);
    if (hook && declared[hook[2]] && !copiesCalled.has(rel)) {
      if (fs.existsSync(path.join(projectDir, ...declared[hook[2]].split('/')))) v.declared.push(rel);
      else v.missing.push({ path: declared[hook[2]], why: `declared (${hook[2] === 'quality-gate.cjs' ? 'gate.script' : 'reviewBudgetScript'}) but missing` });
      continue;
    }
    if (aBuf === null) {
      if (hook && !(hook[1] === 'claude' && config.tools.includes('claude-code')) && hook[1] !== 'cursor') {
        // Not installed at the distributed place: the registrations must run a copy that matches it.
        const runs = (registrations[hook[1]] || []).filter((c) => c.file === hook[2]);
        const copies = runs.map((c) => readFileOrNull(path.join(projectDir, ...calledPath(c).split('/'))));
        if (runs.length === 0) { v.declared.push(rel); continue; }
        if (copies.every((c) => c !== null && norm(c) === nn)) v.match.push(rel);
        else v.missing.push({ path: rel, why: `the ${hook[1]} registration runs a copy that differs from the release` });
        continue;
      }
      v.missing.push({ path: rel, why: 'missing' });
      continue;
    }
    const raw = relayoutText(norm(aBuf), manifest.skillTargets, rel, layoutOpts);
    // 3.7.0 (C3k): compared without the product's ai-dev-helm:local blocks.
    const local = !hook && LOCAL_BLOCK_RE.test(rel) && !localBlocks.mentions(nn) ? localBlocks.extract(raw) : null;
    const an = local ? local.text : raw;
    // 3.7.1 (D6): a file resolved by hand is listed for review even when it now equals the release - the comparison
    // leaves out the product's local blocks, whose content the hand merge wrote.
    if (an === nn) { v.match.push(rel); if (resolvedAt(rel)) v.resolved.push(rel); continue; }
    if (hook) { v.missing.push({ path: rel, why: 'hook body differs from the release' }); continue; }
    // A file the base release did not have is judged from nothing (not from the new release, which would call any
    // content "merged" - 3.7.0 cycle 1).
    // A conflict resolved by hand (upgrade --resolve) at this release is judged against the release itself; it is
    // listed for the update PR's review (3.7.0 cycle 2).
    // A conflict resolved by hand (upgrade --resolve) is listed for the update PR's review, where a person or the
    // reviewer checks that the release's changes were taken in (a hand merge cannot be judged by rule). Only the
    // accident is caught here: content back to what it was when it conflicted, or emptied (3.7.0 cycle 4).
    const res = resolvedAt(rel);
    if (res) {
      if (!an.trim() || (res.conflict && sha(an) === res.conflict) || sameAsConflict(res, { text: raw, legacyText: relayoutText(norm(aBuf), manifest.skillTargets, rel, { legacy: true }), raw: norm(aBuf) })) { v.missing.push({ path: rel, why: 'resolved by hand, but it is empty or the same as when it conflicted' }); continue; }
      v.merged.push(rel);
      v.resolved.push(rel);
      continue;
    }
    const b = base.get(rel);
    if (!an.startsWith('\0') && !nn.startsWith('\0')) {
      // Without the file in the base release, the release's lines must all be there, in order (a product addition
      // keeps it merged; replaced content does not - 3.7.0 cycle 2).
      if (!b && !baseIsNew) {
        if (keepsAllLines(nn, an)) { v.merged.push(rel); continue; }
      } else if (holdsRelease(b ? norm(b.buf) : nn, an, nn)) { v.merged.push(rel); continue; }
    }
    v.missing.push({ path: rel, why: "differs from the release and lacks the release's changes", lacks: an.startsWith('\0') || nn.startsWith('\0') ? undefined : { base: b ? norm(b.buf) : null, next: nn, text: an } });
  }
  // Root rule files: each managed block equals the new template's (or holds its changes).
  for (const rel of blocks.ROOT_RULE_FILES) {
    const n = next.get(rel);
    if (!n) continue;
    const aBuf = readFileOrNull(path.join(projectDir, rel));
    if (aBuf === null) { v.missing.push({ path: rel, why: 'missing' }); continue; }
    const nText = norm(n.buf);
    const aText = relayoutText(norm(aBuf), manifest.skillTargets, rel, layoutOpts);
    const b = base.get(rel);
    const bText = b ? norm(b.buf) : nText;
    let ok = true;
    for (const name of blocks.BLOCK_NAMES) {
      const nb = blocks.blockOf(rel, name, nText, null);
      if (!nb || !nb.marked) continue;
      if (isPending(rel, name)) { v.pending.push(`${rel}#${name}`); ok = false; continue; }
      const found = blocks.findBlocks(aText);
      const ab = found.blocks[name];
      if (!ab) { v.missing.push({ path: `${rel}#${name}`, why: found.malformed.includes(name) ? 'malformed markers' : 'managed block missing' }); ok = false; continue; }
      // 3.7.1 (D6): listed for review when resolved by hand, even when the block now equals the release's (the
      // product's sections outside the block were written by the same hand merge).
      if (ab.body === nb.body) { if (resolvedAt(rel, name)) v.resolved.push(`${rel}#${name}`); continue; }
      const res = resolvedAt(rel, name);
      if (res) {
        const lb = blocks.blockOf(rel, name, relayoutText(norm(aBuf), manifest.skillTargets, rel, { legacy: true }), ab.body);
        const rawBlock = blocks.findBlocks(norm(aBuf)).blocks[name];
        if (!ab.body.trim() || sameAsConflict(res, { text: ab.body, legacyText: lb ? lb.body : ab.body, raw: rawBlock ? rawBlock.body : null })) {
          v.missing.push({ path: `${rel}#${name}`, why: 'resolved by hand, but the block is empty or the same as when it conflicted' });
          ok = false;
          continue;
        }
        v.resolved.push(`${rel}#${name}`);
        continue;
      }
      const bb = blocks.blockOf(rel, name, bText, nb.body);
      const holds = bb || baseIsNew
        ? holdsRelease(bb ? bb.body : nb.body, ab.body, nb.body)
        : keepsAllLines(nb.body, ab.body);
      if (!holds) { v.missing.push({ path: `${rel}#${name}`, why: "block lacks the release's changes", lacks: { base: bb ? bb.body : null, next: nb.body, text: ab.body } }); ok = false; }
    }
    if (ok) v.match.push(rel);
  }
  // Files with their own merge: re-applying the merge must change nothing, and each harness hook is registered once.
  const scratch = tmpDir('ai-dev-helm-verify-');
  try {
    for (const rel of SPECIAL_FILES) {
      const src = path.join(projectDir, rel);
      if (fs.existsSync(src)) { fs.mkdirSync(path.dirname(path.join(scratch, rel)), { recursive: true }); fs.copyFileSync(src, path.join(scratch, rel)); }
    }
    if (fs.existsSync(path.join(projectDir, '.codex', 'agents'))) fs.cpSync(path.join(projectDir, '.codex', 'agents'), path.join(scratch, '.codex', 'agents'), { recursive: true });
    const told = [];
    inScratch(scratch, () => applySpecials(scratch, config, next, manifest, keepHooks || { claude: new Set(), codex: new Set(), cursor: new Set() }, [], declared, ignoreSkips || require('./skill-targets').skippedLinkIgnores(manifest, projectDir), told));
    // 3.11.1 (#279): a role file the product customized is not the release's: counted apart, and nothing is stopped.
    // So is a file left as it is because it has to be edited by hand.
    const own = new Set(told.map((w) => /^Preserved customized managed role file: (.+)$/.exec(w)).filter(Boolean).map((m) => `.codex/agents/${m[1]}`));
    for (const rel of ['.codex/config.toml', '.gitignore']) if (told.some((w) => w.includes(`${rel} was left unchanged`) || w.includes(`${rel}; left it unchanged`) || w.includes(`${rel} holds NUL bytes`))) own.add(rel);
    for (const [rel, buf] of render.collectTree(scratch)) {
      if (/\.backup\.\d+$/.test(rel)) continue;
      const before = readFileOrNull(path.join(projectDir, rel));
      if (before === null) v.missing.push({ path: rel, why: 'missing' });
      else if (!sameSpecial(rel, before, buf)) v.missing.push({ path: rel, why: 'not up to date with the release (re-run upgrade)' });
      else (own.has(rel) ? v.kept : v.match).push(rel);
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  // Each harness hook is registered once, under a matcher that reaches the tools it guards (a registration under
  // "NoSuchTool" runs nothing - 3.7.0 cycle 1).
  // The gate must reach every shell tool; review-budget at least one review tool (products name Codex's differently).
  // review-budget must reach the tool that starts a reviewer: Agent / Task in Claude Code, spawn_agent (or the
  // collaboration* tools some Codex builds use - seen at an adopter) in Codex (3.7.0 cycle 2: "^(Task)$" passed for Codex).
  // 3.7.1 (D1): Monitor runs a shell command too, so a registration under the 3.7.0 matcher ^(Bash|PowerShell)$ does
  // not reach it and counts as missing.
  // 3.8.0 (A5): owner-guard's PreToolUse must reach AskUserQuestion.
  const { CODEX_REVIEW_TOOLS, CODEX_QUESTION_TOOLS } = require('./runtime-hooks');
  const REACH = { claude: { 'quality-gate.cjs': { all: [...CLAUDE_GATE_TOOLS] }, 'review-budget.cjs': { any: ['Agent', 'Task'] }, [OWNER_GUARD_FILE]: { all: ['AskUserQuestion'] }, [COMMAND_GUARD_FILE]: { all: ['Bash', 'PowerShell'] } }, codex: { 'quality-gate.cjs': { all: ['Bash'] }, 'review-budget.cjs': { all: CODEX_REVIEW_TOOLS }, [OWNER_GUARD_FILE]: { all: CODEX_QUESTION_TOOLS }, [COMMAND_GUARD_FILE]: { all: ['Bash'] } } };
  if (config.tools.includes('codex') && hasBom(path.join(projectDir, '.codex', 'hooks.json'))) v.missing.push({ path: '.codex/hooks.json', why: 'starts with a byte order mark, so Codex runs none of its hooks (save it as UTF-8 without one)' });
  const expect = (tool, rel, event, name, want) => {
    const json = readJson(path.join(projectDir, rel));
    const got = countRuns(json, event, name, null, declared);
    const reach = (event === 'PreToolUse' || event === 'PermissionRequest' || (event === 'PostToolUse' && tool === 'codex')) && REACH[tool][name];
    const reaching = reach ? countRuns(json, event, name, reach, declared) : got;
    if (got !== want) v.missing.push({ path: `${rel} ${event} ${name}`, why: `registered ${got} time(s), expected ${want}` });
    else if (reaching !== want) {
      const missed = reach.all ? reach.all.filter((t) => countRuns(json, event, name, { all: [t] }, declared) !== want) : reach.any;
      v.missing.push({ path: `${rel} ${event} ${name}`, why: `its matcher does not reach ${missed.join(reach.all ? ' and ' : ' or ')}` });
    }
  };
  if (config.tools.includes('claude-code')) {
    const keep = (keepHooks && keepHooks.claude) || new Set();
    if (!keep.has('quality-gate.cjs')) expect('claude', '.claude/settings.json', 'PreToolUse', 'quality-gate.cjs', 1);
    if (!keep.has('review-budget.cjs')) {
      expect('claude', '.claude/settings.json', 'PreToolUse', 'review-budget.cjs', 1);
      expect('claude', '.claude/settings.json', 'PostToolUse', 'review-budget.cjs', 1);
    }
    if (!keep.has(HANDOFF_FILE)) for (const { event } of HANDOFF_EVENTS) expect('claude', '.claude/settings.json', event, HANDOFF_FILE, 1);
    if (!keep.has(OWNER_GUARD_FILE)) for (const { event } of OWNER_GUARD_EVENTS) expect('claude', '.claude/settings.json', event, OWNER_GUARD_FILE, 1);
    if (!keep.has(COMMAND_GUARD_FILE)) for (const { event } of COMMAND_GUARD_EVENTS) expect('claude', '.claude/settings.json', event, COMMAND_GUARD_FILE, 1);
  }
  if (config.tools.includes('codex')) {
    expect('codex', '.codex/hooks.json', 'PreToolUse', 'quality-gate.cjs', 1);
    expect('codex', '.codex/hooks.json', 'PreToolUse', 'review-budget.cjs', 1);
    expect('codex', '.codex/hooks.json', 'PostToolUse', 'review-budget.cjs', 1);
    // 3.7.1 (D5): context-handoff on Codex's three events.
    const keep = (keepHooks && keepHooks.codex) || new Set();
    if (!keep.has(OWNER_GUARD_FILE)) for (const { event } of OWNER_GUARD_EVENTS) expect('codex', '.codex/hooks.json', event, OWNER_GUARD_FILE, 1);
    if (!keep.has(COMMAND_GUARD_FILE)) expect('codex', '.codex/hooks.json', 'PreToolUse', COMMAND_GUARD_FILE, 1);
    if (!keep.has(HANDOFF_FILE)) for (const { event } of CODEX_HANDOFF_EVENTS) expect('codex', '.codex/hooks.json', event, HANDOFF_FILE, 1);
    for (const called of registrationTargets(projectDir, [], declared).codex) {
      if (!fs.existsSync(path.join(projectDir, ...calledPath(called).split('/')))) v.missing.push({ path: `.codex/hooks.json -> ${calledPath(called)}`, why: 'the registration runs a file that does not exist' });
    }
  }
  if (config.tools.includes('cursor') && !((keepHooks && keepHooks.cursor) || new Set()).has('quality-gate.cjs')) {
    // 3.7.1 (D4): Cursor's gate registered once, fail-closed, and a gate file there for its wrapper to run.
    const json = readJson(path.join(projectDir, '.cursor', 'hooks.json'));
    const entries = ((json && json.hooks && Array.isArray(json.hooks.beforeShellExecution) && json.hooks.beforeShellExecution) || []).filter((e) => e && isCursorGate(e.command));
    if (entries.length !== 1) v.missing.push({ path: '.cursor/hooks.json beforeShellExecution quality-gate.cjs', why: `registered ${entries.length} time(s), expected 1` });
    else if (entries[0].failClosed !== true || entries[0].matcher !== undefined) v.missing.push({ path: '.cursor/hooks.json beforeShellExecution quality-gate.cjs', why: 'not failClosed: true without a matcher' });
    if (!cursorGateTarget(projectDir, declared['quality-gate.cjs'] || null)) v.missing.push({ path: '.cursor/hooks.json -> quality-gate.cjs', why: 'no gate file for the Cursor wrapper (gate.script, .claude/hooks, .codex/hooks or .cursor/hooks)' });
  }
  return v;
}

function writeManifest(projectDir, manifest, { version, upgradedFrom, projectName, tools, stacks, skillScope, skills, pending, complete, next, layoutRead }) {
  // Keys the harness writes are replaced (the configuration this run rendered, so an override sticks); a product's own
  // keys (reviewBudgetScript, source ...) stay (C3c).
  const out = { ...manifest, version, projectName, tools, stacks, skillScope, appliedAt: new Date().toISOString() };
  if (layoutRead) out.layoutRead = layoutRead;
  if (upgradedFrom) out.upgradedFrom = upgradedFrom;
  if (skills) out.skills = skills;
  if (pending.length) out.pending = pending; else delete out.pending;
  const resolved = (Array.isArray(manifest.resolved) ? manifest.resolved : []).filter((r) => r && r.version === version);
  if (resolved.length) out.resolved = resolved; else delete out.resolved;
  out.complete = complete;
  if (manifest.files && typeof manifest.files === 'object') {
    const files = {};
    for (const rel of Object.keys(manifest.files).sort()) {
      const n = next.get(rel);
      if (n) files[rel] = sha(norm(n.buf));
    }
    out.files = files;
  }
  writeJsonFile(path.join(projectDir, MANIFEST), out);
}

/**
 * --resolve <path>... (3.7.1 D6: several at once). Every target is checked first; when one fails nothing is written,
 * else the manifest is written once.
 * 3.11.1 (#279): also for a file or block that is not pending, when --verify says it lacks the release's changes: the
 * product changed a line the release had changed. No rule tells that from a line gone back to the old release, so a
 * person says so here, and the update PR reviews it.
 */
function resolvePending(projectDir, manifest, targets, verify) {
  const list = [...new Set((Array.isArray(targets) ? targets : [targets]).map(String))];
  if (!list.length) throw new Error('--resolve needs a pending path');
  const hits = [];
  const problems = [];
  let verdict = null;
  const verdictOf = () => { verdict = verdict || verify(); return verdict; };
  for (const target of list) {
    try {
      const hit = resolveOne(projectDir, manifest, target, verdictOf);
      // The same path written two ways (docs/a.md and docs\a.md) is one target.
      if (!hits.some((h) => h.rel === hit.rel && h.block === hit.block)) hits.push(hit);
    } catch (error) { problems.push(error.message); }
  }
  if (problems.length) throw new Error(`${problems.join('; ')}${list.length > 1 ? ` (nothing was resolved; ${hits.length} of ${list.length} passed)` : ''}`);
  const rest = (Array.isArray(manifest.pending) ? manifest.pending : []).filter((p) => !hits.some((h) => h.hit === p));
  const out = { ...manifest };
  if (rest.length) out.pending = rest; else delete out.pending;
  // Recorded so --verify judges the resolved file / block against this release, and the update PR reviews it.
  const same = (r, h) => r && r.path === h.rel && (r.block || null) === (h.block || null);
  const resolved = (Array.isArray(manifest.resolved) ? manifest.resolved : []).filter((r) => !hits.some((h) => same(r, h)));
  for (const { rel, block, hit } of hits) resolved.push({ path: rel, ...(block ? { block } : {}), version: manifest.version, ...(hit.conflict ? { conflict: hit.conflict } : {}), ...(conflictRawOf(hit).length ? { conflictRaw: conflictRawOf(hit) } : {}) });
  out.resolved = resolved;
  writeJsonFile(path.join(projectDir, MANIFEST), out);
  return { exitCode: 0, lines: [...hits.map((h) => `resolved: ${h.target}`), `${rest.length} pending left. Run upgrade --verify to confirm the install.`], record: null };
}

/**
 * The first line (1-based) of a set of conflict markers - `<<<<<<<`, then `=======`, then `>>>>>>>`, each a line of its
 * own as git and merge tools write them - or 0. All three in order: a Markdown heading underlined with seven `=` alone
 * is not one.
 */
function conflictMarkerLine(text) {
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^<{7}(?: |$)/.test(lines[i])) continue;
    const mid = lines.findIndex((l, j) => j > i && /^={7}$/.test(l.trimEnd()));
    if (mid > i && lines.some((l, j) => j > mid && /^>{7}(?: |$)/.test(l))) return i + 1;
  }
  return 0;
}

/**
 * Why a text that lacks the release's changes is not the product's edit of them, or null: it is empty, half merged, the
 * old release's, or holds none of the changes (what it was before the upgrade).
 */
function notAnEdit({ base, next, text }) {
  if (!text.trim()) return 'is empty';
  const markers = conflictMarkerLine(text);
  if (markers) return `still has conflict markers (<<<<<<< ... ======= ... >>>>>>>, line ${markers})`;
  if (text === base) return 'is the old release\'s text';
  const none = 'holds none of the release\'s changes (the same as before the upgrade?)';
  const linesOf = (t) => new Set((t || '').split('\n').map((l) => l.trim()).filter(Boolean));
  const [was, will, now] = [linesOf(base), linesOf(next), linesOf(text)];
  if (base === null) return [...will].some((l) => now.has(l)) ? null : none;
  const merged = merge3(base, text, next);
  if (merged.clean) {
    // Taken out of the merge again, all the release's changes are gone: if that is the text, it never had one.
    const without = merge3(next, merged.text, base);
    if (without.clean && without.text === text) return none;
  }
  // Where the product had changed the same lines before the upgrade, the two do not merge: each place the release changed
  // is looked at. It is as it was when no line of the release is there, nor one the product made from it (told from one it
  // made from the old line by which of the two it is closer to) - whether or not an old line is still there: the
  // product may have reworded or dropped it. Where the release only took lines out, it is when one is still there.
  const own = [...now].filter((l) => !was.has(l) && !will.has(l));
  const places = unifiedDiff('', base, next, 0).split(/^@@ .*$/m).slice(1).map((place) => {
    const side = (sign, other) => place.split('\n').filter((l) => l.startsWith(sign)).map((l) => l.slice(1).trim()).filter((l) => l && !other.has(l));
    return { dropped: side('-', will), added: side('+', was) };
  }).filter((p) => p.dropped.length || p.added.length);
  const closest = (line, list) => Math.max(0, ...list.map((l) => likeness(line, l)));
  const asItWas = ({ dropped, added }) => (added.length
    ? !added.some((l) => now.has(l)) && !own.some((l) => closest(l, added) >= 0.5 && closest(l, added) > closest(l, dropped))
    : dropped.some((l) => now.has(l)) || own.some((l) => closest(l, dropped) >= 0.5));
  return places.length && places.every(asItWas) ? none : null;
}

/** The part of two lines that is the same at their start and end, 0 to 1. */
function likeness(a, b) {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  let head = 0;
  while (head < short.length && short[head] === long[head]) head += 1;
  let tail = 0;
  while (tail < short.length - head && short.at(-1 - tail) === long.at(-1 - tail)) tail += 1;
  return (head + tail) / long.length;
}

/** A --resolve target that is not pending: one --verify reports as lacking the release's changes (throws otherwise). */
function resolveEdited(manifest, { target, rel, block }, notPending, verdictOf) {
  const version = render.packageVersion(PACKAGE_ROOT);
  if (manifest.version !== version) throw new Error(`${notPending}, and ${MANIFEST} is at ${manifest.version}, not at this release (${version}): run upgrade first`);
  const at = block ? `${rel}#${block}` : rel;
  const found = verdictOf().missing.find((m) => m.path === at && m.lacks);
  if (!found) throw new Error(`${notPending}, and upgrade --verify does not report it as lacking the release's changes: there is nothing to record`);
  const reason = notAnEdit(found.lacks);
  if (reason) throw new Error(`${target} ${reason}: take the release's changes in (git log of the file, or upgrade --verify) - its lines as they are, the product's words on lines of their own - then resolve again${block ? '' : ' (a file the product keeps without them: declare it in exclude, with the reason)'}`);
  return { target, rel, block: block || null, hit: found.lacks.base === null ? {} : { conflict: sha(found.lacks.base) } };
}

/** One --resolve target, checked (throws when it cannot be resolved). */
function resolveOne(projectDir, manifest, target, verdictOf) {
  const [rel, block] = String(target).replace(/\\/g, '/').split('#');
  if (!insideProject(projectDir, rel)) throw new Error(`${target} is not a relative path inside the product`);
  const list = Array.isArray(manifest.pending) ? manifest.pending : [];
  const hit = list.find((p) => p.path === rel && (p.block || null) === (block || null));
  const notPending = `${target} is not pending (pending: ${list.map((p) => (p.block ? `${p.path}#${p.block}` : p.path)).join(', ') || 'none'})`;
  if (!block && fs.existsSync(path.join(projectDir, `${rel}${NEW_SUFFIX}`))) {
    throw new Error(`${rel}${NEW_SUFFIX} still exists: merge it into ${rel}, delete it, then resolve again`);
  }
  if (!hit) return resolveEdited(manifest, { target, rel, block }, notPending, verdictOf);
  // The accident --resolve refuses (3.7.0 cycle 4): content still what it was when it conflicted (the .new dropped
  // instead of merged), or emptied. Whether the merge took the release's changes in is reviewed in the update PR.
  const current = readFileOrNull(path.join(projectDir, ...rel.split('/')));
  if (current === null) throw new Error(`${rel} does not exist`);
  // Hashed as the run that recorded the conflict read it (references moved to the layout - C3f).
  let content = relayoutText(norm(current), manifest.skillTargets, rel, layoutOptions(manifest));
  let legacy = relayoutText(norm(current), manifest.skillTargets, rel, { legacy: true });
  // The file as it is, read in no way (conflictRaw).
  let raw = norm(current);
  if (block) {
    const found = blocks.findBlocks(content).blocks[block];
    if (!found) throw new Error(`${rel} has no ${blocks.marker(block, 'start')} ... ${blocks.marker(block, 'end')} block yet: wrap it first`);
    content = found.body;
    const old = blocks.findBlocks(legacy).blocks[block];
    legacy = old ? old.body : content;
    const asIs = blocks.findBlocks(raw).blocks[block];
    raw = asIs ? asIs.body : null;
  }
  if (!content.trim()) throw new Error(`${target} is empty: take the release's version (${rel}${NEW_SUFFIX}) in`);
  // 3.7.2 (U5, 3.7.1 Q5-M1): a merge left half done - the conflict markers of a merge tool still in the file or block.
  const markers = conflictMarkerLine(content);
  // Inside code fences too: a conflict in a code sample is as unfinished (lines quoted on purpose can be indented).
  if (markers) throw new Error(`${target} still has conflict markers (<<<<<<< ... ======= ... >>>>>>>, line ${markers}${block ? ' of the block' : ''}): finish the merge, then resolve again (lines the product quotes on purpose as an example: indent them)`);
  // Plan C (3.7.2): a run never rewrites a pending block, so the form the conflict recorded is the one the unmerged
  // content still has - any manifest that has the conflict pending knows it, also one restored alone with git.
  if (sameAsConflict(hit, { text: content, legacyText: legacy, raw })) throw new Error(`${target} is unchanged since the conflict: merge the release's version (${rel}${NEW_SUFFIX}) into it first (deleted unmerged? run upgrade again to put it back)`);
  return { target, rel, block: block || null, hit };
}

function formatRecord(record, { markdown = false } = {}) {
  const out = [];
  const h = (text) => out.push(markdown ? `\n## ${text}` : `\n${text}`);
  const item = (text) => out.push(markdown ? `- ${text}` : `  ${text}`);
  out.push(markdown ? `# ai-dev-helm upgrade ${record.from} -> ${record.to} (${record.mode})` : `ai-dev-helm upgrade ${record.from} -> ${record.to} (${record.mode})`);
  if (record.inferred.length) { h('Inferred configuration'); record.inferred.forEach(item); }
  if (record.warnings && record.warnings.length) { h(`Warnings (${record.warnings.length})`); record.warnings.forEach(item); }
  // 3.7.3 (C1): the whole fail-closed command for each own fail-open Codex gate registration, as hooks.json writes it.
  if (markdown && record.codexGateFixes && record.codexGateFixes.length) {
    h(`Codex gate registrations to replace in place (${record.codexGateFixes.length}) - the product's own; upgrade does not change them`);
    for (const fix of record.codexGateFixes) {
      item(`.codex/hooks.json ${fix.at} (runs ${fix.path}): set its "command" to this JSON string, keeping the position, the matcher and the other keys`);
      out.push('', '```json', JSON.stringify(fix.command), '```', '');
    }
  }
  // Local content deliberately retained by a three-way comparison is not
  // another change to apply. Keep its path and decision visible in both reports.
  const retained = record.actions.filter((a) => a.action === 'kept (product changes; the release did not change it)' || a.action.endsWith(HELD));
  const changed = record.actions.filter((a) => !/^(up to date|declared-out)/.test(a.action) && !retained.includes(a));
  h(`Changes (${changed.length})`);
  for (const a of changed) item(`${a.action}: ${a.path}${a.detail ? ` - ${a.detail}` : ''}`);
  if (retained.length) {
    h(`Retained product differences (${retained.length})`);
    for (const a of retained) item(`${a.action}: ${a.path}`);
  }
  const declared = record.actions.filter((a) => a.action.startsWith('declared-out'));
  if (declared.length) { h(`Declared out (${declared.length})`); item(`${declared.length} file(s) left out by exclude/owned declarations`); }
  if (record.declaredChanges.length) {
    h(`Changed in the release but left out by a declaration (${record.declaredChanges.length}) - check whether to take them`);
    for (const d of record.declaredChanges) {
      item(`${d.path} (${d.kind}: ${d.reason})`);
      if (markdown && d.diff) out.push('', '```diff', d.diff.trimEnd(), '```', '');
    }
  }
  if (record.pending.length) {
    h(`Pending (${record.pending.length}) - merge each <file>.ai-dev-helm-new, delete it, then upgrade --resolve <path>`);
    for (const p of record.pending) item(p.block ? `${p.path}#${p.block}` : p.path);
  }
  // Tells, and never changes the exit code: the check goes on beside the product's other work (3.11.0, #270).
  if (record.notice) { h('Design checks'); item(record.notice); }
  if (record.verdict) {
    const v = record.verdict;
    h(`Verify: ${v.match.length} up to date, ${v.merged.length} merged, ${v.pending.length} pending, ${v.declared.length} declared out, ${v.missing.length} not installed${v.kept.length ? `, ${v.kept.length} the product's own` : ''}`);
    for (const m of v.missing) item(`NOT INSTALLED: ${m.path} (${m.why}${m.resolvable ? `; if the product means it so, record it: upgrade --resolve ${m.path}` : ''})`);
    if (v.kept.length) item(`the product's own (left as they are - see Warnings): ${v.kept.join(', ')}`);
    if (v.merged.length) item(`merged (review these in the update PR): ${v.merged.join(', ')}`);
    if (v.resolved && v.resolved.length) item(`resolved by hand (upgrade --resolve; review these in the update PR): ${v.resolved.join(', ')}`);
    out.push(v.missing.length || record.pending.length ? 'upgrade: incomplete (exit 1)' : 'upgrade: complete');
  } else {
    out.push('[plan] nothing was written');
  }
  return out;
}

module.exports = { runUpgrade, notAnEdit, resolveConfig, layout, relayoutText, removeEmptySkillDirs, toolFileWarnings, verifyInstall, merge3, globRe, applyWrite, sameSpecial, insideProject, plainPath, DEFAULT_SEED, DEFAULT_OWNED, SPECIAL_RE };
