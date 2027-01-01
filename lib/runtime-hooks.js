'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readJsonFile, writeJsonFile } = require('./utils');

const REVIEW_MATCHER = '^(Agent|Task|spawn_agent|followup_task|send_message|send_input|resume_agent)$';
// REVIEW_MATCHER is the legacy string used to identify unedited shipped registrations.
const { CODEX_REVIEW_TOOLS, CLAUDE_REVIEW_TOOLS, reviewSignals } = require('../templates/hooks/review-budget.cjs');
const { CODEX_QUESTION_TOOLS } = require('../templates/hooks/owner-guard.cjs');
const exactMatcher = (names) => '^(' + names.map((s) => s.replaceAll('.', '\\.')).join('|') + ')$';
const reviewMatcher = (tool) => exactMatcher(tool === 'claude' ? CLAUDE_REVIEW_TOOLS : CODEX_REVIEW_TOOLS);
// Claude Code runs shell commands through Bash and PowerShell tools, and Monitor runs one too (3.7.1, D1); the gate reads all three. Codex keeps 'Bash': changing its matcher would void the hook trust.
const gateMatcher = (tool) => (tool === 'claude' ? '^(Bash|PowerShell|Monitor)$' : 'Bash');
// The Claude Code tools the gate registration must reach (upgrade --verify, hook-selftest).
const CLAUDE_GATE_TOOLS = Object.freeze(['Bash', 'PowerShell', 'Monitor']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function configFile(projectDir, tool) {
  if (!['codex', 'claude'].includes(tool)) throw new Error(`Unknown hook tool: ${tool}`);
  return path.join(projectDir, `.${tool}`, tool === 'codex' ? 'hooks.json' : 'settings.json');
}

function hookCommand(tool, script) {
  if (!['codex', 'claude'].includes(tool)) throw new Error(`Unknown hook tool: ${tool}`);
  const file = String(script).replace(/\\/g, '/').replace(/^\.?(?:codex|claude)\/hooks\//, '');
  if (!/^[A-Za-z0-9._-]+\.cjs$/.test(file)) throw new Error(`Unsafe hook script: ${script}`);
  if (tool === 'claude') return claudeWrapper(file);
  if (file === 'review-budget.cjs') return codexReviewWrapper();
  if (file === OWNER_GUARD_FILE) return codexGuardWrapper(file, 6000);
  if (file === COMMAND_GUARD_FILE) return codexGuardWrapper(file, COMMAND_GUARD_DEADLINE_MS);
  return file === GATE_FILE ? codexGateWrapperAt(`'.codex','hooks','${file}'`, `.codex/hooks/${file}`) : gitWrapper(tool, file);
}

// Codex runs command hooks through the user's shell. Keep the inline source free of
// double quotes, dollar signs, backticks and newlines (including in regexes).
function codexReviewWrapper() {
  // Use a shell-safe end-of-input assertion for the regex anchors.
  const classify = reviewSignals.toString().replace(/[\r\n]+/g, ' ').replaceAll('$', '(?![\\s\\S])');
  const source = [
    "const fs=require('node:fs'),p=require('node:path'),{execFileSync,spawnSync}=require('node:child_process');",
    "const t=Date.now(),input=fs.readFileSync(0);let msg;",
    "try{msg=JSON.parse(input.toString().replace(/^\\uFEFF/,''))}catch{}",
    "const i=msg?.tool_input||{};",
    "const tool=String(msg?.tool_name||'').replace(/^(?:collaboration|multi_agent_v1)\\.?/,'');",
    "const {named,markers}=(" + classify + ")(tool,i,true);const known=named||markers?.length;",
    "try{const r=execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).replace(/\\n(?![\\s\\S])/,'');",
    "const s=p.join(r,'.codex','hooks','review-budget.cjs');",
    "const c=spawnSync(process.execPath,[s],{input,timeout:Math.max(1000,25000-(Date.now()-t)),encoding:'utf8'});",
    "if(c.status!==0||c.error||c.signal)throw Error();if(c.stdout.trim())JSON.parse(c.stdout);",
    "if(c.stderr)process.stderr.write(c.stderr);process.stdout.write(c.stdout)",
    "}catch{const m='ai-dev-helm: review-budget.cjs did not complete. Check the worktree version and run hook-selftest.';",
    "if(known&&msg?.hook_event_name!=='PostToolUse')process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:m}}));",
    "else process.stderr.write(m)}",
  ].join('');
  return `node -e "${source}"`;
}

// A linked checkout may still be on an older release without this script.
// Missing guards are observable, but must not prevent a user from answering.
function codexGuardWrapper(file, timeout) {
  const source = "const{execFileSync,spawnSync}=require('node:child_process');const p=require('node:path');" +
    "try{const r=execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8',timeout:2500,stdio:['ignore','pipe','ignore']}).replace(/\\n(?![\\s\\S])/,'');" +
    `const s=p.join(r,'.codex','hooks','${file}');` +
    `if(!require('node:fs').existsSync(s)||spawnSync(process.execPath,[s],{stdio:'inherit',timeout:${timeout}}).status!==0)throw Error()` +
    `}catch{process.stdout.write(JSON.stringify({systemMessage:'ai-dev-helm: ${file} unavailable in this worktree. Check its version.'}))}`;
  return `node -e "${source}"`;
}

function migrateCodexReview(entries, command) {
  return entries.map((group) => {
    if (group.matcher !== REVIEW_MATCHER || group.hooks.length !== 1) return group;
    const [hook] = group.hooks;
    if (hook.command !== gitWrapper('codex', 'review-budget.cjs') || hook.timeout !== 30 ||
        Object.keys(hook).some((k) => !KNOWN_KEYS.has(k)) ||
        Object.keys(group).some((k) => !['hooks', 'matcher'].includes(k))) return group;
    return { matcher: reviewMatcher('codex'), hooks: [{ ...hook, command }] };
  });
}

// 3.11.1 (#279): with reviewBudgetScript declared, a registration the harness wrote - of the declared file, or of the
// distributed one from before the declaration - gets the current matcher only: under the old one Codex's newer tools
// start a reviewer unchecked, and --verify never passes. Which file it runs stays as it is.
function widenDeclaredReview(entries, rel) {
  const written = [declaredCommand('codex', 'review-budget.cjs', rel), gitWrapper('codex', 'review-budget.cjs')];
  return entries.map((group) => (group.matcher === REVIEW_MATCHER && group.hooks.length === 1 && written.includes(group.hooks[0].command)
    ? { ...group, matcher: reviewMatcher('codex') } : group));
}

const GATE_FILE = 'quality-gate.cjs';
// 3.7.2 (#234, G4): a wrapper gives up on its hook after this long from its own start, under the 30 s hook timeout of
// Claude Code, Codex and Cursor - so a hook that does not answer is stopped by the wrapper, which refuses the command
// (exit 2; Codex's wrapper a block JSON and exit 0) and ends, instead of the tool's timeout deciding (Claude Code and Codex read a timed-out hook as a non-blocking error).
const WRAPPER_DEADLINE_MS = 25000;
// 3.7.2 (C1-M7 of the quality check): one clock, not two that overlap. The wrapper hands its hook its own deadline,
// less HOOK_ANSWER_MS to print the answer, as AI_DEV_HELM_HOOK_DEADLINE (ms since the epoch); the gate keeps to the
// earlier of that and its own 20 s, so its verdict - an allow, or a block for the time - comes before the wrapper
// ends it, however long finding the root took. The value can only shorten the gate's time, never lengthen it.
const HOOK_ANSWER_MS = 1500;
const spawnTimeout = `env:{...process.env,AI_DEV_HELM_HOOK_DEADLINE:String(t0+${WRAPPER_DEADLINE_MS - HOOK_ANSWER_MS})},` +
  `timeout:Math.max(1000,${WRAPPER_DEADLINE_MS}-(Date.now()-t0))`;

// The 3.3.0 wrapper, kept byte-identical for Codex's context-handoff: a changed hooks.json command
// voids Codex's hook trust. It fails open (exit 1) when git is missing or hangs (they are no gates; harness-hooks.md).
// Since 3.7.2 the gate's Codex registration is codexGateWrapperAt; this one is what a re-run replaces for the gate.
function gitWrapper(tool, file) {
  return gitWrapperAt(`'.${tool}','hooks','${file}'`);
}
function gitWrapperAt(joinArgs) {
  const source = `const{execFileSync,spawnSync}=require('node:child_process');const p=require('node:path');const r=execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8'}).trim();const child=spawnSync(process.execPath,[p.join(r,${joinArgs})],{stdio:'inherit'});process.exit(child.status??1)`;
  return `node -e "${source}"`;
}

/**
 * 3.7.2 (G2): the released fail-open Codex gate registrations (3.3.0-3.7.1: of .codex/hooks/quality-gate.cjs and of
 * the declared gate.script, when `declared` names one), each mapped to the fail-closed one that replaces it.
 */
function failOpenCodexGates(declared = {}) {
  const map = new Map([[gitWrapper('codex', GATE_FILE), hookCommand('codex', GATE_FILE)]]);
  const rel = declared && declared[GATE_FILE];
  if (rel) map.set(declaredCommand('codex', GATE_FILE, rel, { form: '370' }), declaredCommand('codex', GATE_FILE, rel));
  return map;
}

/** The fail-closed Codex gate registration of the gate file at `rel` (relative to the repository root). */
function codexGateCommandAt(rel) {
  return declaredCommand('codex', GATE_FILE, rel);
}

/**
 * 3.7.3 (#241, C1): a product's own fail-open Codex gate registration - the 3.3.0 wrapper's source, byte for byte, in a
 * registration other than the released texts: one running another gate file (.claude/hooks/quality-gate.cjs, as one
 * adopter wrote), or the released file through a changed text (node.exe, spaces around it), which upgrade does not
 * replace either (it replaces the released texts only). Returns the file it runs (relative to the repository root) or null. upgrade does not replace it (a registration the product
 * wrote is left as it is, 3.7.2) - it is warned of. review-budget's registrations are not: the released one is the
 * 3.3.0 wrapper too (no gate), so a product's own one is no riskier (44-5).
 */
function ownFailOpenCodexGate(command, declared = {}) {
  const called = calledHook(command, declared);
  if (!called || called.file !== GATE_FILE) return null;
  const wrapper = WRAPPER_RE.exec(command);
  const joined = wrapper ? WRAPPER_JOIN_RE.exec(wrapper[1]) : null;
  if (!joined || `node -e "${wrapper[1]}"` !== gitWrapperAt(joined[1])) return null;
  const released = failOpenCodexGates(declared);
  if (released.has(command) || [...released.values()].includes(command)) return null;
  const rel = joined[1].replace(/'/g, '').split(',').join('/');
  // A path with a `..` segment has no fail-closed form to offer (it is not written into a wrapper).
  return declaredPathError(rel) ? null : rel;
}

/**
 * The registrations ownFailOpenCodexGate finds in a parsed `.codex/hooks.json` (PreToolUse, where Codex runs the
 * gate): [{ at: 'PreToolUse[<group>].hooks[<handler>]', path, command: the fail-closed one to put in its place }].
 */
function ownFailOpenCodexGates(json, declared = {}) {
  const groups = json && isPlainObject(json.hooks) && Array.isArray(json.hooks.PreToolUse) ? json.hooks.PreToolUse : [];
  const out = [];
  groups.forEach((group, g) => (group && Array.isArray(group.hooks) ? group.hooks : []).forEach((hook, h) => {
    const rel = ownFailOpenCodexGate(hook && hook.command, declared);
    if (rel) out.push({ at: `PreToolUse[${g}].hooks[${h}]`, path: rel, command: codexGateCommandAt(rel) });
  }));
  return out;
}

// 3.7.2 (#234, G2): Codex's gate registration fails closed, as Claude Code's and Cursor's do. When the gate cannot run -
// git cannot find the root (missing, failed, timed out), no gate file, a gate that does not start, is killed, does not
// answer within WRAPPER_DEADLINE_MS or ends with an exit code other than 0 / 2 - the wrapper refuses the command.
// How it refuses (C6-M3 of the quality check, the owner's call 2026-11-09): Codex refuses a call on exit 0 with
// `{"decision":"block",...}` on stdout, or on exit 2 with stderr; any other exit code is a failed hook it does not act
// on. Codex starts a hook through the turn's shell - on Windows PowerShell's `-NoProfile -Command`, which turns the exit
// code 2 into 1 (codex-cli 0.167.0) - so the wrapper refuses the way the gate itself does: one block JSON on stdout
// (the reason on stderr too) and exit 0, whatever shell starts it. The gate's stdout is taken, not inherited, and
// passed on only when the gate ends with 0; on any other end only the wrapper's JSON is printed (two JSON texts on
// stdout are invalid output, which Codex does not act on). A gate that refuses with exit 2 and stderr (a declared gate)
// is turned into the block JSON with that stderr as the reason.
// When git exits 128 (it does not take the working directory as a work tree: outside any repository, and also in a
// repository of another owner - safe.directory -, a broken .git, a bare repository, under GIT_CEILING_DIRECTORIES,
// inside .git) no gate runs (there is no root to find it under) and the call goes through with a notice, as in 3.7.1 -
// except inside a `.git` directory, where git push and merge still work but no gate can run: there (a path segment
// named .git, whatever the case - decided by the path alone, without copying git's discovery rules) the wrapper
// refuses every call, as it does in a repository whose gate file is missing; the command is not read, so no spelling
// of it gets through (3.7.2, C1-M5 and round 6 of the quality check). In a repository of another owner, a broken .git
// and under GIT_CEILING_DIRECTORIES git itself refuses to work, and outside a repository there is none to work on. A
// bare repository (and the parent folder of a bare repository with work trees beside it) lets git push through, and
// the call goes through there too, as in 3.7.1 (a documented limit, hook-contract).
// Changing this text voids the gate's Codex trust once (the owner's call, 2026-10-26).
// The source must stay free of double quotes, `$`, backticks and backslashes (a shell may run it).
function codexGateWrapperAt(joinArgs, rel) {
  const stop = (why) => `return B('ai-dev-helm: ${why}, so this command is stopped.',1)`;
  const source = `(()=>{const{execFileSync,spawnSync}=require('node:child_process');const fs=require('node:fs');const p=require('node:path');const t0=Date.now();` +
    `const B=(m,e)=>{if(e)process.stderr.write(m);process.stdout.write(JSON.stringify({decision:'block',reason:m,hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:m}}))};` +
    `let r;try{r=execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim()}catch(e){` +
    `if(e.status!==128){${stop('git could not find the repository root (missing, failed or timed out), so the quality gate cannot run')}}` +
    `if(p.resolve('.').split(p.sep).some((x)=>x.toLowerCase()==='.git')){${stop('the working directory is inside a .git directory, where git push and merge still work but the quality gate cannot run (start Codex in the work tree, outside .git)')}}` +
    `return process.stderr.write('ai-dev-helm: git does not take this directory as a work tree (outside a repository, a repository git refuses, or a bare repository), so the quality gate is not run.')}` +
    `const s=p.join(r,${joinArgs});if(!fs.existsSync(s)){${stop(`${rel} was not found under the git root (restore it with npx @crearize/ai-dev-helm upgrade)`)}}` +
    `const child=spawnSync(process.execPath,[s],{stdio:['inherit','pipe','pipe'],${spawnTimeout}});` +
    `if(child.stderr)process.stderr.write(child.stderr);` +
    `if(child.error||child.signal||(child.status!==0&&child.status!==2)){${stop(`the quality gate did not finish (it could not start, was killed, failed or ran past ${WRAPPER_DEADLINE_MS / 1000} s)`)}}` +
    `if(child.status===2)return B(String(child.stderr).trim()||'ai-dev-helm: the quality gate stopped this command.');` +
    `process.stdout.write(child.stdout)})()`;
  return `node -e "${source}"`;
}

// 3.7.0 (C3h): a product may run its own gate or review-budget instead of the distributed one - `gate.script` and
// `reviewBudgetScript` in .ai-dev-helm.json (as one adopter does). The declared file is registered in the same wrapper (found
// under CLAUDE_PROJECT_DIR, then the git root), the distributed body is not copied, and a registration that runs the
// declared file counts as the managed registration of that hook. A path is relative to the repository root, in
// POSIX form, with plain segments only (it is written into the wrapper source).
const DECLARED_KEYS = { 'quality-gate.cjs': 'gate.script', 'review-budget.cjs': 'reviewBudgetScript' };
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const SCRIPT_EXT_RE = /\.(?:cjs|mjs|js)$/;
function declaredPathError(value) {
  if (typeof value !== 'string' || !value) return 'is not a non-empty string';
  const segments = value.replace(/^\.\//, '').split('/');
  if (segments.some((s) => !SAFE_SEGMENT_RE.test(s) || s === '.' || s === '..')) return 'is not a relative POSIX path of plain segments (letters, digits, . _ -)';
  if (!SCRIPT_EXT_RE.test(value)) return 'does not name a .cjs, .mjs or .js file';
  return null;
}
/**
 * The hooks a manifest declares: { declared: { 'quality-gate.cjs': 'scripts/x.mjs', ... }, errors: [] }.
 * `manifest` is the parsed .ai-dev-helm.json (or null).
 */
function declaredHooks(manifest) {
  const declared = {};
  const errors = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return { declared, errors };
  if (manifest.gate !== undefined && !isPlainObject(manifest.gate)) errors.push('gate is not an object');
  const values = {
    'quality-gate.cjs': isPlainObject(manifest.gate) ? manifest.gate.script : undefined,
    'review-budget.cjs': manifest.reviewBudgetScript,
  };
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) continue;
    const why = declaredPathError(value);
    if (why) errors.push(`${DECLARED_KEYS[name]} "${value}" ${why}`);
    else declared[name] = value.replace(/^\.\//, '');
  }
  return { declared, errors };
}
function readManifestDeclarations(projectDir) {
  let manifest = null;
  try { manifest = readJsonFile(path.join(projectDir, '.ai-dev-helm.json')); } catch { return { declared: {}, errors: [] }; }
  return declaredHooks(manifest);
}
const joinArgsOf = (rel) => rel.split('/').map((s) => `'${s}'`).join(',');
/** The registration command of a declared hook file (`name` is the hook it replaces). */
// `form: '370'`: the text 3.7.0-3.7.1 registered (Codex: the 3.3.0 wrapper for every hook), which a re-run replaces.
function declaredCommand(tool, name, rel, { form } = {}) {
  if (!['codex', 'claude'].includes(tool)) throw new Error(`Unknown hook tool: ${tool}`);
  const why = declaredPathError(rel);
  if (why) throw new Error(`Unsafe declared hook script: ${rel} ${why}`);
  if (tool === 'codex') return name === GATE_FILE && form !== '370' ? codexGateWrapperAt(joinArgsOf(rel), rel) : gitWrapperAt(joinArgsOf(rel));
  const notice = `ai-dev-helm: ${rel} (${DECLARED_KEYS[name]} in .ai-dev-helm.json) was not found under CLAUDE_PROJECT_DIR or the git root, so this hook is not running. Restore the file, or remove the declaration and run npx @crearize/ai-dev-helm upgrade.`;
  return claudeWrapperAt(joinArgsOf(rel), notice, { form });
}

// Claude Code: find the hook under CLAUDE_PROJECT_DIR first, then under the git root (5 s timeout), so a missing or
// hanging git still reaches the hook body and its own fail-closed checks. A signal-killed hook exits 2 (block).
// With no hook file anywhere, the call goes through (exit 0) with a notice: exit 2 would block every Bash /
// PowerShell / Agent call with no way back for the agent. The source must stay free of double quotes.
// 3.7.0: when CLAUDE_PROJECT_DIR is set and has no hook, the git root's copy runs only when it is the root of
// CLAUDE_PROJECT_DIR's own repository (CLAUDE_PROJECT_DIR itself, or a directory inside that repository) - never
// another repository's hook (a session that moved into a sibling repository).
const sameRootSource = `const real=(x)=>{let v;try{v=fs.realpathSync(x)}catch{v=p.resolve(x)}return process.platform==='win32'?v.toLowerCase():v};` +
  `const same=(r,d)=>{if(real(r)===real(d))return true;try{return real(execFileSync('git',['-C',d,'rev-parse','--show-toplevel'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim())===real(r)}catch{return false}};`;
function claudeWrapper(file, options) {
  const notice = `ai-dev-helm: .claude/hooks/${file} was not found under CLAUDE_PROJECT_DIR or the git root, so this hook is not running. Restore it with npx @crearize/ai-dev-helm upgrade.`;
  return claudeWrapperAt(`'.claude','hooks','${file}'`, notice, options);
}

// The same wrapper for any path below the repository root: `joinArgs` is the p.join argument list after the root.
// 3.7.2 (G4): the hook gets until WRAPPER_DEADLINE_MS from the wrapper's start; one that does not start, is killed or
// runs past it exits 2 with a reason. `form: '370'` is the 3.7.0-3.7.1 text (no deadline), which a re-run replaces.
function claudeWrapperAt(joinArgs, notice, { form } = {}) {
  const run = form === '370'
    ? `if(s){const child=spawnSync(process.execPath,[s],{stdio:'inherit'});process.exit(child.status??2)}`
    : `if(s){const child=spawnSync(process.execPath,[s],{stdio:'inherit',${spawnTimeout}});` +
      `if(child.error||child.signal){process.stderr.write('ai-dev-helm: '+s+' could not start, was killed or ran past ${WRAPPER_DEADLINE_MS / 1000} s, so this call is stopped.');process.exit(2)}` +
      `process.exit(child.status??2)}`;
  const source = `const{execFileSync,spawnSync}=require('node:child_process');const fs=require('node:fs');const p=require('node:path');` +
    (form === '370' ? '' : 'const t0=Date.now();') + sameRootSource +
    `const find=(r)=>{const s=p.join(r,${joinArgs});return fs.existsSync(s)?s:''};` +
    `const d=process.env.CLAUDE_PROJECT_DIR;let s=d?find(d):'';` +
    `let g='';if(!s)try{const r=execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim();if(!d||same(r,d))s=find(r);else g=' (the git root '+r+' is another repository than CLAUDE_PROJECT_DIR, so its hook is not run)'}catch{g=' (git could not find the repository root, so the hook may exist but was not located)'}` +
    run +
    `let e;try{e=JSON.parse(fs.readFileSync(0,'utf8')).hook_event_name}catch{}` +
    `const m='${notice}'+g;const o={systemMessage:m};` +
    `if(['PreToolUse','PostToolUse'].includes(e))o.hookSpecificOutput={hookEventName:e,additionalContext:m};` +
    `process.stdout.write(JSON.stringify(o))`;
  return `node -e "${source}"`;
}

// The Claude wrapper as shipped in 3.4.1-3.6.0, kept byte-identical so a re-run replaces it instead of running both.
function claudeWrapper341(file) {
  const notice = `ai-dev-helm: .claude/hooks/${file} was not found under CLAUDE_PROJECT_DIR or the git root, so this hook is not running. Reinstall it with npx @crearize/ai-dev-helm init.`;
  const source = `const{execFileSync,spawnSync}=require('node:child_process');const fs=require('node:fs');const p=require('node:path');` +
    `const find=(r)=>{const s=p.join(r,'.claude','hooks','${file}');return fs.existsSync(s)?s:''};` +
    `let s=process.env.CLAUDE_PROJECT_DIR?find(process.env.CLAUDE_PROJECT_DIR):'';` +
    `let g='';if(!s)try{s=find(execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim())}catch{g=' (git could not find the repository root, so the hook may exist but was not located)'}` +
    `if(s){const child=spawnSync(process.execPath,[s],{stdio:'inherit'});process.exit(child.status??2)}` +
    `let e;try{e=JSON.parse(fs.readFileSync(0,'utf8')).hook_event_name}catch{}` +
    `const m='${notice}'+g;const o={systemMessage:m};` +
    `if(['PreToolUse','PostToolUse'].includes(e))o.hookSpecificOutput={hookEventName:e,additionalContext:m};` +
    `process.stdout.write(JSON.stringify(o))`;
  return `node -e "${source}"`;
}

// context-handoff saves and restores a record around /compact and /clear. It never blocks, so its Claude wrapper
// fails open: a missing or crashed hook exits 0 (exit 2 would stop compaction on PreCompact and keep the turn
// going on Stop). A missing hook is reported once per SessionStart. The source must stay free of double quotes.
// Removal matches this exact command: a release that changes the wrapper text must also remove the old text (as
// oldGateCommands / gitWrapper do for the gate), or both registrations would run.
const HANDOFF_FILE = 'context-handoff.cjs';
const HANDOFF_EVENTS = [
  { event: 'PreCompact', timeout: 60 },
  { event: 'SessionStart', matcher: 'compact|clear', timeout: 60 },
  // SessionEnd hooks share a 1.5 s budget unless a hook sets a longer timeout.
  { event: 'SessionEnd', matcher: 'clear', timeout: 30 },
  { event: 'Stop', timeout: 10 },
];
// 3.7.1 (D5): Codex gets context-handoff on three events (its SessionEnd cannot tell /clear apart; Stop marks the
// latest session instead). The registration is the 3.3.0 git wrapper (gitWrapper) with these matchers and timeouts,
// and must never change: Codex trusts a hook by a hash of its registration. A missing body or git makes the wrapper
// exit 1, which Codex reports as a failed hook and does not act on (only a Stop hook's exit 2 continues the turn).
// Each one is appended at the end of its event's array, so the trust keys (event:group:handler) of the hooks
// already there do not move.
const CODEX_HANDOFF_EVENTS = [
  { event: 'PreCompact', timeout: 60 },
  { event: 'SessionStart', matcher: 'compact|clear', timeout: 60 },
  { event: 'Stop', timeout: 10 },
];

function handoffCommand() {
  const notice = `ai-dev-helm: .claude/hooks/${HANDOFF_FILE} was not found under CLAUDE_PROJECT_DIR or the git root, so the conversation record is not kept across /compact and /clear. Restore it with npx @crearize/ai-dev-helm upgrade.`;
  const source = `const{execFileSync,spawnSync}=require('node:child_process');const fs=require('node:fs');const p=require('node:path');` + sameRootSource +
    `const find=(r)=>{const s=p.join(r,'.claude','hooks','${HANDOFF_FILE}');return fs.existsSync(s)?s:''};` +
    `const d=process.env.CLAUDE_PROJECT_DIR;let s=d?find(d):'';` +
    `if(!s)try{const r=execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim();if(!d||same(r,d))s=find(r)}catch{}` +
    `if(s){spawnSync(process.execPath,[s],{stdio:'inherit'});process.exit(0)}` +
    `let e;try{e=JSON.parse(fs.readFileSync(0,'utf8')).hook_event_name}catch{}` +
    `if(e==='SessionStart')process.stdout.write(JSON.stringify({systemMessage:'${notice}'}));` +
    `process.exit(0)`;
  return `node -e "${source}"`;
}

// The context-handoff command as shipped in 3.5.0-3.6.0, kept byte-identical for its removal on re-run.
function handoffCommand350() {
  const notice = `ai-dev-helm: .claude/hooks/${HANDOFF_FILE} was not found under CLAUDE_PROJECT_DIR or the git root, so the conversation record is not kept across /compact and /clear. Reinstall it with npx @crearize/ai-dev-helm init.`;
  const source = `const{execFileSync,spawnSync}=require('node:child_process');const fs=require('node:fs');const p=require('node:path');` +
    `const find=(r)=>{const s=p.join(r,'.claude','hooks','${HANDOFF_FILE}');return fs.existsSync(s)?s:''};` +
    `let s=process.env.CLAUDE_PROJECT_DIR?find(process.env.CLAUDE_PROJECT_DIR):'';` +
    `if(!s)try{s=find(execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim())}catch{}` +
    `if(s){spawnSync(process.execPath,[s],{stdio:'inherit'});process.exit(0)}` +
    `let e;try{e=JSON.parse(fs.readFileSync(0,'utf8')).hook_event_name}catch{}` +
    `if(e==='SessionStart')process.stdout.write(JSON.stringify({systemMessage:'${notice}'}));` +
    `process.exit(0)`;
  return `node -e "${source}"`;
}

// 3.8.0（#248、設計 A5）: owner-guard は質問（AskUserQuestion）と最後の応答（Stop）を見て、区分の無い質問・調べずに
// 聞く質問・上限の内の延長・ユーザーへの操作の依頼を差し戻す。Claude Code だけ（Codex の hooks.json を変えると信頼の
// やり直しが要るため、Codex・Cursor には登録も写しもしない）。差し戻しは本体が JSON を出して exit 0 で返すので、
// 登録のラッパーは context-handoff と同じ fail-open の形: 本体が無い・起動できない・落ちる・時間切れでも exit 0
// （Stop で exit 2 を返すと応答が終わらなくなる）。本体には OWNER_GUARD_DEADLINE_MS までを渡す（登録の 10 秒の内）。
// 旧版の登録の見分けは、ほかのフックと同じく、コマンドが走らせるファイル（calledHook）で行う（ラッパーの文が
// 変わっても 2 つにならない）。ソースには二重引用符・$・バッククォート・バックスラッシュを入れない。
const OWNER_GUARD_FILE = 'owner-guard.cjs';
const OWNER_GUARD_EVENTS = [
  { event: 'PreToolUse', matcher: '^AskUserQuestion$', timeout: 10 },
  { event: 'Stop', timeout: 10 },
];
const OWNER_GUARD_DEADLINE_MS = 9000;
function ownerGuardCommand() {
  return claudeGuardWrapper(OWNER_GUARD_FILE, OWNER_GUARD_DEADLINE_MS);
}
// 3.11.0（#269）: command-guard は、実行の直前と許可の確認で、危ないコマンドを見つける。ラッパーは owner-guard と同じ
// fail-open の形（本体が無いときに exit 2 を返すと、すべてのコマンドが止まり、直す手段が無くなる）。本体の持ち時間
// （40 秒。別の AI の答えを待つ）＜ ラッパーの打ち切り ＜ 登録の 60 秒。
const COMMAND_GUARD_FILE = 'command-guard.cjs';
const COMMAND_GUARD_DEADLINE_MS = 50000;
const COMMAND_GUARD_EVENTS = [
  { event: 'PreToolUse', matcher: '^(Bash|PowerShell)$', timeout: 60 },
  { event: 'PermissionRequest', matcher: '^(Bash|PowerShell)$', timeout: 60 },
];
function commandGuardCommand() {
  return claudeGuardWrapper(COMMAND_GUARD_FILE, COMMAND_GUARD_DEADLINE_MS);
}
function claudeGuardWrapper(file, deadline) {
  const source = `const{execFileSync,spawnSync}=require('node:child_process');const fs=require('node:fs');const p=require('node:path');const t0=Date.now();` + sameRootSource +
    `const find=(r)=>{const s=p.join(r,'.claude','hooks','${file}');return fs.existsSync(s)?s:''};` +
    `const d=process.env.CLAUDE_PROJECT_DIR;let s=d?find(d):'';` +
    `if(!s)try{const r=execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim();if(!d||same(r,d))s=find(r)}catch{}` +
    `if(s)spawnSync(process.execPath,[s],{stdio:'inherit',timeout:Math.max(1000,${deadline}-(Date.now()-t0))});` +
    `process.exit(0)`;
  return `node -e "${source}"`;
}

function oldGateCommands(tool) {
  const relative = `.${tool}/hooks/quality-gate.cjs`;
  return new Set([`node ${relative}`, `node "${relative}"`, `node '${relative}'`]);
}

function eventArrayIsValid(entries) {
  return Array.isArray(entries) && entries.every((entry) =>
    isPlainObject(entry) && Array.isArray(entry.hooks) && entry.hooks.every(isPlainObject)
  );
}

function validateConfig(value, tool) {
  if (!isPlainObject(value)) return 'the JSON root is not an object';
  if (value.hooks !== undefined && !isPlainObject(value.hooks)) return 'the hooks field is not an object';
  if (!value.hooks) return null;
  // The events the harness registers on; other events are not checked (an odd SessionEnd in Codex does not block it).
  const handoff = (tool === 'claude' ? HANDOFF_EVENTS : CODEX_HANDOFF_EVENTS).map((item) => item.event);
  const events = ['PreToolUse', 'PostToolUse', ...handoff, ...(tool === 'claude' ? COMMAND_GUARD_EVENTS.map((item) => item.event) : [])];
  for (const event of events) {
    if (value.hooks[event] !== undefined && !eventArrayIsValid(value.hooks[event])) {
      return `hooks.${event} is not a valid hook event array`;
    }
  }
  return null;
}

function backup(file) {
  const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
  fs.copyFileSync(file, `${file}.backup.${timestamp}`);
}

// 3.7.0 (C3e): the hook a registration runs, read from the command instead of comparing whole strings - a wrapper
// (`node -e "..."` whose source joins '.claude','hooks','<file>') or a direct `node [options] <path>/.claude/hooks/<file>
// [args]` (the path may be quoted, or start with "$CLAUDE_PROJECT_DIR"). Only a command that is nothing but that call
// counts: one chained with |, &, ;, <, > (`... || exit 0`, `... && node other.cjs`) is a product's own registration and
// is left alone. A command that only mentions the file (echo, cat, a comment) is not a call either.
// Returns { dir: 'claude' | 'codex', file } or null. With `declared` (declaredHooks(...).declared, C3h), a command
// that runs a declared file returns { dir: 'declared', file: <the hook it replaces>, path: <the declared path> }.
const WRAPPER_RE = /^\s*node(?:\.exe)?\s+-e\s+"([^"]*)"\s*$/;
const WRAPPER_CALL_RE = /p\.join\(\w+,'\.(claude|codex)','hooks','([A-Za-z0-9._-]+\.(?:cjs|mjs|js))'\)/;
const WRAPPER_JOIN_RE = /p\.join\(\w+,((?:'[A-Za-z0-9._-]+',)*'[A-Za-z0-9._-]+')\)/;
const WORD = `(?:"[^"]*"|'[^']*'|[^\\s"'|&;<>])+`;
const DIRECT_RE = new RegExp(`^\\s*(?:"[^"]*node(?:\\.exe)?"|'[^']*node(?:\\.exe)?'|(?:[^\\s"'|&;<>]*[\\\\/])?node(?:\\.exe)?)((?:\\s+-[^\\s"'|&;<>]+)*)\\s+(${WORD})((?:\\s+${WORD})*)\\s*$`);
const HOOK_PATH_RE = /(?:^|[\\/])\.(claude|codex)[\\/]hooks[\\/]([A-Za-z0-9._-]+\.(?:cjs|mjs|js))$/;
function declaredRole(rel, declared) {
  if (!declared) return null;
  const want = rel.replace(/\\/g, '/').replace(/^(?:\$\{?CLAUDE_PROJECT_DIR\}?\/|\.\/)/, '');
  for (const [file, value] of Object.entries(declared)) {
    if (want === value || want.endsWith(`/${value}`)) return { dir: 'declared', file, path: value };
  }
  return null;
}
function calledHook(command, declared = null) {
  if (typeof command !== 'string') return null;
  const wrapper = WRAPPER_RE.exec(command);
  if (wrapper) {
    const wrapped = WRAPPER_CALL_RE.exec(wrapper[1]);
    if (wrapped) return { dir: wrapped[1], file: wrapped[2] };
    const joined = declared ? WRAPPER_JOIN_RE.exec(wrapper[1]) : null;
    return joined ? declaredRole(joined[1].replace(/'/g, '').split(',').join('/'), declared) : null;
  }
  const direct = DIRECT_RE.exec(command);
  if (!direct) return null;
  const target = HOOK_PATH_RE.exec(direct[2].replace(/["']/g, ''));
  if (target) return { dir: target[1], file: target[2] };
  return declaredRole(direct[2].replace(/["']/g, ''), declared);
}
/** The file a called hook runs, relative to the repository root. */
const calledPath = (called) => (called.dir === 'declared' ? called.path : `.${called.dir}/hooks/${called.file}`);

/**
 * 3.7.0 (C3h, cycle 1): the distributed hook copies (`.claude/hooks/<f>`, `.codex/hooks/<f>`) a registration in
 * `jsons` ({ claude, codex } parsed settings / hooks.json) still runs. With gate.script / reviewBudgetScript declared,
 * such a copy is still a hook body to update and verify - Codex registrations are left as they are, so one may keep
 * running the distributed copy next to the declared file. `skip` leaves out a tool whose registrations upgrade
 * replaces with the declared file.
 */
function distributedCopiesCalled(jsons, declared = null, skip = []) {
  const out = new Set();
  for (const [tool, json] of Object.entries(jsons || {})) {
    if (skip.includes(tool) || !json || !json.hooks || typeof json.hooks !== 'object') continue;
    for (const entries of Object.values(json.hooks)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) for (const hook of (entry && Array.isArray(entry.hooks) ? entry.hooks : [])) {
        const called = calledHook(hook && hook.command, declared);
        if (called && called.dir !== 'declared') out.add(calledPath(called));
      }
    }
  }
  return out;
}

// Whether a hook-event matcher reaches tool calls named `tool` (unset, empty and "*" reach every tool).
function matcherReaches(matcher, tool) {
  if (matcher === undefined || matcher === null || matcher === '' || matcher === '*') return true;
  if (typeof matcher !== 'string') return false;
  try { return new RegExp(matcher).test(tool); } catch { return matcher === tool; }
}

const KNOWN_KEYS = new Set(['type', 'command', 'timeout']);
// Removes the registrations that run one of `files` (or are one of `commands`). Keys an adopter added to a removed
// registration (statusMessage ...) are collected per file in `extras` so the replacement keeps them (an adopter's statusMessage);
// the template's placeholder registration is not a source of them. `replaced` collects commands that were neither
// the current nor a released form (hand-edited registrations).
function removeManagedHooks(entries, commands, { files = new Set(), keep = new Set(), extras = {}, known = null, replaced = [], placeholder = new Set(), declared = null } = {}) {
  const result = [];
  for (const entry of entries) {
    const hooks = entry.hooks.filter((hook) => {
      const called = calledHook(hook.command, declared);
      const managed = commands.has(hook.command) || Boolean(called && files.has(called.file));
      if (!managed || (called && keep.has(called.file))) return true;
      const file = called ? called.file : null;
      if (file && !placeholder.has(hook.command)) {
        for (const [key, value] of Object.entries(hook)) {
          if (!KNOWN_KEYS.has(key) && !(extras[file] && key in extras[file])) (extras[file] ||= {})[key] = value;
        }
      }
      if (known && !known.has(hook.command) && !placeholder.has(hook.command)) replaced.push(hook.command);
      return false;
    });
    if (hooks.length) result.push({ ...entry, hooks });
  }
  return result;
}

/**
 * Registers the harness hooks in .claude/settings.json or .codex/hooks.json. Options (3.7.0, for `upgrade`):
 * copyScripts (copy the bodies of review-budget, context-handoff, owner-guard and command-guard; default true), keep (hook files whose registrations stay
 * as they are - a conflicted hook body keeps its registration), backup (back the file up before rewriting; default
 * true), report (receives { replaced: [commands] }), declared (declaredHooks(...).declared - read from the
 * project's .ai-dev-helm.json when not given; `upgrade` passes it for its scratch copy), setUp (3.7.2 U2: an
 * array that receives the files this sets up - the registration file, written or already holding the registrations,
 * and the hook bodies copied; init's ignore warning).
 */
function setupRuntimeHooks(projectDir, tool, { dryRun = false, copyScripts = true, keep = new Set(), backup: takeBackup = true, report = {}, preserveCodex = false, declared: given, setUp } = {}) {
  const wrote = (f) => { if (Array.isArray(setUp)) setUp.push(f); };
  const file = configFile(projectDir, tool);
  const warnings = [];
  let declared = given;
  if (declared === undefined) {
    const read = readManifestDeclarations(projectDir);
    if (read.errors.length) {
      warnings.push(`ACTION REQUIRED: .ai-dev-helm.json: ${read.errors.join('; ')}; runtime review hooks were not changed.`);
      return warnings;
    }
    declared = read.declared;
  }
  declared = declared || {};
  let parsed;
  try {
    parsed = readJsonFile(file);
  } catch (error) {
    warnings.push(`ACTION REQUIRED: ${file} could not be read as JSON; runtime review hooks were not changed.`);
    return warnings;
  }
  const invalid = validateConfig(parsed, tool);
  if (invalid) {
    warnings.push(`ACTION REQUIRED: ${file} ${invalid}; runtime review hooks were not changed.`);
    return warnings;
  }

  // A declared hook (C3h) is registered from its declaration; the distributed one is neither registered nor copied.
  const commandOf = (name) => (declared[name] ? declaredCommand(tool, name, declared[name]) : hookCommand(tool, name));
  const quality = commandOf('quality-gate.cjs');
  const review = commandOf('review-budget.cjs');
  const hooks = parsed.hooks || {};
  const next = { ...parsed, hooks: { ...hooks } };
  const replaced = [];
  if (tool === 'codex') {
    // Codex: a registration string is not rewritten (a changed hooks.json voids Codex's hook trust) - but for the
    // released fail-open gate wrapper (3.7.2), the exact legacy review group (3.10.0) and its matcher where the
    // product declares its own review-budget (3.11.1). Each of the
    // three registrations is added only when no registration runs that hook yet - whatever its matcher, and
    // whichever copy it runs (.codex/hooks, .claude/hooks or the declared file) - so a product's own matcher and
    // command stay (C3e).
    const runs = (entries, name) => entries.some((entry) => entry.hooks.some((hook) => {
      const called = calledHook(hook.command, declared);
      return (called && called.file === name) || hook.command === commandOf(name);
    }));
    // init replaces the 3.2.x direct command by the 3.3.0 wrapper, as before. upgrade (preserveCodex) never touches a
    // registration that already runs the gate - a product's matcher (^(Bash|shell)$) and its trust stay.
    let pre = preserveCodex ? [...(hooks.PreToolUse || [])] : removeManagedHooks(hooks.PreToolUse || [], oldGateCommands(tool));
    // 3.7.2 (G2): the one exception - a gate registration that is exactly a released fail-open wrapper (3.3.0-3.7.1,
    // of .codex/hooks or of the declared gate) gets the fail-closed wrapper of the same file, in place: its matcher,
    // timeout, other keys and position stay, so only this hook needs trusting again. Any other command stays as it is.
    if (!keep.has(GATE_FILE)) {
      const upgraded = failOpenCodexGates(declared);
      pre = pre.map((entry) => (entry.hooks.some((hook) => upgraded.has(hook.command))
        ? { ...entry, hooks: entry.hooks.map((hook) => (upgraded.has(hook.command) ? { ...hook, command: upgraded.get(hook.command) } : hook)) }
        : entry));
    }
    let post = [...(hooks.PostToolUse || [])];
    if (!keep.has('review-budget.cjs')) {
      const own = declared['review-budget.cjs'];
      const migrate = (entries) => (own ? widenDeclaredReview(entries, own) : migrateCodexReview(entries, review));
      pre = migrate(pre);
      post = migrate(post);
    }
    if (!runs(pre, 'quality-gate.cjs') && !keep.has('quality-gate.cjs')) pre.push({ matcher: gateMatcher(tool), hooks: [{ type: 'command', command: quality, timeout: 30 }] });
    if (!runs(pre, 'review-budget.cjs') && !keep.has('review-budget.cjs')) pre.push({ matcher: reviewMatcher(tool), hooks: [{ type: 'command', command: review, timeout: 30 }] });
    if (!runs(post, 'review-budget.cjs') && !keep.has('review-budget.cjs')) post.push({ matcher: reviewMatcher(tool), hooks: [{ type: 'command', command: review, timeout: 30 }] });
    next.hooks.PreToolUse = pre;
    next.hooks.PostToolUse = post;
    // 3.7.1 (D5): context-handoff, added only to an event no registration of which runs it yet - at the end of that
    // event's array (created when missing), never in between or reordered.
    if (!keep.has(HANDOFF_FILE)) {
      const handoff = hookCommand(tool, HANDOFF_FILE);
      for (const { event, matcher, timeout } of CODEX_HANDOFF_EVENTS) {
        const entries = hooks[event] || [];
        if (runs(entries, HANDOFF_FILE)) continue;
        next.hooks[event] = [...entries, { ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: handoff, timeout }] }];
      }
    }
    if (!keep.has(OWNER_GUARD_FILE)) {
      for (const event of ['PreToolUse', 'Stop']) {
        const entries = next.hooks[event] || [];
        if (runs(entries, OWNER_GUARD_FILE)) continue;
        const filter = event === 'PreToolUse' ? { matcher: exactMatcher(CODEX_QUESTION_TOOLS) } : {};
        next.hooks[event] = [...entries, { ...filter, hooks: [{ type: 'command', command: hookCommand('codex', OWNER_GUARD_FILE), timeout: 10 }] }];
      }
    }
    // 3.11.0 (#269): at the end of the array too, so the trust of the hooks before it stays.
    if (!keep.has(COMMAND_GUARD_FILE) && !runs(next.hooks.PreToolUse, COMMAND_GUARD_FILE)) {
      next.hooks.PreToolUse = [...next.hooks.PreToolUse, { matcher: gateMatcher(tool), hooks: [{ type: 'command', command: hookCommand('codex', COMMAND_GUARD_FILE), timeout: 60 }] }];
    }
  } else {
    // Claude Code: every registration that runs a harness hook - any released wrapper, a hand-edited one, a direct
    // path - is removed and the current one added once, so a changed wrapper text never leaves two (C3e).
    const legacy = [gitWrapper(tool, 'quality-gate.cjs'), gitWrapper(tool, 'review-budget.cjs'),
      claudeWrapper341('quality-gate.cjs'), claudeWrapper341('review-budget.cjs'),
      claudeWrapper('quality-gate.cjs', { form: '370' }), claudeWrapper('review-budget.cjs', { form: '370' })];
    // The declared files' 3.7.0-3.7.1 registrations are released forms too (not reported as hand-edited).
    const declaredLegacy = Object.entries(declared).map(([name, rel]) => declaredCommand(tool, name, rel, { form: '370' }));
    const known = new Set([...legacy, ...declaredLegacy, hookCommand(tool, 'quality-gate.cjs'), hookCommand(tool, 'review-budget.cjs'), quality, review, handoffCommand(), handoffCommand350(), ownerGuardCommand(), commandGuardCommand()]);
    const placeholder = oldGateCommands(tool);
    const extras = {};
    const common = { keep, extras, known, replaced, placeholder, declared };
    const pre = removeManagedHooks(hooks.PreToolUse || [], new Set([...placeholder, ...legacy, quality, review]), { ...common, files: new Set(['quality-gate.cjs', 'review-budget.cjs']) });
    const post = removeManagedHooks(hooks.PostToolUse || [], new Set([...legacy, review]), { ...common, files: new Set(['review-budget.cjs']) });
    const add = (entries, matcher, name, command, timeout) => {
      if (keep.has(name)) return;
      entries.push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command, timeout, ...(extras[name] || {}) }] });
    };
    add(pre, gateMatcher(tool), 'quality-gate.cjs', quality, 30);
    add(pre, reviewMatcher(tool), 'review-budget.cjs', review, 30);
    add(post, reviewMatcher(tool), 'review-budget.cjs', review, 30);
    next.hooks.PreToolUse = pre;
    next.hooks.PostToolUse = post;
    const handoff = handoffCommand();
    for (const { event, matcher, timeout } of HANDOFF_EVENTS) {
      const entries = removeManagedHooks(hooks[event] || [], new Set([handoff, handoffCommand350()]), { ...common, files: new Set([HANDOFF_FILE]) });
      add(entries, matcher, HANDOFF_FILE, handoff, timeout);
      next.hooks[event] = entries;
    }
    // 3.8.0（A5）: owner-guard（PreToolUse の AskUserQuestion と Stop）。走らせる登録をすべて外し、今の形を 1 つ足す。
    // 3.11.0（#269）: command-guard（PreToolUse と PermissionRequest）も同じ。
    for (const [name, command, events] of [[OWNER_GUARD_FILE, ownerGuardCommand(), OWNER_GUARD_EVENTS], [COMMAND_GUARD_FILE, commandGuardCommand(), COMMAND_GUARD_EVENTS]]) {
      for (const { event, matcher, timeout } of events) {
        const entries = removeManagedHooks(next.hooks[event] || [], new Set([command]), { ...common, files: new Set([name]) });
        add(entries, matcher, name, command, timeout);
        next.hooks[event] = entries;
      }
    }
  }
  report.replaced = [...new Set(replaced)];
  const changed = JSON.stringify(parsed) !== JSON.stringify(next);
  if (dryRun) return warnings;

  if (changed) {
    if (takeBackup) backup(file);
    writeJsonFile(file, next);
  }
  wrote(file);
  if (!copyScripts) return warnings;
  const scripts = ['review-budget.cjs', HANDOFF_FILE, OWNER_GUARD_FILE, COMMAND_GUARD_FILE].filter((name) => !declared[name]);
  for (const script of scripts) {
    const destination = path.join(projectDir, `.${tool}`, 'hooks', script);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, '../templates/hooks', script), destination);
    wrote(destination);
  }
  return warnings;
}

