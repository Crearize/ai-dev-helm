'use strict';

const fs = require('fs');
const path = require('path');
const { isUtf8 } = require('buffer');
const {
  PACKAGE_ROOT,
  SKILL_SCOPE,
  TOOL_IDS,
  ALL_TOOL_IDS,
  TOOL_LABELS,
  createPrompter,
  copyDirSync,
  copyFilesSync,
  copyFileKeepingLocal,
  detectStacks,
  detectProjectSkills,
  copySelectedSkills,
  parseNumberSelection,
  gitIgnoredPaths,
  gitLocationProblem,
  readJsonFile,
  writeJsonFile,
} = require('./utils');
const { mergeSettings } = require('./merge-settings');
const { setupCodexRuntime } = require('./codex-runtime');
const { setupRuntimeHooks } = require('./runtime-hooks');
const { linkSkills } = require('./link-skills');
const { plainDirectory, skillRoots } = require('./skill-targets');

/**
 * Resolve init choices from CLI flags (H-54). Returns, per field, a value or
 * undefined ("ask the prompter"). Interactive = a TTY without --yes. When
 * non-interactive, project name and tools must be given unless --yes (which
 * falls back to the directory name / all three tools - 3.7.1 D8); skills default to all and
 * stacks to the single detected one. Never prompts; throws on bad input.
 */
function resolveInitChoices(options = {}, { isTTY = false, cwd = process.cwd() } = {}) {
  const list = (v) => (v === undefined || v === null || v === ''
    ? undefined
    : String(v).split(',').map((s) => s.trim()).filter(Boolean));
  const nonInteractive = Boolean(options.yes) || !isTTY;
  const missing = [];
  const out = {};

  out.projectName = options.projectName;
  if (out.projectName === undefined && nonInteractive) {
    if (options.yes) out.projectName = path.basename(cwd);
    else missing.push('--project-name');
  }
  if (out.projectName !== undefined && !(out.projectName.length > 0 && /^[^\x00-\x1f]+$/.test(out.projectName))) {
    throw new Error('Invalid --project-name: use a non-empty name without control characters.');
  }

  out.tools = list(options.tools);
  if (out.tools === undefined && nonInteractive) {
    // 3.7.1 (D8): every product may be worked on with any of the tools; a tool no one starts does nothing.
    if (options.yes) out.tools = [...ALL_TOOL_IDS];
    else missing.push('--tools');
  }
  const badTool = (out.tools || []).find((t) => !ALL_TOOL_IDS.includes(t));
  if (badTool) throw new Error(`Unknown tool "${badTool}". Valid: ${ALL_TOOL_IDS.join(', ')}`);

  const skills = list(options.skills);
  if (skills === undefined && nonInteractive) {
    out.skillChoice = SKILL_SCOPE.ALL;
  } else if (skills !== undefined) {
    const first = skills[0].toLowerCase();
    if (skills.length === 1 && first === 'all') out.skillChoice = SKILL_SCOPE.ALL;
    else if (skills.length === 1 && first === 'superpowers') out.skillChoice = SKILL_SCOPE.SUPERPOWERS_ONLY;
    else if (skills.length === 1 && first === 'project') out.skillChoice = SKILL_SCOPE.PROJECT_ONLY;
    else {
      const available = detectProjectSkills(path.join(PACKAGE_ROOT, 'skills', 'project'));
      const bad = skills.find((s) => !available.includes(s));
      if (bad) throw new Error(`Unknown skill "${bad}" in --skills. Use all|superpowers|project or: ${available.join(', ')}`);
      out.skillChoice = SKILL_SCOPE.CUSTOM;
      out.selectedProjectSkills = skills;
    }
  }

  const stacks = list(options.stacks);
  const available = detectStacks();
  if (stacks !== undefined) {
    const bad = stacks.find((s) => !available.includes(s));
    if (bad) throw new Error(`Unknown stack "${bad}". Available: ${available.join(', ')}`);
    out.stacks = stacks;
  } else if (nonInteractive) {
    out.stacks = available.length === 1 ? [available[0]] : [];
    if (options.yes && available.length > 1) {
      console.log(`--yes: ${available.length} stacks detected (${available.join(', ')}); none chosen. Pass --stacks <name> to apply one.`);
    }
  }

  if (missing.length > 0) {
    throw new Error(`Non-interactive init (no TTY) requires ${missing.join(' and ')} (or pass --yes for defaults).`);
  }
  return out;
}

/** The tool prompt's answer: numbers, or nothing for all three tools (3.7.1 D8). */
function toolsFromAnswer(tokens) {
  if (!tokens || tokens.length === 0) return { selected: [...ALL_TOOL_IDS], warnings: [] };
  return parseNumberSelection(tokens, ALL_TOOL_IDS);
}

/**
 * Review guides a stack ships only as a fallback: when any other selected
 * stack provides a guide with the same file name, that stack's version wins
 * and the fallback is not copied. nextjs-react's Node/TypeScript
 * review-backend.md therefore yields to java-springboot's (#132).
 */
const FALLBACK_REVIEW_GUIDES = {
  'nextjs-react': ['review-backend.md'],
};

