'use strict';

// 3.11.0 (#270): `ai-dev-helm verify-design <file...>` - checks the models of a design. Each file runs in a process of
// its own, at most two at a time, and is stopped at the time limit.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { drop } = require('../private-cache');
const { exitCode, fileCode } = require('./verdict');
const { toText, toMarkdown } = require('./report');

const LIMITS = { timeoutMs: 60 * 1000, maxStates: 200 * 1000, parallel: 2 };
// The child stops by itself a little earlier, so what it found so far still comes out.
const MARGIN_MS = 3 * 1000;

function runJson(script) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (part) => { out += part; });
    child.on('error', (error) => resolve({ error: error.message }));
    child.on('close', (code) => {
      try { resolve(JSON.parse(out.trim().split('\n').pop())); } catch { resolve({ error: `Z3 の準備が途中で終わりました（終了コード ${code}）` }); }
    });
  });
}

function runFile(file, { timeoutMs, maxStates, z3 }) {
  return new Promise((resolve) => {
    const calls = [];
    const problems = [];
    let finished = false;
    let stopped = false;
    let errors = '';
    // stdin and stdout of the model are not ours to answer or print; what it writes to stderr explains a crash.
    const child = spawn(process.execPath, [path.join(__dirname, 'run-model.js'), file, String(Math.max(1000, timeoutMs - MARGIN_MS)), String(maxStates)], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true,
    });
    let timer = null;
    let left = timeoutMs;
    let since = 0;
    const start = () => {
      since = Date.now();
      timer = setTimeout(() => { stopped = true; child.kill('SIGKILL'); }, left);
    };
    const pause = () => { clearTimeout(timer); left -= Date.now() - since; };
    start();
    child.stderr.on('data', (part) => { errors = `${errors}${part}`.slice(-2000); });
    child.on('message', async (message) => {
      if (message.type === 'names') for (const item of message.calls) calls.push({ ...item, waiting: true });
      if (message.type === 'result') calls[message.i] = { kind: calls[message.i].kind, name: calls[message.i].name, ...message.result };
      if (message.type === 'problem') problems.push(message.message);
      if (message.type === 'done') finished = true;
      if (message.type === 'z3') {
        pause(); // fetching Z3 the first time is not the model's time
        const answer = await z3();
        if (child.connected) { child.send(answer, () => {}); start(); }
      }
    });
    child.on('error', (error) => problems.push(`検査を始められません: ${error.message}`));
    // The last messages can arrive after the process has gone: wait for the channel to be read to its end as well.
    let exit;
    const over = () => { if (exit !== undefined && !child.connected) end(exit); };
    child.on('disconnect', over);
    child.on('close', (code) => { exit = code; over(); });
    const end = (code) => {
      clearTimeout(timer);
      if (!finished && !stopped && !problems.length) problems.push(`検査が途中で終わりました（終了コード ${code}）${errors.trim() ? `: ${errors.trim().split(/\r?\n/).slice(0, 3).join(' / ')}` : ''}`);
      if (stopped && !calls.length) problems.push(`${timeoutMs / 1000} 秒で打ち切りました`);
      resolve({
        problems,
        calls: calls.map((item) => (item.waiting
          ? { kind: item.kind, name: item.name, rules: [{ name: '（すべての決まり）', verdict: stopped ? 'unknown' : 'error', detail: stopped ? `${timeoutMs / 1000} 秒で打ち切り` : '調べていません', teeth: [] }], problems: [], covered: null, measure: '', scope: '', notCovered: '', ms: 0 }
          : { notes: [], ...item })),
      });
    };
  });
}

/** `<folder>/*.mjs` as PowerShell and cmd hand it over: the files it stands for (a pattern in the file name only). */
function expand(file) {
  const [dir, name] = [path.dirname(file), path.basename(file)];
  if (!name.includes('*') || fs.existsSync(file)) return [file];
  const re = new RegExp(`^${name.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  const found = fs.existsSync(dir) ? fs.readdirSync(dir).filter((entry) => re.test(entry)).sort() : [];
  if (!found.length) throw new Error(`合うファイルがありません: ${file}`);
  return found.map((entry) => path.join(dir, entry));
}

/**
 * Check the model files. Returns { exitCode, files, lines }. `z3` (tests): replaces the installer; resolves to
 * { dir } or { error }.
 */
async function verifyDesign(paths, { cwd = process.cwd(), z3, ...limits } = {}) {
  const { timeoutMs, maxStates, parallel } = { ...LIMITS, ...limits };
  const { version } = require('../../package.json');
  const models = [...new Set(paths.flatMap((p) => expand(path.resolve(cwd, String(p)))))];
  if (!models.length) throw new Error('模型のファイルを指定してください');
  for (const file of models) {
    if (path.extname(file) !== '.mjs') throw new Error(`模型は .mjs で書きます: ${file}`);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`ファイルがありません: ${file}`);
  }
  const outputs = (file) => ['.result.json', '.result.md'].map((ext) => `${file.slice(0, -'.mjs'.length)}${ext}`);
  // An earlier result must not stand for a run that does not finish.
  for (const file of models) for (const out of outputs(file)) fs.rmSync(out, { force: true });

  let place = null;
  const getZ3 = () => { place ||= (z3 ? z3() : runJson(path.join(__dirname, 'z3-cache.js'))); return place; };
  const files = new Array(models.length);
  const queue = models.map((file, i) => ({ file, i }));
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const started = Date.now();
      const sha256 = crypto.createHash('sha256').update(fs.readFileSync(job.file)).digest('hex');
      const run = await runFile(job.file, { timeoutMs, maxStates, z3: getZ3 });
      const result = { model: path.basename(job.file), version, sha256, ms: Date.now() - started, ...run };
      result.code = fileCode(result);
      files[job.i] = result;
      const [json, md] = outputs(job.file);
      fs.writeFileSync(json, `${JSON.stringify(result, null, 2)}\n`);
      fs.writeFileSync(md, toMarkdown(result));
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(parallel, models.length) }, worker));
  } finally {
    const used = place && await place;
    if (used && used.temporary) drop(used.dir);
  }
  const code = exitCode(files);
  const summary = { 0: 'すべての決まりが成り立ちます（書いた範囲と前提の中で）', 1: '違反があります。設計を直してください', 2: '合格ではありません。未確認の決まりか、検査の誤りがあります' }[code];
  return { exitCode: code, files, lines: [...files.map(toText), `verify-design: ${summary}`] };
}

module.exports = { verifyDesign, LIMITS };