// 3.7.1 (D4): Cursor's gate - `.cursor/hooks.json` beforeShellExecution runs quality-gate.cjs with the argument
// `cursor` (Cursor's input and output). The wrapper finds the gate from the git root in this order: the declared
// gate.script, .claude/hooks, .codex/hooks, .cursor/hooks (a Cursor-only product gets its own copy there). No gate,
// no git, a gate that fails, does not start, is killed or runs past WRAPPER_DEADLINE_MS (3.7.2), or one that does not
// answer with Cursor's `permission` (an older or hand-edited copy, a
// declared gate that does not speak Cursor) exits 2, which `failClosed: true` turns into a refusal. No matcher: a product's
// denied commands (gate.denyCommands) hold no gate word, so a coarse pre-filter would let them through. The source
// must stay free of double quotes, `$` and backticks (PowerShell may run it).
const CURSOR_GATE_DIRS = ['.claude', '.codex', '.cursor'];
function cursorGateCommand(declaredRel = null) {
  if (declaredRel) {
    const why = declaredPathError(declaredRel);
    if (why) throw new Error(`Unsafe declared hook script: ${declaredRel} ${why}`);
  }
  const candidates = [...(declaredRel ? [`[${joinArgsOf(declaredRel.replace(/^\.\//, ''))}]`] : []), ...CURSOR_GATE_DIRS.map((d) => `['${d}','hooks','quality-gate.cjs']`)];
  const unanswered = 'ai-dev-helm: the quality gate did not answer with a Cursor permission (allow or deny), so this shell command is stopped. Check it with npx @crearize/ai-dev-helm hook-selftest.';
  const notice = 'ai-dev-helm: no quality-gate.cjs was found under the git root (gate.script, .claude/hooks, .codex/hooks, .cursor/hooks), so this shell command is stopped. Restore it with npx @crearize/ai-dev-helm upgrade.';
  // 3.7.2 (G4): the gate gets until WRAPPER_DEADLINE_MS from the wrapper's start (Cursor's hook timeout is 30 s); one
  // that does not start, is killed or runs past it exits 2.
  const unfinished = `ai-dev-helm: the quality gate could not start, was killed or ran past ${WRAPPER_DEADLINE_MS / 1000} s, so this shell command is stopped.`;
  const source = `const{execFileSync,spawnSync}=require('node:child_process');const fs=require('node:fs');const p=require('node:path');const t0=Date.now();` +
    `let r;try{r=execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim()}catch{process.stderr.write('ai-dev-helm: git could not find the repository root, so the quality gate cannot run.');process.exit(2)}` +
    `const s=[${candidates.join(',')}].map((a)=>p.join(r,...a)).find((f)=>fs.existsSync(f));` +
    `if(!s){process.stderr.write('${notice}');process.exit(2)}` +
    `const child=spawnSync(process.execPath,[s,'cursor'],{stdio:['inherit','pipe','inherit'],encoding:'utf8',${spawnTimeout}});` +
    `if(child.error||child.signal){process.stderr.write('${unfinished}');process.exit(2)}` +
    `let o=null;try{o=JSON.parse(child.stdout)}catch{}` +
    `if(child.status!==0||!o||(o.permission!=='allow'&&o.permission!=='deny')){process.stderr.write('${unanswered}');process.exit(2)}` +
    `process.stdout.write(child.stdout);process.exit(0)`;
  return `node -e "${source}" cursor`;
}
const CURSOR_WRAPPER_RE = /^\s*node(?:\.exe)?\s+-e\s+"([^"]*)"\s+cursor\s*$/;
/** Whether a `.cursor/hooks.json` command is the harness's Cursor gate registration (any release of it). */
function isCursorGate(command) {
  const m = typeof command === 'string' ? CURSOR_WRAPPER_RE.exec(command) : null;
  return Boolean(m) && m[1].includes("'quality-gate.cjs'");
}
/** The gate file the Cursor wrapper runs in `projectDir` (relative path), or null - the wrapper's search order. */
function cursorGateTarget(projectDir, declaredRel = null) {
  const list = [...(declaredRel ? [declaredRel.replace(/^\.\//, '')] : []), ...CURSOR_GATE_DIRS.map((d) => `${d}/hooks/quality-gate.cjs`)];
  return list.find((rel) => fs.existsSync(path.join(projectDir, ...rel.split('/')))) || null;
}
const CURSOR_HOOKS_FILE = path.join('.cursor', 'hooks.json');
/**
 * Registers the Cursor gate in .cursor/hooks.json (created when missing): the harness's registrations are found by
 * their command and replaced by the current one, every other key and registration is kept. Options as
 * setupRuntimeHooks (dryRun, backup, keep, declared, setUp).
 */
function setupCursorHooks(projectDir, { dryRun = false, backup: takeBackup = true, keep = new Set(), declared: given, setUp } = {}) {
  const file = path.join(projectDir, CURSOR_HOOKS_FILE);
  const warnings = [];
  let declared = given;
  if (declared === undefined) {
    const read = readManifestDeclarations(projectDir);
    if (read.errors.length) {
      warnings.push(`ACTION REQUIRED: .ai-dev-helm.json: ${read.errors.join('; ')}; the Cursor gate was not registered.`);
      return warnings;
    }
    declared = read.declared;
  }
  declared = declared || {};
  const exists = fs.existsSync(file);
  let parsed = { version: 1, hooks: {} };
  if (exists) {
    try {
      parsed = readJsonFile(file);
    } catch {
      warnings.push(`ACTION REQUIRED: ${file} could not be read as JSON; the Cursor gate was not registered.`);
      return warnings;
    }
    const entries = isPlainObject(parsed) && isPlainObject(parsed.hooks || {}) ? (parsed.hooks || {}).beforeShellExecution : null;
    if (!isPlainObject(parsed) || (parsed.hooks !== undefined && !isPlainObject(parsed.hooks))
      || (entries !== undefined && !(Array.isArray(entries) && entries.every(isPlainObject)))) {
      warnings.push(`ACTION REQUIRED: ${file} is not a Cursor hooks file (an object whose hooks.beforeShellExecution is an array of objects); the Cursor gate was not registered.`);
      return warnings;
    }
  }
  if (keep.has('quality-gate.cjs')) return warnings;
  const entries = ((parsed.hooks || {}).beforeShellExecution || []).filter((entry) => !isCursorGate(entry.command));
  entries.push({ command: cursorGateCommand(declared['quality-gate.cjs'] || null), timeout: 30, failClosed: true });
  // The product's key order is kept (a re-run that changes nothing does not rewrite the file).
  let next = { ...parsed, hooks: { ...(parsed.hooks || {}), beforeShellExecution: entries } };
  if (next.version === undefined) next = { version: 1, ...next };
  if (dryRun) return warnings;
  if (Array.isArray(setUp)) setUp.push(file); // written below, or already holding the registration
  if (exists && JSON.stringify(parsed) === JSON.stringify(next)) return warnings;
  if (exists && takeBackup) backup(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJsonFile(file, next);
  return warnings;
}

// The Claude commands earlier releases registered (3.3.0's git wrapper, 3.4.1-3.6.0's wrapper, 3.5.0-3.6.0's
// context-handoff) - what a re-run removes before adding the current ones.
const LEGACY_CLAUDE_COMMANDS = Object.freeze({
  'quality-gate.cjs': [gitWrapper('claude', 'quality-gate.cjs'), claudeWrapper341('quality-gate.cjs'), claudeWrapper('quality-gate.cjs', { form: '370' })],
  'review-budget.cjs': [gitWrapper('claude', 'review-budget.cjs'), claudeWrapper341('review-budget.cjs'), claudeWrapper('review-budget.cjs', { form: '370' })],
  [HANDOFF_FILE]: [handoffCommand350()],
});

module.exports = {
  setupRuntimeHooks, hookCommand, handoffCommand, ownerGuardCommand, OWNER_GUARD_FILE, OWNER_GUARD_EVENTS, commandGuardCommand, COMMAND_GUARD_FILE, COMMAND_GUARD_EVENTS, calledHook, calledPath, distributedCopiesCalled, declaredHooks, declaredCommand, matcherReaches, gateMatcher, reviewMatcher, HANDOFF_FILE, HANDOFF_EVENTS, CODEX_HANDOFF_EVENTS, LEGACY_CLAUDE_COMMANDS,
  CODEX_REVIEW_TOOLS, CODEX_QUESTION_TOOLS, CLAUDE_GATE_TOOLS, setupCursorHooks, cursorGateCommand, isCursorGate, cursorGateTarget, CURSOR_HOOKS_FILE, failOpenCodexGates,
  ownFailOpenCodexGate, ownFailOpenCodexGates, codexGateCommandAt,
};