async function doInit(options = {}) {
  const { dryRun = false } = options;
  // 3.7.2 (rule 3, utils.gitLocationProblem): with only one of GIT_DIR / GIT_WORK_TREE, init writes nothing (which
  // files git tracks and ignores - the skills copies, the ignore warning - would be read from the wrong place).
  if (!dryRun && gitLocationProblem('init')) throw new Error(gitLocationProblem('init'));
  if (dryRun && gitLocationProblem(null)) console.log(`  WARNING: ${gitLocationProblem(null)}`);
  // 3.7.0 (C3b): an installed product is updated by `upgrade` (three-way merge, verification); a second init only
  // runs with --force, as before 3.7.0.
  const installed = readInstalledVersion(process.cwd());
  if (installed && !options.force) {
    throw new Error(`ai-dev-helm ${installed} is already installed here (.ai-dev-helm.json). Update it with \`npx -y @crearize/ai-dev-helm@${require('../package.json').version} upgrade\` (see documents/development/harness-upgrade.md), or re-run init with --force to overwrite as before 3.7.0.`);
  }
  const choices = resolveInitChoices(options, { isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY) });
  const interactive = [choices.projectName, choices.tools, choices.skillChoice, choices.stacks].some((v) => v === undefined);
  const prompter = interactive ? createPrompter() : { close() {} };
  const projectDir = process.cwd();
  // 3.7.0 (C3j/C3g): the manifest-only keys (workflow, apps, settings) from --config, else from the recorded manifest
  // (a re-run with --force keeps them).
  const workflowLib = require('./workflow');
  let extras;
  if (options.config) extras = workflowLib.readExtrasFile(options.config);
  else {
    let recorded = null;
    try { recorded = readJsonFile(path.join(projectDir, '.ai-dev-helm.json')); } catch { /* none */ }
    extras = workflowLib.extrasErrors(recorded).length ? {} : workflowLib.extrasOf(recorded);
  }
  // Two copy policies. Harness-owned trees (skills, documents/development,
  // hooks, review-prompt.md ...) are always overwritten. Adopter-editable
  // files (rules, review guides, lint configs) use `editable`: hashes of what
  // init wrote are recorded in .ai-dev-helm.json (`files`); an edited or
  // unrecorded file is kept and the new version goes to *.ai-dev-helm-new
  // (collected in `kept`).
  const prior = readRecordedHashes(projectDir);
  // 3.7.1 (D6): a product that declares its own review-budget (reviewBudgetScript, kept by a re-run with --force)
  // reads the distributed calls of the hook as calls of that file, as upgrade does.
  let recordedManifest = null;
  let newLedger = false;
  try { recordedManifest = readJsonFile(path.join(projectDir, '.ai-dev-helm.json')); } catch { /* none */ }
  const reviewBudgetScript = require('./runtime-hooks').declaredHooks(recordedManifest).declared['review-budget.cjs'];
  // 3.7.2 (U2): `written` keeps its 3.7.1 meaning - the distributed copies this init wrote, which the reviewBudgetScript
  // reading and the skills copy read - and `setUp` receives every other file init writes (noteWritten); the ignore
  // warning reads both. Root rule files never go into `written` (the reading would rewrite the product's text - cycle 11).
  const fileOpts = { dryRun, kept: [], projectDir, prior, records: { ...prior }, extras, written: [], setUp: [] };
  const editable = { ...fileOpts, protect: true };

  try {
    // 1. Project name (with validation)
    let projectName = choices.projectName;
    while (projectName === undefined) {
      const input = await prompter.promptInput('Project name: ');
      if (input.length > 0 && /^[^\x00-\x1f]+$/.test(input)) {
        projectName = input;
      } else {
        console.log('Invalid project name. Please enter a non-empty name without control characters.');
      }
    }

    // 2. AI tool selection (multi-select)
    let selectedTools = choices.tools || [];
    if (choices.tools === undefined) {
      console.log('');
      console.log('Select AI tool(s) (enter numbers separated by spaces, e.g. "1 3"; Enter for all three):');
      ALL_TOOL_IDS.forEach((id, i) => console.log(`  ${i + 1}) ${TOOL_LABELS[id]}`));
      while (selectedTools.length === 0) {
        const toolInput = await prompter.promptMultiple('> ');
        const { selected, warnings } = toolsFromAnswer(toolInput);
        warnings.forEach((w) => console.log(`  Warning: ${w}`));
        selectedTools = selected;
        if (selectedTools.length === 0) {
          console.log('Please select at least one AI tool.');
        }
      }
    }

    // 3. Skill scope
    let skillChoice = choices.skillChoice;
    if (skillChoice === undefined) {
      console.log('');
      skillChoice = await prompter.promptSelect('Select skill scope:', [
        'All skills (superpowers + project)',
        'superpowers skills only',
        'project skills only',
        'Custom selection',
      ]);
    }

    let selectedProjectSkills = choices.selectedProjectSkills || null;
    if (skillChoice === SKILL_SCOPE.CUSTOM && choices.selectedProjectSkills === undefined) {
      const projectSkillsDir = path.join(PACKAGE_ROOT, 'skills', 'project');
      const availableSkills = detectProjectSkills(projectSkillsDir);

      if (availableSkills.length === 0) {
        console.log('No project skills found. Continuing with superpowers only.');
        selectedProjectSkills = [];
      } else {
        console.log('');
        console.log('superpowers skills: (all included)');
        console.log('');
        console.log('Select project skills (enter numbers, space-separated, or \'all\'):');
        availableSkills.forEach((s, i) => console.log(`  ${i + 1}) ${s}`));
        const skillInput = await prompter.promptMultiple('> ');

        if (skillInput.length === 1 && skillInput[0].toLowerCase() === 'all') {
          selectedProjectSkills = availableSkills;
        } else if (skillInput.length === 0) {
          console.log('No skills selected. Continuing with superpowers only.');
          selectedProjectSkills = [];
        } else {
          const { selected, warnings } = parseNumberSelection(skillInput, availableSkills);
          warnings.forEach((w) => console.log(`  Warning: ${w}`));
          selectedProjectSkills = selected;
        }
      }
    }

    // 4. Detect and select stacks
    const stacks = detectStacks();
    let selectedStacks = [];

    if (choices.stacks !== undefined) {
      selectedStacks = choices.stacks;
    } else if (stacks.length === 1) {
      console.log('');
      console.log(`Tech stack: ${stacks[0]} (auto-applied)`);
      selectedStacks = [stacks[0]];
    } else if (stacks.length > 1) {
      console.log('');
      console.log('Available tech stacks (enter numbers separated by spaces):');
      stacks.forEach((s, i) => console.log(`  ${i + 1}) ${s}`));
      const stackInput = await prompter.promptMultiple('> ');
      const { selected, warnings } = parseNumberSelection(stackInput, stacks);
      warnings.forEach((w) => console.log(`  Warning: ${w}`));
      selectedStacks = selected;
    }

    if (dryRun) {
      console.log('');
      console.log('[dry-run] The following actions would be performed:');
    }

    // 5. Copy skills
    console.log('');
    console.log('--- Setting up skills ---');
    const installTree = (tree, selection, extra) => {
      const source = path.join(PACKAGE_ROOT, 'skills', tree);
      for (const rel of skillRoots(recordedManifest, tree)) {
        const dest = path.join(projectDir, rel);
        checkSkillDestination(projectDir, rel, source);
        if (selection) copySelectedSkills(source, dest, selection, { ...fileOpts, ...extra });
        else copyDirSync(source, dest, fileOpts);
        if (!dryRun) console.log(`  Skills copied to ${rel}/`);
      }
    };

    // Copy superpowers (all options except "project only")
    if (skillChoice === SKILL_SCOPE.ALL || skillChoice === SKILL_SCOPE.SUPERPOWERS_ONLY || skillChoice === SKILL_SCOPE.CUSTOM) {
      installTree('superpowers');
    }
    // Copy project skills. The Design Gate (superpowers: brainstorming) needs the skills in GATE_SKILLS, so they come
    // with it whatever was chosen (3.11.0, #270). The manifest keeps the product's own choice.
    if (skillChoice === SKILL_SCOPE.ALL || skillChoice === SKILL_SCOPE.PROJECT_ONLY) {
      installTree('project');
    } else {
      const chosen = skillChoice === SKILL_SCOPE.CUSTOM && selectedProjectSkills || [];
      installTree('project', [...new Set([...chosen, ...GATE_SKILLS])], { skillsOnly: !chosen.length });
    }

    // 6. Copy stacks and shared resources
    console.log('');
    console.log('--- Setting up documents and review guides ---');
    for (const stack of selectedStacks) {
      const stackDir = path.join(PACKAGE_ROOT, 'stacks', stack);
      if (!fs.existsSync(stackDir)) continue;

      const reviewDir = path.join(stackDir, 'review-guides');
      if (fs.existsSync(reviewDir)) {
        // Fallback guides (FALLBACK_REVIEW_GUIDES) are skipped when another
        // selected stack ships a same-named guide, so two stacks never write
        // the same .github/ file (#132). A skipped file is never written or
        // recorded, so re-init hash tracking / .ai-dev-helm-new is unchanged.
        const filter = (srcFile) => {
          const name = path.basename(srcFile);
          if (!(FALLBACK_REVIEW_GUIDES[stack] || []).includes(name)) return true;
          return !selectedStacks.some(
            // Only a non-fallback copy wins; two fallbacks for one name never cancel each other out.
            // (Unreachable while nextjs-react is the only stack with fallbacks; kept for the next one.)
            (other) => other !== stack && !(FALLBACK_REVIEW_GUIDES[other] || []).includes(name)
              && fs.existsSync(path.join(PACKAGE_ROOT, 'stacks', other, 'review-guides', name))
          );
        };
        copyFilesSync(reviewDir, path.join(projectDir, '.github'), { ...editable, filter });
      }

      const docsDir = path.join(stackDir, 'documents');
      if (fs.existsSync(docsDir)) {
        copyDirSync(docsDir, path.join(projectDir, 'documents', 'development'), { ...fileOpts, filter: keepSeeds(projectDir, docsDir) });
      }
    }

    const sharedReview = path.join(PACKAGE_ROOT, 'shared', 'review-guides');
    if (fs.existsSync(sharedReview)) {
      // 3.7.0 (C3c): review-prompt.md is adopter-editable like the other guides (an edit is kept, the new version goes
      // to .ai-dev-helm-new), no longer always overwritten.
      copyFilesSync(sharedReview, path.join(projectDir, '.github'), editable);
    }
    const sharedDocs = path.join(PACKAGE_ROOT, 'shared', 'documents');
    if (fs.existsSync(sharedDocs)) {
      copyDirSync(sharedDocs, path.join(projectDir, 'documents', 'development'), { ...fileOpts, filter: keepSeeds(projectDir, sharedDocs) });
    }
    seedTestRecommendationLedger(projectDir, fileOpts);
    newLedger = seedFormalVerificationLedger(projectDir, fileOpts);
    if (!dryRun) {
      console.log('  Documents and review guides copied');
    }

    // 6.5. Copy pre-built lint assets
    copyLintAssets(projectDir, selectedStacks, editable);

    // 7. PR template
    const prTemplateSrc = path.join(PACKAGE_ROOT, 'templates', 'PULL_REQUEST_TEMPLATE.md');
    if (fs.existsSync(prTemplateSrc)) {
      // 3.7.0 (C3c): protected by the recorded hash like the review guides (an edited template is kept).
      if (dryRun) {
        console.log(`  [dry-run] Would copy PR template to .github/PULL_REQUEST_TEMPLATE.md`);
        copyFileKeepingLocal(prTemplateSrc, path.join(projectDir, '.github', 'PULL_REQUEST_TEMPLATE.md'), editable);
      } else {
        fs.mkdirSync(path.join(projectDir, '.github'), { recursive: true });
        copyFileKeepingLocal(prTemplateSrc, path.join(projectDir, '.github', 'PULL_REQUEST_TEMPLATE.md'), editable);
        console.log('  PR template copied');
      }
    }

    // 7.5. Ignore local workflow artifacts
    const gitignoreWarning = ensureGitignoreEntries(projectDir, fileOpts);

    // 8. AI tool specific setup
    console.log('');
    console.log('--- Setting up AI tool configuration ---');

    // Collects the ACTION REQUIRED warnings from ensureClaudeGateRegistration
    // / upgradeCodexHooksFile (a settings.json/hooks.json shape they don't
    // understand leaves the gate unregistered). Printed once more, right
    // before "Setup complete!", so they aren't missed mid-run.
    const actionRequiredWarnings = gitignoreWarning ? [gitignoreWarning] : [];
    if (!dryRun) {
      fileOpts.skillLinks = linkSkills({ dir: projectDir, tools: selectedTools, manifest: recordedManifest || {} });
      for (const line of fileOpts.skillLinks.lines) console.log(`  ${line}`);
      for (const problem of fileOpts.skillLinks.problems) {
        if (!fileOpts.skillLinks.results.some((r) => r.copySafe && r.path === path.join(projectDir, problem.path))) {
          actionRequiredWarnings.push(`ACTION REQUIRED: link-skills: ${problem.path}: ${problem.why}`);
        }
      }
    }

    if (selectedTools.includes(TOOL_IDS.CLAUDE_CODE)) {
      actionRequiredWarnings.push(...setupClaudeCode(projectDir, selectedStacks, fileOpts, editable));
    }

    if (selectedTools.includes(TOOL_IDS.CURSOR)) {
      // 3.7.1 (D4): a Cursor-only product gets its own copy of the gate (the others' .claude / .codex copy serves).
      const cursorOnly = !selectedTools.includes(TOOL_IDS.CLAUDE_CODE) && !selectedTools.includes(TOOL_IDS.CODEX);
      actionRequiredWarnings.push(...setupCursor(projectDir, selectedStacks, { ...fileOpts, copyGate: cursorOnly }));
    }

    if (selectedTools.includes(TOOL_IDS.CODEX)) {
      actionRequiredWarnings.push(...setupCodex(projectDir, selectedStacks, fileOpts, editable));
    }

    // 9. Replace placeholders
    if (!dryRun) {
      for (const file of ['CLAUDE.md', '.cursorrules', 'AGENTS.md']) {
        const filePath = path.join(projectDir, file);
        if (fs.existsSync(filePath)) {
          const before = fs.readFileSync(filePath, 'utf8');
          const content = before.replace(/\{\{PROJECT_NAME\}\}/g, () => projectName);
          if (content !== before) {
            fs.writeFileSync(filePath, content, 'utf8');
            noteWritten(fileOpts, filePath);
          }
        }
      }
    } else {
      console.log('  [dry-run] Would replace {{PROJECT_NAME}} placeholders');
    }
    if (reviewBudgetScript && !dryRun) {
      const skillTargets = require('./skill-targets');
      const read = skillTargets.applyReviewBudgetScript(projectDir, reviewBudgetScript, fileOpts.written);
      if (read.length) console.log(`  review-budget calls read as ${reviewBudgetScript} (reviewBudgetScript) in ${read.length} file(s)`);
    }

    // 10. Record applied ai-dev-helm version
    writeVersionManifest(
      projectDir,
      { tools: selectedTools, stacks: selectedStacks, skillScope: skillChoice, files: fileOpts.records, projectName, skills: selectedProjectSkills, extras: options.config ? extras : null },
      fileOpts
    );

    if (fileOpts.kept.length > 0) {
      console.log('');
      console.log(`  ACTION REQUIRED: ${fileOpts.kept.length} file(s) ${dryRun ? 'would be ' : ''}kept (edited or not recorded by an earlier init; local edits not overwritten). ${dryRun ? 'Each would get' : 'Each has'} a *.ai-dev-helm-new with the upstream version: merge it into the file (keep project customizations, take upstream changes), then delete the .new (see documents/development/harness-upgrade.md):`);
      fileOpts.kept.forEach((f) => console.log(`    ${path.relative(projectDir, f)}.ai-dev-helm-new`));
    }
    if (actionRequiredWarnings.length > 0) {
      console.log('');
      actionRequiredWarnings.forEach((warning) => console.log(`  ${warning}`));
    }
    const ignored = dryRun ? [] : ignoredInitFiles(projectDir, [...fileOpts.written, ...fileOpts.setUp]);
    if (ignored.length > 0) {
      console.log('');
      console.log(`  WARNING: ${ignored.length} file(s) init wrote are ignored by git and not tracked - a fresh checkout will not have them. Track them (git add -f <file>) or change the ignore rule:`);
      ignored.forEach((rel) => console.log(`    ${rel}`));
    }
    console.log('');
    console.log(dryRun ? '[dry-run] No files were modified.' : 'Setup complete!');
    if (!dryRun) {
      console.log('');
      console.log('Next steps:');
      console.log('  1. Review and customize CLAUDE.md / .cursorrules');
      console.log('  2. Update tech stack and port information');
      console.log('  3. Add project-specific coding rules');
      console.log('  4. Run the lint-scaffolding skill to wire the lint/ assets and create the lint:all command');
      console.log('  5. Commit the generated files');
      // 3.12.0 (#286): asked for once, where the harness is new. Not by `upgrade`, and not again by a re-run.
      if (newLedger) console.log('  6. Check the existing features once with the formal-verification skill (references/existing-features.md; one line is enough when there are none). The setup is not finished until its ledger is');
      if (selectedTools.includes(TOOL_IDS.CODEX)) {
        console.log('');
        CODEX_TRUST_GUIDANCE.forEach((line) => console.log(line));
      }
    }
  } finally {
    prompter.close();
  }
}

