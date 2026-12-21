#!/usr/bin/env node
'use strict';

// context-handoff: keeps a program-extracted record of the conversation across /compact and /clear.
//
//   Stop                     -> when the context is large, tell the user that /clear is safe at a break
//   PreCompact               -> save the record (user instructions verbatim, answers, recent turns, files, git / PR)
//   SessionStart (compact)   -> rebuild the record and put its key points back (additionalContext)
//   SessionEnd (clear)       -> leave a marker for the next session, then save the record
//   SessionStart (clear)     -> read the marker and put the previous conversation's key points back
//
// The record is extracted from the transcript, not summarized by a model. It never blocks: every path exits 0
// (exit 2 on PreCompact would stop compaction, and on Stop would keep the turn going). Errors go to errors.log.
// With --scope=global (registered in ~/.claude/settings.json) it does nothing when the project registers its own copy.
// AI_DEV_HELM_HANDOFF=off turns the whole hook off.
//
// 3.7.1: the same file runs for Codex (.codex/hooks/context-handoff.cjs). A Codex rollout (first line session_meta)
// is read from its response_item lines. Codex's SessionEnd cannot tell /clear apart and may run after the new
// session's start, so /clear works from a marker that every Stop writes:
//
//   Stop                     -> mark this project's latest interactive session (its rollout path)
//   PreCompact               -> save the record
//   SessionStart (compact)   -> rebuild the record and put its key points back (within Codex's 2,500-token limit)
//   SessionStart (clear)     -> rebuild the marked session's record and put its key points back
//
// The store is $CODEX_HOME/context-handoff/<git root's name>-<hash> (~/.codex when CODEX_HOME is unset). For Stop,
// PreCompact and SessionStart (compact), a missing or unreadable transcript_path and a compressed (.jsonl.zst)
// rollout do nothing; SessionStart (clear) works from the marker.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const INJECT_LIMIT = 9000; // Claude Code moves additionalContext over 10,000 characters into a file
const CODEX_INJECT_BYTES = 9000; // Codex: 2,500 tokens counted as bytes / 4 (codex-utils-string approx_token_count)
const CODEX_MARKER_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_NOTICE_TOKENS = 300000;
const NOTICE_STEP = 100000;
const MARKER_MAX_AGE_MS = 120000;
const MARKER_WAIT_MS = 5000;
const COMPACT_TRIGGER_MAX_AGE_MS = 30 * 60 * 1000;
const RETENTION_DAYS = 30;
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const TAIL_BYTES = 4 * 1024 * 1024;
const RECENT_TURNS = 5;
const MAX_PROMPT_CHARS = 20000;
const MAX_REPLY_CHARS = 4000;
const MAX_FILES = 100;
const MAX_OPS = 50;
const ERROR_LOG_MAX = 1024 * 1024;

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const OP_RE = /\b(?:git\s+(?:-C\s+\S+\s+)?(?:commit|push|merge|switch|checkout\s+-b|worktree\s+add|tag|rebase)|gh\s+(?:pr|issue|release)|npm\s+(?:publish|version))\b/;
const NOT_PROMPT_RE = /^(?:<task-notification>|<local-command-|<bash-input>|<bash-stdout>|Caveat:|\[Request interrupted)/;
// Files this hook writes (named by Claude Code's session id, a UUID, or "unknown"); pruning never touches anything else.
const OWN_FILE_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|unknown)\.(?:md|notice\.json|compact\.json)$/i;

// Secrets that are easy to paste by mistake. The record and the restored context carry [REDACTED] instead.
// The patterns are bounded or anchored on a fixed prefix; run them through cleanText, which caps the text first, so
// they stay fast on long pastes.
const SECRET_PATTERNS = [
  // user:password@ in a URL (ASCII only; the user may be empty and the password may itself contain "@").
  [/(\b[a-z][a-z0-9+.-]{0,31}:\/\/)(?:(?![/?#:@])[\x21-\x7e])*:(?:(?![/?#])[\x21-\x7e])+@/gi, '$1[REDACTED]@'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, '[REDACTED]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[REDACTED]'],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, '[REDACTED]'],
  [/\bsk-(?:ant|proj|svcacct|admin)-[A-Za-z0-9_-]{20,}/g, '[REDACTED]'],
  [/\bsk-[A-Za-z0-9]{40,}/g, '[REDACTED]'],
  [/\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g, '[REDACTED]'],
  [/\bA(?:KIA|SIA)[0-9A-Z]{16}\b/g, '[REDACTED]'],
  [/\bnpm_[A-Za-z0-9]{30,}/g, '[REDACTED]'],
  [/\bxox[abpr]-[A-Za-z0-9-]{10,}/g, '[REDACTED]'],
  [/\bAIza[0-9A-Za-z_-]{35}/g, '[REDACTED]'],
  // Any case; spaces but not a line break between the word and the value.
  [/\b(bearer[^\S\r\n]+)[A-Za-z0-9._~+/-]{20,}=*/gi, '$1[REDACTED]'],
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g, '[REDACTED]'],
  // A key pasted without its END line: the header, armor lines such as "Version: …" or "Proc-Type: …", and the run of
  // key data that follows (lines may be separated by spaces, line breaks or a JSON "\n"). Text after the data stays.
  // The separators and the data class do not overlap, so the match stays linear.
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----(?:\s|\\[rn]){0,8}(?:[A-Za-z][\w-]{0,30}: [^\r\n\\]{0,200}(?:\s|\\[rn]){1,8}){0,6}[A-Za-z0-9+/=]{16,}(?:(?:\s|\\[rn]){1,8}[A-Za-z0-9+/=]+)*/g, '[REDACTED]'],
];
// A key block whose end was cut off.
const OPEN_KEY_RE = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*$/;
const TAIL_DROP_MAX = 200;

function redact(text) {
  return SECRET_PATTERNS.reduce((s, [re, to]) => s.replace(re, to), String(text || ''));
}

// Keep { body, length }: body is the redacted start of the text, length the original length (total, when the caller
// kept only the start of a longer text). Cap at max first, then redact, so nothing from beyond the cap can slide in
// and long pastes are never scanned in full (redaction may lengthen a URL slightly; show() cuts again). A secret cut
// in half at the cap may survive the patterns, so an unterminated key block and a trailing run of ASCII non-space
// characters (the half of a token or password) are dropped.
function capture(text, max, total) {
  const s = String(text || '');
  const length = Math.max(Number(total) || 0, s.length);
  // rest: original characters the body does not stand for (a cut-off tail, text that was never handed in). It is
  // kept apart from the body's own length because redaction changes that length (3.7.0 cycle 1).
  if (length <= max) return { body: redact(s), length, rest: length - s.length };
  const kept = cut(s, max);
  const head = redact(kept).replace(OPEN_KEY_RE, '[REDACTED]');
  let end = head.length;
  while (end > 0 && head.length - end < TAIL_DROP_MAX && /[\x21-\x7e]/.test(head[end - 1])) end -= 1;
  return { body: head.slice(0, end), length, rest: (length - kept.length) + (head.length - end) };
}

// A capture saved before `rest` existed counts like before: the original length past the body.
const restOf = (captured) => (Number.isInteger(captured.rest) && captured.rest >= 0 ? captured.rest : Math.max(captured.length - captured.body.length, 0));

// Render a captured text in at most max characters; the omitted count is always taken from the original length.
function show(captured, max, flat) {
  const body = flat ? captured.body.replace(/\s+/g, ' ').trim() : captured.body;
  const shown = cut(body, max);
  // 3.7.0: count the ORIGINAL characters the shown text does not stand for - collapsed whitespace is not omitted text.
  const consumed = flat ? rawPrefixFor(captured.body, shown.length) : shown.length;
  // The count is in body characters past what is shown (a [REDACTED] stands for itself, so a secret's length never
  // shows) plus the original characters the body never held.
  const omitted = (captured.body.length - consumed) + restOf(captured);
  if (shown.length >= body.length && restOf(captured) === 0 && captured.body.slice(consumed).trim() === '') return shown;
  return `${shown}…（${Math.max(omitted, 1)} 文字省略）`;
}

// The shortest prefix of raw whose whitespace-collapsed form is at least n characters long (binary search).
function rawPrefixFor(raw, n) {
  const flatLength = (p) => raw.slice(0, p).replace(/\s+/g, ' ').replace(/^ /, '').length;
  let lo = 0;
  let hi = raw.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (flatLength(mid) >= n) hi = mid; else lo = mid + 1;
  }
  return lo;
}

function cleanText(text, max, total) {
  return show(capture(text, max, total), max);
}

// ---------- store ----------

// Which agent this run serves: 'claude', or 'codex' once main() has read a Codex rollout.
let agent = 'claude';

// AI_DEV_HELM_HANDOFF_DIR is for tests. Pruning only removes this hook's own file names, wherever it points.
function storeRoot() {
  if (process.env.AI_DEV_HELM_HANDOFF_DIR) return path.resolve(process.env.AI_DEV_HELM_HANDOFF_DIR);
  if (agent === 'codex') return path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'context-handoff');
  return path.resolve(path.join(os.homedir(), '.claude', 'context-handoff'));
}

