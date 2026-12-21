'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isUtf8 } = require('buffer');
const { inspectSkillLink, linkSkills } = require('./link-skills');
const PACKAGE_VERSION = require('../package.json').version;
// D10: name the CLI so that it never fetches an unscoped package.
const LINK_SKILLS = `npx -y @crearize/ai-dev-helm@${PACKAGE_VERSION} link-skills (or npx --no ai-dev-helm link-skills where the CLI is installed)`;

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const posix = value => value.split(path.sep).join('/');
const identity = value => process.platform === 'win32' ? value.toLowerCase() : value;
const ROOT_FILES = [
  'CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'AGENTS.override.md',
  '.claude/CLAUDE.md', '.claude/CLAUDE.local.md', '.cursorrules', '.ai-dev-helm.json',
];
const RUNTIMES = ['.claude', '.codex', '.cursor'];
const CONFIG_FILES = ['settings.json', 'settings.local.json', 'config.toml', 'hooks.json'];
const POLICY_FILES = ['quality-policy.md', 'development-policy.md', 'harness-runtime.md', 'harness-hooks.md'];
// Every top-level distributed document, not a fixed three (listed from the baseline when given).
function policyFiles(baselineRoot) {
  const names = new Set(POLICY_FILES);
  if (baselineRoot) {
    try {
      for (const n of fs.readdirSync(path.join(baselineRoot, 'shared', 'documents'))) if (n.endsWith('.md')) names.add(n);
    } catch { /* no shared/documents in the baseline */ }
  }
  return [...names].sort();
}