/**
 * 3.7.2 (U2): records a file init sets up in `options.setUp` (fileOpts.setUp). Every place init writes records
 * its file here (the 3.7.2 quality-check, cycles 9 and 10: guessing them from the directories init writes into named
 * the product's own files there, and missed the hooks a re-run overwrote): a file init created or rewrote, and a file
 * it sets up that already held what it writes - a distributed file holding the distributed content (as
 * utils.copyFileKeepingLocal does), a registration file (settings.json, the hooks files, .codex/config.toml) holding
 * the harness's registrations. The root rule files and .gitignore are the product's text: they count only when init
 * wrote them. Not a file init left as the product's (a kept edit, a customized or unreadable file), nor a
 * *.ai-dev-helm-new or *.backup.<time> it made. A new place init writes must record its file here (the test
 * "every file init creates is recorded" fails otherwise). Not `options.written`: that list is also what the
 * reviewBudgetScript reading rewrites (the 3.7.2 quality-check, cycle 11: a root rule file there had the product's own
 * sentences read as the declared script).
 */
function noteWritten(options, file) {
  if (options && Array.isArray(options.setUp)) options.setUp.push(file);
}

/**
 * 3.7.2 (U2): the files init recorded (fileOpts.setUp - noteWritten; fileOpts.written - utils.copyFileKeepingLocal) that git ignores and does
 * not track - a fresh checkout would not have them. Nothing else is looked at. The copies the link fallback makes
 * under <tool>/skills stand in for a link, and a *.ai-dev-helm-new or *.backup.<time> is the harness's own leftover;
 * all are ignored on purpose.
 */
const IGNORED_ON_PURPOSE_RE = /^\.(?:claude|codex|cursor)\/skills\/|\.ai-dev-helm-new$|\.backup\.[0-9]+$/;
function ignoredInitFiles(projectDir, written = []) {
  const rels = new Set();
  for (const file of written || []) {
    const rel = path.relative(projectDir, file).split(path.sep).join('/');
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !IGNORED_ON_PURPOSE_RE.test(rel)) rels.add(rel);
  }
  return gitIgnoredPaths(projectDir, [...rels]);
}

// Codex skips hooks it has not been told to trust, without a warning (H-52),
// so a fresh or re-run init with Codex ends with how to turn the gate on.
const CODEX_TRUST_GUIDANCE = [
  'ACTION REQUIRED (Codex): quality-gate, review-budget, the guards and context-handoff do not run until',
  '  you trust the .codex/hooks.json hooks in Codex - and Codex shows no warning. Trust them',
  '  when Codex starts (Hooks need review) or in /hooks.',
  '  - Trust them again whenever hooks.json changes (matcher, command, timeout, order).',
  '  - Trust is recorded per Codex config location (CODEX_HOME): after switching Codex',
  '    accounts or config locations (an orca account switch, for example), trust them there too.',
  '  - The project itself must be trusted, or Codex does not read .codex/.',
  '  - Check (read-only): npx @crearize/ai-dev-helm codex-trust --dir . [--codex-home <dir>]',
];

/** Project skills the Design Gate calls. */
const GATE_SKILLS = ['formal-verification'];

const SKILL_SCOPE_LABELS = {
  [SKILL_SCOPE.ALL]: 'all',
  [SKILL_SCOPE.SUPERPOWERS_ONLY]: 'superpowers-only',
  [SKILL_SCOPE.PROJECT_ONLY]: 'project-only',
  [SKILL_SCOPE.CUSTOM]: 'custom',
};

/**
 * Write .ai-dev-helm.json recording which ai-dev-helm version was applied,
 * so consuming projects can diff against future releases when re-syncing.
 * Overwrites any existing manifest (re-running init updates the record).
 * `files` maps adopter-editable paths to the sha256 init last wrote, so the
 * next init can tell an unedited file (refresh) from an edited one (keep).
 * @param {string} projectDir - Project root path
 * @param {Object} applied
 * @param {string[]} applied.tools - Selected tool ids
 * @param {string[]} applied.stacks - Selected stack names
 * @param {number} applied.skillScope - SKILL_SCOPE value
 * @param {Object} [fileOptions] - Options passed to file operations
 */
/**
 * 3.7.0 (C3c): templates the product writes into (error-codes, naming conventions, coding rules - upgrade's default
 * seeds) are created when missing and never overwritten by a re-run of init. A copyDirSync filter for `srcRoot`
 * copied to documents/development.
 */