// A path segment from outside input: never '', '.' or '..', so files stay inside the store.
function safeName(raw) {
  const name = String(raw || '').replace(/[^\w.-]/g, '_');
  return /^\.*$/.test(name) ? 'unknown' : name;
}

// A store name for a resolved path: its last segment, cut to 64 characters, then a hash of the whole path. safeName
// alone turns every non-ASCII name into "_" (two projects named in Japanese would share one store and one /clear
// marker); the whole path would pass the 255-character limit of one name for a deep folder. Windows paths are
// compared in lower case (C:\Work and c:\work are one project).
function pathKey(resolved) {
  const id = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  return `${safeName(path.basename(id)).slice(0, 64)}-${crypto.createHash('sha256').update(id).digest('hex').slice(0, 16)}`;
}

function projectStore(transcriptPath) {
  return path.join(storeRoot(), safeName(transcriptPath ? path.basename(path.dirname(String(transcriptPath))) : ''));
}

function sessionFile(transcriptPath, sessionId, ext) {
  return path.join(projectStore(transcriptPath), `${safeName(sessionId)}${ext}`);
}

// The record holds the user's own words, so it is readable by the user only (POSIX; Windows inherits the folder ACL).
function writePrivate(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, data, { encoding: 'utf8', mode: 0o600 });
}

function logError(event, error) {
  try {
    const file = path.join(storeRoot(), 'errors.log');
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    if (fs.existsSync(file) && fs.statSync(file).size > ERROR_LOG_MAX) fs.writeFileSync(file, '');
    fs.appendFileSync(file, `${new Date().toISOString()} ${event || '-'} ${(error && error.stack) || error}\n`, { mode: 0o600 });
  } catch {
    // Logging must not make the hook fail.
  }
}

// Keep records no longer than Claude Code keeps transcripts (cleanupPeriodDays), and at most 30 days.
function retentionMs() {
  let days = RETENTION_DAYS;
  if (agent === 'codex') return days * 24 * 60 * 60 * 1000;
  try {
    const value = Number(JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'settings.json'), 'utf8')).cleanupPeriodDays);
    if (Number.isFinite(value) && value > 0) days = Math.min(days, value);
  } catch {
    // No readable settings: keep the default.
  }
  return days * 24 * 60 * 60 * 1000;
}

// At most once a day, remove this hook's own old files from every project folder of the store, and stale markers.
function prune() {
  try {
    const root = storeRoot();
    const stamp = path.join(root, '.last-prune');
    if (fs.existsSync(stamp) && Date.now() - fs.statSync(stamp).mtimeMs < PRUNE_INTERVAL_MS) return;
    writePrivate(stamp, String(Date.now()));
    const limit = Date.now() - retentionMs();
    for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const folder = path.join(root, dir.name);
      const markers = dir.name === 'clear-markers';
      for (const name of fs.readdirSync(folder)) {
        if (!(markers ? name.endsWith('.json') : OWN_FILE_RE.test(name))) continue;
        const file = path.join(folder, name);
        // One unreadable or vanished file must not stop the rest.
        try {
          const stat = fs.lstatSync(file);
          if (stat.isFile() && stat.mtimeMs < (markers ? Date.now() - PRUNE_INTERVAL_MS : limit)) fs.unlinkSync(file);
        } catch {
          // Skip it.
        }
      }
    }
  } catch (error) {
    logError('prune', error);
  }
}

function write(output) {
  fs.writeSync(1, JSON.stringify(output));
}

// A project that registers its own copy runs it; the global copy then stays quiet so nothing runs twice.
function deferToProject(input) {
  const dir = process.env.CLAUDE_PROJECT_DIR || input.cwd;
  if (!dir) return false;
  const hook = path.join(String(dir), '.claude', 'hooks', 'context-handoff.cjs');
  if (path.resolve(hook).toLowerCase() === path.resolve(__filename).toLowerCase()) return false;
  if (!fs.existsSync(hook)) return false;
  return ['settings.json', 'settings.local.json'].some((name) => {
    try {
      return fs.readFileSync(path.join(String(dir), '.claude', name), 'utf8').includes('context-handoff.cjs');
    } catch {
      return false;
    }
  });
}

// ---------- transcript ----------

// Cut at most n UTF-16 units without splitting a surrogate pair (a lone surrogate can break the API request).
function cut(text, n) {
  const s = String(text);
  if (s.length <= n) return s;
  const code = s.charCodeAt(n - 1);
  return s.slice(0, code >= 0xd800 && code <= 0xdbff ? n - 1 : n);
}

function clip(text, max) {
  const s = String(text || '');
  return s.length > max ? `${cut(s, max)}…（${s.length - max} 文字省略）` : s;
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((block) => {
    if (!block || typeof block !== 'object') return '';
    if (block.type === 'text') return block.text || '';
    if (block.type === 'image') return '[画像]';
    return '';
  }).filter(Boolean).join('\n');
}

// Remove <system-reminder> blocks in one pass (a regex would go quadratic on many unclosed tags).
function stripReminders(text) {
  const open = '<system-reminder>';
  const close = '</system-reminder>';
  let out = '';
  let from = 0;
  for (;;) {
    const start = text.indexOf(open, from);
    const end = start < 0 ? -1 : text.indexOf(close, start + open.length);
    if (end < 0) return out + text.slice(from);
    out += text.slice(from, start);
    from = end + close.length;
  }
}

// The text of the first <name>…</name>, or null; one indexOf pass (a lazy regex goes quadratic on repeated tags).
function tagValue(text, name) {
  const open = `<${name}>`;
  const start = text.indexOf(open);
  if (start < 0) return null;
  const end = text.indexOf(`</${name}>`, start + open.length);
  return end < 0 ? null : text.slice(start + open.length, end);
}

function promptText(content) {
  let text = stripReminders(contentText(content)).trim();
  // A slash command is recorded as tags at the start; tags quoted inside an instruction stay as they are.
  if (/^<command-(?:name|message)>/.test(text)) {
    const command = tagValue(text, 'command-name');
    const args = tagValue(text, 'command-args');
    if (command !== null) text = `${command.trim()} ${args ? args.trim() : ''}`.trim();
  }
  return text;
}

function isHumanPrompt(entry) {
  if (entry.isMeta || entry.isCompactSummary || entry.toolUseResult) return false;
  const content = entry.message && entry.message.content;
  if (Array.isArray(content) && content.some((block) => block && block.type === 'tool_result')) return false;
  if (entry.origin && typeof entry.origin === 'object') return entry.origin.kind === 'human';
  const text = contentText(content).trimStart();
  return Boolean(text) && !NOT_PROMPT_RE.test(text);
}

function answerText(block) {
  const raw = typeof block.content === 'string' ? block.content : contentText(block.content);
  const tail = raw.indexOf('Read the answers carefully');
  return (tail >= 0 ? raw.slice(0, tail) : raw).trim();
}

