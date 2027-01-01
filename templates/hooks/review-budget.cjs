#!/usr/bin/env node
'use strict';

// Portable, dependency-free admission controller. This is an accidental-loop
// guard, not a security boundary against editing state or disabling hooks.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const PHASES = ['requirements', 'design', 'plan', 'quality', 'production', 'mutation'];
// Phases whose limit waits for the owner: the final quality reviews, and the reviews before the design approval.
const OWNER_STOP_PHASES = ['quality', 'production', 'design', 'requirements'];
const BRANCH_PHASES = ['requirements', 'design', 'plan', 'production']; // reservations are per branch, so not on the trunk
// The final quality review and the production review: the full review, then a check of the high fixes for as long as
// the round before fixed a high (3.8.0, #248: 5 rounds; 3.6.0 #213 had 2). The owner decided the checks of the high
// fixes need no approval (quality-policy §5). A first --limit cannot raise them; only extend, after the owner approved,
// goes past it.
const REVIEW_LIMIT = { quality: 5, production: 5 };
// The other phases' limits stay 1-3. A state recorded under an older, lower limit keeps it (a limit is never raised
// automatically).
const OTHER_MAX_LIMIT = 3;
const SPECIALISTS = ['security-engineer', 'requirements-analyst', 'performance-engineer'];
// 3.7.2 (#234): a round whose reviewers' results were lost (the session ended before they returned) may be retaken -
// its started seats once more, under a new marker, without adding a round. Only the latest round of a phase, once.
const RETAKE_LIMIT = 1;
// 3.7.2 (#234, decided 2026-11-09): an extend the owner approved may name its first added round a full round
// (extend --full): that one round takes round 1's roster (integrated-reviewer, optional falsification-qa, at most one
// specialist in quality; integrated-reviewer and optional falsification-qa in production). The other rounds keep the
// verification roster. Only quality and production have a different first-round roster; the document phases take one
// document-reviewer in every round, and mutation is never extended.
const FULL_ROUND_PHASES = ['quality', 'production'];
// A RegExp also passes [id], which no comparison by === ever finds again.
const isCommit = (value) => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
// 3.7.0 (from an adopter's local review patch 1): parallel PreToolUse / PostToolUse calls share the lock, so a caller
// waits up to 2 s for its owner instead of failing at once. Only EEXIST is waited on; a lock is never deleted.
const LOCK_WAIT_MS = 2000;
const KEEP_ENTRIES = 500; // receipts / agents kept per branch state
// The installer imports these exact names. A tool in another namespace is not a review hook.
const CODEX_ACTIONS = ['spawn_agent', 'followup_task', 'send_message', 'send_input', 'resume_agent'];
const LEGACY_TOOLS = ['Agent', 'Task', ...CODEX_ACTIONS];
const CLAUDE_REVIEW_TOOLS = Object.freeze([...LEGACY_TOOLS, 'SendMessage']);
const CODEX_REVIEW_TOOLS = Object.freeze([...LEGACY_TOOLS,
  ...['collaboration', 'collaboration.', 'multi_agent_v1', 'multi_agent_v1.'].flatMap((p) => CODEX_ACTIONS.map((x) => p + x))]);
// Keep this predicate self-contained. Codex also uses it if the checkout lacks this hook.
// Names include roles like falsification-qa and underscored Codex task names.
// Descriptions that fix review findings or work on review-named artifacts do not start a review.
function reviewSignals(tool, input, codex) {
  const TOKEN = /^HELM_REVIEW:([a-f0-9]{32}):([a-z-]+)[ \t]*(?:\r?\n|$)/;
  const target = [input.target, input.id, input.agent_id, input.resume, input.to, codex && tool !== 'spawn_agent' && input.task_name]
    .find((s) => typeof s === 'string' && s);
  if (tool === 'send_message' && target === '/root') return {};
  const fields = [input.prompt, input.message].filter((x) => typeof x === 'string');
  const markers = fields.map((text) => TOKEN.exec(text)).filter(Boolean).map((m) => ({ token: m[1], role: m[2] }));
  const names = [input.task_name, input.agent_name, input.subagent_type, input.agent_type, input.name, target]
    .filter((x) => typeof x === 'string');
  const REVIEW_ROLE_NAME = /(?:^|[\s_/:.-])(?:falsification-qa|security-engineer|requirements-analyst|performance-engineer)(?:$|[\s_/:.-])/i;
  const REVIEW_WORD = /\breview(?:er|ers|ing)?\b|[a-z]Review(?:er)?\b|レビュ[ーア]/;
  const REVIEW_ARTIFACT = /^(?:review(?:[-_]|(?=[A-Z]))(?:budget|feature|hook|tool|ui|page|screen|logic|module|service|api|settings)|review\s+(?:fix(?:es)?|follow-?ups?|comments?|findings?|feedback)\b|レビュー(?:[\s_-]?(?:機能|基盤|予算|フック|画面|ツール|ロジック|設定|コメント|結果)|の?[\s_-]?(?:指摘|対応|反映|修正)))/i;
  const FIX_LEAD = /^(?:fix(?:es|ed)?|address(?:ed|ing)?|apply|resolve[sd]?|handle|incorporate)\b/i;
  const REVIEW_START = /^(?:(?:code|design|plan|requirements|verification|visual|integrated)[ -])?(?:review(?:er|ing)?\b|レビュ[ーア])|^(?:コード|設計|計画|要件|検証|デザイン|統合)レビュー/i;
  const REVIEW_END = /(?:\breview(?:er|ing)?|レビュー|レビュア)[\s.。]*$/i;
  const isReviewName = (name) => {
    const separated = name.replace(/_/g, '-');
    return REVIEW_ROLE_NAME.test(separated) || REVIEW_WORD.test(separated);
  };
  function isReviewDescription(text) {
    const d = String(text || '').trim();
    if (!d) return false;
    if (FIX_LEAD.test(d)) return false;
    const rest = d.replace(/^(?:(?:code|design|plan|requirements|verification|visual|integrated|quality)[ -]|(?:コード|設計|計画|要件|検証|デザイン|統合|品質))/i, '');
    return (REVIEW_START.test(d) && !REVIEW_ARTIFACT.test(rest)) || REVIEW_END.test(d);
  }
  const named = names.some(isReviewName) || isReviewDescription(input.description);
  return { target, names, named, fields, markers };
}
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
// The highest limit a phase may hold: REVIEW_LIMIT for quality and production, OTHER_MAX_LIMIT otherwise.
const maxLimit = (phase) => (own(REVIEW_LIMIT, phase) ? REVIEW_LIMIT[phase] : OTHER_MAX_LIMIT);
const digest = (text) => crypto.createHash('sha256').update(text).digest('hex');

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] }).replace(/\n$/, '');
}