function keepSeeds(projectDir, srcRoot) {
  const { DEFAULT_SEED, globRe } = require('./upgrade');
  const patterns = DEFAULT_SEED.map((s) => globRe(s.path));
  return (srcFile) => {
    const rel = `documents/development/${path.relative(srcRoot, srcFile).split(path.sep).join('/')}`;
    return !(patterns.some((re) => re.test(rel)) && fs.existsSync(path.join(projectDir, ...rel.split('/'))));
  };
}

/** The version an existing manifest records, or null (no manifest, unreadable, or no version). */
function readInstalledVersion(projectDir) {
  try {
    const m = readJsonFile(path.join(projectDir, '.ai-dev-helm.json'));
    return m && typeof m.version === 'string' ? m.version : null;
  } catch {
    return null;
  }
}

/** Recorded adopter-editable file hashes from an existing manifest (empty if none/unreadable). */
function readRecordedHashes(projectDir) {
  try {
    const m = readJsonFile(path.join(projectDir, '.ai-dev-helm.json'));
    return m && typeof m.files === 'object' && m.files !== null && !Array.isArray(m.files) ? { ...m.files } : {};
  } catch {
    return {};
  }
}

function writeVersionManifest(projectDir, { tools, stacks, skillScope, files, projectName, skills, extras }, fileOptions = {}) {
  const manifestPath = path.join(projectDir, '.ai-dev-helm.json');
  if (fileOptions.dryRun) {
    console.log('  [dry-run] Would write .ai-dev-helm.json');
    return;
  }

  const { version } = JSON.parse(
    fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')
  );
  // 3.7.0 (C3c): only the keys init owns are rewritten; a product's own keys and declarations (exclude, owned, seed,
  // skillTargets, pending, upgradedFrom, reviewBudgetScript ...) survive a re-run with --force. The project name and a
  // custom skill list are recorded: upgrade renders the old release from them.
  let existing = {};
  try {
    const parsed = readJsonFile(manifestPath);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed;
  } catch { /* no manifest yet */ }
  const manifest = {
    ...existing,
    version,
    tools,
    stacks,
    skillScope: SKILL_SCOPE_LABELS[skillScope] ?? 'all',
    appliedAt: new Date().toISOString(),
  };
  if (typeof projectName === 'string' && projectName) manifest.projectName = projectName;
  // 3.7.0 (C3j/C3g): keys given with --config are recorded, so upgrade renders with them.
  if (extras) {
    for (const [key, value] of Object.entries(extras)) manifest[key] = key === 'settings' ? { ...(manifest.settings || {}), ...value } : value;
  }
  if (manifest.skillScope === 'custom' && Array.isArray(skills)) manifest.skills = [...skills];
  else delete manifest.skills;
  if (files && Object.keys(files).length > 0) {
    manifest.files = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
  }
  writeJsonFile(manifestPath, manifest);
  noteWritten(fileOptions, manifestPath);
  console.log(`  .ai-dev-helm.json written (applied version: ${version})`);
}

/**
 * Copy pre-built lint assets into the product's lint/ directory.
 * Generic ast-grep categories (shared/lint/ast-grep/<category>/) keep the same
 * layout for every stack, but each rule is copied only when the stack for its
 * language is selected (a JS product without nextjs-react gets no JS rules). Stack-specific assets are copied only
 * for selected stacks:
 *   stacks/<stack>/lint/ast-grep/  -> lint/ast-grep/<stack>/
 *   stacks/<stack>/lint/<tool>/    -> lint/<tool>/        (eslint, checkstyle, archunit)
 *   stacks/<stack>/lint/README.md  -> lint/README-<stack>.md (wiring guide)
 * shared/lint/README.md becomes lint/README.md. Existing files are
 * protected as adopter-editable (pass `fileOptions.protect`; lint-scaffolding
 * customizes them): unedited files are refreshed, edited or unrecorded ones
 * get a <file>.ai-dev-helm-new next to them. None of this wires the tools up -
 * that is the lint-scaffolding skill's job.
 * @param {string} projectDir - Project root path
 * @param {string[]} selectedStacks - Selected stack names
 * @param {Object} [fileOptions] - Options passed to file operations
 */
function copyLintAssets(projectDir, selectedStacks, fileOptions = {}) {
  const { dryRun } = fileOptions;
  const lintDest = path.join(projectDir, 'lint');
  const sharedLint = path.join(PACKAGE_ROOT, 'shared', 'lint');

  // Generic ast-grep categories: the directory layout is stack-independent, but
  // rules are selected per stack by language suffix below (java -> java-springboot,
  // js/ts -> nextjs-react). A JS product that does not select nextjs-react gets no JS rules.
  const sharedAstGrep = path.join(sharedLint, 'ast-grep');
  if (fs.existsSync(sharedAstGrep)) {
    // Rules are named <rule>-<lang>.yml. Copy a language's rules only when the
    // matching stack is selected (no stack selected: copy all). The destination
    // path is unchanged so a product's sgconfig.yml ruleDirs keep working.
    const wantJava = selectedStacks.length === 0 || selectedStacks.includes('java-springboot');
    const wantJs = selectedStacks.length === 0 || selectedStacks.includes('nextjs-react');
    const filter = (file) => {
      const base = path.basename(file);
      if (/-java.yml$/.test(base)) return wantJava;
      if (/-(js|ts|tsx).yml$/.test(base)) return wantJs;
      return true;
    };
    copyDirSync(sharedAstGrep, path.join(lintDest, 'ast-grep'), { ...fileOptions, filter });
  }
  // shared/lint/README.md (and any future top-level files) -> lint/
  if (fs.existsSync(sharedLint)) {
    copyFilesSync(sharedLint, lintDest, fileOptions);
  }

  // Stack-specific lint assets
  for (const stack of selectedStacks) {
    const stackLint = path.join(PACKAGE_ROOT, 'stacks', stack, 'lint');
    if (!fs.existsSync(stackLint)) continue;

    for (const entry of fs.readdirSync(stackLint, { withFileTypes: true })) {
      const src = path.join(stackLint, entry.name);
      if (entry.isDirectory()) {
        // ast-grep rules are namespaced per stack; other tools (eslint,
        // checkstyle, archunit) each own a top-level lint/<tool>/ directory.
        const dest = entry.name === 'ast-grep'
          ? path.join(lintDest, 'ast-grep', stack)
          : path.join(lintDest, entry.name);
        copyDirSync(src, dest, fileOptions);
      } else if (entry.isFile() && entry.name === 'README.md') {
        const destFile = path.join(lintDest, `README-${stack}.md`);
        if (dryRun) {
          console.log(`  [dry-run] Would copy file: ${src} -> ${destFile}`);
          copyFileKeepingLocal(src, destFile, fileOptions);
        } else {
          fs.mkdirSync(lintDest, { recursive: true });
          copyFileKeepingLocal(src, destFile, fileOptions);
        }
      }
    }
  }

  if (!dryRun) {
    console.log('  Lint assets copied to lint/');
  }
}

/**
 * Seed documents/development/test-recommendation-ledger.md from the template.
 * Copy-if-missing ONLY: the ledger accumulates product history (declined
 * proposals, uncovered E2E flows), so unlike the other copyDirSync-based
 * copies, re-running init MUST NOT overwrite it.
 * Best-effort: a missing template or an unusable destination tree (e.g.
 * `documents` existing as a file, permission errors) must never abort the
 * rest of doInit - the test-recommendation skill generates the ledger on
 * first run if it is still missing.
 * @param {string} projectDir - Project root path
 * @param {Object} [fileOptions] - Options passed to file operations
 * @returns {boolean} true if the ledger was created, false otherwise
 */
function seedTestRecommendationLedger(projectDir, fileOptions = {}) {
  return seedLedger(projectDir, 'test-recommendation-ledger.md', 'the test-recommendation skill will create it on first run', fileOptions);
}

/** 3.11.0 (#270): the record of checking the features a product had before the harness (formal-verification skill). */
function seedFormalVerificationLedger(projectDir, fileOptions = {}) {
  return seedLedger(projectDir, 'formal-verification-ledger.md', 'run upgrade to create it', fileOptions);
}

function seedLedger(projectDir, name, otherwise, fileOptions) {
  const { dryRun } = fileOptions;
  const dest = path.join(projectDir, 'documents', 'development', name);
  const src = path.join(PACKAGE_ROOT, 'templates', `${name}.template`);
  if (fs.existsSync(dest)) return false;
  if (!fs.existsSync(src)) {
    console.warn(`  Warning: ledger template not found, skipped: ${src}`);
    return false;
  }
  if (dryRun) {
    console.log(`  [dry-run] Would seed: ${dest}`);
    return false;
  }
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    // COPYFILE_EXCL: kernel-enforced "create only if absent" (no TOCTOU, no
    // writing through a dangling symlink left at dest).
    fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
    noteWritten(fileOptions, dest);
  } catch (err) {
    // A ledger is recoverable (`otherwise`). Never abort init over it.
    console.warn(`  Warning: could not seed ${name} (${err.code}); ${otherwise}`);
    return false;
  }
  return true;
}

