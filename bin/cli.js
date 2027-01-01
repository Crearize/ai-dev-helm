#!/usr/bin/env node
'use strict';

const yargs = require('yargs/yargs');
const { hideBin } = require('yargs/helpers');
const { printHeader, readJsonFile } = require('../lib/utils');

// H-10: locate the review-budget script installed in the project (config key, then .claude, then .codex).
function findProjectReviewBudget(cwd) {
  const fs = require('node:fs');
  const path = require('node:path');
  const candidates = [];
  try {
    const config = readJsonFile(path.join(cwd, '.ai-dev-helm.json'));
    if (typeof config.reviewBudgetScript === 'string' && config.reviewBudgetScript) candidates.push(path.resolve(cwd, config.reviewBudgetScript));
  } catch { /* no config */ }
  candidates.push(path.join(cwd, '.claude', 'hooks', 'review-budget.cjs'), path.join(cwd, '.codex', 'hooks', 'review-budget.cjs'));
  return candidates.find((file) => fs.existsSync(file));
}

yargs(hideBin(process.argv))
  .scriptName('ai-dev-helm')
  .usage('$0 <command> [options]')
  .command(
    'init',
    'Set up development foundation in a project',
    (yargs) => {
      return yargs
        .option('dry-run', {
          type: 'boolean',
          describe: 'Show what would be done without making changes',
          default: false,
        })
        .option('yes', {
          alias: 'y',
          type: 'boolean',
          describe: 'Never prompt; use defaults for anything not given (project name = directory name, tools = claude-code,cursor,codex, skills = all)',
          default: false,
        })
        .option('project-name', { type: 'string', describe: 'Project name (non-interactive)' })
        .option('tools', { type: 'string', describe: 'Comma-separated: claude-code,codex,cursor' })
        .option('stacks', { type: 'string', describe: 'Comma-separated tech stacks' })
        .option('skills', { type: 'string', describe: 'all | superpowers | project | comma-separated project skill names' })
        .option('force', { type: 'boolean', default: false, describe: 'Run init over an installed product (normally: use upgrade)' })
        .option('config', { type: 'string', describe: 'JSON file of the manifest keys workflow / apps / settings (recorded in .ai-dev-helm.json)' })
        .option('verbose', {
          type: 'boolean',
          describe: 'Show detailed output and stack traces on error',
          default: false,
        });
    },
    async (argv) => {
      printHeader();
      console.log('Project initialization mode');
      console.log('');
      const { doInit } = require('../lib/init');
      await doInit({
        dryRun: argv.dryRun,
        yes: argv.yes,
        projectName: argv.projectName,
        tools: argv.tools,
        stacks: argv.stacks,
        skills: argv.skills,
        force: argv.force,
        config: argv.config,
      });
    }
  )
  .command(
    'personal',
    'Apply global settings to personal environment',
    (yargs) => {
      return yargs
        .option('verbose', {
          type: 'boolean',
          describe: 'Show detailed output and stack traces on error',
          default: false,
        })
        .option('upgrade-model', {
          type: 'boolean',
          describe: 'Force-upgrade Claude model version from template (skip confirmation)',
          default: false,
        });
    },
    async (argv) => {
      printHeader();
      const { doPersonal } = require('../lib/personal');
      await doPersonal({ upgradeModel: argv.upgradeModel });
    }
  )
  .command(
    'lint [paths..]',
    'Run the cross-cutting text-level linter',
    (yargs) => {
      return yargs
        .positional('paths', {
          type: 'string',
          array: true,
          describe: 'Files or directories to lint (default: whole project)',
        })
        .option('config', {
          type: 'string',
          describe: 'Explicit config file path (.ai-dev-helm-lint.json)',
        })
        .option('checks', {
          type: 'string',
          describe: 'Comma-separated check names to run',
        })
        .option('json', {
          type: 'boolean',
          describe: 'Output violations as a JSON array',
          default: false,
        })
        .option('verbose', {
          type: 'boolean',
          describe: 'Show detailed output and stack traces on error',
          default: false,
        });
    },
    (argv) => {
      if (!argv.json) {
        printHeader();
      }
      const { runLint } = require('../lib/lint/runner');
      const only = argv.checks
        ? String(argv.checks)
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const result = runLint({
        dir: process.cwd(),
        paths: argv.paths || [],
        configPath: argv.config,
        only,
        json: argv.json,
      });
      console.log(result.output);
      if (argv.json) {
        for (const warning of result.warnings) {
          console.error(`warning: ${warning}`);
        }
      }
      for (const error of result.errors) {
        console.error(`error: ${error}`);
      }
      // exitCode + natural exit, not process.exit(): stdout writes are
      // asynchronous when piped, and process.exit() discards the pending
      // buffer — truncating --json output mid-document.
      process.exitCode = result.exitCode;
    }
  )
  .command(
    'quality-context',
    'Generate the shared context pack for a quality-check review cycle',
    (yargs) => {
      return yargs
        .option('cycle', {
          type: 'number',
          describe: 'Cycle number (1-based; not used with --merge-only)',
        })
        .option('prompts', { type: 'string', requiresArg: true, describe: 'Generate separate reviewer instructions from a private request JSON for the existing --cycle and --out' })
        .option('reviewed-merge-only', { type: 'boolean', describe: 'Check a completed review against an updated base before the first quality flag (requires --cycle and --out)' })
        .check((argv) => {
          if ([argv.mergeOnly, argv.reviewedMergeOnly, argv.checkUntracked, argv.prompts !== undefined].filter(Boolean).length > 1 ||
              (argv.since !== undefined && !argv.mergeOnly)) return 'Choose one quality-context mode. Only --merge-only takes --since.';
          if ((argv.reviewedMergeOnly || argv.prompts !== undefined) && !argv.out) return 'Pass --out of the existing context pack';
          return true;
        })
        .option('merge-only', {
          type: 'boolean',
          default: false,
          describe: 'quality-check re-check after taking in the base: build nothing; check that HEAD is exactly the flag commit (--since) merged with the base it now holds (exit 0 YES, 1 NO, 2 no verdict)',
        })
        .option('since', { type: 'string', describe: 'With --merge-only: the commit of the previous flag (default and check: .quality-check-passed)' })
        .check((argv) => (argv.mergeOnly || argv.cycle !== undefined ? true : 'Missing required argument: cycle'))
        .option('base', {
          type: 'string',
          describe: 'Base ref the diff is taken against. Default: origin/main (or origin/master); without a remote-tracking trunk, the local main (or master)',
        })
        .option('out', {
          type: 'string',
          describe: 'Output directory (<scratchpad>/quality-check), must be outside the repository. Default (cycle 1 only): a new private directory under the OS temp dir; a later cycle and --check-untracked need the --out of the earlier cycle. The pack contains the full diff - protect it, and delete it after the merge',
        })
        .option('check-untracked', {
          type: 'boolean',
          describe: 'quality-check Step 6: build nothing; check that no file untracked at cycle <N>\'s review is now part of the change (exit 1 if one is), and list the untracked files the change\'s committed files reference (a warning)',
          default: false,
        })
        .option('verbose', {
          type: 'boolean',
          describe: 'Show detailed output and stack traces on error',
          default: false,
        });
    },
    (argv) => {
      const { buildContextPack, checkUntrackedReviewGap, checkMergeOnly } = require('../lib/quality-check-context');
      if (argv.prompts !== undefined || argv.reviewedMergeOnly) {
        const options = { dir: process.cwd(), cycle: argv.cycle, baseRef: argv.base, outDir: argv.out };
        try {
          if (argv.prompts !== undefined) {
            const { generateReviewPrompts } = require('../lib/review-prompts');
            console.log(JSON.stringify(generateReviewPrompts({ ...options, prompts: argv.prompts }), null, 2));
          } else {
            const { checkReviewedMergeOnly } = require('../lib/quality-check-context');
            const r = checkReviewedMergeOnly(options);
            if (r.same) console.log('reviewed-merge-only: YES - re-run the mechanical checks, finish Step 5 and check untracked files before pushing and before recording the first flag.');
            else {
              for (const file of r.paths) console.log('  ' + file);
              console.log('reviewed-merge-only: NO - run the quality-check as usual.');
              process.exitCode = 1;
            }
          }
        } catch (err) {
          console.error('Error: ' + err.message);
          if (argv.reviewedMergeOnly) console.error('No verdict: run the quality-check as usual.');
          process.exitCode = 2;
        }
        return;
      }
      if (argv.mergeOnly) {
        try {
          const r = checkMergeOnly({ dir: process.cwd(), since: argv.since, baseRef: argv.base });
          if (r.same) {
            console.log(`merge-only: YES - HEAD is ${r.since.slice(0, 12)} merged with ${r.base} (${r.baseCommit.slice(0, 12)}); re-run Steps 2-3 only and make the flag again (quality-check "取り込みの再確認")`);
          } else {
            for (const name of r.paths) console.log(`  ${name}`);
            console.log(`merge-only: NO - ${r.conflict ? 'merging the flag commit with the base conflicts' : 'HEAD differs from the flag commit merged with the base'} (${r.paths.length} path(s) above); run the quality-check as usual`);
            process.exitCode = 1;
          }
        } catch (err) {
          console.error(`Error: ${err.message}`);
          console.error('No verdict: run the quality-check as usual.');
          process.exitCode = 2;
        }
        return;
      }
      if (argv.checkUntracked) {
        try {
          const gap = checkUntrackedReviewGap({ dir: process.cwd(), cycle: argv.cycle, baseRef: argv.base, outDir: argv.out });
          // 3.7.1 (D9): untracked files the change's committed files name - reported, never the verdict.
          if (gap.referenced === null) console.log('WARNING: the change\'s committed files could not be read (git cat-file failed), so references to untracked files were not checked.');
          if (gap.referenced && gap.referenced.length) {
            console.log(`WARNING: ${gap.referenced.length} untracked file(s) are referenced from the change's committed files (a checkout without them, such as CI, fails):`);
            for (const r of gap.referenced) console.log(`  ${r.path} (in ${r.in.slice(0, 3).join(', ')}${r.in.length > 3 ? `, +${r.in.length - 3} more` : ''})`);
            console.log('For each: if it belongs to the change, add it (git add) and review it as the change; if not, remove the reference. A match by text only - dismiss one that is not a reference.');
          }
          if (gap.ok) {
            console.log(`untracked-check: OK - none of the ${gap.untrackedAtReview} file(s) untracked at cycle ${argv.cycle}'s review is part of the change`);
          } else {
            for (const name of gap.gap) console.log(`  ${name}`);
            console.log('Create no flag and push nothing. For each name: if it belongs to the change, rebuild the context as a new cycle and redo the review. If it does not (the user\'s file), keep the file and take it out of the change - its content stays in the history and goes up with a push: if it is only staged, git rm --cached -- <names> is enough; if it is in the last commit and not pushed yet, git rm --cached -- <names>, then git commit --amend --no-edit (when that commit holds only the files listed here, git reset --soft HEAD~1, then git rm --cached -- <names>); if it is in an earlier commit or already pushed, stop and name the files (exception X3). Then run this check again. If unsure, stop and ask the owner, naming the files.');
            console.log(`untracked-check: NG - ${gap.gap.length} file(s) untracked (so not reviewed) at cycle ${argv.cycle} are now part of the change (listed above)`);
            process.exitCode = 1;
          }
        } catch (err) {
          // Not a verdict: exit 2, never the NG's 1.
          console.error(`Error: ${err.message}`);
          console.error('No verdict. If the context has to be rebuilt, rebuild it as a new cycle and redo the review: rebuilding the same cycle loses the untracked list of the review and lets this check pass unseen.');
          process.exitCode = 2;
        }
        return;
      }
      let result;
      try {
        result = buildContextPack({
          dir: process.cwd(),
          cycle: argv.cycle,
          baseRef: argv.base,
          outDir: argv.out,
        });
      } catch (err) {
        console.error(`Error: ${err.message}`);
        if (argv.verbose) console.error(err.stack);
        process.exitCode = 1;
        return;
      }
      // 3.7.2 (#234): without --out the pack goes to a new private directory; a later cycle and --check-untracked
      // need this path as their --out (quality-check 4-0, an environment without a session scratchpad).
      console.log(`out: ${result.outDir}${result.outDirDefaulted ? ' (a new private directory: pass it as --out to the later cycles and to --check-untracked; after the merge, `npx -y @crearize/ai-dev-helm@' + require('../package.json').version + ' leftovers --clean --branch <branch>` removes it)' : ''}`);
      console.log(`context: ${result.contextPath}`);
      if (result.measurementPath) console.log(`measurements: ${result.measurementPath} (helper timing and on-disk inventory; not runtime token usage)`);
      console.log(`changed files: ${result.names.length} (untracked, not part of the change: ${result.untracked.length}), diff ${result.diffLines} lines${result.diffInline ? ' (inline)' : ' -> diff.patch'}`);
      console.log(`snapshot: ${result.snapshotDir} (${result.snapshotCopied.length} files${result.snapshotSkipped.length ? `, ${result.snapshotSkipped.length} not copied` : ''})${result.replacedSnapshot ? ' - replaced the previous snapshot of this cycle' : ''}`);
      if (result.fixDiff) {
        console.log(`fix diff: ${result.fixDiff.path} (${result.fixDiff.files.length} files)`);
      } else if (result.fixDiffSkippedReason) {
        console.log(`fix diff: not generated - ${result.fixDiffSkippedReason}`);
      }
      if (result.findingsError) {
        console.log(`findings: previous findings.json unreadable - ${result.findingsError}`);
      }
      // 3.8.0 (#248): customer_facing missing from the report, and actions outside the fixed values.
      for (const warning of result.warnings || []) console.log(`WARNING: ${warning}`);
      if (result.untracked.length > 0) {
        const shown = result.untracked.slice(0, 20).join(', ');
        const more = result.untracked.length > 20 ? ` ... and ${result.untracked.length - 20} more` : '';
        console.log(`WARNING: ${result.untracked.length} untracked file(s) are not part of the reviewed change: ${shown}${more}. If any belongs to the change, git add it (git add -N is enough) and rebuild the context.`);
      }
      if (result.untrackedOverLimit) {
        console.log(`warning: ${result.untracked.length} untracked files (not reviewed, not snapshotted) - fix .gitignore if these are build outputs; commit what belongs to the change`);
      }
      console.log(`integrity: ${result.integrityOk ? 'ok' : 'MISMATCH - name-only list and diff headers differ'}`);
      if (!result.integrityOk) process.exitCode = 1;
    }
  )
  .command(
    'harness-inventory',
    'Read-only inventory of installed harness files and optional distributor baseline',
    (yargs) => yargs
      .option('dir', { type: 'string', describe: 'Consumer directory', default: process.cwd() })
      .option('baseline', { type: 'string', describe: 'Unpacked distributor for comparison (caller must verify its version)' }),
    (argv) => {
      try {
        const { inventoryHarness } = require('../lib/harness-diagnostics');
        console.log(JSON.stringify(inventoryHarness({ projectDir: argv.dir, baselineDir: argv.baseline }), null, 2));
      } catch (error) {
        console.error(`Error: ${error.message}`);
        process.exitCode = 1;
      }
    }
  )
  .command(
    'link-skills',
    'Create missing .claude/.codex/.cursor skills links (junction on Windows, symlink elsewhere); never overwrites a real directory. Run after clone / git worktree add',
    (yargs) => yargs
      .option('dir', { type: 'string', describe: 'Project directory', default: process.cwd() })
      .option('tools', { type: 'string', describe: 'Comma-separated: claude,codex,cursor (default: runtimes present in the project)' })
      .option('dry-run', { type: 'boolean', default: false, describe: 'Report only; write nothing' }),
    (argv) => {
      try {
        const { linkSkills } = require('../lib/link-skills');
        const tools = argv.tools ? String(argv.tools).split(',').map((t) => t.trim()).filter(Boolean) : undefined;
        const result = linkSkills({ dir: argv.dir, tools, dryRun: argv.dryRun });
        console.log(result.lines.join(String.fromCharCode(10)));
        process.exitCode = result.exitCode;
      } catch (error) {
        console.error('Error: ' + error.message);
        process.exitCode = 1;
      }
    }
  )
  .command(
    'integrate-check',
    'Read-only pre-check of the remote-less integration, run in the feature worktree: the main checkout is on the trunk with no tracked change, the trunk is an ancestor, nothing there stands at a path the feature adds, and no skip-worktree / assume-unchanged file there is one the feature changes (exit 0 OK, 1 problems found, 2 error; the last line is the verdict). Changes nothing',
    (yargs) => yargs
      .option('before-remove', { type: 'boolean', describe: 'Check the worktree given by --dir for hidden index changes before removing it. Does not remove anything.' })
      .option('main', { type: 'string', describe: 'The checkout that has the trunk open (a relative path is resolved against the current directory)' })
      .option('trunk', { type: 'string', default: 'main', describe: 'Trunk branch name' })
      .option('dir', { type: 'string', describe: 'Feature worktree', default: process.cwd() }),
    (argv) => {
      try {
        const { integrateCheck } = require('../lib/integrate-check');
        const result = integrateCheck({ dir: argv.dir, main: argv.main, trunk: argv.trunk, beforeRemove: argv.beforeRemove });
        console.log(result.lines.join(String.fromCharCode(10)));
        process.exitCode = result.exitCode;
      } catch (error) {
        console.error('Error: ' + error.message);
        process.exitCode = 2;
      }
    }
  )
  .command(
    'leftovers',
    'List what earlier work left behind: temporary directories of the harness, branches, worktrees under .worktrees/, port allocations and what is in Docker, each with its owner and whether it is integrated. --clean removes only what is certain to be finished, nothing by force; a worktree and its branch only with --branch (exit 0 done, 1 something could not be removed, 2 error)',
    (yargs) => yargs
      .option('clean', { type: 'boolean', default: false, describe: 'Remove what the list calls removable. Without it nothing is changed' })
      .option('branch', { type: 'string', requiresArg: true, describe: 'The branch of the finished work: only what belongs to it, its worktree and branch included' })
      .option('json', { type: 'boolean', default: false, describe: 'Print the full list as JSON' })
      .option('dir', { type: 'string', describe: 'Product directory', default: process.cwd() }),
    (argv) => {
      try {
        const { lines, exitCode, ...result } = require('../lib/leftovers').leftovers({ dir: argv.dir, clean: argv.clean, branch: argv.branch });
        console.log(argv.json ? JSON.stringify(result, null, 2) : lines.join('\n'));
        process.exitCode = exitCode;
      } catch (error) {
        console.error('Error: ' + error.message);
        process.exitCode = 2;
      }
    }
  )
  .command(
    'start-docker',
    'Start Docker Desktop outside this session, so that it stays when the session ends, and wait until it answers. Only after the owner allowed it. Does nothing when Docker runs; never stops or restarts it (exit 0 Docker answers, 1 not)',
    (yargs) => yargs,
    () => {
      const { lines, exitCode } = require('../lib/start-docker').startDocker();
      console.log(lines.join('\n'));
      process.exitCode = exitCode;
    }
  )
  .command(
    'upgrade',
    'Update an installed product to this release: replace, three-way merge or leave each harness file, then verify nothing was left out (exit 0 complete, 1 not installed / pending, 2 error)',
    (yargs) => yargs
      .option('dir', { type: 'string', describe: 'Product directory', default: process.cwd() })
      .option('plan', { type: 'boolean', default: false, describe: 'Show what would happen; write nothing' })
      .option('verify', { type: 'boolean', default: false, describe: 'Only classify the install (up to date / merged / pending / declared out / not installed)' })
      .option('record', { type: 'string', describe: 'Also write the record (Markdown) to this file' })
      .option('base-dir', { type: 'string', describe: 'An unpacked package of the release the manifest records (offline)' })
      .option('resolve', { type: 'string', array: true, describe: 'Mark pending paths (or CLAUDE.md#harness) resolved after merging their .ai-dev-helm-new, or record an edit of the product that --verify reports as missing; several at once (all are checked before anything is written)' })
      .option('clean-leftovers', { type: 'boolean', default: false, describe: 'Also remove the leftovers of finished work that the closing list calls removable (as `leftovers --clean`)' })
      .option('project-name', { type: 'string', describe: 'Override the recorded project name' })
      .option('tools', { type: 'string', describe: 'Override the recorded tools (comma-separated)' })
      .option('stacks', { type: 'string', describe: 'Override the recorded stacks (comma-separated)' })
      .option('skills', { type: 'string', describe: 'Override the recorded custom skill list (comma-separated)' }),
    (argv) => {
      try {
        const { runUpgrade } = require('../lib/upgrade');
        const list = (v) => (v === undefined ? undefined : String(v).split(',').map((s) => s.trim()).filter(Boolean));
        const result = runUpgrade({
          dir: argv.dir,
          mode: argv.plan ? 'plan' : argv.verify ? 'verify' : 'apply',
          recordPath: argv.record,
          baseDir: argv.baseDir,
          resolve: argv.resolve,
          overrides: { projectName: argv.projectName, tools: list(argv.tools), stacks: list(argv.stacks), skills: list(argv.skills) },
        });
        console.log(result.lines.join(String.fromCharCode(10)));
        process.exitCode = result.exitCode;
        // 3.11.0 (#266): told after the upgrade; it never changes the upgrade's own exit code.
        if (!argv.plan && !argv.verify && !argv.resolve) {
          try {
            console.log(['', ...require('../lib/leftovers').leftovers({ dir: argv.dir, clean: argv.cleanLeftovers }).lines].join('\n'));
          } catch (error) {
            console.log('\nleftovers: 残り物を調べられなかった（' + error.message + '）');
          }
        }
      } catch (error) {
        console.error('Error: ' + error.message);
        process.exitCode = 2;
      }
    }
  )
  .command(
    'render',
    'Write the files init would install for a configuration into an empty directory (used by later releases\' upgrade)',
    (yargs) => yargs
      .option('config', { type: 'string', demandOption: true, describe: 'JSON file: { projectName, tools, stacks, skillScope, skills }' })
      .option('out', { type: 'string', demandOption: true, describe: 'Empty output directory' }),
    (argv) => {
      try {
        const fs = require('node:fs');
        const { renderToDirectory } = require('../lib/render');
        const files = renderToDirectory(JSON.parse(fs.readFileSync(argv.config, 'utf8')), argv.out);
        console.log(`rendered ${files.size} file(s) to ${argv.out}`);
      } catch (error) {
        console.error('Error: ' + error.message);
        process.exitCode = 2;
      }
    }
  )
  .command(
    'verify-design <files..>',
    'Check the models of a design (skill formal-verification): every order of actions, every combination, every value. Exit 0 all rules hold, 1 a rule is violated, 2 anything else (not decided, a mistake in the model, a tool failure). Writes <model>.result.json and .result.md beside each model',
    (yargs) => yargs.positional('files', { type: 'string', describe: 'Model files (.mjs)' }),
    async (argv) => {
      try {
        const result = await require('../lib/verify').verifyDesign(argv.files);
        console.log(result.lines.join('\n'));
        process.exitCode = result.exitCode;
      } catch (error) {
        // Never 1: that means a violation was found.
        console.error('Error: ' + error.message);
        process.exitCode = 2;
      }
    }
  )
  .command(
    'hook-selftest',
    'Run the bundled decision table against the hooks installed in the project (exit 0 all pass, 1 any mismatch)',
    (yargs) => yargs.option('dir', { type: 'string', describe: 'Project directory', default: process.cwd() }),
    (argv) => {
      try {
        const { runHookSelftest } = require('../lib/hook-selftest');
        const result = runHookSelftest({ dir: argv.dir });
        console.log(result.lines.join(String.fromCharCode(10)));
        process.exitCode = result.exitCode;
      } catch (error) {
        console.error('Error: ' + error.message);
        process.exitCode = 1;
      }
    }
  )
  .command(
    'question-check',
    'Check a question payload on stdin before sending it (0 accepted, 1 denied, 2 unreadable)',
    (yargs) => yargs,
    () => {
      const guard = require('node:path').join(__dirname, '..', 'templates', 'hooks', 'owner-guard.cjs');
      const child = require('node:child_process').spawnSync(process.execPath, [guard, '--check'], { stdio: 'inherit' });
      process.exitCode = child.status ?? 2;
    }
  )
  .command(
    'runtime-check',
    'Check Codex configuration, hook trust and skill discovery for this checkout. Optionally compare one local rollout.',
    (yargs) => yargs
      .option('dir', { type: 'string', describe: 'Project root', default: process.cwd() })
      .option('session', { type: 'string', requiresArg: true, describe: 'Explicit rollout JSONL file for this project' }),
    async (argv) => {
      const result = await require('../lib/runtime-check').runRuntimeCheck({ dir: argv.dir, session: argv.session });
      console.log(result.lines.join('\n'));
      process.exitCode = result.exitCode;
    }
  )
  .command(
    'codex-trust',
    'Read-only check that Codex trusts the project and its .codex/hooks.json hooks (exit 0 ok - or NOT APPLICABLE: .ai-dev-helm.json tools has no codex and there is no .codex/hooks.json, nor the one Codex reads in a linked worktree; 1 action required, 2 unreadable)',
    (yargs) => yargs
      .option('dir', { type: 'string', describe: 'Project directory', default: process.cwd() })
      .option('codex-home', { type: 'string', describe: 'Codex config location to read (default: CODEX_HOME, then ~/.codex)' }),
    (argv) => {
      try {
        const { checkCodexTrust } = require('../lib/codex-trust');
        const result = checkCodexTrust({ projectDir: argv.dir, codexHome: argv.codexHome });
        console.log(result.lines.join('\n'));
        process.exitCode = result.exitCode;
      } catch (error) {
        console.error(`Error: ${error.message}`);
        process.exitCode = 2;
      }
    }
  )
  .command(
    'quality-report',
    'Normalize historical quality report findings to stdout without modifying the input',
    (yargs) => yargs.option('input', { type: 'string', demandOption: true, describe: 'Quality report JSON file' }),
    (argv) => {
      try {
        const fs = require('node:fs');
        const { normalizeQualityReport } = require('../lib/quality-report');
        const input = JSON.parse(fs.readFileSync(argv.input, 'utf8').replace(/^\uFEFF/, ''));
        const { report, warnings } = normalizeQualityReport(input);
        console.log(JSON.stringify(report, null, 2));
        for (const warning of warnings) console.error(`warning: ${warning}`);
      } catch (error) {
        console.error(`Error: ${error.message}`);
        process.exitCode = 1;
      }
    }
  )
  .command(
    'review-budget <action>',
    'Reserve, extend, retake, recheck or inspect review-only round budgets (shared by Claude Code and Codex)',
    (yargs) => yargs
      .positional('action', { choices: ['begin', 'status', 'extend', 'retake', 'recheck'], type: 'string' })
      .option('phase', { choices: ['requirements', 'design', 'plan', 'quality', 'production', 'mutation'], type: 'string' })
      .option('roles', { type: 'string', describe: 'Comma-separated review roster' })
      .option('limit', { type: 'number', describe: 'Lower review ceiling (1-5 for quality and production, 1-3 otherwise); cannot raise an existing ceiling' })
      .option('rounds', { type: 'number', describe: 'extend: rounds to add after the owner approved exceeding the limit (1-3)' })
      .option('full', { type: 'boolean', describe: 'extend: the owner\'s approval names the first added round a full review (round 1\'s roster; quality and production)' })
      .option('round', { type: 'number', describe: 'retake: the latest round, whose reviewers\' results were lost' })
      .option('reason', { type: 'string', describe: 'extend: the owner approval, quoted; retake: what was lost (10-500 characters)' }),
    (argv) => {
      try {
        // --full is only ever the bare word, once. yargs reads --full=TRUE, --full=1, --no-full ... as false, which would
        // record the owner's full round as a plain extension that cannot be redone; so any other form is refused here
        // from the raw words, before anything runs (3.7.2 C9-H1).
        const raw = process.argv.slice(2);
        const fullWords = raw.filter((word) => /^--(?:no-)?full(?:=|$)/i.test(word));
        const fullAt = raw.indexOf('--full');
        if (fullWords.length > 1 || fullWords.some((word) => word !== '--full') || (fullAt >= 0 && /^(?:true|false)$/i.test(raw[fullAt + 1] || ''))) {
          throw new Error('--full takes no value: write it once, as the bare word --full');
        }
        const words = [argv.action]; // rebuilt from parsed values so --phase=design works too
        for (const key of ['phase', 'roles', 'limit', 'rounds', 'round', 'reason']) if (argv[key] !== undefined) words.push(`--${key}`, String(argv[key]));
        if (fullAt >= 0) words.push('--full'); // a flag; the hook refuses it outside extend
        // Prefer the project's own copy of the hook (same state, same rules as the hook that gates reviews).
        const script = findProjectReviewBudget(process.cwd());
        if (script) {
          // A project hook from 3.2.x has no extend; it would read stdin as a hook event instead of failing.
          // ...and one before 3.7.2 has no retake, nor extend --full; one before 3.11.1 no recheck.
          const needs = { extend: fullAt >= 0 ? /FULL_ROUND_PHASES/ : /function extendLimit/, retake: /function retakeRound/, recheck: /function recheckRound/ }[argv.action];
          if (needs && !needs.test(require('node:fs').readFileSync(script, 'utf8'))) {
            console.error(`Error: the project review-budget hook is older and does not support ${argv.action}${argv.action === 'extend' && fullAt >= 0 ? ' --full' : ''}; run harness-upgrade to update it.`);
            process.exitCode = 1;
            return;
          }
          const run = require('node:child_process').spawnSync(process.execPath, [script, ...words], { stdio: ['ignore', 'inherit', 'inherit'] });
          process.exitCode = run.status === null ? 1 : run.status;
          return;
        }
        console.error('Warning: no project review-budget script found (.ai-dev-helm.json reviewBudgetScript, .claude/hooks, .codex/hooks); using the bundled one.');
        const budget = require('../templates/hooks/review-budget.cjs');
        const result = budget.runCommand(words);
        console.log(result.recorded === false ? `Not recorded: ${result.reason}` : JSON.stringify(result, null, 2)); // as the hook's own main()
      } catch (error) {
        console.error(`Error: ${error.message}`);
        process.exitCode = 1;
      }
    }
  )
  .demandCommand(1, 'Please specify a command: init, upgrade, render, personal, lint, quality-context, harness-inventory, link-skills, integrate-check, leftovers, start-docker, verify-design, hook-selftest, codex-trust, runtime-check, question-check, quality-report, or review-budget')
  .strict()
  .help()
  .version(require('../package.json').version)
  .fail((msg, err, yargs) => {
    if (err) {
      console.error(`Error: ${err.message}`);
      if (process.argv.includes('--verbose')) {
        console.error(err.stack);
      }
      console.error('');
      console.error('Run with --verbose for more details.');
    } else {
      console.error(msg);
      console.error('');
      yargs.showHelp();
      // A usage error (unknown argument, missing option) is exit 2, so that a
      // command whose exit 1 means 'found a problem' (integrate-check) is never
      // confused with a mistyped call (3.4.3).
      process.exit(2);
    }
    process.exit(1);
  })
  .parse();

process.on('unhandledRejection', (err) => {
  console.error(`Error: ${err && err.message ? err.message : err}`);
  if (process.argv.includes('--verbose')) {
    console.error(err && err.stack ? err.stack : '');
  }
  process.exit(1);
});