const commonDir = (cwd) => fs.realpathSync(path.resolve(cwd, git(cwd, 'rev-parse', '--git-common-dir')));
const branchId = (branch) => digest(branch).slice(0, 16);

function branchLocation(common, branch) {
  const root = path.join(common, 'ai-dev-helm-reviews');
  return { root, branch, file: path.join(root, `${digest(branch)}.json`) };
}

function location(cwd) {
  // A detached HEAD must not silently get a fresh budget.
  return branchLocation(commonDir(cwd), git(cwd, 'symbolic-ref', '--quiet', 'HEAD'));
}

function openWorktrees(cwd) {
  const common = commonDir(cwd);
  const trees = [];
  // Only paths from Git are eligible. NUL framing preserves spaces, non-ASCII names and newlines.
  for (const entry of git(cwd, 'worktree', 'list', '--porcelain', '-z').split('\0\0')) {
    const fields = entry.split('\0');
    const ref = fields.find((s) => s.startsWith('branch refs/heads/'));
    if (!ref || !fields[0].startsWith('worktree ') || fields.some((s) => /^prunable(?: |$)/.test(s))) continue;
    const worktree = fields[0].slice('worktree '.length);
    if (!path.isAbsolute(worktree)) throw new Error('Invalid Git worktree path');
    trees.push({ ...branchLocation(common, ref.slice('branch '.length)), worktree });
  }
  return trees;
}

function verifyLocation(cwd, loc) {
  const dir = loc.worktree || cwd;
  if (loc.worktree) {
    const real = fs.realpathSync(dir);
    const top = fs.realpathSync(git(dir, 'rev-parse', '--show-toplevel'));
    if (path.relative(dir, real) || path.relative(real, top)) throw new Error('Review worktree path changed');
  }
  if (location(dir).file !== loc.file) throw new Error('Review branch or Git common directory changed');
}

