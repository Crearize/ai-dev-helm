'use strict';

const fs = require('fs');
const path = require('path');
const toml = require('@iarna/toml');
const crypto = require('crypto');
const { isUtf8 } = require('buffer');
const { PACKAGE_ROOT } = require('./utils');
const { editStatements } = require('./toml-lines');

const LEGACY_RULES = [
  ['block-rm-rf-root', 'rm\\s+(-[a-zA-Z-]+\\s+)*-{1,2}[a-zA-Z]*[rR][a-zA-Z]*\\s+(-[a-zA-Z-]+\\s+)*/(\\s|$)', 'recursive rm of / is destructive'],
  ['block-rm-rf-home', 'rm\\s+(-[a-zA-Z-]+\\s+)*-{1,2}[a-zA-Z]*[rR][a-zA-Z]*\\s+(-[a-zA-Z-]+\\s+)*~/?(\\s|$)', 'recursive rm of ~ is destructive'],
  ['block-rm-rf-dot', 'rm\\s+(-[a-zA-Z-]+\\s+)*-{1,2}[a-zA-Z]*[rR][a-zA-Z]*\\s+(-[a-zA-Z-]+\\s+)*\\./?(\\s|$)', 'recursive rm of . is destructive'],
  ['block-git-force-push-main', 'git\\s+push\\s+([^\\s;&|]+\\s+)*(--force(-with-lease[^\\s;&|]*)?|-f)\\s+([^\\s;&|]+\\s+)*([^\\s;&|]*:)?\\+?(main|master)(\\s|$)|git\\s+push\\s+([^\\s;&|]+\\s+)*([^\\s;&|]*:)?\\+?(main|master)\\s+([^\\s;&|]+\\s+)*(--force(-with-lease[^\\s;&|]*)?|-f)(\\s|$)|git\\s+push\\s+([^\\s;&|]+\\s+)*\\+(main|master)(\\s|$)', 'force push to main/master'],
  ['block-git-reset-hard', 'git\\s+reset\\s+(-[a-zA-Z-]+\\s+)*--hard', 'git reset --hard'],
  ['block-git-clean-force', 'git\\s+clean\\s+(-[a-zA-Z-]+\\s+)*-{1,2}[a-zA-Z]*[fF][a-zA-Z]*(\\s|$)', 'git clean with -f/--force deletes untracked files'],
  ['block-docker-system-prune', 'docker\\s+system\\s+prune', 'docker system prune'],
  ['block-npm-publish', '(npm|pnpm|yarn)\\s+publish', 'package publish must be done manually'],
].map(([name, command_regex, reason]) => ({ name, match: { tool: 'Bash', command_regex }, decision: 'deny', reason: `Blocked by ai-dev-helm: ${reason}` }));

const AGENT_DEFAULTS = { enabled: true, default_subagent_model: 'gpt-6.2-sol', default_subagent_reasoning_effort: 'medium' };
// Values written by earlier releases; replaced on upgrade, while user-chosen values are preserved.
const LEGACY_SUBAGENT_MODELS = ['gpt-5.6-terra', 'gpt-6.1-sol'];
// SHA-256 (LF-normalized) of role files shipped by earlier releases, keyed by file name. An installed
// file that still matches its own earlier content was never customized, so it is updated.
const LEGACY_MANAGED_HASHES = new Map([
  ['helm-designer.toml', ['10480fa7450ee4889dd74fc9caa28b79ff68c3b041fd39a6336a3f65d3c0c779', '741098548bb1f7aee444da9827d622ce0b07311e5a20d673597910d54ac1a898']],
  ['helm-doc-reviewer.toml', ['8382a652d485484543ad9bf673050c800c5a9ca3985508083eeb7baf266a1781']],
  ['helm-explorer.toml', ['784b3f716591caae93daad12d400ba349b3b3dd2fc36a8186a7c187d37e9a79d', '0da7d42dcb35699cdf5ef395c8c54625de74ea603d3dd57431369c2b6b311574']],
  ['helm-implementer.toml', ['bfd2db79986fcecd38ca0d38eac4d645ec5564e749e15dcd9403f84c4590d77c', '802b6f3892bdf0871f4a2866ec253e72eaea75e2ecf41b2b783240c8fbef066a']],
  ['helm-reviewer.toml', ['bffebdc17000551cfe923d39210f09a3134868a88e02bd2ff80870526ed8672e', '01600364fa12cfddaac72dad6ef2e8168884a573930489c0ad41e35dc253e56a']],
  ['helm-visual-producer.toml', ['f78d7a4c54d00c2104bb8591ad140e79e48c7bdd8815b6de82aeb42703e0578e']],
]);