async function readTranscript(file) {
  const record = { messages: [], turns: [], files: new Map(), ops: [], prs: new Map(), compactSummary: null, cwd: '', branch: '' };
  if (typeof file !== 'string' || !file || !fs.existsSync(file)) return record;
  const askIds = new Set();
  let current = null;
  // Claude Code also leaves U+2028 / U+2029 raw inside a JSON string (JSON.stringify), so lines split at "\n" only.
  for await (const line of jsonlLines(file)) {
    if (!line.includes('"user"') && !line.includes('"assistant"') && !line.includes('"pr-link"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== 'object' || entry.isSidechain) continue;
    if (typeof entry.cwd === 'string') record.cwd = entry.cwd;
    if (typeof entry.gitBranch === 'string') record.branch = entry.gitBranch;
    const at = entry.timestamp || '';

    if (entry.type === 'pr-link' && entry.prUrl) {
      record.prs.set(entry.prUrl, { at, text: capture(`PR #${entry.prNumber || '?'} ${entry.prUrl}`, 300) });
      continue;
    }
    const content = entry.message && entry.message.content;
    if (entry.type === 'user') {
      if (entry.isCompactSummary) {
        record.compactSummary = capture(contentText(content), MAX_PROMPT_CHARS);
        continue;
      }
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block && block.type === 'tool_result' && askIds.has(block.tool_use_id) && !block.is_error) {
            const text = answerText(block);
            // An interrupted call leaves a "[Tool call interrupted ...]" result, which is not an answer.
            if (text && !text.startsWith('[')) record.messages.push({ at, kind: '質問への回答', text: capture(text, MAX_PROMPT_CHARS) });
          }
        }
      }
      if (!isHumanPrompt(entry)) continue;
      const raw = promptText(content);
      if (!raw) continue;
      record.messages.push({ at, kind: '指示', text: capture(raw, MAX_PROMPT_CHARS) });
      // Replies keep only their start (and their full length for the omitted count); they are captured when rendered.
      current = { at, prompt: capture(raw, MAX_REPLY_CHARS), replyText: '', replyLength: 0 };
      record.turns.push(current);
      if (record.turns.length > RECENT_TURNS) record.turns.shift();
      continue;
    }
    if (entry.type !== 'assistant' || !Array.isArray(content)) continue;
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text' && block.text && current) {
        const add = `${current.replyLength ? '\n\n' : ''}${block.text}`;
        current.replyLength += add.length;
        if (current.replyText.length < MAX_REPLY_CHARS) current.replyText += add;
      }
      if (block.type !== 'tool_use') continue;
      const input = block.input || {};
      if (block.name === 'AskUserQuestion') askIds.add(block.id);
      if (EDIT_TOOLS.has(block.name)) {
        const target = input.file_path || input.notebook_path;
        if (typeof target === 'string' && target) {
          record.files.delete(target);
          record.files.set(target, at);
        }
      }
      if (SHELL_TOOLS.has(block.name) && typeof input.command === 'string' && OP_RE.test(input.command)) {
        const text = capture(input.command.split(/\r?\n/)[0], 300);
        const last = record.ops[record.ops.length - 1];
        if (last && last.text.body === text.body && last.text.length === text.length) last.at = at;
        else record.ops.push({ at, text });
      }
    }
  }
  return record;
}

// ---------- Codex rollout ----------

const CODEX_SHELL_TOOLS = new Set(['exec_command', 'shell_command', 'shell', 'local_shell', 'container.exec']);
const PR_URL_RE = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/g;
// (.*) and a trim instead of (.+?)\s*$: the lazy form takes quadratic time on a line with a long run of spaces.
const PATCH_FILE_RE = /^\*\*\* (?:Update File|Add File|Delete File|Move to): (.*)$/gm;
const SNIFF_BYTES = 512;
const SESSION_META_BYTES = 8192; // session_meta's source sits within the first ~700 bytes of its line
// Codex 0.163 runs shell commands and patches as calls in the JavaScript its "exec" tool runs:
// tools.exec_command({cmd:"git push ..."}) and tools.apply_patch("*** Begin Patch\n..."). A string literal ("...",
// '...' or `...`) has one way to match each character, so these stay linear.
const JS_STRING = String.raw`("(?:[^"\\\r\n]|\\[\s\S])*"|'(?:[^'\\\r\n]|\\[\s\S])*'|` + '`(?:[^`\\\\]|\\\\[\\s\\S])*`)';
const JS_STRING_FULL = new RegExp(`^${JS_STRING}$`);
// The tokens of exec's JavaScript (jsLexer). A string literal, a regex literal and a comment hide the calls written in
// them. An unterminated literal runs to the end of its line (`...` to the end of the script) and an unterminated
// comment to the end, so every token matches where it starts and each character is read once (and once more to see
// whether a regex after a block's "}" closes on its line: see regexCloses). A template literal is one token with its
// ${...} (templateEnd), so the text of a template inside another one's ${...} is not read as code. A call inside a
// template literal's ${...} is not read. A number keeps its decimal point (1./2) and a name may have non-ASCII letters
// (値 / 2).
const JS_NAME_START = String.raw`(?:[\w$]|(?![\s\u2028\u2029\ufeff])[\u0080-\uffff])`;
const JS_TOKEN_RE = new RegExp(String.raw`\s+|"(?:[^"\\\r\n]|\\[\s\S])*"?|'(?:[^'\\\r\n]|\\[\s\S])*'?` +
  String.raw`|\/\/[^\r\n\u2028\u2029]*|\/\*(?:[^*]|\*(?!\/))*(?:\*\/)?|tools\.(apply_patch|exec_command|shell_command)\(` +
  String.raw`|\d[\w$]*(?:\.[\w$]*)?|${JS_NAME_START}+|\+\+|--|=>|[\s\S]`, 'y');