function assertRegular(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error('Unsafe review state file');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function ceiling(group, extensions, phase) {
  return group.limit + extensions.filter((x) => x.phase === phase).reduce((sum, x) => sum + x.rounds, 0);
}

function validExtensions(list) {
  return Array.isArray(list) && list.every((x) => x && typeof x === 'object' && PHASES.includes(x.phase) && x.phase !== 'mutation' &&
    Number.isInteger(x.rounds) && x.rounds >= 1 && x.rounds <= 3 && typeof x.reason === 'string' && x.reason.trim().length >= 10 &&
    x.reason.length <= 500 && typeof x.at === 'string' &&
    (x.fullRound === undefined || (FULL_ROUND_PHASES.includes(x.phase) && Number.isInteger(x.fullRound) && x.fullRound >= 2)));
}

// The shape of the recheck records (3.11.1); validState checks where each `after` lies.
function validRechecks(list) {
  return Array.isArray(list) && list.every((x, n) => x && typeof x === 'object' && FULL_ROUND_PHASES.includes(x.phase) &&
    isCommit(x.of) && Number.isInteger(x.after) && x.after >= 1 && typeof x.at === 'string' &&
    list.findIndex((y) => y.phase === x.phase && y.of === x.of) === n);
}

// Round 1, the first round an extend --full added (3.7.2), and the round after a recheck record (3.11.1) take the
// first-round roster. Reserving that round moves the number on, so one record gives one full round.
const isFullRound = (state, phase, number) => number === 1 ||
  (state.extensions || []).some((x) => x.phase === phase && x.fullRound === number) ||
  (state.rechecks || []).some((x) => x.phase === phase && x.after + 1 === number);

const validReason = (text) => typeof text === 'string' && text.trim().length >= 10 && text.length <= 500;

// 3.7.2: a round's retakes - at most RETAKE_LIMIT, each a new marker for some of the round's roles, with its reason.
function validRetakes(round) {
  return Array.isArray(round.retakes) && round.retakes.length <= RETAKE_LIMIT && round.retakes.every((x) => x && typeof x === 'object' &&
    /^[a-f0-9]{32}$/.test(x.token) && Array.isArray(x.roles) && x.roles.length > 0 && new Set(x.roles).size === x.roles.length &&
    x.roles.every((role) => round.roles.includes(role)) && x.used && typeof x.used === 'object' && !Array.isArray(x.used) &&
    Object.keys(x.used).every((role) => x.roles.includes(role)) && validReason(x.reason) && typeof x.at === 'string');
}

function admission(state, token, latest = false) {
  for (const group of Object.values(state.phases)) {
    for (const round of latest ? group.rounds.slice(-1) : group.rounds) {
      const seat = round.token === token ? round : round.retakes?.find((r) => r.token === token);
      if (seat) return { round, seat };
    }
  }
}

function validState(state, branch) {
  if (!state || state.version !== 1 || state.branch !== branch || !state.phases || !state.agents || !state.receipts) return false;
  if ([state.phases, state.agents, state.receipts].some((x) => typeof x !== 'object' || Array.isArray(x))) return false;
  if (state.extensions !== undefined && !validExtensions(state.extensions)) return false;
  if (state.rechecks !== undefined && !validRechecks(state.rechecks)) return false;
  const extensions = state.extensions || [];
  for (const [phase, group] of Object.entries(state.phases)) {
    if (!PHASES.includes(phase) || !group || !Number.isInteger(group.limit) || group.limit < 1 || group.limit > maxLimit(phase) ||
        (phase === 'mutation' && group.limit !== 1) ||
        !Array.isArray(group.rounds) || group.rounds.length > ceiling(group, extensions, phase)) return false;
    // A full round lies past the phase's own limit and within its ceiling (it is the first round its extend added).
    if (extensions.some((x) => x.phase === phase && x.fullRound !== undefined &&
        (x.fullRound <= group.limit || x.fullRound > ceiling(group, extensions, phase)))) return false;
    for (const [index, round] of group.rounds.entries()) {
      if (!round || !/^[a-f0-9]{32}$/.test(round.token) || !Array.isArray(round.roles) ||
          !round.used || typeof round.used !== 'object' || Array.isArray(round.used)) return false;
      try { validateRoles(phase, round.roles, index + 1, isFullRound(state, phase, index + 1)); } catch { return false; }
      if (Object.keys(round.used).some((role) => !round.roles.includes(role))) return false;
      if (round.retakes !== undefined && !validRetakes(round)) return false;
    }
  }
  // A recheck is recorded after a reserved round and below the limit, so the round it opens lies within the ceiling.
  for (const { phase, after } of state.rechecks || []) {
    const group = state.phases[phase];
    if (!group || after > group.rounds.length || after >= ceiling(group, extensions, phase)) return false;
  }
  // Only exact aliases confirmed by Post may be used to locate a different worktree.
  // Earlier versions only recorded agents, so those names remain local.
  if (state.reviewTargets !== undefined) {
    if (!state.reviewTargets || typeof state.reviewTargets !== 'object' || Array.isArray(state.reviewTargets)) return false;
    for (const [name, entry] of Object.entries(state.reviewTargets)) {
      const used = entry && admission(state, entry.token)?.seat.used;
      if (!used || !own(used, entry.role) || state.agents[name] !== true ||
          (entry.local !== undefined && entry.local !== true)) return false;
    }
  }
  return true;
}

// 3.7.0 (from an adopter's local review patch 5): a lock is never reclaimed by its age. A timestamp cannot prove
// that a lock is abandoned, and stat -> rename can remove a successor's fresh lock. A held lock is waited on for up to
// LOCK_WAIT_MS (review patch 1), then the call fails closed.
function acquireLock(lock) {
  const deadline = performance.now() + LOCK_WAIT_MS;
  const signal = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    let fd;
    try {
      fd = fs.openSync(lock, 'wx', 0o600);
    } catch (error) {
      const remaining = deadline - performance.now();
      if (error.code === 'EEXIST' && remaining > 0) {
        Atomics.wait(signal, 0, 0, Math.min(25, remaining));
        continue;
      }
      throw new Error(`Review budget lock ${lock} is held by another process; do not delete or edit it and do not work around it. ` +
        'Locks are not reclaimed by age. If it persists, report the lock path and whether the pid it records still runs to the owner, and wait (harness-runtime: only after the owner approves it in the conversation is that .lock removed). ' + error.code);
    }
    try {
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      return fd;
    } catch (error) {
      fs.closeSync(fd); // the public name stays: a failed acquisition is no ground to unlink it
      throw error;
    }
  }
}

// Keeps the newest KEEP_ENTRIES keys (insertion order) so receipts / agents do not grow for the life of a branch.
// A follow-up to a reviewer pruned out of agents is then no longer counted; accepted for branches past 500 entries.
function prune(map) {
  const keys = Object.keys(map);
  for (const key of keys.slice(0, Math.max(0, keys.length - KEEP_ENTRIES))) delete map[key];
}

function readState(loc) {
  assertRegular(loc.file);
  if (!fs.existsSync(loc.file)) return { version: 1, branch: loc.branch, phases: {}, agents: {}, receipts: {} };
  const state = JSON.parse(fs.readFileSync(loc.file, 'utf8'));
  if (!validState(state, loc.branch)) throw new Error(`Invalid review budget state in ${loc.file}. Do not delete or edit it; report it with the output of status to the owner and wait for the owner's decision.`);
  return state;
}

function checkDirectory(root) {
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe review state directory');
}