// Local workflow artifacts the distributed workflow creates but must never
// be committed (SDD workspace, plan documents, quality-check gate files).
const GITIGNORE_ENTRIES = [
  '.superpowers/',
  'docs/superpowers/plans/',
  // 3.11.0 (#270): the models a design was checked with and their results; the design keeps the rules and verdicts.
  'docs/superpowers/verification/',
  '.worktrees/',
  // Claude Code's own worktrees (EnterWorktree): kept out of `git status`
  // output. Since 3.4.3 they no longer block the remote-less integration,
  // whose pre-check ignores unrelated untracked files (#199, #202).
  '.claude/worktrees/',
  '.quality-check-report.json',
  '.quality-check-passed',
  // Local mutation-testing artifacts (test-recommendation, quality-check
  // Step 5): the Stryker sandbox and the reports/incremental files.
  // Committing the incremental file would share stale mutant state between
  // developers. `**/` on the reports entry: a pattern with a middle slash is
  // anchored to the repository root, which misses workspace packages that
  // run Stryker from their own directory (apps/web/reports/mutation/) (#99).
  // A product that hand-edited to `**/` matches exactly (no duplicate). An
  // old root-only line is left in place; the `**/` line is appended after the
  // existing content together with any other missing entry (not next to it).
  '.stryker-tmp/',
  '**/reports/mutation/',
  // Upstream versions of edited files written by re-init; the AI merges and deletes them.
  '*.ai-dev-helm-new',
  // Only whole-tree links here. Flat discovery links have individual local excludes.
  '/.codex/skills',
  '/.cursor/skills',
];
const WIDE_MUTATION_ENTRY = '**/reports/mutation/';
const LEGACY_MUTATION_ENTRIES = ['reports/mutation/', '/reports/mutation/'];
const GITIGNORE_HEADER = '# ai-dev-helm: local workflow artifacts (do not commit)';

/**
 * Append workflow-artifact entries to the project's .gitignore.
 * Idempotent: only entries not already present (exact line match) are added.
 * Creates .gitignore if it does not exist.
 * 3.11.1 (#279): the file is read and written byte for byte (latin1 maps every byte to one character), so a comment
 * or a name in another encoding (Shift_JIS) stays. Such a file only gains lines at its end; one with NUL bytes
 * (UTF-16, which git cannot read either) is left as it is.
 * @param {string} projectDir - Project root path
 * @param {Object} [fileOptions] - Options passed to file operations
 * @returns {string|undefined} a warning, when the file was left as it is
 */
function ensureGitignoreEntries(projectDir, fileOptions = {}) {
  const gitignorePath = path.join(projectDir, '.gitignore');
  if (fileOptions.dryRun) {
    console.log('  [dry-run] Would ensure .gitignore entries for workflow artifacts');
    return;
  }

  const bytes = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath) : Buffer.alloc(0);
  if (bytes.includes(0)) {
    const warning = 'ACTION REQUIRED: .gitignore holds NUL bytes (UTF-16?), which git cannot read, so it was left as it is. Save it as UTF-8 and run again.';
    console.warn(`  ${warning}`);
    return warning;
  }
  const existing = bytes.toString('latin1');
  // Follow the file's own line endings so a CRLF .gitignore stays CRLF.
  const eol = existing.includes('\r\n') ? '\r\n' : '\n';

  // #133: the harness itself once shipped the root-only `reports/mutation/`;
  // `**/reports/mutation/` supersedes it, so drop the legacy spelling.
  const lines = existing.split('\n');
  // Drop the old blanket ignore only inside the released block. A product's own
  // rules outside that block stay intact.
  let managed = false;
  const kept = !isUtf8(bytes) ? lines : lines.filter((raw) => {
    const line = raw.replace(/\r$/, '');
    if (line === GITIGNORE_HEADER) managed = true;
    else if (managed && line === '/.claude/skills') return false;
    else if (!GITIGNORE_ENTRIES.includes(line) && !LEGACY_MUTATION_ENTRIES.includes(line)) managed = false;
    return !LEGACY_MUTATION_ENTRIES.includes(line.trim());
  });
  const removedLegacy = lines.length - kept.length;
  const content = kept.join('\n');

  // A root-anchored `/x` is the same pattern as `x` for these root artifacts (H-34).
  const existingLines = new Set();
  for (const l of content.replace(/^\xEF\xBB\xBF/, '').split('\n')) {
    const t = l.trim();
    existingLines.add(t);
    if (t.startsWith('/')) existingLines.add(t.slice(1));
  }
  // 3.7.0 (C3f): a skills directory declared as a skillTargets copy is real and tracked - never ignore it as a link.
  const skip = new Set([...(fileOptions.skipEntries || []), ...require('./skill-targets').skippedLinkIgnores(projectDir)]);
  const missing = GITIGNORE_ENTRIES.filter((e) => !existingLines.has(e) && !skip.has(e));
  if (missing.length === 0 && removedLegacy === 0) {
    console.log('  .gitignore already covers workflow artifacts');
    return;
  }
  let block = missing.length > 0 ? missing.join(eol) + eol : '';
  if (missing.length > 0 && !existingLines.has(GITIGNORE_HEADER)) {
    block = `${GITIGNORE_HEADER}${eol}${block}`;
  }
  const separator = block === '' || content === '' || content.endsWith('\n') ? '' : eol;
  fs.writeFileSync(gitignorePath, `${content}${separator}${block}`, 'latin1');
  noteWritten(fileOptions, gitignorePath);
  console.log(`  .gitignore updated (${missing.length} entries added, ${removedLegacy} legacy removed)`);
}

/**
 * Copy the portable Node quality-gate hook into a tool's hooks directory.
 * Always overwritten: the hook is package-managed, not user-edited, so
 * re-running init must pick up fixes.
 * @param {string} toolDir - Tool-specific directory (.claude / .codex)
 * @param {Object} [fileOptions] - Options passed to file operations
 */
function copyQualityGateHook(toolDir, fileOptions = {}) {
  const hookDest = path.join(toolDir, 'hooks', 'quality-gate.cjs');
  if (fileOptions.dryRun) {
    console.log(`  [dry-run] Would copy quality-gate hook to ${path.join(path.basename(toolDir), 'hooks', 'quality-gate.cjs')}`);
    return;
  }
  fs.mkdirSync(path.dirname(hookDest), { recursive: true });
  fs.copyFileSync(
    path.join(PACKAGE_ROOT, 'templates', 'hooks', 'quality-gate.cjs'),
    hookDest
  );
  noteWritten(fileOptions, hookDest);
  console.log('  quality-gate hook copied');
}

// A re-init must not copy through a destination link, even deep inside a declared tree.
function checkSkillDestination(projectDir, rel, source) {
  if (!plainDirectory(projectDir, rel)) return;
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const child = rel + '/' + entry.name;
    if (entry.isDirectory()) checkSkillDestination(projectDir, child, path.join(source, entry.name));
    else {
      const dest = fs.lstatSync(path.join(projectDir, child), { throwIfNoEntry: false });
      if (dest && (!dest.isFile() || dest.nlink !== 1)) throw new Error(`Unsafe skill destination: ${child}`);
    }
  }
}

function setupToolBase({ projectDir, toolDir, toolName }, fileOptions = {}) {
  console.log(`Setting up ${toolName}...`);
  if (fileOptions.dryRun) {
    console.log(`  [dry-run] Would check skill links under ${toolDir}`);
    return;
  }
  plainDirectory(projectDir, path.basename(toolDir));
  fs.mkdirSync(path.join(toolDir, 'rules'), { recursive: true });
  const copy = path.join(toolDir, 'skills');
  const result = fileOptions.skillLinks?.results.find((r) => r.path === copy);
  if (!result?.copySafe || fs.lstatSync(copy, { throwIfNoEntry: false })) return;
  // Legacy fallback for a fresh install on a filesystem without link support.
  // Never replace an existing entry or copy over a failed migration.
  const skillsDir = path.join(projectDir, 'skills');
  console.log(`  WARNING: could not link ${copy}. Copying skills instead. Changes to skills/ will not reach this copy.`);
  copyDirSync(skillsDir, copy, { ...fileOptions, written: undefined });
  if (Array.isArray(fileOptions.written)) {
    for (const file of [...fileOptions.written]) {
      const rel = path.relative(skillsDir, file);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) fileOptions.written.push(path.join(copy, rel));
    }
  }
}