const JS_NAME_TOKEN_RE = new RegExp(`^${JS_NAME_START}`);
const JS_REGEX_RE = new RegExp(String.raw`\/(?:[^/\\\r\n[]|\\.|\[(?:[^\]\\\r\n]|\\.)*\]?)*\/?`, 'y');
// The text of a template literal up to its "`", a "${" or a "\" that ends the script.
const JS_TEMPLATE_TEXT_RE = /(?:[^`\\$]|\\[\s\S]|\$(?!\{))*/y;
// A "/" is a regex literal (/'/g, /\/*$/, /[{(]/) where an expression starts: at the start, after an operator or
// punctuation, after one of these words, or after the "}" that ends a block. After a name (of is one), a number, a
// literal, ")", "]", the "}" of an object literal, "++" or "--" it divides (so `if (a) /'/.test(s)` is read as a
// division).
const JS_REGEX_AFTER_WORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'await', 'yield']);
// A "{" opens a block (a statement's body) at the start, after ")" (function, if, for, while, catch ...), "=>", ";",
// "}", "{", ":" outside an object literal (a label, a case), else, do and any other name (try, finally, a class name).
// After an operator, "(", "[", ",", "]", a literal or another of JS_REGEX_AFTER_WORDS it opens an object literal or a
// pattern. A function expression's body is read as a block, so a "/" right after its "}" is a regex.
const EXEC_PATCH_ARG_RE = new RegExp(String.raw`\s*` + JS_STRING, 'y');
const EXEC_OBJECT_START_RE = /\s*\{/y;
const EXEC_CODE_MAX = 500000;
const QUESTION_REPLY_TAG = 'send_user_message_question_reply';
// Codex's own tags are snake_case (environment_context, turn_aborted, user_shell_command, recommended_plugins ...);
// these are the ones without an underscore. HTML tag names have no underscore.
const CODEX_PLAIN_TAGS = new Set(['skill']);

// 'codex' for a Codex rollout (its first line is session_meta), 'codex-compressed' for an archived .jsonl.zst
// rollout (not read), 'claude' for any other readable file, null when there is no readable file or it is still
// empty (Codex creates the rollout before it writes session_meta).
function transcriptKind(file) {
  if (typeof file !== 'string' || !file) return null;
  if (/\.zst$/i.test(file)) return 'codex-compressed';
  const head = firstLine(file, SNIFF_BYTES);
  if (head === null || !head.trim()) return null;
  return /"type"\s*:\s*"session_meta"/.test(head) ? 'codex' : 'claude';
}

// The start of a file's first line (up to bytes), or null when it cannot be read.
function firstLine(file, bytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(bytes);
    const read = fs.readSync(fd, buffer, 0, bytes, 0);
    return buffer.toString('utf8', 0, read).split(/\r?\n/)[0];
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// A session the user can /clear: not `codex exec` (source "exec"), Codex as an MCP server ("mcp") or a subagent
// (source {"subagent": ...}). An older rollout without a source counts as interactive.
function isInteractiveCodexSession(file) {
  const head = firstLine(file, SESSION_META_BYTES) || '';
  const source = /"source"\s*:\s*(?:"([^"\\]*)"|(\{))/.exec(head);
  if (!source) return true;
  if (source[2]) return false;
  return !['exec', 'mcp'].includes(source[1].toLowerCase());
}

// The copy Codex runs lives in .codex/hooks (Claude Code's in .claude/hooks or ~/.claude/hooks).
function runsAsCodexCopy() {
  return /[\\/]\.codex[\\/]hooks[\\/][^\\/]+$/.test(__filename);
}

// Context Codex itself puts into a user message (AGENTS.md, <environment_context>, <turn_aborted>, a skill, hook
// output ...): a text that is one block of a Codex tag (snake_case, or one of CODEX_PLAIN_TAGS), or the AGENTS.md
// instructions. A user's own HTML (<details>...</details>) stays.
function isCodexInjected(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  if (t.startsWith('# AGENTS.md instructions')) return true;
  if (t.startsWith('[context-handoff]')) return true;
  const open = /^<([A-Za-z_][\w-]{0,63})[\s>]/.exec(t);
  if (!open || !t.endsWith(`</${open[1]}>`)) return false;
  return open[1].includes('_') || CODEX_PLAIN_TAGS.has(open[1]);
}

// The value of a JavaScript string literal (JSON.parse for "..." when it can; the common escapes otherwise).
function jsStringValue(literal) {
  if (literal[0] === '"') {
    try {
      return JSON.parse(literal);
    } catch {
      // A JavaScript-only escape (\x41, \', \u{1F600}): decoded below.
    }
  }
  const singles = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0', '\n': '', '\r': '' };
  return literal.slice(1, -1).replace(/\\(u\{[0-9a-fA-F]{1,6}\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (all, e) => {
    if (e.length > 1) {
      const code = parseInt(e[1] === '{' ? e.slice(2, -1) : e.slice(1), 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return Object.prototype.hasOwnProperty.call(singles, e) ? singles[e] : e;
  });
}

// The code exec runs and what every lexer of it shares: marks, whether a regex from a place closes on its line
// (regexCloses fills it as the lexers ask). A lexer reads the code only through its script, so none can miss the marks.
function execScriptOf(code) {
  return { code, marks: null };
}

// Whether the regex literal whose "/" is at script.code[start] closes on its line (its classes closed too), as
// JS_REGEX_RE reads it. Where the scan goes from a place depends only on the place and on whether it is in a class
// ([...]), so each (place, in a class) is scanned once for the whole script and its answer kept: a line of many "}/"
// is read in time linear in its length.
function regexCloses(script, start) {
  const { code } = script;
  if (script.marks === null) script.marks = new Uint8Array(code.length * 2 + 2); // 0 not yet, 1 closes, 2 does not
  const marks = script.marks;
  const path = [];
  let i = start + 1;
  let inClass = 0;
  let answer;
  for (;;) {
    const node = i * 2 + inClass;
    if (marks[node] !== 0) {
      answer = marks[node];
      break;
    }
    path.push(node);
    const c = code[i];
    if (i >= code.length || c === '\n' || c === '\r') {
      answer = 2;
      break;
    }
    if (c === '\\') {
      const n = code[i + 1];
      if (i + 1 >= code.length || n === '\n' || n === '\r' || n === '\u2028' || n === '\u2029') {
        answer = 2;
        break;
      }
      i += 2;
    } else if (inClass === 1) {
      if (c === ']') inClass = 0;
      i += 1;
    } else if (c === '/') {
      answer = 1;
      break;
    } else {
      if (c === '[') inClass = 1;
      i += 1;
    }
  }
  for (const node of path) marks[node] = answer;
  return answer === 1;
}

// The tokens of exec's JavaScript from pos, telling a regex literal from a division by the last token that is not a
// space or a comment (a word after "." or "#" is a property name). The open brackets are kept on a stack, each "{" as
// a block or an object literal (blockStarts), so a "/" after a block's "}" starts a regex. seek() goes on
// from another position after a balanced object or a literal (the stack stays). outer: the brackets around pos.
// In a template's ${...} (inTemplate), a "`" is returned as { open: true } for templateEnd to read the template, and
// tookTemplate(at) goes on after it. A class, so a lexer for each ${...} of a deep nesting costs only its fields.
class JsLexer {
  constructor(script, pos, last = null, outer = [], inTemplate = false) {
    this.script = script;
    this.pos = pos;
    this.prev = last;
    this.before = null; // the token before prev
    this.afterDot = false;
    this.stack = outer.length === 0 ? [] : [...outer]; // 'block', 'object' or the "(" / "[" that opened
    this.closedBlock = false; // prev is a "}" that ended a block
    this.inTemplate = inTemplate;
  }

  blockStarts() {
    const { prev, stack } = this;
    if (prev === null || prev === ')' || prev === '=>' || prev === ';' || prev === '}' || prev === '{') return true;
    if (prev === ':') return stack.length === 0 || stack[stack.length - 1] === 'block';
    if (!JS_NAME_TOKEN_RE.test(prev) || this.afterDot) return false;
    return prev === 'else' || prev === 'do' || !JS_REGEX_AFTER_WORDS.has(prev);
  }

  regexStarts() {
    const { prev, before, afterDot } = this;
    if (prev === null || prev.endsWith('(')) return true; // also after a call's "tools.name("
    // for (const m of /'/g ...): "of" after a name, "]" or "}" is for-of's (a variable named of divides: x = of / 2).
    if (prev === 'of' && !afterDot && before !== null) {
      return before === ']' || before === '}' || (JS_NAME_TOKEN_RE.test(before) && !JS_REGEX_AFTER_WORDS.has(before));
    }
    if (JS_NAME_TOKEN_RE.test(prev)) return !afterDot && JS_REGEX_AFTER_WORDS.has(prev);
    if (/^["'`/]/.test(prev) && prev.length > 1) return false; // after a literal
    if (prev === '}') return this.closedBlock;
    return !/^(?:[)\]]|\+\+|--)$/.test(prev);
  }

  // Moves past a token that is not a space or a comment.
  took(text, call) {
    const { stack } = this;
    if (text === '{') stack.push(this.blockStarts() ? 'block' : 'object');
    else if (text === '(' || text === '[' || call) stack.push(text === '[' ? '[' : '(');
    else if (text === ')' || text === ']') stack.pop();
    this.closedBlock = text === '}' && stack.pop() === 'block';
    this.afterDot = this.prev === '.' || this.prev === '#';
    this.before = this.prev;
    this.prev = text;
  }

  seek(at, last) {
    this.pos = at;
    this.prev = last;
    this.before = null;
    this.afterDot = false;
    this.closedBlock = false;
  }

  // After the template literal from pos (a "{ open: true }") that templateEnd read up to at.
  tookTemplate(at) {
    const text = this.script.code.slice(this.pos, at);
    this.pos = at;
    this.took(text);
  }

  // { text, call, template, open } or null at the end. call is the tools.* name when the token is a call's
  // "tools.name(". template is true for a template literal that closes.
  next() {
    const { script, pos } = this;
    const { code } = script;
    if (pos >= code.length) return null;
    let match;
    let template;
    if (code[pos] === '`') {
      if (this.inTemplate) return { text: '`', open: true };
      const end = templateEnd(script, pos);
      match = [code.slice(pos, end.at)];
      template = end.closed;
    } else if (code[pos] === '/' && code[pos + 1] !== '/' && code[pos + 1] !== '*' && this.regexStarts() &&
      // A regex literal closes on its line. One after a block's "}" that does not is a misread "}" (such as the
      // object of `a ? b : {c: 1} / 2`), so it divides as before 3.7.2.
      (this.prev !== '}' || regexCloses(script, pos))) {
      JS_REGEX_RE.lastIndex = pos;
      match = JS_REGEX_RE.exec(code);
    } else {
      JS_TOKEN_RE.lastIndex = pos;
      match = JS_TOKEN_RE.exec(code);
    }
    const text = match[0];
    this.pos = pos + text.length;
    if (!/^(?:\s|\/\/|\/\*)/.test(text)) this.took(text, match[1]);
    return { text, call: match[1], template };
  }
}

function jsLexer(script, pos, last = null, outer = [], inTemplate = false) {
  return new JsLexer(script, pos, last, outer, inTemplate);
}

// The end of the template literal whose "`" is at script.code[start] ({ at, closed }; at the end of the script when
// it does not close). The code of each ${...} is read by a jsLexer up to its "}", so a "`", "}" or "/" in a string, a
// comment, a regex or a template inside it does not end the outer template. A template inside a ${...} is read the
// same way, on a stack of the ${...} being read rather than by recursion, so any depth of nesting is read.
function templateEnd(script, start) {
  const { code } = script;
  const text = JS_TEMPLATE_TEXT_RE;
  const frames = []; // the ${...} being read, the innermost last: { lexer, depth }
  let at = start + 1; // in the text of the innermost template
  for (;;) {
    text.lastIndex = at;
    text.exec(code);
    at = text.lastIndex;
    if (at >= code.length || code[at] === '\\') return { at: code.length, closed: false };
    if (code[at] === '`') {
      at += 1;
      if (frames.length === 0) return { at, closed: true };
      frames[frames.length - 1].lexer.tookTemplate(at); // a template in a ${...} closed: back to the code around it
    } else {
      frames.push({ lexer: jsLexer(script, at + 2, null, [], true), depth: 0 }); // "${"
    }
    // The code of the innermost ${...}, up to its "}" (back to the text of its template) or a template in it.
    for (;;) {
      const frame = frames[frames.length - 1];
      const tok = frame.lexer.next();
      if (tok === null) return { at: code.length, closed: false };
      if (tok.open) {
        at = frame.lexer.pos + 1;
        break;
      }
      const t = tok.text;
      if (t === '{' || t === '(' || t === '[' || tok.call) frame.depth += 1;
      else if (t === ')' || t === ']') frame.depth -= 1;
      else if (t === '}' && frame.depth-- === 0) {
        frames.pop();
        at = frame.lexer.pos;
        break;
      }
    }
  }
}

// The cmd / command string of the object literal whose '{' is at script.code[start], read at its top level in any
// order ({workdir: "/w", cmd: "git push"}), and the index after the object.
function execCommandArg(script, start) {
  const lexer = jsLexer(script, start + 1, '{', ['object']);
  let depth = 1;
  let key = null;
  let expect = 'key'; // what comes next at the top level: 'key', 'colon', 'value' or null (the rest of a value)
  let command = null;
  let tok;
  while (depth > 0 && (tok = lexer.next()) !== null) {
    const t = tok.text;
    if (/^(?:\s|\/\/|\/\*)/.test(t)) continue;
    if (depth === 1) {
      const literal = tok.template === true || JS_STRING_FULL.test(t);
      if (expect === 'key' && (literal || /^[\w$]+$/.test(t))) {
        key = literal ? jsStringValue(t) : t;
        expect = 'colon';
        continue;
      }
      if (expect === 'colon' && t === ':') {
        expect = 'value';
        continue;
      }
      if (expect === 'value' && literal && (key === 'cmd' || key === 'command')) command = jsStringValue(t);
      expect = t === ',' ? 'key' : null;
    }
    if (t === '{' || t === '[' || t === '(' || tok.call) depth += 1;
    else if (t === '}' || t === ']' || t === ')') depth -= 1;
  }
  return { command, end: lexer.pos };
}

// The patches and commands of the tools.apply_patch / exec_command / shell_command calls in exec's JavaScript, in
// order. A call written in a string literal (a patch, a heredoc) or a comment is not one the script makes.
function execCalls(code) {
  const calls = [];
  const script = execScriptOf(code);
  const lexer = jsLexer(script, 0);
  let tok;
  while ((tok = lexer.next()) !== null) {
    if (!tok.call) continue;
    if (tok.call === 'apply_patch') {
      const arg = new RegExp(EXEC_PATCH_ARG_RE.source, 'y');
      arg.lastIndex = lexer.pos;
      const literal = arg.exec(code);
      if (!literal) continue;
      calls.push({ patch: jsStringValue(literal[1]) });
      lexer.seek(arg.lastIndex, literal[1]);
      continue;
    }
    const open = new RegExp(EXEC_OBJECT_START_RE.source, 'y');
    open.lastIndex = lexer.pos;
    if (!open.exec(code)) continue;
    // The object is read once here, and the scan goes on after it.
    const { command, end } = execCommandArg(script, open.lastIndex - 1);
    if (command !== null) calls.push({ command });
    lexer.seek(end, '}');
  }
  return calls;
}

// The answers in a user message that replies to Codex's question (request_user_input):
// <send_user_message_question_reply>[{"question": ..., "answer": ...}]</send_user_message_question_reply>.
function codexAnswers(content) {
  if (!Array.isArray(content)) return [];
  const open = `<${QUESTION_REPLY_TAG}>`;
  const close = `</${QUESTION_REPLY_TAG}>`;
  const answers = [];
  for (const item of content) {
    const t = item && item.type === 'input_text' ? String(item.text || '').trim() : '';
    if (!t.startsWith(open) || !t.endsWith(close)) continue;
    const inner = t.slice(open.length, -close.length).trim();
    const list = parseJson(inner);
    if (!Array.isArray(list)) {
      if (inner) answers.push(inner);
      continue;
    }
    for (const a of list) {
      if (!a || typeof a.answer !== 'string' || !a.answer.trim()) continue;
      answers.push(typeof a.question === 'string' && a.question.trim() ? `${a.question.trim()} → ${a.answer.trim()}` : a.answer.trim());
    }
  }
  return answers;
}

function codexUserText(content) {
  if (!Array.isArray(content)) return '';
  return content.map((item) => {
    if (!item || typeof item !== 'object') return '';
    if (item.type === 'input_text' && !isCodexInjected(item.text)) return String(item.text).trim();
    if (item.type === 'input_image') return '[画像]';
    return '';
  }).filter(Boolean).join('\n');
}

function codexReplyText(content) {
  if (!Array.isArray(content)) return '';
  return content.map((item) => (item && item.type === 'output_text' && typeof item.text === 'string' ? item.text : '')).filter(Boolean).join('\n');
}

// The command of a shell call: exec_command {cmd}, shell_command {command: "..."}, shell / local_shell
// {command: ["bash", "-lc", "..."]}.
function codexCommand(args) {
  if (!args || typeof args !== 'object') return null;
  if (typeof args.cmd === 'string') return args.cmd;
  if (typeof args.command === 'string') return args.command;
  if (Array.isArray(args.command) && args.command.every((part) => typeof part === 'string')) {
    const parts = args.command;
    if (parts.length >= 3 && /^-\w*c$/.test(parts[parts.length - 2])) return parts[parts.length - 1];
    return parts.join(' ');
  }
  return null;
}

function codexOutputText(output) {
  if (typeof output === 'string') return output;
  if (Array.isArray(output)) return output.map((item) => (item && typeof item.text === 'string' ? item.text : '')).join('\n');
  if (output && typeof output === 'object' && typeof output.content === 'string') return output.content;
  return '';
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// The lines of a JSONL file, split at "\n" only (a "\r" before it is dropped). readline also ends a line at U+2028 and
// U+2029, which Codex (serde_json) and Claude Code (JSON.stringify) leave raw inside a JSON string. The pieces of a
// long line are joined once. Both readTranscript and readCodexRollout read through it.
async function* jsonlLines(file) {
  let pending = [];
  const line = () => {
    const text = pending.join('');
    pending = [];
    return text.endsWith('\r') ? text.slice(0, -1) : text;
  };
  for await (const chunk of fs.createReadStream(file, { encoding: 'utf8' })) {
    let start = 0;
    let end;
    while ((end = chunk.indexOf('\n', start)) !== -1) {
      pending.push(chunk.slice(start, end));
      yield line();
      start = end + 1;
    }
    if (start < chunk.length) pending.push(chunk.slice(start));
  }
  if (pending.length) yield line();
}

// The same record readTranscript builds, from a Codex rollout ({timestamp, type, payload} per line). Only the
// response_item lines are read for the conversation: event_msg differs between the Legacy and Paginated history
// modes, response_item does not.
async function readCodexRollout(file) {
  const record = { messages: [], turns: [], files: new Map(), ops: [], prs: new Map(), compactSummary: null, cwd: '', branch: '' };
  if (transcriptKind(file) !== 'codex') return record;
  const prCalls = new Set();
  let current = null;
  const touch = (patch, at) => {
    for (const match of String(patch).matchAll(PATCH_FILE_RE)) {
      const name = match[1].trim();
      if (!name) continue;
      record.files.delete(name);
      record.files.set(name, at);
    }
  };
  const shell = (command, callId, at) => {
    if (command.includes('*** Begin Patch')) touch(command, at);
    if (!OP_RE.test(command)) return;
    if (callId) prCalls.add(callId);
    const text = capture(command.split(/\r?\n/)[0], 300);
    const last = record.ops[record.ops.length - 1];
    if (last && last.text.body === text.body && last.text.length === text.length) last.at = at;
    else record.ops.push({ at, text });
  };
  for await (const line of jsonlLines(file)) {
    if (!line.includes('"response_item"') && !line.includes('"session_meta"') && !line.includes('"turn_context"') && !line.includes('"compacted"')) continue;
    const entry = parseJson(line);
    if (!entry || typeof entry !== 'object' || !entry.payload || typeof entry.payload !== 'object') continue;
    const at = typeof entry.timestamp === 'string' ? entry.timestamp : '';
    const p = entry.payload;
    if (entry.type === 'session_meta') {
      if (typeof p.cwd === 'string') record.cwd = p.cwd;
      if (p.git && typeof p.git.branch === 'string') record.branch = p.git.branch;
      continue;
    }
    if (entry.type === 'turn_context') {
      if (typeof p.cwd === 'string') record.cwd = p.cwd;
      continue;
    }
    if (entry.type === 'compacted') {
      if (typeof p.message === 'string' && p.message.trim()) record.compactSummary = capture(p.message, MAX_PROMPT_CHARS);
      continue;
    }
    if (entry.type !== 'response_item') continue;
    if (p.type === 'message' && p.role === 'user') {
      // An answer to Codex's question is kept as one (its tag block is left out of the instruction below).
      for (const answer of codexAnswers(p.content)) record.messages.push({ at, kind: '質問への回答', text: capture(answer, MAX_PROMPT_CHARS) });
      const raw = codexUserText(p.content);
      if (!raw) continue;
      record.messages.push({ at, kind: '指示', text: capture(raw, MAX_PROMPT_CHARS) });
      current = { at, prompt: capture(raw, MAX_REPLY_CHARS), replyText: '', replyLength: 0 };
      record.turns.push(current);
      if (record.turns.length > RECENT_TURNS) record.turns.shift();
    } else if (p.type === 'message' && p.role === 'assistant') {
      const reply = codexReplyText(p.content);
      if (!reply || !current) continue;
      const add = `${current.replyLength ? '\n\n' : ''}${reply}`;
      current.replyLength += add.length;
      if (current.replyText.length < MAX_REPLY_CHARS) current.replyText += add;
    } else if (p.type === 'function_call' && typeof p.name === 'string') {
      const args = typeof p.arguments === 'string' ? parseJson(p.arguments) : p.arguments;
      if (p.name === 'apply_patch' && args && typeof args.input === 'string') touch(args.input, at);
      const command = CODEX_SHELL_TOOLS.has(p.name) ? codexCommand(args) : null;
      if (command) shell(command, p.call_id, at);
    } else if (p.type === 'local_shell_call' && p.action) {
      const command = codexCommand(p.action);
      if (command) shell(command, p.call_id, at);
    } else if (p.type === 'custom_tool_call' && typeof p.input === 'string') {
      if (p.name === 'apply_patch') touch(p.input, at);
      if (p.name === 'exec') {
        // The script's output is one output for all its calls: a git / gh call in it makes its PR URLs count.
        for (const call of execCalls(cut(p.input, EXEC_CODE_MAX))) {
          if (call.patch !== undefined) touch(call.patch, at);
          else shell(call.command, p.call_id, at);
        }
      }
    } else if ((p.type === 'function_call_output' || p.type === 'custom_tool_call_output') && prCalls.has(p.call_id)) {
      // A PR URL the output of a git / gh command printed (the rollout has no pr-link entry).
      for (const match of cut(codexOutputText(p.output), 100000).matchAll(PR_URL_RE)) {
        record.prs.delete(match[0]);
        record.prs.set(match[0], { at, text: capture(`PR #${match[1]} ${match[0]}`, 300) });
      }
    }
  }
  return record;
}

// ---------- rendering ----------

function localTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function quote(text) {
  return String(text).split(/\r?\n/).map((line) => `> ${line}`).join('\n');
}

function newestOps(record) {
  const prs = [...record.prs.values()];
  return [...prs, ...record.ops].sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

function reasonLabel(reason) {
  return { 'compact-manual': 'コンパクト（/compact）', 'compact-auto': '自動コンパクト', compact: 'コンパクト', clear: '/clear' }[reason] || reason;
}

function renderRecord(record, meta) {
  const out = [];
  out.push('# 会話の記録（context-handoff）', '');
  out.push(`- 作った時刻: ${localTime(new Date().toISOString())}`);
  out.push(`- きっかけ: ${reasonLabel(meta.reason)}`);
  if (meta.instructions && meta.instructions.length) out.push(`- /compact に付けた指示: ${show(meta.instructions, 2000, true)}`);
  out.push(`- 作業ディレクトリ: ${record.cwd || meta.cwd || '-'}`);
  out.push(`- ブランチ: ${record.branch || '-'}`);
  out.push(`- 会話 ID: ${meta.sessionId || '-'}`);
  out.push(`- 会話記録: ${meta.transcriptPath || '-'}`);
  out.push('', 'この記録は会話記録（jsonl）からプログラムで抜き出したもので、要約ではない。秘密情報らしい文字列は [REDACTED] に置き換えている。', '');

  const messages = [...record.messages].reverse();
  out.push(`## ユーザーの指示と質問への回答（原文・新しい順・${messages.length} 件）`, '');
  messages.forEach((m, i) => out.push(`### ${i + 1}. ${localTime(m.at)}（${m.kind}）`, '', quote(show(m.text, MAX_PROMPT_CHARS)), ''));

  out.push('## 直近のやり取り（古い順）', '');
  for (const turn of record.turns) {
    out.push(`### ユーザー（${localTime(turn.at)}）`, '', quote(show(turn.prompt, MAX_REPLY_CHARS)), '');
    out.push(`### ${agentName()}`, '', quote(turn.replyLength ? cleanText(turn.replyText, MAX_REPLY_CHARS, turn.replyLength) : '（文の応答なし）'), '');
  }

  const files = [...record.files.keys()].reverse().slice(0, MAX_FILES);
  out.push(`## 変更したファイル（新しい順・${files.length} 件）`, '');
  files.forEach((f) => out.push(`- ${f}`));
  out.push('');

  const ops = newestOps(record).slice(0, MAX_OPS);
  out.push(`## PR と git の操作（新しい順・${ops.length} 件）`, '');
  ops.forEach((o) => out.push(`- ${localTime(o.at)} \`${show(o.text, 300)}\``));
  out.push('');

  if (record.compactSummary && record.compactSummary.body) {
    out.push('## 直前のコンパクトの要約', '', quote(show(record.compactSummary, MAX_PROMPT_CHARS)), '');
  }
  return `${out.join('\n')}\n`;
}

function oneLine(text, max) {
  return clip(String(text).replace(/\s+/g, ' ').trim(), max);
}

const agentName = () => (agent === 'codex' ? 'Codex' : 'Claude');

// limit: characters of the whole context; reply / files / ops: how much of the last reply and how many files and
// operations go in (Codex gets less, its limit being smaller).
function renderInjection(record, meta, file, { limit = INJECT_LIMIT, reply = 1500, files: fileCount = 20, ops: opCount = 10 } = {}) {
  const head = [
    `[context-handoff] 直前の${reasonLabel(meta.reason)}の前の会話の記録です（会話記録からプログラムで抜き出したもの。要約ではありません）。`,
    `記録の全文: ${file}`,
    agent === 'codex'
      ? '細部と古い指示はこのファイルを読んでください。要約と食い違うときは、この記録を優先してください。'
      : '細部と古い指示はこのファイルを Read で読んでください。要約と食い違うときは、この記録を優先してください。',
    `作業ディレクトリ: ${record.cwd || meta.cwd || '-'} / ブランチ: ${record.branch || '-'}`,
    '',
  ].join('\n');

  const tail = [];
  const lastTurn = record.turns[record.turns.length - 1];
  if (lastTurn && lastTurn.replyLength) {
    // Quoted, so text the reply copied from a file cannot pose as a heading of this context.
    tail.push(`## 直前の ${agentName()} の応答（途中まで）`, quote(cleanText(lastTurn.replyText, reply, lastTurn.replyLength)), '');
  }
  const files = [...record.files.keys()].reverse().slice(0, fileCount);
  if (files.length) tail.push('## 変更したファイル（新しい順）', ...files.map((f) => `- ${oneLine(f, 200)}`), '');
  const ops = newestOps(record).slice(0, opCount);
  if (ops.length) tail.push('## PR と git の操作（新しい順）', ...ops.map((o) => `- ${localTime(o.at)} ${show(o.text, 200, true)}`), '');
  const tailText = tail.join('\n');

  const title = '## ユーザーの指示と質問への回答（新しい順・原文。長いものは途中まで）';
  let budget = limit - head.length - tailText.length - title.length - 120;
  const messages = [...record.messages].reverse();
  const prefixOf = (m) => `- ${localTime(m.at)}（${m.kind}） `;
  const chosen = new Map();
  // The newest instruction (not an answer) always goes in, shortened to what is left; then newest first while they fit.
  const must = messages.find((m) => m.kind === '指示') || messages[0];
  if (must) {
    let line = `${prefixOf(must)}${show(must.text, 800, true)}`;
    if (line.length + 1 > budget) line = `${prefixOf(must)}${show(must.text, Math.max(200, budget - prefixOf(must).length - 20), true)}`;
    chosen.set(must, line);
    budget -= line.length + 1;
  }
  for (const m of messages) {
    if (m === must) continue;
    const line = `${prefixOf(m)}${show(m.text, 800, true)}`;
    if (line.length + 1 > budget) break;
    chosen.set(m, line);
    budget -= line.length + 1;
  }
  const lines = messages.filter((m) => chosen.has(m)).map((m) => chosen.get(m));
  const omitted = messages.length - chosen.size;
  if (omitted) lines.push(`- ほか ${omitted} 件は記録の全文にあります。`);
  const body = messages.length ? [title, ...lines, ''].join('\n') : '';
  const text = `${head}${body}\n${tailText}`.trim();
  return text.length > limit ? `${cut(text, limit - 1)}…` : text;
}

// Codex counts additionalContext as UTF-8 bytes / 4 and moves it into a file over 2,500 tokens. Rendered with a
// character limit that shrinks until the bytes fit (Japanese text takes 3 bytes a character).
function renderCodexInjection(record, meta, file) {
  const options = { limit: CODEX_INJECT_BYTES, reply: 600, files: 10, ops: 5 };
  let text = '';
  for (let i = 0; i < 8; i += 1) {
    text = renderInjection(record, meta, file, options);
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes <= CODEX_INJECT_BYTES) return text;
    options.limit = Math.max(200, Math.floor(options.limit * (CODEX_INJECT_BYTES / bytes) * 0.95));
  }
  while (Buffer.byteLength(text, 'utf8') > CODEX_INJECT_BYTES) text = `${cut(text, Math.floor(text.length * 0.9))}…`;
  return text;
}

// ---------- events ----------

async function saveRecord(meta) {
  const record = await readTranscript(meta.transcriptPath);
  const file = sessionFile(meta.transcriptPath, meta.sessionId, '.md');
  writePrivate(file, renderRecord(record, meta));
  prune();
  return { record, file };
}

// The marker is keyed by the transcript folder (the project Claude Code was started in), which /clear keeps even when
// the conversation moved to another directory such as a worktree. As in codexProjectKey, a hash of the folder's whole
// path follows its readable name: safeName turns every non-ASCII name into "_", and two Claude Code config folders
// (CLAUDE_CONFIG_DIR) hold folders of the same name for one project. A marker under the old key (the name alone) is
// not read; it is past its 120 seconds by the next /clear and pruned within a day.
function markerFile(transcriptPath) {
  return path.join(storeRoot(), 'clear-markers', `${pathKey(transcriptPath ? path.resolve(path.dirname(String(transcriptPath))) : '')}.json`);
}

function writeMarker(input) {
  writePrivate(markerFile(input.transcript_path), JSON.stringify({
    sessionId: input.session_id,
    transcriptPath: input.transcript_path,
    cwd: input.cwd,
    at: Date.now(),
  }));
}

async function takeMarker(input) {
  const file = markerFile(input.transcript_path);
  const deadline = Date.now() + MARKER_WAIT_MS;
  for (;;) {
    try {
      const marker = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Date.now() - Number(marker.at) <= MARKER_MAX_AGE_MS && marker.sessionId !== input.session_id) {
        fs.unlinkSync(file);
        return marker;
      }
    } catch {
      // Not written yet (SessionEnd may still be running) or unreadable.
    }
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

// A saved length that is not a finite number at least as long as the saved text falls back to the text's length.
function validLength(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= fallback ? n : fallback;
}

function noticeThreshold() {
  const raw = process.env.AI_DEV_HELM_CONTEXT_NOTICE_TOKENS;
  if (raw === undefined || raw === '') return DEFAULT_NOTICE_TOKENS;
  const value = Number(raw);
  return Number.isFinite(value) ? value : DEFAULT_NOTICE_TOKENS;
}

// The input size of the main conversation's last API call, or null when the tail holds none (then nothing changes).
function lastContextTokens(file) {
  if (typeof file !== 'string' || !file || !fs.existsSync(file)) return null;
  const size = fs.statSync(file).size;
  const length = Math.min(size, TAIL_BYTES);
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buffer, 0, length, size - length);
  } finally {
    fs.closeSync(fd);
  }
  const lines = buffer.toString('utf8').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
    try {
      const entry = JSON.parse(line);
      const usage = entry.type === 'assistant' && !entry.isSidechain && entry.message && entry.message.usage;
      // An API error leaves a "<synthetic>" message whose usage is all zero; it says nothing about the context.
      if (!usage || entry.message.model === '<synthetic>') continue;
      const tokens = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
      if (tokens > 0) return tokens;
    } catch {
      // The first line of the tail may be cut.
    }
  }
  return null;
}

function notice(input) {
  const threshold = noticeThreshold();
  if (threshold <= 0) return;
  const tokens = lastContextTokens(input.transcript_path);
  if (tokens === null) return;
  const state = sessionFile(input.transcript_path, input.session_id, '.notice.json');
  if (tokens <= threshold) {
    if (fs.existsSync(state)) fs.unlinkSync(state);
    return;
  }
  const band = Math.floor((tokens - threshold - 1) / NOTICE_STEP);
  let last = -1;
  try {
    const saved = JSON.parse(fs.readFileSync(state, 'utf8'));
    // A changed threshold starts the count again.
    if (Number(saved.threshold) === threshold) last = Number(saved.band);
  } catch {
    last = -1;
  }
  if (Number.isFinite(last) && last >= band) return;
  writePrivate(state, JSON.stringify({ band, threshold, tokens, at: Date.now() }));
  write({
    systemMessage: `文脈が約 ${Math.round(tokens / 10000)} 万トークンになっています。区切りのよいところで /clear すると、会話の記録を引き継いだまま軽くできます（context-handoff）。`,
  });
}

async function restore(meta) {
  const { record, file } = await saveRecord(meta);
  if (!record.messages.length && !record.turns.length) return;
  write({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: renderInjection(record, meta, file) } });
}

// ---------- Codex events ----------

// Codex runs hooks in the session's cwd with no CLAUDE_PROJECT_DIR: the project is the git root of the cwd.
function codexProjectKey(cwd) {
  let dir = typeof cwd === 'string' ? cwd : '';
  try {
    dir = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir || undefined, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || dir;
  } catch {
    // Not a repository (or git missing): the cwd itself.
  }
  return pathKey(path.resolve(dir || '.'));
}

async function codexEvent(input, event) {
  const key = codexProjectKey(input.cwd);
  const fileOf = (sessionId, ext) => path.join(storeRoot(), key, `${safeName(sessionId)}${ext}`);
  const marker = path.join(storeRoot(), 'clear-markers', `${key}.json`);
  const readable = transcriptKind(input.transcript_path) === 'codex';
  // A warning is diagnostic only. Stop stdout must stay empty and a missing
  // transcript cannot be substituted by the latest file of another session.
  if (input.agent_id && event === 'PreCompact') return;
  if (!readable && (event === 'PreCompact' || event === 'Stop' || (event === 'SessionStart' && input.source === 'compact'))) {
    const stage = { PreCompact: 'save', Stop: 'marker', SessionStart: 'restore' }[event];
    const reason = input.transcript_path ? 'unreadable transcript_path' : 'missing transcript_path';
    process.stderr.write('context-handoff: ' + stage + ' skipped (' + reason + ')\n');
    return;
  }
  const save = async (meta) => {
    const record = await readCodexRollout(meta.transcriptPath);
    const file = fileOf(meta.sessionId, '.md');
    writePrivate(file, renderRecord(record, meta));
    prune();
    return { record, file };
  };
  const restore = async (meta) => {
    const { record, file } = await save(meta);
    if (!record.messages.length && !record.turns.length) return;
    write({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: renderCodexInjection(record, meta, file) } });
  };
  const base = { sessionId: input.session_id, transcriptPath: input.transcript_path, cwd: input.cwd };
  if (event === 'Stop') {
    // Nothing on stdout: Codex reads a Stop hook's JSON as a request to continue or stop.
    // Only a session the user can /clear: `codex exec` and subagent sessions must not replace its marker.
    if (readable && isInteractiveCodexSession(input.transcript_path)) writePrivate(marker, JSON.stringify({ ...base, at: Date.now() }));
  } else if (event === 'PreCompact') {
    // A subagent's compaction (agent_id set) is not the conversation the user returns to.
    if (!readable || input.agent_id) return;
    const reason = input.trigger === 'manual' ? 'compact-manual' : 'compact-auto';
    writePrivate(fileOf(input.session_id, '.compact.json'), JSON.stringify({ reason, at: Date.now() }));
    await save({ ...base, reason });
  } else if (event === 'SessionStart' && input.source === 'compact') {
    if (!readable) return;
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(fileOf(input.session_id, '.compact.json'), 'utf8'));
      fs.unlinkSync(fileOf(input.session_id, '.compact.json'));
    } catch {
      saved = {};
    }
    const fresh = Date.now() - Number(saved.at) <= COMPACT_TRIGGER_MAX_AGE_MS;
    await restore({ ...base, reason: fresh && saved.reason ? saved.reason : 'compact' });
  } else if (event === 'SessionStart' && input.source === 'clear') {
    // The new session's own rollout may not be written yet; the marked rollout is the one that is read.
    let saved = null;
    try {
      saved = JSON.parse(fs.readFileSync(marker, 'utf8'));
    } catch {
      return;
    }
    if (!saved || saved.sessionId === input.session_id || !(Date.now() - Number(saved.at) <= CODEX_MARKER_MAX_AGE_MS)) return;
    if (transcriptKind(saved.transcriptPath) !== 'codex') {
      process.stderr.write('context-handoff: restore skipped (unreadable marked transcript_path)\n');
      return;
    }
    fs.unlinkSync(marker);
    await restore({ sessionId: saved.sessionId, transcriptPath: saved.transcriptPath, cwd: saved.cwd, reason: 'clear' });
  }
}