function transact(cwd, mutate, fn, selected) {
  const loc = selected || location(cwd);
  if (!fs.existsSync(loc.root)) {
    if (selected) throw new Error('Review worktree has no reservations');
    if (!mutate) return fn({ version: 1, branch: loc.branch, phases: {}, agents: {}, receipts: {} }, loc);
    fs.mkdirSync(loc.root, { mode: 0o700 });
  }
  checkDirectory(loc.root);
  const lock = `${loc.file}.lock`;
  const fd = acquireLock(lock);
  let temp;
  try {
    if (selected || mutate) verifyLocation(cwd, loc);
    const state = readState(loc);
    if (loc.target && !confirmedTarget(state, loc.target)) throw new Error('Review target changed');
    const result = fn(state, loc);
    if (mutate && result?.recorded !== false) { // a recheck with nothing to record leaves the file as it is
      prune(state.receipts);
      prune(state.agents);
      for (const key of Object.keys(state.reviewTargets || {})) {
        if (!own(state.agents, key)) delete state.reviewTargets[key];
      }
      temp = `${loc.file}.${crypto.randomBytes(8).toString('hex')}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, loc.file);
      temp = undefined;
    }
    return result;
  } finally {
    // 3.7.0 (review patch 5): the owned lock is renamed to a private name before its file is deleted, so a
    // delete-pending name on Windows cannot deny the next owner, and the deletion never reaches the next owner's lock.
    try {
      if (temp) fs.unlinkSync(temp);
    } finally {
      const retired = `${lock}.released-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
      try {
        fs.renameSync(lock, retired);
      } finally {
        fs.closeSync(fd);
      }
      fs.unlinkSync(retired);
    }
  }
}

// `full`: isFullRound's answer - quality and production only.
function validateRoles(phase, roles, round, full = round === 1) {
  if (!Array.isArray(roles) || !roles.length || new Set(roles).size !== roles.length) throw new Error('A unique review role roster is required');
  const again = ' (a full round again: after the owner approves it, extend --full; for another quality-check after one that passed, ' +
    `recheck --phase ${phase} before its flag is removed. If that flag is already gone, reserve verification-reviewer,falsification-qa ` +
    'and have both review the whole change)';
  if (phase === 'mutation') {
    if (roles.length !== 1 || roles[0] !== 'falsification-qa') throw new Error('Mutation review role must be falsification-qa');
  } else if (phase === 'production') {
    // Same shape as quality, without specialist seats.
    const required = full ? 'integrated-reviewer' : 'verification-reviewer';
    if (!roles.includes(required) || roles.some((r) => ![required, 'falsification-qa'].includes(r))) {
      throw new Error('Production review roles must be integrated-reviewer (first round, or the full round of an extend --full or a recheck) or ' +
        `verification-reviewer (later rounds), plus optional falsification-qa${full ? '' : again}`);
    }
  } else if (phase !== 'quality') {
    if (roles.length !== 1 || roles[0] !== 'document-reviewer') throw new Error('Document review role must be document-reviewer');
  } else if (full) {
    if (!roles.includes('integrated-reviewer') || roles.some((r) => !['integrated-reviewer', 'falsification-qa', ...SPECIALISTS].includes(r)) ||
        roles.filter((r) => SPECIALISTS.includes(r)).length > 1) {
      throw new Error(`Invalid ${round === 1 ? 'first-round' : 'full-round'} review role roster (integrated-reviewer, optional falsification-qa, at most one specialist: ${SPECIALISTS.join(', ')})`);
    }
  } else if (!roles.includes('verification-reviewer') || roles.some((r) => !['verification-reviewer', 'falsification-qa'].includes(r))) {
    throw new Error(`Later review roles must be verification-reviewer and optional falsification-qa${again}`);
  }
}

// What to do at the limit (`what` says which). OWNER_STOP_PHASES wait for the owner; plan and mutation record the rest
// and continue (development-policy §1.0). Shared by begin and by a retake of a round already retaken (3.7.2).
function limitReached(phase, what) {
  const extend = `run extend yourself (extend --phase ${phase} --rounds <1-3> --reason "<the owner's approval, quoted>") and then reserve again`;
  if (OWNER_STOP_PHASES.includes(phase)) {
    return `${what}; report the remaining findings to the owner. If the owner approves another round, ${extend}`;
  }
  const more = phase === 'mutation' ? 'The mutation limit cannot be extended.' : `Only if the owner has already approved another round, ${extend}`;
  return `${what}; do not stop for the owner: record the remaining findings and how you handle them, and continue. ${more}`;
}

function tickets({ roles, token }, branch) {
  return {
    markers: Object.fromEntries(roles.map((role) => [role, `HELM_REVIEW:${token}:${role}`])),
    task_names: Object.fromEntries(roles.map((role) => [role, `helm_review_${token}_${role.replace(/-/g, '_')}_wt_${branchId(branch)}`])),
  };
}

function beginRound({ cwd = process.cwd(), phase, roles, limit }) {
  if (!PHASES.includes(phase)) throw new Error('Unknown review phase');
  if (phase === 'mutation' && limit !== undefined && limit !== 1) throw new Error('The mutation review limit is fixed at 1');
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > maxLimit(phase))) {
    const past = own(REVIEW_LIMIT, phase) ? '; go past it only with extend, after the owner approves' : '';
    throw new Error(`The ${phase} review limit must be an integer from 1 to ${maxLimit(phase)}${past}`);
  }
  return transact(cwd, true, (state, loc) => {
    if (BRANCH_PHASES.includes(phase) && /^refs\/heads\/(main|master)$/.test(loc.branch)) {
      throw new Error(`Create a task branch before reserving a ${phase} review (reservations are per branch)`);
    }
    const extensions = state.extensions || [];
    const group = state.phases[phase] || { limit: limit ?? (own(REVIEW_LIMIT, phase) ? REVIEW_LIMIT[phase] : 1), rounds: [] };
    if (limit !== undefined && limit > group.limit) throw new Error('Review limit cannot be raised automatically');
    const effectiveLimit = Math.min(group.limit, limit ?? group.limit);
    const allowed = ceiling({ limit: effectiveLimit }, extensions, phase);
    if (group.rounds.length >= allowed) throw new Error(limitReached(phase, `Review limit reached (${group.rounds.length}/${allowed})`));
    const number = group.rounds.length + 1;
    const full = isFullRound(state, phase, number);
    validateRoles(phase, roles, number, full);
    group.limit = effectiveLimit;
    const round = { token: crypto.randomBytes(16).toString('hex'), roles, used: {}, reservedAt: new Date().toISOString() };
    group.rounds.push(round);
    state.phases[phase] = group;
    return { phase, round: number, limit: allowed, ...(full && number > 1 ? { full: true } : {}), statePath: loc.file,
      ...tickets(round, loc.branch) };
  });
}