function setupClaudeCode(projectDir, selectedStacks, fileOptions = {}, editable = fileOptions) {
  const { dryRun } = fileOptions;
  const warnings = [];
  const claudeDir = path.join(projectDir, '.claude');
  setupToolBase({ projectDir, toolDir: claudeDir, toolName: 'Claude Code' }, fileOptions);

  for (const stack of selectedStacks) {
    const stackRules = path.join(PACKAGE_ROOT, 'stacks', stack, 'rules');
    if (fs.existsSync(stackRules)) {
      copyDirSync(stackRules, path.join(claudeDir, 'rules'), editable);
    }
  }

  copyQualityGateHook(claudeDir, fileOptions);

  const settingsDest = path.join(claudeDir, 'settings.json');
  const settingsTemplate = path.join(PACKAGE_ROOT, 'templates', 'settings.json.template');
  if (dryRun) {
    console.log('  [dry-run] Would create/merge settings.json');
  } else if (!fs.existsSync(settingsDest)) {
    fs.copyFileSync(settingsTemplate, settingsDest);
    noteWritten(fileOptions, settingsDest);
    console.log('  settings.json created');
  } else {
    // The hook file above is always overwritten with the current release, so
    // the protections next to it must not go stale either: merge the
    // template into the existing settings (backup + permissions.deny union;
    // hooks and every other user key are preserved) instead of skipping.
    mergeSettings(settingsDest, settingsTemplate, { mergeEnv: true });
    noteWritten(fileOptions, settingsDest);
    console.log('  settings.json merged (existing values preserved)');
    // mergeSettings deliberately keeps the existing `hooks` key verbatim, so
    // the gate registration next to the freshly overwritten hook body would
    // stay as an older release wrote it (or stay missing entirely).
    const warning = ensureClaudeGateRegistration(settingsDest, fileOptions.setUp);
    if (warning) warnings.push(warning);
  }
  if (!dryRun) {
    // 3.7.0 (C3j/C3g): force-push denials of the other protected branches, and the declared plugin switches.
    const workflowLib = require('./workflow');
    const extras = fileOptions.extras || {};
    if (workflowLib.addProtectedDenies(settingsDest, extras.workflow)) {
      noteWritten(fileOptions, settingsDest);
      console.log('  settings.json: force pushes of the protected branches denied');
    }
    if (workflowLib.applyEnabledPlugins(settingsDest, extras.settings)) {
      noteWritten(fileOptions, settingsDest);
      console.log('  settings.json: enabledPlugins set');
    }
  }

  const claudeMdDest = path.join(projectDir, 'CLAUDE.md');
  if (dryRun) {
    console.log('  [dry-run] Would create CLAUDE.md');
  } else if (!fs.existsSync(claudeMdDest)) {
    fs.copyFileSync(
      path.join(PACKAGE_ROOT, 'templates', 'CLAUDE.md.template'),
      claudeMdDest
    );
    noteWritten(fileOptions, claudeMdDest);
    console.log('  CLAUDE.md created');
  } else {
    console.log('  CLAUDE.md already exists, skipping');
  }

  warnings.push(...setupRuntimeHooks(projectDir, 'claude', fileOptions));
  warnings.push(...updateRuntimeInstructions(projectDir, 'CLAUDE.md', fileOptions));
  console.log('  Claude Code setup complete');
  return warnings;
}