// 3.7.0: `upgrade` passes backup: false (a git-tracked file gets no .backup) and rules: false (it three-way merges
// .codex/rules itself). 3.7.2 (U2): `setUp` (init's) receives config.toml (written, or already holding the agent
// defaults), and each agent and rule file that holds the distributed content (written, or already equal) - not a
// customized one that is preserved, nor a config.toml that could not be read or whose [agents] is not a table and
// was left as it is (cycle 11).
// 3.11.1 (#279): config.toml is the product's file, so only the lines that change are edited: writing the parsed values
// back lost its comments, its order and the form of its strings. The edited text is read again, and written only when
// it gives exactly the values wanted; where it does not (agents = { ... }, dotted names), the warning says what to add.
function setupCodexRuntime(projectDir, { dryRun = false, codexDir = path.join(projectDir, '.codex'), backup: takeBackup = true, rules = true, setUp } = {}) {
  const warnings = [];
  const configPath = path.join(codexDir, 'config.toml');
  const shownPath = `${path.basename(codexDir)}/config.toml`;
  const exists = fs.existsSync(configPath);
  let config = {};
  let source = '';
  if (exists) {
    const buf = fs.readFileSync(configPath);
    try {
      if (!isUtf8(buf)) throw new Error('it is not UTF-8');
      source = buf.toString('utf8');
      config = toml.parse(source.replace(/^\uFEFF/, ''));
    } catch (error) { return [`Could not parse ${shownPath}; left it unchanged: ${error.message}`]; }
  }
  const before = Array.isArray(config.rules) ? [...config.rules] : [];
  const migration = migrateLegacyRules(config);
  warnings.push(...migration.warnings);
  // What to change in the text: the legacy rules by their place, and the [agents] lines to add or to replace.
  let oldModel = null;
  const edit = { removeRules: new Set(before.flatMap((rule, i) => (migration.removed.includes(rule) ? [i] : []))), dropEmptyRules: migration.changed && !before.length, add: {}, replace: {} };
  if (!config.agents || typeof config.agents !== 'object' || Array.isArray(config.agents)) {
    if (config.agents !== undefined) warnings.push('Preserved non-table [agents] setting; runtime defaults were not added.');
    else config.agents = {};
  }
  if (config.agents && typeof config.agents === 'object' && !Array.isArray(config.agents)) {
    for (const [key, value] of Object.entries(AGENT_DEFAULTS)) {
      if (!Object.prototype.hasOwnProperty.call(config.agents, key)) { config.agents[key] = value; edit.add[key] = value; }
    }
    if (LEGACY_SUBAGENT_MODELS.includes(config.agents.default_subagent_model)) {
      oldModel = config.agents.default_subagent_model;
      config.agents.default_subagent_model = AGENT_DEFAULTS.default_subagent_model;
      edit.replace.default_subagent_model = AGENT_DEFAULTS.default_subagent_model;
    }
  }
  const changes = migration.changed || Object.keys(edit.add).length > 0 || Object.keys(edit.replace).length > 0;
  const edited = changes ? editedConfig(source, edit, config) : source;
  if (edited === null) {
    const lines = Object.entries({ ...edit.add, ...edit.replace }).map(([key, value]) => `${key} = ${JSON.stringify(value)}`);
    const todo = [...(lines.length ? [`set under [agents]: ${lines.join(' / ')}`] : []),
      ...(migration.changed ? [`remove the rules ai-dev-helm once wrote there${migration.removed.length ? ` (${migration.removed.map((rule) => rule.name).join(', ')})` : ''}`] : [])];
    warnings.push(`ACTION REQUIRED: ${shownPath} was left unchanged: it is written in a form that cannot be edited line by line. By hand, ${todo.join('; and ')}.`);
  } else if (oldModel) {
    warnings.push(`${dryRun ? 'Would update' : 'Updated'} [agents] default_subagent_model from ${oldModel} to ${AGENT_DEFAULTS.default_subagent_model}.`);
  }
  if (!dryRun) {
    const agentsTable = config.agents && typeof config.agents === 'object' && !Array.isArray(config.agents);
    if (edited !== null && edited !== source) {
      fs.mkdirSync(codexDir, { recursive: true });
      if (exists && takeBackup) backup(configPath);
      fs.writeFileSync(configPath, edited, 'utf8');
    }
    if (Array.isArray(setUp) && edited !== null && (changes || agentsTable)) setUp.push(configPath);
    installManagedDirectory('codex-agents', path.join(codexDir, 'agents'), '', warnings, setUp);
    if (rules) installManagedDirectory('codex-rules', path.join(codexDir, 'rules'), '.template', warnings, setUp);
  }
  return warnings;
}

