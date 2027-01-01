'use strict';

const fs = require('fs');
const path = require('path');
const { readJsonFile, writeJsonFile } = require('./utils');

/**
 * Merge settings from a template into an existing settings file.
 *
 * Behavior:
 * - Creates a timestamped backup of the existing file
 * - Top-level keys from template are added as defaults (existing values preserved)
 * - Keys listed in `options.upgradeKeys` are force-overwritten with template values
 * - permissions.deny lists are merged (union)
 * - permissions.allow is preserved (defaulted to [] if missing)
 * - All other permissions keys (defaultMode, additionalDirectories, etc.) are preserved
 * - hooks are preserved from existing file
 * - env is merged per variable: variables missing from the existing file are
 *   added, existing values are never changed
 *
 * @param {string} targetPath - Path to the existing settings file (created if missing)
 * @param {string} templatePath - Path to the template settings file
 * @param {Object} [options]
 * @param {string[]} [options.upgradeKeys] - Top-level keys to force-overwrite from template
 * @param {boolean} [options.mergeEnv] - Opt-in: add template env variables the user has not set
 *   (project settings only; never for the global ~/.claude/settings.json, where it would
 *   re-add variables the user removed)
 */
function mergeSettings(targetPath, templatePath, options = {}) {
  const upgradeKeys = Array.isArray(options.upgradeKeys) ? options.upgradeKeys : [];
  // Read or initialize existing settings
  let existing = {};
  const isNewFile = !fs.existsSync(targetPath);
  if (fs.existsSync(targetPath)) {
    // Create backup. Millisecond resolution: two merges inside the same
    // second must not overwrite the pristine backup with the merged file.
    // 3.7.0: `upgrade` passes backup: false for a git-tracked file (git keeps it).
    const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
    const backup = options.backup === false ? null : `${targetPath}.backup.${timestamp}`;
    if (backup) {
      fs.copyFileSync(targetPath, backup);
      console.log(`  Backup created: ${backup}`);
    }

    try {
      existing = readJsonFile(targetPath);
    } catch (parseErr) {
      throw new Error(`Failed to parse ${targetPath}: ${parseErr.message}. Check for JSON syntax errors.${backup ? ` Backup: ${backup}` : ''}`);
    }
  } else {
    const dir = path.dirname(targetPath);
    fs.mkdirSync(dir, { recursive: true });
  }

  let template;
  try {
    template = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
  } catch (parseErr) {
    throw new Error(`Failed to parse template ${templatePath}: ${parseErr.message}`);
  }

  // Apply top-level settings from template as defaults (existing values take precedence,
  // unless the key is listed in upgradeKeys, in which case the template value is forced).
  for (const key of Object.keys(template)) {
    if (key !== 'permissions' && key !== 'hooks' && key !== 'env') {
      if (!(key in existing) || upgradeKeys.includes(key)) {
        existing[key] = template[key];
      }
    }
  }

  // env: add only the variables the user has not set (per key), so a value the
  // user chose is kept and an existing env block does not hide new defaults.
  const isPlainObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
  // Earlier Claude installations can already have per-model context windows
  // and effort choices. Fill only missing defaults in the shipped model rows.
  if (isPlainObject(template.modelSettings) && isPlainObject(existing.modelSettings)) {
    for (const [model, defaults] of Object.entries(template.modelSettings)) {
      if (!isPlainObject(defaults) || !Object.hasOwn(defaults, 'effortLevel')) continue;
      if (!(model in existing.modelSettings)) existing.modelSettings[model] = {};
      if (!Object.hasOwn(existing.modelSettings, model)) continue;
      const current = existing.modelSettings[model];
      if (isPlainObject(current) && !('effortLevel' in current)) current.effortLevel = defaults.effortLevel;
      if (current?.effortLevel !== defaults.effortLevel) console.warn('  Preserved custom effort setting for ' + model);
    }
    if (existing.env?.CLAUDE_CODE_EFFORT_LEVEL || process.env.CLAUDE_CODE_EFFORT_LEVEL) {
      console.warn('  CLAUDE_CODE_EFFORT_LEVEL overrides role and model effort. Check it before delegating.');
    }
  }
  // A brand-new file is seeded with the template env either way.
  if ((options.mergeEnv === true || isNewFile) && isPlainObject(template.env)) {
    if (!('env' in existing)) existing.env = {};
    if (isPlainObject(existing.env)) {
      for (const [name, value] of Object.entries(template.env)) {
        if (!(name in existing.env)) existing.env[name] = value;
      }
    }
  }

  // 3.7.1 (D6): mergeDeny: false leaves permissions as the product wrote it - a missing permissions / allow is not
  // created (an adopter's settings gained an empty "permissions": { "allow": [] }).
  const ownPermissions = options.mergeDeny === false;
  // Ensure permissions is a plain object; a string/array/number here would
  // otherwise throw an opaque TypeError below (the backup already exists, so
  // normalizing the invalid shape is recoverable). With mergeDeny: false a missing one stays missing, but one of an
  // invalid shape is still normalized (Claude Code reports such a settings file as invalid).
  const validPermissions = existing.permissions && typeof existing.permissions === 'object' && !Array.isArray(existing.permissions);
  if (!validPermissions && (!ownPermissions || Object.prototype.hasOwnProperty.call(existing, 'permissions'))) {
    existing.permissions = {};
  }

  // Merge deny lists (union) - all other permissions keys are preserved.
  // 3.7.0 (C3g): mergeDeny: false (the manifest's settings.mergeDeny) leaves a
  // product's own deny list as it is (an adopter keeps its own).
  if (options.mergeDeny !== false) {
    const existingDeny = new Set(
      Array.isArray(existing.permissions.deny) ? existing.permissions.deny : []
    );
    const templateDeny = template.permissions?.deny || [];
    for (const rule of templateDeny) {
      existingDeny.add(rule);
    }
    existing.permissions.deny = [...existingDeny].sort();
  }

  // Ensure allow list exists
  if (!ownPermissions && !existing.permissions.allow) {
    existing.permissions.allow = [];
  }

  // Write merged settings
  writeJsonFile(targetPath, existing);
  console.log('  Settings merged');
}

module.exports = { mergeSettings };