function setupCursor(projectDir, selectedStacks, fileOptions = {}) {
  const { dryRun } = fileOptions;
  // 3.7.0 (C3j): the stack rules apply where the product keeps its apps (manifest apps.frontend / apps.backend).
  const { appDir } = require('./workflow');
  const apps = (fileOptions.extras && fileOptions.extras.apps) || {};
  const cursorDir = path.join(projectDir, '.cursor');
  setupToolBase({ projectDir, toolDir: cursorDir, toolName: 'Cursor' }, fileOptions);

  for (const stack of selectedStacks) {
    const stackRules = path.join(PACKAGE_ROOT, 'stacks', stack, 'rules');
    if (!fs.existsSync(stackRules)) continue;

    const mdFiles = findMdFiles(stackRules);
    for (const mdFile of mdFiles) {
      const filename = path.basename(mdFile, '.md');
      const parentDir = path.basename(path.dirname(mdFile));
      const content = fs.readFileSync(mdFile, 'utf8');

      const headingMatch = content.match(/^# (.+)$/m);
      const description = headingMatch ? headingMatch[1] : `${filename} rules`;

      let globs = '';
      let alwaysApply = 'true';
      if (parentDir === 'frontend') {
        globs = `  - "${appDir(apps, 'frontend')}/**/*.ts"\n  - "${appDir(apps, 'frontend')}/**/*.tsx"`;
        alwaysApply = 'false';
      } else if (parentDir === 'backend') {
        globs = `  - "${appDir(apps, 'backend')}/**/*.java"`;
        alwaysApply = 'false';
      }

      let mdcContent = `---\ndescription: "${description}"\n`;
      if (globs) {
        mdcContent += `globs:\n${globs}\n`;
      }
      mdcContent += `alwaysApply: ${alwaysApply}\n---\n\n${content}`;

      const mdcFile = path.join(cursorDir, 'rules', `${parentDir}-${filename}.mdc`);
      if (dryRun) {
        console.log(`  [dry-run] Would create rule: ${path.basename(mdcFile)}`);
      } else {
        fs.writeFileSync(mdcFile, mdcContent, 'utf8');
        noteWritten(fileOptions, mdcFile);
        console.log(`  Rule created: ${path.basename(mdcFile)}`);
      }
    }
  }

  const cursorrulesDest = path.join(projectDir, '.cursorrules');
  if (dryRun) {
    console.log('  [dry-run] Would create .cursorrules');
  } else if (!fs.existsSync(cursorrulesDest)) {
    fs.copyFileSync(
      path.join(PACKAGE_ROOT, 'templates', 'cursorrules.template'),
      cursorrulesDest
    );
    noteWritten(fileOptions, cursorrulesDest);
    console.log('  .cursorrules created');
  } else {
    console.log('  .cursorrules already exists, skipping');
  }

  // 3.7.1 (D4): the quality gate for Cursor's shell commands (.cursor/hooks.json beforeShellExecution).
  const { setupCursorHooks, declaredHooks } = require('./runtime-hooks');
  let manifest = null;
  try { manifest = readJsonFile(path.join(projectDir, '.ai-dev-helm.json')); } catch { /* none yet */ }
  const declaredGate = declaredHooks(manifest).declared['quality-gate.cjs'];
  if (fileOptions.copyGate && !declaredGate) copyQualityGateHook(cursorDir, fileOptions);
  const warnings = setupCursorHooks(projectDir, fileOptions);
  if (!dryRun && warnings.length === 0) console.log('  .cursor/hooks.json: quality gate registered');
  console.log('  Cursor setup complete');
  return warnings;
}

function setupCodex(projectDir, selectedStacks, fileOptions = {}, editable = fileOptions) {
  const { dryRun } = fileOptions;
  const warnings = [];
  const codexDir = path.join(projectDir, '.codex');
  setupToolBase({ projectDir, toolDir: codexDir, toolName: 'Codex' }, fileOptions);

  for (const stack of selectedStacks) {
    const stackRules = path.join(PACKAGE_ROOT, 'stacks', stack, 'rules');
    if (fs.existsSync(stackRules)) {
      copyDirSync(stackRules, path.join(codexDir, 'rules'), editable);
    }
  }

  copyQualityGateHook(codexDir, fileOptions);

  const configDest = path.join(codexDir, 'config.toml');
  if (dryRun) {
    console.log('  [dry-run] Would create .codex/config.toml');
  } else if (!fs.existsSync(configDest)) {
    fs.copyFileSync(
      path.join(PACKAGE_ROOT, 'templates', 'codex-config.toml.template'),
      configDest
    );
    noteWritten(fileOptions, configDest);
    console.log('  .codex/config.toml created');
  } else {
    console.log('  .codex/config.toml already exists, skipping');
  }

  const hooksDest = path.join(codexDir, 'hooks.json');
  if (dryRun) {
    console.log('  [dry-run] Would create .codex/hooks.json');
  } else if (!fs.existsSync(hooksDest)) {
    fs.copyFileSync(
      path.join(PACKAGE_ROOT, 'templates', 'codex-hooks.json.template'),
      hooksDest
    );
    noteWritten(fileOptions, hooksDest);
    console.log('  .codex/hooks.json created');
  } else {
    const warning = upgradeCodexHooksFile(hooksDest, fileOptions.setUp);
    if (warning) warnings.push(warning);
  }

  const agentsMdDest = path.join(projectDir, 'AGENTS.md');
  if (dryRun) {
    console.log('  [dry-run] Would create AGENTS.md');
  } else if (!fs.existsSync(agentsMdDest)) {
    fs.copyFileSync(
      path.join(PACKAGE_ROOT, 'templates', 'AGENTS.md.template'),
      agentsMdDest
    );
    noteWritten(fileOptions, agentsMdDest);
    console.log('  AGENTS.md created');
  } else {
    console.log('  AGENTS.md already exists, skipping');
  }

  warnings.push(...setupCodexRuntime(projectDir, fileOptions));
  // 3.7.0 (C3j): the safety rules of the other protected branches (manifest workflow.protectedBranches).
  if (!dryRun && require('./workflow').writeCodexProtectedRules(projectDir, (fileOptions.extras || {}).workflow)) {
    noteWritten(fileOptions, path.join(codexDir, 'rules', require('./workflow').CODEX_RULES_FILE));
    console.log(`  .codex/rules/${require('./workflow').CODEX_RULES_FILE} written (protected branches)`);
  }
  warnings.push(...setupRuntimeHooks(projectDir, 'codex', fileOptions));
  warnings.push(...updateRuntimeInstructions(projectDir, 'AGENTS.md', fileOptions));
  console.log('  Codex setup complete');
  return warnings;
}

// Re-init must deliver runtime policy even when the main guide is user-owned.
// Only this marked block is managed; all surrounding project instructions stay.
function updateRuntimeInstructions(projectDir, filename, { dryRun = false, setUp } = {}) {
  if (dryRun) return [];
  const file = path.join(projectDir, filename);
  const start = '<!-- ai-dev-helm:runtime:start -->';
  const end = '<!-- ai-dev-helm:runtime:end -->';
  const block = `${start}\n## Harness runtime policy\n\nBefore delegating work, read \`documents/development/harness-runtime.md\`. Its model routing, review-only admission protocol, and scope rules take precedence over older harness paragraphs and model guidance in the bundled skills. Preserve stricter user limits.\n${end}`;
  const old = fs.readFileSync(file, 'utf8');
  const begin = old.indexOf(start);
  const finish = old.indexOf(end);
  if ((begin < 0) !== (finish < 0) || (begin >= 0 && (finish < begin || old.indexOf(start, begin + start.length) >= 0))) {
    return [`ACTION REQUIRED: malformed managed runtime block in ${file}; preserved without changes`];
  }
  const next = begin < 0 ? `${old.trimEnd()}\n\n${block}\n` : old.slice(0, begin) + block + old.slice(finish + end.length);
  if (next !== old) {
    fs.copyFileSync(file, `${file}.backup.${Date.now()}`);
    fs.writeFileSync(file, next, 'utf8');
    noteWritten({ setUp }, file);
  }
  return [];
}

// Minimum hook timeout that lets the quality-gate hook finish: the hook's
// internal deadline is 20s, so a shorter registration (old templates shipped
// 10) kills it mid-decision — and a PreToolUse hook killed before it prints
// is read as "allowed" (fail-open). A missing `timeout` altogether is just
// as unsafe (the harness default may be shorter than the hook's deadline),
// so both "too low" and "absent" are raised to this floor.
const MIN_GATE_TIMEOUT_SECONDS = 30;

function timeoutNeedsRaise(hook) {
  return typeof hook.timeout !== 'number' || hook.timeout < MIN_GATE_TIMEOUT_SECONDS;
}

// Recognizes a hook entry that actually *invokes* quality-gate.cjs as a
// script, not merely a command that mentions the filename in passing (a log
// message, a similarly-named backup file, a comment). The previous pattern
// only required the token to appear somewhere after a slash/backslash/space
// boundary, so `echo skipping quality-gate.cjs`, `cat quality-gate.cjs` and
// `true # quality-gate.cjs` all read as "already registered" (M5,
// quality-check cycle 2). It is now anchored to the start of the command
// (optionally through a leading quote) so the script must actually be the
// word being invoked - an optional path prefix, then an optional
// `node`/`node.exe` interpreter, then an optional path prefix again, then
// the script name, with an optional closing quote before the required
// trailing whitespace/end-of-string. Both a bare invocation
// (`node .claude/hooks/quality-gate.cjs`, the shipped template's form) and a
// quoted absolute path (`"C:\...\quality-gate.cjs"`) match.
// The interpreter and the script path each also accept a *quoted* form whose
// contents may contain spaces (`["'][^"']*...["']`), because unquoted
// `\S*[\\/]` cannot cross a space and a quoted Windows path routinely has one
// (`"C:\Program Files\nodejs\node.exe"`, a repo checked out under
// `"C:\My Projects\repo\..."`) - without this branch such a registration read
// as "not yet registered" and init appended a redundant second entry on every
// re-run (L23, quality-check cycle 2 round 3).
// Inside a quote, the script name must still sit immediately after a path
// separator (`["'][^"']*[\\/]quality-gate\.cjs["']`) or stand alone
// (`["']quality-gate\.cjs["']`) - the earlier quoted branch accepted ANY
// characters before the filename, so `node "echo skipping quality-gate.cjs"`,
// `node ".claude/hooks/not-quality-gate.cjs"` (a similarly-named file) and
// `"my node" "a quality-gate.cjs"` all misread as an already-registered gate
// (L33, quality-check cycle 2 round 4).
const QUALITY_GATE_COMMAND_RE = /^\s*(\S*[\\/])?((?:node(\.exe)?|["'][^"']*node(\.exe)?["'])\s+)?(?:(?:\S*[\\/])?quality-gate\.cjs["']?|["'][^"']*[\\/]quality-gate\.cjs["']|["']quality-gate\.cjs["'])(\s|$)/;

function isQualityGateHook(hook) {
  return (
    hook &&
    typeof hook === 'object' &&
    hook.type === 'command' &&
    typeof hook.command === 'string' &&
    QUALITY_GATE_COMMAND_RE.test(hook.command)
  );
}

// A hook-event matcher that plausibly covers Bash tool calls: unspecified or
// empty (both tools treat a missing/empty matcher as "all tools"), or a
// matcher string that - read as a regular expression - matches the literal
// string "Bash" (covers the literal "Bash", "^Bash$", and an alternation
// like "^(Bash|Read)$"). The previous check merely tested whether the
// matcher *string* contained the substring "Bash", so "Bashful" or
// "NotBash" wrongly counted as covering Bash calls (L6, quality-check cycle
// 2); a real regex test rejects both while still accepting the intended
// forms. A matcher that isn't a valid regular expression falls back to an
// exact-match comparison against "Bash" rather than throwing or wrongly
// matching - except the literal string "*", Claude Code's own "all tools"
// wildcard matcher, which is not valid regex syntax itself (`new
// RegExp('*')` throws "nothing to repeat") and so used to fall through the
// same fallback and read as NOT Bash-scoped (L34, quality-check cycle 2
// round 4). A registration scoped to some other tool only (`matcher:
// "Read"`) does not actually gate Bash calls and must not be counted as a
// real registration.
function matcherTargetsBash(matcher) {
  if (matcher === undefined || matcher === null || matcher === '') return true;
  if (typeof matcher !== 'string') return false;
  try {
    return new RegExp(matcher).test('Bash');
  } catch {
    return matcher === 'Bash' || matcher === '*';
  }
}

function entryHooks(entry) {
  return entry && typeof entry === 'object' && Array.isArray(entry.hooks) ? entry.hooks : [];
}

function actionRequiredWarning(filePath, reason) {
  return `ACTION REQUIRED: quality-gate hook is NOT registered in ${filePath} (${reason}). Register it manually or fix the file and re-run init.`;
}

/**
 * Parse and shape-validate a hooks-bearing JSON config file (Claude's
 * settings.json or Codex's hooks.json). Both files share the same
 * registration shape (`hooks.PreToolUse` -> [{ matcher, hooks: [...] }]),
 * and both callers need the same four checks before they can safely inspect
 * or rewrite the file: unparsable JSON, a non-object root, a non-object
 * `hooks` key, and a non-array `hooks.PreToolUse`. Centralizing them keeps
 * the "file shape we don't understand" message (and its ACTION REQUIRED
 * escalation) identical on both sides.
 * @param {string} filePath
 * @returns {{ok: true, parsed: object} | {ok: false, reason: string}}
 */
function readHookConfig(filePath) {
  let parsed;
  try {
    parsed = readJsonFile(filePath);
  } catch {
    return { ok: false, reason: 'could not parse the file' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'root is not a JSON object' };
  }
  // A `hooks` key that isn't a plain object (array, string, null, ...) is a
  // shape this function doesn't understand. Treating it as "no hooks key
  // yet" would silently overwrite whatever `hooks` actually held once a
  // caller starts writing into it. Bail out like an unparsable file instead.
  if (
    parsed.hooks !== undefined &&
    (parsed.hooks === null || typeof parsed.hooks !== 'object' || Array.isArray(parsed.hooks))
  ) {
    return { ok: false, reason: 'non-object "hooks" key' };
  }
  const preToolUse = parsed.hooks ? parsed.hooks.PreToolUse : undefined;
  if (preToolUse !== undefined && !Array.isArray(preToolUse)) {
    return { ok: false, reason: 'non-array "hooks.PreToolUse"' };
  }
  return { ok: true, parsed };
}

/**
 * Register the quality-gate hook into `parsed.hooks.PreToolUse` straight
 * from the shipped template, for a caller that has already determined the
 * file has no Bash-scoped gate registration. Shared between
 * ensureClaudeGateRegistration and upgradeCodexHooksFile (M3, quality-check
 * cycle 2) so the "template read → extract gate entry → push" sequence, and
 * its failure handling, can't drift between the two: before this, an
 * unreadable or gate-less template fell back to a bare console.warn on the
 * Codex side and a silent `return undefined` on the Claude side, so neither
 * one raised the ACTION REQUIRED warning init's closing summary recaps
 * (M4). Both failure modes now return the same warning shape the caller
 * already uses for an unreadable *user* file.
 * @param {object} parsed - parsed settings/hooks JSON, mutated in place on success
 * @param {string} templateFileName - e.g. 'settings.json.template'
 * @param {string} filePath - the settings/hooks file path, used in the warning message
 * @returns {{registered: boolean, warning?: string}}
 */
function registerGateFromTemplate(parsed, templateFileName, filePath) {
  const templatePath = path.join(PACKAGE_ROOT, 'templates', templateFileName);
  let template;
  try {
    template = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
  } catch {
    const warning = actionRequiredWarning(filePath, 'the shipped hook template could not be read');
    console.warn(warning);
    return { registered: false, warning };
  }
  const templateEntries = (template.hooks?.PreToolUse || []).filter((entry) =>
    entryHooks(entry).some(isQualityGateHook)
  );
  if (templateEntries.length === 0) {
    const warning = actionRequiredWarning(filePath, 'the shipped hook template registers no quality-gate hook');
    console.warn(warning);
    return { registered: false, warning };
  }
  if (!parsed.hooks) parsed.hooks = {};
  if (!Array.isArray(parsed.hooks.PreToolUse)) parsed.hooks.PreToolUse = [];
  parsed.hooks.PreToolUse.push(...templateEntries);
  return { registered: true };
}

function isHookEventArray(value) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (entry) =>
        entry && typeof entry === 'object' && !Array.isArray(entry) && Array.isArray(entry.hooks)
    )
  );
}