// 3.7.2 (#234): retake the latest round of a phase whose reviewers' results were lost. The seats already started in
// that round (all of them, or the `roles` named) get a new marker; the round count, the limit and the extensions stay.
// Once per round (RETAKE_LIMIT), recorded in the round (`retakes`: roles, reason, time). A seat never started is no
// loss - it still takes the round's own marker. A round before the latest is not retaken: a later round has begun.
function retakeRound({ cwd = process.cwd(), phase, round: number, roles, reason }) {
  if (!PHASES.includes(phase)) throw new Error('Unknown review phase');
  if (!Number.isInteger(number) || number < 1) throw new Error('--round must be the number of the round to retake');
  const text = String(reason ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
  if (!validReason(text)) throw new Error('--reason is required: say in 10 to 500 characters what was lost (which reviewers, and why their results are gone)');
  return transact(cwd, true, (state, loc) => {
    const group = state.phases[phase];
    if (!group || !group.rounds.length) throw new Error(`No ${phase} review is recorded on this branch; there is no round to retake`);
    if (number !== group.rounds.length) {
      throw new Error(`Only the latest ${phase} round (${group.rounds.length}) can be retaken; round ${number} is followed by a later round, which reviews what it lost`);
    }
    const target = group.rounds[number - 1];
    if ((target.retakes || []).length >= RETAKE_LIMIT) {
      const lost = `Round ${number} of ${phase} was already retaken once (its results are lost again)`;
      // Below the limit the next round is the way (begin; it reviews the lost scope); at the limit, the limit's rule.
      const extensions = state.extensions || [];
      if (number < ceiling(group, extensions, phase)) {
        // After a full round, the next round takes only verification-reviewer (+ falsification-qa) in quality and
        // production - unless that next round is itself a full round.
        const seats = FULL_ROUND_PHASES.includes(phase) && isFullRound(state, phase, number) && !isFullRound(state, phase, number + 1)
          ? " - its roster is verification-reviewer and optional falsification-qa: have them review the whole change from the lost seats' viewpoints"
          : '';
        throw new Error(`${lost}; reserve the next round with begin (it is within the limit) and give it the scope whose results were lost${seats}`);
      }
      throw new Error(limitReached(phase, lost));
    }
    const started = target.roles.filter((role) => own(target.used, role));
    if (!started.length) throw new Error(`No reviewer of round ${number} has started; start them with the round's own markers instead`);
    const wanted = roles === undefined ? started : roles;
    if (!Array.isArray(wanted) || !wanted.length || new Set(wanted).size !== wanted.length) throw new Error('A unique list of roles of the round is required');
    for (const role of wanted) {
      if (!target.roles.includes(role)) throw new Error(`${role} is not a role of round ${number}`);
      if (!own(target.used, role)) throw new Error(`${role} of round ${number} has not started; start it with the round's own marker instead`);
    }
    const retake = { token: crypto.randomBytes(16).toString('hex'), roles: wanted, used: {}, reason: text, at: new Date().toISOString() };
    target.retakes = [...(target.retakes || []), retake];
    return { phase, round: number, retake: target.retakes.length, limit: ceiling(group, state.extensions || [], phase), statePath: loc.file,
      ...tickets(retake, loc.branch) };
  });
}

// Raise the ceiling of a phase after the owner approved exceeding it. Appends to state.extensions; group.limit is never rewritten.
// full (3.7.2): the approval quoted in --reason names the next round a full review - the first round this extend adds (fullRound).
function extendLimit({ cwd = process.cwd(), phase, rounds, reason, full = false }) {
  if (!PHASES.includes(phase) || phase === 'mutation') throw new Error('Only the requirements, design, plan, quality and production limits can be extended');
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 3) throw new Error('--rounds must be an integer from 1 to 3');
  if (typeof full !== 'boolean') throw new Error('--full takes no value');
  if (full && !FULL_ROUND_PHASES.includes(phase)) {
    throw new Error(`--full is only for the quality and production reviews; every ${phase} round already takes the same roster`);
  }
  const text = String(reason ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
  if (text.length < 10 || text.length > 500) {
    throw new Error(`--reason is required: quote the owner's approval in 10 to 500 characters${full ? ' (for --full, the approval that names the next round a full review)' : ''}`);
  }
  return transact(cwd, true, (state, loc) => {
    const group = state.phases[phase];
    if (!group) throw new Error(`No ${phase} review is recorded on this branch; extend only after its limit is reached`);
    state.extensions = state.extensions || [];
    const before = ceiling(group, state.extensions, phase);
    if (group.rounds.length < before) throw new Error(`The ${phase} limit is not reached yet (${group.rounds.length}/${before}); extend only after reaching it and getting the owner's approval${full ? '. For another quality-check after one that passed, use recheck' : ''}`);
    const record = { phase, rounds, reason: text, at: new Date().toISOString() };
    if (full) record.fullRound = before + 1;
    state.extensions.push(record);
    return { phase, used: group.rounds.length, limit: before + rounds, ...(full ? { fullRound: before + 1 } : {}), statePath: loc.file };
  });
}

function readFlag(cwd) {
  try {
    const flag = JSON.parse(fs.readFileSync(path.join(git(cwd, 'rev-parse', '--show-toplevel'), '.quality-check-passed'), 'utf8').replace(/^\uFEFF/, ''));
    return typeof flag?.branch === 'string' && isCommit(flag.commit) ? flag : undefined;
  } catch { return undefined; }
}

// 3.11.1 (#279): another quality-check on a branch where one already passed needs the full roster again. Its Step 0
// removes the flag that proves the pass, so the pass is recorded here first. The rounds are not counted afresh: the
// limit stays. Step 0 runs this every time, so "nothing to record" is an answer with its reason, not an error.
function recheckRound({ cwd = process.cwd(), phase }) {
  if (!FULL_ROUND_PHASES.includes(phase)) throw new Error('recheck is only for the quality and production reviews');
  const skip = (reason) => ({ recorded: false, reason });
  let loc;
  try { loc = location(cwd); } catch (error) {
    if (error.status === 1) return skip('HEAD is detached'); // symbolic-ref --quiet; not a repository is 128
    throw error;
  }
  const none = `no ${phase} round is reserved on this branch, so the first one takes the full roster anyway`;
  if (!fs.existsSync(loc.file)) return skip(none);
  return transact(cwd, true, (state) => {
    const group = state.phases[phase];
    if (!group?.rounds.length) return skip(none);
    const flag = readFlag(cwd);
    if (!flag) return skip('this checkout has no readable .quality-check-passed with its branch and full commit');
    if (`refs/heads/${flag.branch}` !== state.branch) return skip(`the flag is for another branch (${flag.branch})`);
    if (flag.commit === git(cwd, 'rev-parse', 'HEAD')) return skip('nothing was committed since the flag');
    if ((state.rechecks || []).some((x) => x.phase === phase && x.of === flag.commit)) return skip('this flag is already recorded');
    const after = group.rounds.length;
    const limit = ceiling(group, state.extensions || [], phase);
    if (after >= limit) return skip(`the review limit is reached (${after}/${limit}); another round needs the owner's approval (extend)`);
    state.rechecks = [...(state.rechecks || []), { phase, of: flag.commit, after, at: new Date().toISOString() }];
    return { phase, of: flag.commit, used: after, limit, fullRound: after + 1, statePath: loc.file };
  });
}

// Codex may hide the message. A spawn's task_name carries the same seat as the
// first-line marker. On a follow-up the target identifies the previous reviewer only.
const TICKET = /^helm_review_([a-f0-9]{32})_([a-z]+(?:_[a-z]+)*?)(?:_wt_([a-f0-9]{16}))?$/;
const ROLES = ['integrated-reviewer', 'verification-reviewer', 'document-reviewer', 'falsification-qa', ...SPECIALISTS];
function parseTicket(name) {
  const match = typeof name === 'string' && TICKET.exec(name);
  if (!match) return;
  const role = match[2].replace(/_/g, '-');
  if (ROLES.includes(role)) return { token: match[1], role, scope: match[3] };
}

const sameSeat = (a, b) => a.token === b.token && a.role === b.role;
function request(payload) {
  const raw = payload.tool_name;
  if (!CODEX_REVIEW_TOOLS.includes(raw) && !CLAUDE_REVIEW_TOOLS.includes(raw)) return {};
  const tool = raw.replace(/^(?:collaboration|multi_agent_v1)\.?/, '');
  const codex = CODEX_ACTIONS.includes(tool);
  const input = payload.tool_input || {};
  const spawn = tool === 'spawn_agent';
  const { target, names, named, fields, markers } = reviewSignals(tool, input, codex);
  if (!markers) return {};
  const targetName = codex && !spawn && target?.split('/').at(-1);
  const previous = parseTicket(targetName);
  const ticket = spawn && parseTicket(input.task_name);
  const marker = ticket || markers[0];
  const misplaced = !markers.length && fields.some((text) => text.includes('HELM_REVIEW:'));
  const conflict = (spawn && /^helm_review_/.test(input.task_name) && !ticket) ||
    (targetName && /^helm_review_/.test(targetName) && !previous) ||
    markers.some((m) => !sameSeat(m, marker)) ||
    (spawn && marker && names.map((s) => s.replace(/_/g, '-')).some((s) => ROLES.includes(s) && s !== marker.role));
  return { candidate: true, tool, codex, input, target, previous, marker, named, misplaced, conflict };
}

// The scoped name is a branch hint only. The reservation still has to be present
// in the selected branch's ledger, and its checkout is verified inside the lock.
function candidates(cwd, req) {
  if (!req.codex) return [];
  const scope = req.marker?.scope || req.previous?.scope;
  if (scope) {
    const matches = openWorktrees(cwd).filter((loc) => branchId(loc.branch) === scope);
    if (matches.length !== 1) throw new Error('Review worktree is unavailable or ambiguous');
    return matches;
  }
  if (!req.target || req.previous) return []; // old short names never cross branches
  // For opaque IDs only a Post-confirmed exact match in a valid ledger is a hint.
  // The atomic snapshot is re-read under the chosen lock before any change.
  const matches = [];
  for (const loc of openWorktrees(cwd)) {
    try {
      checkDirectory(loc.root);
      const state = readState(loc);
      if (confirmedTarget(state, req.target)) matches.push({ ...loc, target: req.target });
    } catch { /* An unrelated or damaged ledger cannot identify an opaque ID. */ }
  }
  return matches;
}

// Both a relative and a canonical task name encode the original seat. Keep a
// stable lookup for that seat even if Post only returns an opaque agent ID.
function ticketKey(state, seat) {
  return tickets({ roles: [seat.role], token: seat.token }, state.branch).task_names[seat.role];
}

function confirmedTarget(state, name) {
  return own(state.reviewTargets || {}, name) && !state.reviewTargets[name].local;
}

function bindTarget(state, name, seat, local = false) {
  if (!name || typeof name !== 'string' || name === '__proto__') return;
  state.agents[name] = true;
  (state.reviewTargets ||= {})[name] = { token: seat.token, role: seat.role, ...(local ? { local: true } : {}) };
}

// Every admitted delivery, including a follow-up, has a stable key. Every
// spelling follows the same reassignment. Only exact Post-confirmed aliases
// may be used as opaque identifiers outside this checkout.
function assignReviewer(state, req, current) {
  const { marker, input, previous, target } = req;
  if (req.tool === 'spawn_agent') {
    for (const name of new Set([input.task_name, input.agent_name, input.name])) {
      if (typeof name !== 'string' || !name.trim() || name === '__proto__' || parseTicket(name)) continue;
      bindTarget(state, name, marker, true);
      if (!name.includes('/')) bindTarget(state, '/root/' + name, marker, true);
      else if (/^\/root\/[^/]+$/.test(name)) bindTarget(state, name.slice(6), marker, true);
    }
  } else {
    const aliases = state.reviewTargets || {};
    const key = previous && ticketKey(state, previous);
    const prior = (key && aliases[key]) || (own(aliases, target) ? aliases[target] : previous);
    const old = prior && admission(state, prior.token);
    if (!old || !own(old.seat.used, prior.role)) throw new Error('Unknown review target');
    if (old.round === current.round) throw new Error('Review follow-up requires a new round');
    for (const [name, alias] of Object.entries(aliases)) {
      if (sameSeat(alias, prior)) bindTarget(state, name, marker, alias.local);
    }
    // A valid ticket can predate the alias index or arrive before Post.
    if (key) bindTarget(state, key, marker, true);
  }
  bindTarget(state, ticketKey(state, marker), marker, true);
}

function receiptIdOf(payload) {
  return typeof payload.tool_use_id === 'string' && payload.tool_use_id.trim()
    ? digest(`${payload.session_id || ''}:${payload.tool_use_id}`) : null;
}

function checkReview(payload) {
  const req = request(payload);
  const ordinary = { review: false, allowed: true };
  if (!req.candidate || (!req.named && !req.marker && !req.target)) return ordinary;
  const cwd = payload.cwd || process.cwd();
  let known = req.named || Boolean(req.marker);
  try {
    const matches = candidates(cwd, req);
    if (matches.length) known = true;
    if (matches.length > 1) throw new Error('Review target matches multiple worktrees');
    if (!known) known = transact(cwd, false, (state) => own(state.agents, req.target));
    if (!known) return ordinary;
    if (req.conflict) throw new Error('Review task name, role or marker is invalid or inconsistent');
    if (req.misplaced) throw new Error('Review marker must be the first line of the prompt/message. Move the HELM_REVIEW line to the first line.');
    if (!req.marker) {
      throw new Error('Review admission required. Reserve a review-budget round (begin) and put its marker on the first line. If this is not a review (production, fixes), leave review words out of the name and description.');
    }
    return transact(cwd, true, (state) => {
      const { token, role } = req.marker;
      const current = admission(state, token, true);
      if (!current || !current.seat.roles.includes(role)) throw new Error('Unknown or closed review admission');
      const seat = current.seat;
      const fingerprint = digest(JSON.stringify({ tool: payload.tool_name, input: req.input }));
      const receiptId = receiptIdOf(payload);
      if (receiptId && own(state.receipts, receiptId)) {
        const receipt = state.receipts[receiptId];
        if (receipt.fingerprint !== fingerprint || !sameSeat(receipt, req.marker) || seat.used[role]?.receiptId !== receiptId) {
          throw new Error('Review delivery id was reused with different input');
        }
        return { review: true, allowed: true };
      }
      if (own(seat.used, role)) throw new Error('Review seat already used; another pass requires a new round');
      if (req.codex) assignReviewer(state, req, current);
      seat.used[role] = { admittedAt: new Date().toISOString(), receiptId };
      if (receiptId) state.receipts[receiptId] = { fingerprint, token, role };
      for (const alias of [req.input.task_name, req.input.agent_name, req.input.name, req.target]) {
        if (typeof alias === 'string' && alias && alias !== '__proto__') state.agents[alias] = true;
      }
      return { review: true, allowed: true };
    }, matches[0]);
  } catch (error) {
    // An unknown opaque target cannot be classified when its state is unavailable.
    if (!known) return { ...ordinary, warning: error.message };
    return { review: true, allowed: false, reason: `Review budget: ${error.message}` };
  }
}

function recordAgent(payload) {
  const req = request(payload);
  if (!req.candidate || !req.marker || req.conflict || req.misplaced) return;
  const aliases = new Set();
  const ids = new Set();
  function collect(value, depth = 0) {
    if (!value || depth > 10) return;
    if (typeof value === 'string') {
      try { collect(JSON.parse(value), depth + 1); } catch { /* Non-JSON text is not a stable identifier. */ }
    } else if (Array.isArray(value)) {
      for (const item of value) collect(item, depth + 1);
    } else if (typeof value === 'object') {
      if (value.error || value.isError || value.is_error || value.success === false || ['error', 'failed'].includes(value.status)) return;
      for (const [key, item] of Object.entries(value)) {
        if (['agent_id', 'agentId', 'resumedAgentId', 'task_name', 'agent_name'].includes(key)) {
          if (typeof item === 'string' && item.trim() && item !== '__proto__') {
            aliases.add(item);
            if (key !== 'task_name' && key !== 'agent_name') ids.add(item);
          }
        } else if (['output', 'content', 'text', 'result', 'structuredContent', 'response'].includes(key)) collect(item, depth + 1);
      }
    }
  }
  collect(payload.tool_response);
  if (!aliases.size) return;
  const cwd = payload.cwd || process.cwd();
  const matches = candidates(cwd, req);
  if (matches.length > 1) throw new Error('Review target matches multiple worktrees');
  transact(cwd, true, (state) => {
    const { token, role } = req.marker;
    const used = admission(state, token)?.seat.used;
    const receiptId = receiptIdOf(payload);
    if (!used || !own(used, role) || (req.codex && receiptId && used[role].receiptId !== receiptId)) {
      throw new Error('No admitted review to record');
    }
    // A late Post must not move an already reassigned reviewer back a round.
    const key = ticketKey(state, req.marker);
    const latest = state.reviewTargets?.[key] || req.marker;
    for (const alias of aliases) {
      // Echoing a launch name must not turn it into a cross-branch ID.
      if (req.codex) bindTarget(state, alias, latest, !ids.has(alias) && state.reviewTargets?.[alias]?.local);
      else state.agents[alias] = true;
    }
  }, matches[0]);
}

function status({ cwd = process.cwd() } = {}) {
  return transact(cwd, false, (state, loc) => ({ ...state, statePath: loc.file }));
}

function deny(reason) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }) + '\n');
}

