'use strict';
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { execFileSync, spawn } = require('node:child_process');
const { scratchGitEnv } = require('./utils');
const { codexHookHash } = require('./codex-trust');
const { checkInstall } = require('./hook-selftest');
const { linkSkills } = require('./link-skills');
const { skillSources } = require('./skill-targets');
const VERSION = require('../package.json').version;
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const real = (file) => { try { return fs.realpathSync.native(file); } catch { return null; } };
const same = (a, b) => Boolean(real(a) && real(b) && !path.relative(real(a), real(b)));

// Use a fixed, read-only method list. Never return config layers, prompt text,
// diagnostic payloads, auth errors, or RPC frames to the terminal.
async function probeCodex(dir) {
  const child = spawn('codex', ['app-server', '--listen', 'stdio://'], {
    cwd: dir, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const input = lines[Symbol.asyncIterator]();
  let failed = false;
  const end = () => { failed = true; lines.close(); child.kill(); };
  child.once('error', end);
  child.stdin.on('error', end);
  const timer = setTimeout(end, 30000);
  let id = 0;
  async function request(method, params, notification = false) {
    if (failed) throw Error();
    child.stdin.write(JSON.stringify({ method, params, ...(!notification && { id: ++id }) }) + '\n');
    if (notification) return;
    while (!failed) {
      const { value, done } = await input.next();
      if (done) break;
      const reply = JSON.parse(value);
      if (reply.id === id && !reply.method) {
        if (!reply.result || reply.error) throw Error();
        return reply.result;
      }
    }
    throw Error();
  }
  try {
    const init = await request('initialize', { clientInfo: { name: 'helm_runtime', version: VERSION }, capabilities: { experimentalApi: true } });
    await request('initialized', {}, true);
    const config = (await request('config/read', { cwd: dir, includeLayers: false })).config;
    const hooks = (await request('hooks/list', { cwds: [dir] })).data[0];
    const skills = (await request('skills/list', { cwds: [dir] })).data[0];
    const models = [];
    let cursor;
    do {
      const page = await request('model/list', { limit: 100, cursor });
      models.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor && models.length < 1000);
    return { version: init.userAgent?.match(/^helm_runtime\/([0-9][\w.-]*)/)?.[1], config, hooks, skills, models };
  } finally {
    clearTimeout(timer);
    lines.close();
    child.stdin.end();
    const reap = setTimeout(() => child.kill(), 3000);
    reap.unref();
    child.once('exit', () => clearTimeout(reap));
  }
}

async function inspectSession(file, dir, live, lines, issue) {
  if (!file) { lines.push('session: unverified (pass --session <rollout.jsonl> to compare actual permissions and handoff)'); return; }
  if (!fs.statSync(file).isFile()) throw Error();
  let meta, turn, pending = false, compacted = 0, restored = 0;
  const stream = fs.createReadStream(file, { encoding: 'utf8' });
  try {
    for await (const line of readline.createInterface({ input: stream, crlfDelay: Infinity })) {
      if (!line.trim()) continue;
      const { type, payload: p } = JSON.parse(line);
      if (type === 'session_meta') {
        if (meta || !same(p.cwd, dir)) { issue('session root mismatch'); return; }
        meta = p;
      } else if (type === 'turn_context') {
        turn = p;
      } else if (type === 'compacted') {
        compacted++; pending = true;
      } else if (pending && type === 'response_item' && p?.type === 'message') {
        if (p.role === 'developer' && p.content?.some((c) =>
          /^\[context-handoff\] 直前の[^\r\n]+の前の会話の記録です（会話記録からプログラムで抜き出したもの。要約ではありません）。\r?\n記録の全文: \S/.test(c.text))) {
          restored++; pending = false;
        } else if (p.role === 'assistant') pending = false;
      }
    }
  } finally { stream.destroy(); }
  if (!meta || !same(turn?.cwd, dir)) { issue('session root or turn unverified'); return; }
  if (meta.cli_version !== live.version) issue('session Codex version mismatch');
  const approval = turn.approval_policy;
  const sandbox = turn.sandbox_policy?.type || turn.sandbox_policy;
  const scalar = (v) => typeof v === 'string' && /^[a-z-]{1,48}$/.test(v) ? v : 'unverified';
  lines.push('session: ' + scalar(approval) + ' / ' + scalar(sandbox) + ' (last recorded turn)');
  if (!approval || !sandbox || approval !== live.config.approval_policy || sandbox !== live.config.sandbox_mode) issue('session permissions differ from configuration or cannot be verified');
  lines.push('handoff: ' + (compacted ? restored + '/' + compacted : 'unverified (no compaction)'));
  if (restored !== compacted) issue('handoff not observed after every compaction in this session');
}

function verifyHooks(main, listing, lines, issue) {
  const source = path.join(main, '.codex/hooks.json');
  const config = read(source);
  const found = listing.hooks.filter((h) => h.source === 'project' && same(h.sourcePath, source));
  const remaining = [...found];
  let total = 0, ok = 0;
  for (const [event, groups] of Object.entries(config.hooks)) {
    for (const group of groups) for (const handler of group.hooks) {
      const hash = codexHookHash(event, group.matcher, handler);
      const name = event[0].toLowerCase() + event.slice(1);
      const index = remaining.findIndex((h) => hash && h.eventName === name && h.currentHash === hash);
      const hook = index < 0 ? null : remaining.splice(index, 1)[0];
      total++;
      if (!hook?.enabled || hook.trustStatus !== 'trusted') issue(event + ' hook missing, changed, disabled or untrusted (#' + total + ')');
      else ok++;
    }
  }
  if (remaining.length || listing.errors?.length || !total) issue('hooks/list contains unexpected registrations or errors');
  lines.push('hooks/list: ' + ok + '/' + total + ' enabled and trusted (execution requires a separate check)');
}

function verifySkills(dir, manifest, listing, lines, issue) {
  const { skills } = skillSources(dir, manifest);
  const found = listing.skills.filter((s) => s.scope === 'repo' && s.enabled);
  if (listing.errors?.length) issue('skills/list reported ' + listing.errors.length + ' error(s)');
  if (!skills.length) issue('skill sources missing');
  const byName = new Map();
  const byPath = new Map();
  function index(map, key, item) {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  for (const s of found) {
    // Preserve duplicate rows, but count each once even when both keys match.
    const row = { name: s.name, file: real(s.path) };
    index(byName, row.name, row);
    index(byPath, row.file, row);
  }
  let ok = 0;
  for (const skill of skills) {
    const paths = skill.sources.map((root) => real(path.join(dir, root, 'SKILL.md'))).filter(Boolean);
    const matches = new Set([...(byName.get(skill.name) || []), ...paths.flatMap((p) => byPath.get(p) || [])]);
    const [row] = matches;
    if (matches.size !== 1) issue('skill ' + skill.name + ' has ' + matches.size + ' enabled repo matches');
    else if (row.name !== skill.name || !paths.includes(row.file)) issue('skill ' + skill.name + ' has a different name or source');
    else ok++;
  }
  lines.push('skills/list: ' + ok + '/' + skills.length + ' from this worktree');
}

async function runRuntimeCheck({ dir = process.cwd(), session, probe = probeCodex } = {}) {
  const lines = [];
  let exitCode = 0;
  const issue = (text) => { exitCode = 1; lines.push('CHECK: ' + text); };
  let stage = 'git worktree';
  try {
    const requestedDir = path.resolve(dir);
    dir = fs.realpathSync.native(requestedDir);
    const gitPath = (flag) => execFileSync('git', ['rev-parse', '--path-format=absolute', flag], {
      cwd: dir, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'], env: scratchGitEnv(),
    }).replace(/\n$/, '');
    const root = gitPath('--show-toplevel');
    const common = gitPath('--git-common-dir');
    if (!same(root, dir) || path.basename(common) !== '.git') throw Error();
    const main = fs.realpathSync.native(path.dirname(common));
    stage = 'manifest';
    const manifest = read(path.join(dir, '.ai-dev-helm.json'));
    const primary = read(path.join(main, '.ai-dev-helm.json'));
    lines.push('worktree: ' + dir + ' (' + manifest.version + ')', 'registration root: ' + main + ' (' + primary.version + ')', 'CLI: ' + VERSION);
    if (!manifest.tools.includes('codex') && !primary.tools.includes('codex') &&
        ![main, dir].some((d) => fs.existsSync(path.join(d, '.codex/hooks.json')))) {
      return { lines: [...lines, 'NOT APPLICABLE: Codex is not installed'], exitCode: 0 };
    }
    if (manifest.version !== VERSION || primary.version !== VERSION || !manifest.tools.includes('codex') || !primary.tools.includes('codex')) {
      issue('version or tool mismatch: align the main checkout and worktree with the CLI before relying on hooks');
    }
    stage = 'installation';
    for (const checkout of new Set([main, dir])) {
      const problems = checkInstall(checkout);
      for (const problem of problems) issue((checkout === dir ? 'worktree ' : 'main ') + problem);
    }
    const links = linkSkills({ dir, tools: manifest.tools, dryRun: true, manifest });
    for (const p of [...links.changes, ...links.problems.map((p) => p.path)]) issue('run link-skills here: ' + p);
    stage = 'Codex app-server';
    // Codex can look up project trust by the requested path spelling.
    const live = await probe(requestedDir);
    if (!live.version) issue('Codex client version unverified');
    lines.push('Codex: ' + (live.version || 'unverified'));
    const cfg = live.config;
    lines.push('configured permissions: ' + (cfg.approval_policy || 'unverified') + ' / ' + (cfg.sandbox_mode || 'unverified'));
    if (!cfg.approval_policy || !cfg.sandbox_mode) issue('configured permissions unavailable');
    const doc = fs.lstatSync(path.join(dir, 'AGENTS.md'), { throwIfNoEntry: false });
    if (!doc?.isFile()) issue('AGENTS.md not found or not a regular file');
    else {
      const limit = cfg.project_doc_max_bytes ?? 32768;
      lines.push('AGENTS.md: ' + doc.size + ' bytes, default 32768, configured ' + limit + ' (actual loaded portion unverified)');
      if (doc.size > 32768) lines.push('WARNING: over the default 32 KiB limit');
      if (doc.size > limit) issue('AGENTS.md exceeds project_doc_max_bytes');
    }
    if (!same(live.hooks?.cwd, dir) || !same(live.skills?.cwd, dir)) issue('app-server returned a different root');
    else {
      stage = 'hooks/list';
      verifyHooks(main, live.hooks, lines, issue);
      stage = 'skills/list';
      verifySkills(dir, manifest, live.skills, lines, issue);
    }
    stage = 'model/list';
    for (const [name, efforts] of [['gpt-6.2-sol', ['low', 'medium', 'high']], ['gpt-6.3-astra', ['xhigh', 'max']]]) {
      const available = live.models.find((model) => model.model === name)?.supportedReasoningEfforts || [];
      const missing = efforts.filter((e) => !available.some((x) => x.reasoningEffort === e));
      if (missing.length) issue('unavailable: ' + name + ' ' + missing.join(', ') + '. Do not silently downgrade.');
      else lines.push('model/list: ' + name + ' ' + efforts.join(', '));
    }
    stage = 'session';
    await inspectSession(session, dir, live, lines, issue);
    return { lines, exitCode };
  } catch {
    lines.push('UNVERIFIED: ' + stage + ' unavailable or unreadable. Check the project root, install and Codex CLI.');
    return { lines, exitCode: 2 };
  }
}

module.exports = { runRuntimeCheck };