/**
 * Targeted upgrade for an existing hooks.json: migrate legacy files whose
 * hook events sit at the top level (Codex's real schema nests them under a
 * top-level `hooks` key — a bare event key is silently ignored, #112), raise
 * any quality-gate hook entry whose timeout is below the minimum (or
 * missing), and — mirroring the Claude side — register the gate from
 * templates/codex-hooks.json.template when hooks.PreToolUse carries no
 * Bash-scoped quality-gate entry at all. User-added hooks and every other
 * key are untouched. A file whose shape this function does not understand
 * (see readHookConfig) is left alone with an ACTION REQUIRED warning — the
 * user owns the file, but init must not stay silent about an unregistered
 * gate.
 * @param {string} hooksPath - Path to an existing hooks.json
 * @returns {string|undefined} the ACTION REQUIRED warning, if one was raised
 */
function upgradeCodexHooksFile(hooksPath, setUp) {
  const result = readHookConfig(hooksPath);
  if (!result.ok) {
    const warning = actionRequiredWarning(hooksPath, result.reason);
    console.warn(warning);
    return warning;
  }
  const parsed = result.parsed;

  // Migrate legacy files that hold event arrays (PreToolUse, etc.) directly
  // at the top level instead of under `hooks` — Codex does not read those.
  // Known limitation: a file that already has a valid `hooks` object *and*
  // still carries leftover legacy top-level event keys is left as-is —
  // those stray keys are not folded in (not observed in practice; init only
  // ever wrote one shape or the other, never both).
  // Only arrays shaped like hook-event registrations (a non-empty list of
  // matcher entries, each carrying a `hooks` array) are treated as legacy
  // events. hooks.json is user-owned and may carry other top-level arrays
  // (`trustedRoots: ["/srv/repo"]`, ...) that must stay where they are.
  let migrated = false;
  const hasTopLevelHooksObject = parsed.hooks !== undefined;
  if (!hasTopLevelHooksObject) {
    const legacyEventKeys = Object.keys(parsed).filter(
      (key) => key !== 'hooks' && isHookEventArray(parsed[key])
    );
    if (legacyEventKeys.length > 0) {
      const hooksObject = {};
      for (const key of legacyEventKeys) {
        hooksObject[key] = parsed[key];
        delete parsed[key];
      }
      parsed.hooks = hooksObject;
      migrated = true;
    }
  }

  let timeoutRaised = false;
  const eventsContainer = parsed.hooks || {};
  for (const entries of Object.values(eventsContainer)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      for (const hook of entryHooks(entry)) {
        if (isQualityGateHook(hook) && timeoutNeedsRaise(hook)) {
          hook.timeout = MIN_GATE_TIMEOUT_SECONDS;
          timeoutRaised = true;
        }
      }
    }
  }

  // Mirror the Claude side: if hooks.PreToolUse carries no Bash-scoped
  // quality-gate entry at all, take the registration from the template so
  // the shipped matcher/timeout stay the single source of truth.
  let registered = false;
  let templateWarning;
  const preToolUse = parsed.hooks?.PreToolUse || [];
  const gateHooks = preToolUse
    .filter((entry) => matcherTargetsBash(entry && entry.matcher))
    .flatMap(entryHooks)
    .filter(isQualityGateHook);
  if (gateHooks.length === 0) {
    const templateResult = registerGateFromTemplate(parsed, 'codex-hooks.json.template', hooksPath);
    registered = templateResult.registered;
    templateWarning = templateResult.warning;
  }

  if (migrated || timeoutRaised || registered) {
    writeJsonFile(hooksPath, parsed);
    noteWritten({ setUp }, hooksPath);
    if (migrated) {
      console.log(
        `  ${path.basename(path.dirname(hooksPath))}/hooks.json: migrated legacy hook events under top-level "hooks" key`
      );
    }
    if (timeoutRaised) {
      console.log(
        `  ${path.basename(path.dirname(hooksPath))}/hooks.json: quality-gate timeout raised to ${MIN_GATE_TIMEOUT_SECONDS}s`
      );
    }
    if (registered) {
      console.log(
        `  ${path.basename(path.dirname(hooksPath))}/hooks.json: quality-gate hook registered (timeout ${MIN_GATE_TIMEOUT_SECONDS}s)`
      );
    }
  } else if (!templateWarning) {
    console.log(
      `  ${path.basename(path.dirname(hooksPath))}/hooks.json already exists, skipping`
    );
  }
  return templateWarning;
}

/**
 * Targeted repair for an existing .claude/settings.json after the template has
 * been merged into it. mergeSettings keeps the user's `hooks` key untouched
 * (user hooks must never be clobbered), but the gate hook body itself is
 * always overwritten with the current release — whose internal deadline is
 * 20s. A registration left at the old `timeout: 10`, or missing altogether,
 * therefore lets the harness kill the gate before it prints, and a PreToolUse
 * hook that prints nothing is read as "allowed" (fail-open).
 *
 * So: raise any quality-gate entry under a Bash-targeting `hooks.PreToolUse`
 * matcher that sits below the minimum (or carries no timeout), and append
 * the template's gate entry when none is registered. A registration is only
 * recognized when it (a) sits under a matcher that plausibly covers Bash
 * calls (unspecified/empty, or a string that - read as a regular expression -
 * matches the literal "Bash", e.g. "Bash", "^Bash$", "^(Bash|Read)$"; an
 * invalid regex falls back to an exact-match comparison against "Bash" - not
 * e.g. "Read", "Bashful" or "NotBash"), and (b) actually invokes
 * quality-gate.cjs as a script, not merely a command that mentions the
 * filename. Every other key,
 * event and user hook is preserved; a file whose shape this function does
 * not understand (see readHookConfig) is left alone with an ACTION REQUIRED
 * warning — the user owns the file, but init must not stay silent about an
 * unregistered gate.
 * @param {string} settingsPath - Path to an existing settings.json
 * @returns {string|undefined} the ACTION REQUIRED warning, if one was raised
 */
function ensureClaudeGateRegistration(settingsPath, setUp) {
  const label = `${path.basename(path.dirname(settingsPath))}/${path.basename(settingsPath)}`;

  const result = readHookConfig(settingsPath);
  if (!result.ok) {
    const warning = actionRequiredWarning(settingsPath, result.reason);
    console.warn(warning);
    return warning;
  }
  const parsed = result.parsed;

  let registered = false;
  let timeoutRaised = false;

  const preToolUse = parsed.hooks?.PreToolUse || [];
  const gateHooks = preToolUse
    .filter((entry) => matcherTargetsBash(entry && entry.matcher))
    .flatMap(entryHooks)
    .filter(isQualityGateHook);
  for (const hook of gateHooks) {
    if (timeoutNeedsRaise(hook)) {
      hook.timeout = MIN_GATE_TIMEOUT_SECONDS;
      timeoutRaised = true;
    }
  }

  let templateWarning;
  if (gateHooks.length === 0) {
    // No Bash-scoped gate registered: take the registration straight from
    // the template so the shipped matcher/timeout stay the single source of
    // truth.
    const templateResult = registerGateFromTemplate(parsed, 'settings.json.template', settingsPath);
    registered = templateResult.registered;
    templateWarning = templateResult.warning;
  }

  if (!registered && !timeoutRaised) return templateWarning;

  writeJsonFile(settingsPath, parsed);
  noteWritten({ setUp }, settingsPath);
  if (registered) {
    console.log(
      `  ${label}: quality-gate hook registered (timeout ${MIN_GATE_TIMEOUT_SECONDS}s)`
    );
  }
  if (timeoutRaised) {
    console.log(`  ${label}: quality-gate timeout raised to ${MIN_GATE_TIMEOUT_SECONDS}s`);
  }
  return templateWarning;
}

/**
 * Find all .md files recursively under a directory.
 * @param {string} dir - Directory to search
 * @returns {string[]} Array of absolute file paths
 */
function findMdFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findMdFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      results.push(fullPath);
    }
  }
  return results;
}

module.exports = {
  GATE_SKILLS,
  doInit,
  resolveInitChoices,
  writeVersionManifest,
  ensureGitignoreEntries,
  toolsFromAnswer,
  copyLintAssets,
  upgradeCodexHooksFile,
  ensureClaudeGateRegistration,
  seedTestRecommendationLedger,
  seedFormalVerificationLedger,
  ignoredInitFiles,
};