function hashes(file) {
  const bytes = fs.readFileSync(file);
  return {
    bytes: bytes.length,
    sha256: sha256(bytes),
    normalized_sha256: isUtf8(bytes) ? sha256(bytes.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')) : null,
  };
}

// Baseline mappings describe distribution layout, not authorship. In particular,
// templates must be rendered/merged before they can be compared meaningfully.
function baselinePaths(relative) {
  if (/^(?:skills\/(?:project|superpowers)\/|templates\/hooks\/|shared\/documents\/)/.test(relative) || /^templates\/[^/]+\.template$/.test(relative)) {
    return { paths: [relative] };
  }
  if (['CLAUDE.md', 'AGENTS.md', '.cursorrules'].includes(relative)) {
    const name = relative === '.cursorrules' ? 'cursorrules' : relative;
    return { rendered: true, paths: [`templates/${name}.template`] };
  }
  const skill = relative.match(/^\.(?:claude|codex|cursor|agents)\/skills\/(.+)$/);
  if (skill) {
    const tail = skill[1];
    return { paths: /^(?:project|superpowers)\//.test(tail) ? [`skills/${tail}`] : [`skills/project/${tail}`, `skills/superpowers/${tail}`] };
  }
  const hook = relative.match(/^\.(?:claude|codex|cursor)\/hooks\/(.+)$/);
  if (hook) return { paths: [`templates/hooks/${hook[1]}`] };
  const agent = relative.match(/^\.codex\/agents\/([^/]+\.toml)$/);
  if (agent) return { paths: [`templates/codex-agents/${agent[1]}`] };
  const rule = relative.match(/^\.codex\/rules\/([^/]+\.rules)$/);
  if (rule) return { paths: [`templates/codex-rules/${rule[1]}.template`] };
  if (relative.startsWith('documents/development/')) return { paths: [`shared/documents/${relative.slice('documents/development/'.length)}`] };
  return { paths: [] };
}

/** Read selected on-disk files only. No writes, processes, config evaluation,
 * runtime/session transcript reads, or claims about rules actually loaded.
 * baselineDir must be a pristine distribution checkout/package chosen by caller.
 * A version label alone cannot prove that this baseline is authentic or pristine.
 */
function inventoryHarness({ projectDir = process.cwd(), baselineDir } = {}) {
  const root = fs.realpathSync(path.resolve(projectDir));
  if (!fs.statSync(root).isDirectory()) throw new Error('projectDir must be a directory');
  const baselineRoot = baselineDir ? fs.realpathSync(path.resolve(baselineDir)) : null;
  if (baselineRoot && !fs.statSync(baselineRoot).isDirectory()) throw new Error('baselineDir must be a directory');
  const warnings = [];
  const records = new Map();
  let visited = 0;
  function projectEntry(relative) {
    const alias = posix(relative);
    try {
      const real = fs.realpathSync(path.join(root, relative));
      const fromRoot = path.relative(root, real);
      if (path.isAbsolute(fromRoot) || fromRoot.split(path.sep)[0] === '..') {
        warnings.push(`Skipped path outside project root: ${alias}`);
        return null;
      }
      const stat = fs.statSync(real);
      // A nested checkout has its own .git directory or gitfile, even when
      // it shares a Git common directory with this worktree.
      let current = stat.isDirectory() ? real : path.dirname(real);
      while (identity(current) !== identity(root)) {
        if (fs.lstatSync(path.join(current, '.git'), { throwIfNoEntry: false })) {
          warnings.push(`Skipped path in another Git worktree: ${alias}`);
          return null;
        }
        current = path.dirname(current);
      }
      return { real, stat };
    } catch (err) {
      if (err.code !== 'ENOENT') warnings.push(`Unreadable ${alias}: ${err.code}`);
      return null;
    }
  }
  function version(file) {
    if (!file) return null;
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      return typeof value.version === 'string' ? value.version : null;
    } catch (err) {
      if (err.code !== 'ENOENT') warnings.push(`Cannot read version from ${file}: ${err.code || 'invalid JSON'}`);
      return null;
    }
  }
  const manifestEntry = projectEntry('.ai-dev-helm.json');
  const recordedVersion = version(manifestEntry?.real);
  const baselineVersion = baselineRoot ? version(path.join(baselineRoot, 'package.json')) : null;
  let distributorVersion = null;
  let isDistributor = false;
  const pkgEntry = projectEntry('package.json');
  if (pkgEntry) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgEntry.real, 'utf8').replace(/^\uFEFF/, ''));
      isDistributor = pkg.name === '@crearize/ai-dev-helm';
      if (isDistributor && typeof pkg.version === 'string') distributorVersion = pkg.version;
    } catch (err) {
      if (err.code !== 'ENOENT') warnings.push(`Cannot identify distributor package: ${err.code || 'invalid JSON'}`);
    }
  }
  function compare(relative, digest) {
    if (!baselineRoot) return { status: 'baseline_unavailable' };
    const mapping = baselinePaths(relative);
    const candidate = mapping.paths.find(p => fs.existsSync(path.join(baselineRoot, p)) && fs.statSync(path.join(baselineRoot, p)).isFile());
    if (!candidate) return { status: 'no_baseline_file' };
    if (mapping.rendered) return { status: 'rendered_template', path: candidate };
    const original = hashes(path.join(baselineRoot, candidate));
    return {
      status: digest.sha256 === original.sha256 ? 'exact_match' : digest.normalized_sha256 && digest.normalized_sha256 === original.normalized_sha256 ? 'normalized_match' : 'different',
      path: candidate,
      ...original,
    };
  }
  function visit(relative, ancestors = new Set(), depth = 0) {
    if (++visited > 10000) throw new Error('Harness inventory exceeds 10000 entries; narrow installed skill trees before retrying');
    const entry = projectEntry(relative);
    if (!entry) return;
    const { real, stat } = entry;
    if (stat.isDirectory()) {
      if (ancestors.has(identity(real))) { warnings.push(`Skipped directory link cycle: ${posix(relative)}`); return; }
      if (depth > 16) { warnings.push(`Skipped deep directory: ${posix(relative)}`); return; }
      const next = new Set(ancestors).add(identity(real));
      for (const name of fs.readdirSync(real).sort()) {
        if (name === '.git' || name === 'node_modules' || name.startsWith('.env')) continue;
        visit(path.join(relative, name), next, depth + 1);
      }
    } else if (stat.isFile()) {
      const alias = posix(relative);
      const key = identity(real);
      if (records.has(key)) { records.get(key).paths.push(alias); return; }
      const digest = hashes(real);
      records.set(key, { paths: [alias], real_path: real, ...digest, comparison: compare(alias, digest) });
    }
  }
  for (const file of ROOT_FILES) {
    if (file !== '.ai-dev-helm.json' || manifestEntry) visit(file);
  }
  // A runtime whose skills link is missing or dangling never loads the distributed skills: say so,
  // and inventory skills/ itself so the files are still compared.
  const skillLinks = [];
  if (fs.existsSync(path.join(root, 'skills'))) {
    for (const runtime of RUNTIMES) {
      if (!fs.existsSync(path.join(root, runtime))) continue;
      const status = inspectSkillLink(path.join(root, runtime, 'skills'), path.join(root, 'skills'));
      skillLinks.push({ runtime, status });
      if (status === 'missing' || status === 'broken_link') {
        warnings.push(`${runtime}/skills is ${status === 'missing' ? 'missing' : 'a dangling link'}, so the distributed skills are not loaded at runtime. Run: ${LINK_SKILLS}`);
      }
    }
    for (const l of skillLinks) {
      if (l.status === 'directory' && manifestEntry && require('./skill-targets').isDeclaredTarget(root, `${l.runtime}/skills`)) {
        // 3.7.0 (C3f): a declared skillTargets copy is a real directory on purpose.
      } else if (l.status === 'directory') {
        // Claude's discovery directory is deliberately real. Its individual links
        // must lead to this checkout, including the compatibility paths.
        if (l.runtime === '.claude') {
          const plan = linkSkills({ dir: root, tools: ['claude'], dryRun: true, manifest: {} });
          if (!plan.exitCode && !plan.changes.length) continue;
        }
        warnings.push(`${l.runtime}/skills is a real directory. Check its own files and missing or conflicting links with: ${LINK_SKILLS}`);
      } else if (l.status === 'stale_link') {
        warnings.push(`${l.runtime}/skills is a link that points outside this project's skills/ (copied or moved project). Run: ${LINK_SKILLS}`);
      } else if (l.status === 'not_directory') {
        warnings.push(`${l.runtime}/skills is a plain file, not a link or directory (a symlink checked out without symlink support). After removing it, run: ${LINK_SKILLS}`);
      }
    }
    if (skillLinks.some((l) => l.status !== 'link')) visit('skills');
  }
  for (const runtime of RUNTIMES) {
    for (const file of CONFIG_FILES) visit(`${runtime}/${file}`);
    for (const tree of ['skills', 'hooks', 'agents', 'commands', 'prompts', 'rules']) visit(`${runtime}/${tree}`);
  }
  visit('.agents/skills');
  for (const file of policyFiles(baselineRoot)) visit(`documents/development/${file}`);
  if (isDistributor) {
    for (const tree of ['skills/project', 'skills/superpowers', 'templates/hooks']) visit(tree);
    for (const file of policyFiles(baselineRoot)) visit(`shared/documents/${file}`);
    for (const file of ['CLAUDE.md', 'AGENTS.md', 'cursorrules']) visit(`templates/${file}.template`);
  }
  return {
    schema_version: 1,
    observation: 'on_disk_inventory',
    project_dir: root,
    recorded_version: recordedVersion,
    cli_version: PACKAGE_VERSION,
    distributor_version: distributorVersion,
    skill_links: skillLinks,
    baseline: baselineRoot ? {
      directory: baselineRoot,
      version: baselineVersion,
      relationship: recordedVersion && baselineVersion ? recordedVersion === baselineVersion ? 'recorded_version' : 'different_version' : 'unknown',
      provenance: 'caller_supplied_not_verified',
    } : null,
    normalization: 'UTF-8 BOM removal and CRLF/CR to LF only',
    files: [...records.values()].sort((a, b) => a.paths[0].localeCompare(b.paths[0])),
    runtime_metrics: null,
    limitations: [
      'Inventory does not prove these rules were loaded or used by any runtime.',
      'Different files are not automatically local customizations; compare with the exact installed release and inspect distribution history.',
      'External marketplace skills outside installed links and custom hook paths in configuration are not automatically resolved.',
      'Nested directory-specific instructions and ancestor/user-wide rule files are not enumerated; this is a selected project inventory.',
      'Runtime elapsed time, tokens, intervention counts and finding adjudication are unavailable from disk inventory.',
    ],
    warnings,
  };
}

module.exports = { inventoryHarness };