/** `source` with the changes made in its own lines, or null when that does not give the values of `wanted`. */
function editedConfig(source, edit, wanted) {
  const bom = source.startsWith('\uFEFF') ? '\uFEFF' : '';
  try {
    const text = editStatements(source.slice(bom.length), edit);
    return sameTomlValue(toml.parse(text), wanted) ? bom + text : null;
  } catch { return null; }
}

function migrateLegacyRules(config) {
  if (!config || !Object.prototype.hasOwnProperty.call(config, 'rules')) return { removed: [], warnings: [], changed: false };
  if (!Array.isArray(config.rules)) {
    return { removed: [], warnings: ['ACTION REQUIRED: preserved non-array Codex rules setting; migrate it manually to a .rules file.'], changed: false };
  }
  const removed = [];
  const retained = [];
  const warnings = [];
  for (const rule of config.rules) {
    if (LEGACY_RULES.some((legacy) => sameTomlValue(legacy, rule))) removed.push(rule);
    else {
      retained.push(rule);
      const name = rule && typeof rule.name === 'string' ? ` \"${rule.name}\"` : '';
      warnings.push(`ACTION REQUIRED: preserved unknown Codex [[rules]] entry${name}; move it to a .rules file manually.`);
    }
  }
  if (retained.length === 0) delete config.rules;
  else config.rules = retained;
  return { removed, warnings, changed: removed.length > 0 || retained.length === 0 };
}

function installManagedDirectory(templateDirectory, destination, suffix = '', warnings = [], setUp = null) {
  const holds = (f) => { if (Array.isArray(setUp)) setUp.push(f); };
  const source = path.join(PACKAGE_ROOT, 'templates', templateDirectory);
  if (!fs.existsSync(source)) return;
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    if (!entry.isFile() || (suffix && !entry.name.endsWith(suffix))) continue;
    const destinationPath = path.join(destination, suffix ? entry.name.slice(0, -suffix.length) : entry.name);
    const sourceContent = fs.readFileSync(path.join(source, entry.name), 'utf8');
    if (fs.existsSync(destinationPath)) {
      const installed = fs.readFileSync(destinationPath, 'utf8');
      if (normalizeEol(installed) === normalizeEol(sourceContent)) { holds(destinationPath); continue; }
      if ((LEGACY_MANAGED_HASHES.get(path.basename(destinationPath)) || []).includes(sha256(normalizeEol(installed)))) {
        fs.writeFileSync(destinationPath, sourceContent, 'utf8');
        holds(destinationPath);
        warnings.push(`Updated managed role file from a previous release: ${path.basename(destinationPath)}`);
        continue;
      }
      warnings.push(`Preserved customized managed ${templateDirectory === 'codex-agents' ? 'role file' : 'safety rule file'}: ${path.basename(destinationPath)}`);
      continue;
    }
    fs.writeFileSync(destinationPath, sourceContent, 'utf8');
    holds(destinationPath);
  }
}

function normalizeEol(text) { return text.replace(/\r\n/g, '\n'); }
function sha256(text) { return crypto.createHash('sha256').update(text, 'utf8').digest('hex'); }
function backup(filePath) { fs.copyFileSync(filePath, `${filePath}.backup.${new Date().toISOString().replace(/[-:.TZ]/g, '')}`); }
function sameTomlValue(left, right) {
  if (left === right || (Number.isNaN(left) && Number.isNaN(right))) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => sameTomlValue(value, right[index]));
  }
  // A date has no keys of its own, so any two looked the same.
  if (left instanceof Date || right instanceof Date) return left instanceof Date && right instanceof Date && left.constructor === right.constructor && String(left.toISOString()) === String(right.toISOString());
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return leftKeys.length === rightKeys.length && leftKeys.every((key, index) => key === rightKeys[index] && sameTomlValue(left[key], right[key]));
}

module.exports = { setupCodexRuntime, migrateLegacyRules };