const USAGE = 'Usage: review-budget.cjs begin --phase quality --roles integrated-reviewer [--limit 1] | extend --phase quality --rounds 1 [--full] --reason "<owner approval>" | retake --phase quality --round 1 [--roles falsification-qa] --reason "<what was lost>" | recheck --phase quality | status';

// Runs begin / status / extend / retake / recheck from command-line words; returns the JSON result. Shared with the package CLI.
function runCommand(argv, cwd = process.cwd()) {
  const [action, ...args] = argv;
  const values = {};
  let full = false;
  for (let n = 0; n < args.length;) {
    // --full is a flag (no value), and only extend takes it, once.
    if (args[n] === '--full' && action === 'extend' && !full) { full = true; n += 1; continue; }
    if (!['--phase', '--roles', '--limit', '--rounds', '--round', '--reason'].includes(args[n]) || args[n + 1] === undefined) throw new Error(USAGE);
    values[args[n].slice(2)] = args[n + 1];
    n += 2;
  }
  const number = (x) => (x === undefined ? undefined : Number(x));
  if (action === 'status') return status({ cwd });
  if (action === 'extend') return extendLimit({ cwd, phase: values.phase, rounds: number(values.rounds), reason: values.reason, full });
  if (action === 'begin') return beginRound({ cwd, phase: values.phase, roles: values.roles?.split(','), limit: number(values.limit) });
  if (action === 'retake') return retakeRound({ cwd, phase: values.phase, round: number(values.round), roles: values.roles?.split(','), reason: values.reason });
  if (action === 'recheck') return recheckRound({ cwd, phase: values.phase });
  throw new Error(USAGE);
}