async function main() {
  if (String(process.env.AI_DEV_HELM_HANDOFF || '').toLowerCase() === 'off') return;
  let input;
  try {
    input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  } catch {
    return;
  }
  if (!input || typeof input !== 'object') return;
  const event = input.hook_event_name;
  // A Codex rollout, or the copy Codex runs (.codex/hooks) - whose transcript_path may be null or not written yet.
  const kind = transcriptKind(input.transcript_path);
  if (kind === 'codex' || kind === 'codex-compressed' || runsAsCodexCopy()) {
    agent = 'codex';
    try {
      await codexEvent(input, event);
    } catch (error) {
      const stage = { PreCompact: 'save', Stop: 'marker', SessionStart: 'restore' }[event] || 'event';
      process.stderr.write('context-handoff: ' + stage + ' failed (see local errors.log)\n');
      logError(event, error);
    }
    return;
  }
  try {
    if (process.argv.includes('--scope=global') && deferToProject(input)) return;
    const base = { sessionId: input.session_id, transcriptPath: input.transcript_path, cwd: input.cwd };
    const trigger = sessionFile(input.transcript_path, input.session_id, '.compact.json');
    if (event === 'Stop') {
      notice(input);
    } else if (event === 'PreCompact') {
      const reason = input.trigger === 'manual' ? 'compact-manual' : 'compact-auto';
      const instructions = capture(typeof input.custom_instructions === 'string' ? input.custom_instructions : '', 2000);
      // SessionStart (compact) rebuilds the record and reads these back, since its input has no trigger. The redacted
      // start and the original length are kept apart, so the omitted count is rendered once.
      writePrivate(trigger, JSON.stringify({ reason, instructions: instructions.body, instructionsLength: instructions.length, instructionsRest: instructions.rest, at: Date.now() }));
      await saveRecord({ ...base, reason, instructions });
    } else if (event === 'SessionEnd' && input.reason === 'clear') {
      writeMarker(input);
      await saveRecord({ ...base, reason: 'clear' });
    } else if (event === 'SessionStart' && input.source === 'compact') {
      let saved = {};
      try {
        saved = JSON.parse(fs.readFileSync(trigger, 'utf8'));
        fs.unlinkSync(trigger);
      } catch {
        saved = {};
      }
      const fresh = Date.now() - Number(saved.at) <= COMPACT_TRIGGER_MAX_AGE_MS;
      const instructions = fresh && typeof saved.instructions === 'string'
        ? { body: saved.instructions, length: validLength(saved.instructionsLength, saved.instructions.length), ...(Number.isInteger(saved.instructionsRest) ? { rest: saved.instructionsRest } : {}) }
        : null;
      await restore({ ...base, reason: fresh && saved.reason ? saved.reason : 'compact', instructions });
    } else if (event === 'SessionStart' && input.source === 'clear') {
      const marker = await takeMarker(input);
      if (marker) await restore({ sessionId: marker.sessionId, transcriptPath: marker.transcriptPath, cwd: marker.cwd, reason: 'clear' });
    }
  } catch (error) {
    logError(event, error);
  }
}

if (require.main === module) {
  main().catch((error) => logError('main', error)).finally(() => {
    process.exitCode = 0;
  });
}

module.exports = { readTranscript, readCodexRollout, transcriptKind, isCodexInjected, codexProjectKey, renderRecord, renderInjection, lastContextTokens, redact, cut, prune, INJECT_LIMIT, CODEX_INJECT_BYTES };