function main() {
  if (['begin', 'status', 'extend', 'retake', 'recheck'].includes(process.argv[2])) {
    try {
      const result = runCommand(process.argv.slice(2));
      process.stdout.write((result.recorded === false ? `Not recorded: ${result.reason}` : JSON.stringify(result, null, 2)) + '\n');
    } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
    return;
  }
  const chunks = [];
  let size = 0;
  // Keep the first 1 MiB even when a single chunk is larger (Windows pipes can deliver the whole input at once),
  // so an oversized PostToolUse payload can still be recognised below.
  process.stdin.on('data', (chunk) => {
    const room = 1024 * 1024 - Math.min(size, 1024 * 1024);
    if (room > 0) chunks.push(chunk.subarray(0, room));
    size += chunk.length;
  });
  process.stdin.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '');
    let parsed = false;
    try {
      if (size > 1024 * 1024) throw new Error('Review hook payload too large');
      const payload = JSON.parse(raw);
      parsed = true;
      if (!payload || typeof payload !== 'object') throw new Error('Invalid review hook payload');
      if (payload.hook_event_name === 'PostToolUse') {
        try { recordAgent(payload); } catch (error) {
          process.stderr.write(`Review agent tracking failed after launch: ${error.message}. Do not relaunch. Check review-budget status.\n`);
        }
      } else {
        const result = checkReview(payload);
        if (!result.allowed) deny(result.reason);
      }
    } catch (error) {
      // An unreadable PostToolUse payload (most often an oversized Agent response) gets no PreToolUse-shaped deny.
      // Only unreadable or oversized input is looked at, and only the part read (the first 1 MiB): Claude Code puts
      // hook_event_name near the top. A parsed PreToolUse payload that fails later is still denied.
      if (!parsed && /"hook_event_name"\s*:\s*"PostToolUse"/.test(raw)) return;
      deny(error.message);
    }
  });
}

module.exports = { beginRound, extendLimit, retakeRound, recheckRound, runCommand, checkReview, recordAgent, status, main,
  CODEX_REVIEW_TOOLS, CLAUDE_REVIEW_TOOLS, reviewSignals, tickets };
if (require.main === module) main();
