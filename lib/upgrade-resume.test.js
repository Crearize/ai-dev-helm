'use strict';

// 3.11.1 (#279): an upgrade that stops half way and is run again, and a release's line the product changes after the
// upgrade. The cases are the ones the design's model counted (upgrade.mjs), on the harness's real documents: the "old
// release" is this package at 3.5.99 with sections left out (SECTION files) or lines reworded (LINES files).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const blocks = require('./managed-blocks');

const ROOT = path.resolve(__dirname, '..');
const OLD_VERSION = '3.5.99';
const ALL_TOOLS = 'claude-code,codex,cursor';
const BOM = '\uFEFF';
const CHANGES = ['writeFileSync', 'appendFileSync', 'copyFileSync', 'symlinkSync', 'renameSync', 'unlinkSync', 'rmdirSync', 'rmSync', 'mkdirSync'];

let workspace;
let oldPackage;
let runUpgrade;
let merge3;
let count = 0;

const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8').replace(/\r\n/g, '\n');
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const edit = (dir, rel, fn) => write(dir, rel, fn(read(dir, rel)));
const upgrade = (dir, opts = {}) => runUpgrade({ dir, baseDir: oldPackage, ...opts });
const verify = (dir) => upgrade(dir, { mode: 'verify' });
function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
}

/** The place of a section `## x` with a blank line before it and at its end, or null: [the heading, the next heading]. */
function sectionOf(lines) {
  let fence = false;
  const heads = lines.flatMap((line, i) => { if (/^```/.test(line)) fence = !fence; return !fence && /^## /.test(line) ? [i] : []; });
  for (let n = 1; n < heads.length - 1; n += 1) if (lines[heads[n] - 1] === '' && lines[heads[n + 1] - 1] === '' && lines[heads[n] - 2]) return [heads[n], heads[n + 1]];
  return null;
}
const without = (text) => { const lines = text.split('\n'); const [from, to] = sectionOf(lines); return [...lines.slice(0, from), ...lines.slice(to)].join('\n'); };
/** The product's line just above the section's blank line: merged twice, git puts the section there twice. */
const OWN = 'PRODUCT LINE 製品の一文';
function withOwn(text, heading) {
  const lines = text.split('\n');
  const at = lines.indexOf(heading);
  return [...lines.slice(0, at - 1), OWN, ...lines.slice(at - 1)].join('\n');
}

/** Two lines of a text a release rewords, far apart: the first was two lines. */
function spotsOf(lines) {
  const plain = (i) => lines[i] && /^[^\s#`|-]/.test(lines[i]) && lines.indexOf(lines[i]) === lines.lastIndexOf(lines[i]);
  const all = lines.map((_, i) => i).filter((i) => i > 8 && plain(i));
  const [a, b] = [all[0], all.at(-1)];
  return all.length > 1 && b - a > 12 ? [a, b] : null;
}
const OLD_A = ['OLD A1 (two lines before the release)', 'OLD A2 (the second)'];
const OLD_B = 'OLD B (one line)';
const reworded = (text, { a = OLD_A, b = [OLD_B] } = {}) => {
  const lines = text.split('\n');
  const [i, j] = spotsOf(lines);
  return [...lines.slice(0, i), ...(a || [lines[i]]), ...lines.slice(i + 1, j), ...(b || [lines[j]]), ...lines.slice(j + 1)].join('\n');
};

/** The documents of the package, by their place in a product. */
function documents(pkg) {
  const out = new Map();
  const walk = (from, to) => {
    for (const entry of fs.readdirSync(path.join(pkg, from), { withFileTypes: true })) {
      if (entry.isDirectory()) walk(`${from}/${entry.name}`, `${to}/${entry.name}`);
      else if (entry.name.endsWith('.md')) out.set(`${to}/${entry.name}`, `${from}/${entry.name}`);
    }
  };
  walk('shared/documents', 'documents/development');
  walk('skills/project', 'skills/project');
  const { DEFAULT_SEED, DEFAULT_OWNED, globRe } = require('./upgrade');
  for (const rel of out.keys()) if ([...DEFAULT_SEED, ...DEFAULT_OWNED].some((d) => globRe(d.path).test(rel))) out.delete(rel);
  return out;
}

const SECTION = []; // [the product's path, the heading the release adds]
const LINES = []; // the product's paths
let BLOCK_HEADING;

beforeAll(() => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'helm-upgrade-resume-')));
  process.env.AI_DEV_HELM_CACHE_DIR = path.join(workspace, 'cache');
  ({ runUpgrade, merge3 } = require('./upgrade'));
  oldPackage = path.join(workspace, 'old', 'package');
  for (const entry of ['bin', 'lib', 'skills', 'stacks', 'shared', 'templates', 'configs', 'package.json']) {
    fs.cpSync(path.join(ROOT, entry), path.join(oldPackage, entry), { recursive: true, filter: (src) => !/\.test\.js$/.test(src) });
  }
  edit(oldPackage, 'package.json', (text) => JSON.stringify({ ...JSON.parse(text), version: OLD_VERSION }, null, 2));
  for (const [rel, source] of documents(oldPackage)) {
    const text = read(oldPackage, source);
    const lines = text.split('\n');
    const section = sectionOf(lines);
    if (section && SECTION.length < 12 && (SECTION.length < 6 || rel.startsWith('skills/'))) {
      SECTION.push([rel, lines[section[0]]]);
      write(oldPackage, source, without(text));
    } else if (spotsOf(lines)) {
      LINES.push(rel);
      write(oldPackage, source, reworded(text));
    }
  }
  // The managed blocks: a section the release adds to one, two lines it rewords in another.
  for (const file of ['CLAUDE.md', 'AGENTS.md']) {
    edit(oldPackage, `templates/${file}.template`, (text) => {
      const harness = blocks.findBlocks(text).blocks.harness;
      BLOCK_HEADING = harness.body.split('\n')[sectionOf(harness.body.split('\n'))[0]];
      const out = text.replace(harness.body, () => without(harness.body));
      const refs = blocks.findBlocks(out).blocks.refs;
      return out.replace(refs.body, () => rewordedRefs(refs.body));
    });
  }
}, 120000);

const refLines = (body) => body.split('\n').map((line, i) => [line, i]).filter(([line]) => line.trim()).map(([, i]) => i);
function rewordedRefs(body) {
  const lines = body.split('\n');
  const at = refLines(body).at(-1);
  lines[at] = OLD_B;
  return lines.join('\n');
}

afterAll(() => {
  delete process.env.AI_DEV_HELM_CACHE_DIR;
  fs.rmSync(workspace, { recursive: true, force: true });
}, 120000);

/** A product installed by the old release; `own` is what the product changed before it was committed. */
function product(name, own = () => {}) {
  const dir = path.join(workspace, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  const r = spawnSync(process.execPath, [path.join(oldPackage, 'bin', 'cli.js'), 'init', '--project-name', 'Demo', '--tools', ALL_TOOLS, '--stacks', '', '--skills', 'all'], {
    cwd: dir, encoding: 'utf8', input: '', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') },
  });
  if (r.status !== 0) throw new Error(r.stderr + r.stdout);
  for (const tool of ['.claude', '.codex', '.cursor', '.agents']) fs.rmSync(path.join(dir, tool, 'skills'), { recursive: true, force: true });
  own(dir);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'the product');
  return dir;
}
/** A copy of a product, with the whole-folder skill link of 3.9.0 and earlier. */
function copyOf(from) {
  const dir = path.join(workspace, `copy-${count += 1}`);
  fs.cpSync(from, dir, { recursive: true });
  fs.symlinkSync(path.join(dir, 'skills'), path.join(dir, '.claude', 'skills'), 'junction');
  return dir;
}
/** Every file and link of a product but the time in the manifest. */
function snapshot(dir, from = dir, out = {}) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const file = path.join(from, entry.name);
    const rel = path.relative(dir, file).replace(/\\/g, '/');
    if (rel === '.git') continue;
    if (fs.lstatSync(file).isSymbolicLink()) out[rel] = `link to ${path.relative(dir, fs.readlinkSync(file))}`;
    else if (entry.isDirectory()) snapshot(dir, file, out);
    else out[rel] = fs.readFileSync(file, 'utf8').replace(/"appliedAt": "[^"]+"/, '');
  }
  return out;
}
/** Runs `fn` until its `stop`-th change inside `dir`, and refuses every later one: what an ended process leaves. */
function stoppedAt(stop, dir, fn) {
  let n = 0;
  const spies = CHANGES.map((name) => {
    const real = fs[name];
    return vi.spyOn(fs, name).mockImplementation((...args) => {
      const target = path.resolve(String(name === 'copyFileSync' || name === 'symlinkSync' ? args[1] : args[0]));
      if (target.startsWith(dir + path.sep)) { n += 1; if (n >= stop) throw Object.assign(new Error('stopped'), { code: 'ESTOP' }); }
      return real(...args);
    });
  });
  try { fn(); } catch (error) { if (!/stopped/.test(error.message)) throw error; } finally { spies.forEach((spy) => spy.mockRestore()); }
  return n;
}

describe('an upgrade that stops and is run again', () => {
  let source;
  beforeAll(() => {
    source = product('source', (dir) => {
      for (const [rel, heading] of SECTION) {
        // As the product's copy has no section yet, its line goes above the blank line before the section after it.
        const release = fs.readFileSync(path.join(ROOT, documents(ROOT).get(rel)), 'utf8').replace(/\r\n/g, '\n').split('\n');
        const after = release[sectionOf(release)[1]];
        expect(release[sectionOf(release)[0]]).toBe(heading);
        edit(dir, rel, (text) => withOwn(text, after));
      }
      // One document with a block of the product's own (its own way through the merge).
      const [localDoc] = SECTION.find(([rel]) => rel.startsWith('documents/'));
      edit(dir, localDoc, (text) => `${text.trimEnd()}\n\n<!-- ai-dev-helm:local:start -->\nPRODUCT LOCAL\n<!-- ai-dev-helm:local:end -->\n`);
      for (const file of ['CLAUDE.md', 'AGENTS.md']) {
        edit(dir, file, (text) => {
          const body = blocks.findBlocks(text).blocks.harness.body;
          const release = blocks.findBlocks(read(ROOT, `templates/${file}.template`)).blocks.harness.body.split('\n');
          return `${text.replace(body, () => withOwn(body, release[sectionOf(release)[1]])).trimEnd()}\n\n## PRODUCT SECTION\n`;
        });
      }
      edit(dir, '.codex/config.toml', (text) => `# PRODUCT COMMENT\n${text.replace('gpt-6.2-sol', 'gpt-6.1-sol')}`);
      edit(dir, '.codex/agents/helm-reviewer.toml', (text) => `# PRODUCT ROLE\n${text}`);
      write(dir, 'skills/README.md', 'the product\'s\n');
      write(dir, 'skills/notes/a.md', 'no skill\n');
    });
  }, 120000);

  test('the cases are real: merged a second time, a section comes twice or conflicts', () => {
    const twice = SECTION.filter(([rel]) => {
      const text = (root) => read(root, documents(root).get(rel));
      const once = merge3(text(oldPackage), read(source, rel).split('\n\n<!-- ai-dev-helm:local')[0].trimEnd() + '\n', text(ROOT));
      const again = merge3(text(oldPackage), once.text, text(ROOT));
      return once.clean && (!again.clean || again.text !== once.text);
    });
    expect(twice.length).toBeGreaterThan(2);
  });

  test('stopped before any write, the next run ends as one run does, with the product\'s text in it once', () => {
    const control = copyOf(source);
    let whole;
    const total = stoppedAt(Infinity, control, () => { whole = upgrade(control); });
    expect(whole.exitCode, whole.lines.join('\n')).toBe(0);
    const want = snapshot(control);
    for (const [rel, heading] of SECTION) {
      expect(want[rel].split(OWN), rel).toHaveLength(2);
      expect(want[rel].split('\n').filter((line) => line === heading), rel).toHaveLength(1);
    }
    for (const file of ['CLAUDE.md', 'AGENTS.md']) {
      expect(want[file].split(OWN), file).toHaveLength(2);
      expect(want[file].split('\n').filter((line) => line === BLOCK_HEADING), file).toHaveLength(1);
    }
    expect(Object.values(want).join('\n')).toContain('PRODUCT LOCAL');
    expect(want['.codex/config.toml']).toMatch(/^# PRODUCT COMMENT\n/);

    // Every write would take minutes: one among the documents, and one among the links, which come after every file but the manifest.
    const links = total - 6;
    for (const stop of [Math.round(total * 0.4), links]) {
      const dir = copyOf(source);
      stoppedAt(stop, dir, () => upgrade(dir));
      expect(snapshot(dir), `stopped at ${stop} of ${total}`).not.toEqual(want);
      const again = upgrade(dir);
      expect(again.exitCode, `stopped at ${stop} of ${total}: ${again.lines.join('\n')}`).toBe(0);
      expect(snapshot(dir), `stopped at ${stop} of ${total}`).toEqual(want);
      if (stop === links) {
        // Every file was written, and only the record was not: what holds the release is said to be kept.
        const kept = again.record.actions.filter((a) => /kept \(already holds the release\)$/.test(a.action)).map((a) => a.path);
        expect(kept).toEqual(expect.arrayContaining([...SECTION.map(([rel]) => rel), 'CLAUDE.md', 'AGENTS.md']));
        expect(again.lines.join('\n')).toMatch(/Retained product differences \(\d+\)[^]*block harness kept \(already holds the release\): CLAUDE\.md/);
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);

  test('the product\'s own role file is told, and counted apart', () => {
    const dir = copyOf(source);
    const result = upgrade(dir);
    expect(result.record.warnings).toContain('Preserved customized managed role file: helm-reviewer.toml');
    for (const { record, lines, exitCode } of [result, verify(dir)]) {
      expect(exitCode).toBe(0);
      expect(record.verdict.kept).toEqual(['.codex/agents/helm-reviewer.toml']);
      expect(record.verdict.match).not.toContain('.codex/agents/helm-reviewer.toml');
      expect(lines.join('\n')).toMatch(/Verify: .* 0 not installed, 1 the product's own\n/);
    }
    expect(read(dir, '.codex/agents/helm-reviewer.toml')).toMatch(/^# PRODUCT ROLE\n/);
  }, 60000);

  test('the old link a stopped move left is told by --plan and --verify, and removed by the run', () => {
    const dir = copyOf(source);
    upgrade(dir);
    const left = '.claude/skills.previous-01234567-89ab-cdef-0123-456789abcdef';
    fs.symlinkSync(path.join(dir, 'skills'), path.join(dir, left), 'junction');
    for (const mode of ['plan', 'verify']) {
      const result = upgrade(dir, { mode });
      expect(result.exitCode, mode).toBe(0);
      expect(result.record.warnings.join('\n'), mode).toContain(`${left}: the old skill link`);
      expect(fs.existsSync(path.join(dir, left)), mode).toBe(true);
    }
    expect(upgrade(dir).record.actions).toContainEqual({ action: 'removed (the old skill link, left by a stopped run)', path: left });
    expect(fs.existsSync(path.join(dir, left))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'skills/README.md'))).toBe(true);
  }, 60000);

  test('a byte order mark in each JSON file stops nothing and stays', () => {
    const files = ['.ai-dev-helm.json', '.claude/settings.json', '.codex/hooks.json', '.cursor/hooks.json'];
    const dir = copyOf(source);
    for (const rel of files) edit(dir, rel, (text) => BOM + text);
    const result = upgrade(dir);
    expect(result.record.verdict.missing.map((m) => m.path), result.lines.join('\n')).toEqual(['.codex/hooks.json']);
    expect(result.record.warnings.join('\n')).toMatch(/\.codex\/hooks\.json starts with a byte order mark: Codex cannot read it/);
    const once = snapshot(dir);
    for (const rel of files) expect(once[rel].startsWith(`${BOM}{`), rel).toBe(true);
    // The harness reads past the mark, and Codex does not: what it would run none of is not installed.
    const judged = verify(dir);
    expect(judged.record.verdict.missing.map((m) => m.path)).toEqual(['.codex/hooks.json']);
    expect(judged.lines.join('\n')).toMatch(/NOT INSTALLED: \.codex\/hooks\.json \(starts with a byte order mark/);
    const { checkInstall } = require('./hook-selftest');
    expect(checkInstall(dir).filter((line) => /byte order mark/.test(line))).toEqual([expect.stringMatching(/^FAIL install: \.codex\/hooks\.json /)]);
    upgrade(dir);
    expect(snapshot(dir)).toEqual(once);
    edit(dir, '.codex/hooks.json', (text) => text.replace(BOM, ''));
    expect(verify(dir).exitCode).toBe(0);
    expect(checkInstall(dir).filter((line) => /byte order mark/.test(line))).toEqual([]);
  }, 60000);

  test('JSON that is not UTF-8 is told, and its bytes stay beside it', () => {
    const dir = copyOf(source);
    const settings = path.join(dir, '.claude/settings.json');
    // The same, but for the one comment in Shift_JIS.
    const copies = () => fs.readdirSync(path.join(dir, '.claude')).filter((name) => /^settings\.json\.backup\.\d+$/.test(name));
    const before = copies();
    const bytes = Buffer.concat([Buffer.from('{ "note": "'), Buffer.from([0x93, 0xfa, 0x96, 0x7b]), Buffer.from('" }\n')]);
    fs.writeFileSync(settings, bytes);
    git(dir, 'init', '-q');
    git(dir, 'add', '.claude/settings.json');
    for (const mode of ['plan', 'apply']) {
      const told = upgrade(dir, { mode }).record.warnings.filter((w) => /is not UTF-8/.test(w));
      expect(told, mode).toEqual([expect.stringMatching(mode === 'plan' ? /^ACTION REQUIRED: \.claude\/settings\.json .*would be lost/ : /^ACTION REQUIRED: \.claude\/settings\.json .*were lost/)]);
    }
    const added = copies().filter((name) => !before.includes(name));
    expect(added).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, '.claude', added[0]))).toEqual(bytes);
    expect(upgrade(dir).record.warnings.join('\n')).not.toMatch(/is not UTF-8/);
  }, 60000);

  test('a file that has to be edited by hand is counted apart, not as up to date', () => {
    const dir = copyOf(source);
    upgrade(dir);
    write(dir, '.codex/config.toml', 'agents = { max_threads = 2 }\n');
    fs.writeFileSync(path.join(dir, '.gitignore'), Buffer.from('node_modules\r\n', 'utf16le'));
    const { record, exitCode } = verify(dir);
    expect(exitCode).toBe(0);
    expect(record.verdict.kept).toEqual(expect.arrayContaining(['.codex/config.toml', '.gitignore']));
    for (const rel of ['.codex/config.toml', '.gitignore']) expect(record.verdict.match).not.toContain(rel);
    write(dir, '.codex/config.toml', 'agents = \n');
    expect(verify(dir).record.verdict.kept).toContain('.codex/config.toml');
  }, 60000);

  test('broken JSON is named by its place in the product, without a copy that does not exist', () => {
    const dir = copyOf(source);
    write(dir, '.claude/settings.json', '{ "a": ');
    for (const mode of ['apply', 'verify']) {
      let message = '';
      try { upgrade(dir, { mode }); } catch (error) { message = error.message; }
      expect(message, mode).toMatch(/^Failed to parse \.claude[\\/]settings\.json: /);
      expect(message, mode).not.toMatch(/Backup:|ai-dev-helm-(upgrade|verify)/);
    }
  }, 60000);
});

describe('a line of the release the product changes after the upgrade', () => {
  let done;
  beforeAll(() => {
    done = product('done');
    expect(upgrade(done).exitCode).toBe(0);
  }, 120000);
  const manifest = (dir) => JSON.parse(read(dir, '.ai-dev-helm.json'));
  const release = (rel) => read(ROOT, documents(ROOT).get(rel));
  const own = (text) => { const lines = text.split('\n'); return [lines[spotsOf(lines)[0]], lines[spotsOf(lines)[1]]]; };
  const FAR = `\n${OWN}\n`;

  // edit × how much of the release is in the file: [edit, state, text from the release's text, holds all, no change of it].
  const OURS = ' (ours)';
  const EDITS = ['none', 'far from the release\'s lines', 'in a line the release changed'];
  const STATES = {
    'all of it': (t, e) => (e === 2 ? t.replace(own(t)[0], (l) => l + OURS) : t),
    'one place back to the old': (t, e) => { const b = reworded(t, { a: null }); return e === 2 ? b.replace(own(t)[0], (l) => l + OURS) : b; },
    'part of the edited place back to the old': (t, e) => reworded(t, { a: [own(t)[0] + (e === 2 ? OURS : ''), OLD_A[1]], b: null }),
    'all back to the old': (t, e) => reworded(t, { a: e === 2 ? [OLD_A[0] + OURS, OLD_A[1]] : OLD_A }),
    'all back to the old, and every line of it reworded': (t) => reworded(t, { a: OLD_A.map((l) => l + OURS), b: [OLD_B + OURS] }),
    'the release\'s lines taken out': (t) => reworded(t, { a: [], b: [] }),
  };
  const cases = () => {
    const files = LINES.filter((rel) => !/SKILL\.md$/.test(rel) || rel.startsWith('skills/'));
    const table = EDITS.flatMap((name, e) => Object.keys(STATES).map((state) => ({ name, e, state })));
    expect(files.length).toBeGreaterThan(table.length);
    // FAR goes to the end of the file, so those cases take the files whose last place is not there too.
    const distant = (rel) => { const lines = release(rel).split('\n'); return lines.length - spotsOf(lines)[1] > 8; };
    const take = (c) => files.splice(files.findIndex((rel) => distant(rel) === (c.e === 1)), 1)[0];
    return [...table.map((c) => { const rel = take(c); return { ...c, rel, text: STATES[c.state](release(rel), c.e) + (c.e === 1 ? FAR : '') }; }), { name: 'none', e: 0, state: 'missing', rel: files[0], text: null }];
  };
  const put = (dir, list) => { for (const c of list) { if (c.text === null) fs.rmSync(path.join(dir, c.rel), { force: true }); else write(dir, c.rel, c.text); } };
  const copy = () => { const dir = path.join(workspace, `done-${count += 1}`); fs.cpSync(done, dir, { recursive: true, filter: (src) => !/[\\/]\.(claude|codex|agents|cursor)[\\/]skills$/.test(src) }); require('./link-skills').linkSkills({ dir }); return dir; };
  const missing = (result) => result.record.verdict.missing.map((m) => m.path);

  test('--verify passes the release with the product\'s own lines, and only what a person recorded beyond that', () => {
    const dir = copy();
    const list = cases();
    put(dir, list);
    const holds = (c) => c.state === 'all of it' && c.e !== 2;
    const refused = (c) => /^(all back to the old|the release's lines taken out)/.test(c.state) || c.state === 'missing';

    // Nobody has said anything yet: a place that lacks the release is never called installed.
    const first = verify(dir);
    expect(first.exitCode).toBe(1);
    expect(missing(first).sort()).toEqual(list.filter((c) => !holds(c)).map((c) => c.rel).sort());
    const out = first.lines.join('\n');
    for (const c of list) expect(out.includes(`upgrade --resolve ${c.rel})`), JSON.stringify([c.name, c.state])).toBe(!holds(c) && !refused(c));

    // What is the old release, whole or under the product's edit, is refused, and what holds the release needs no record.
    const told = list.filter((c) => !holds(c) && !refused(c)).map((c) => c.rel);
    let message = '';
    try { upgrade(dir, { resolve: list.map((c) => c.rel) }); } catch (error) { message = error.message; }
    for (const c of list) {
      const says = message.split('; ').find((part) => part.startsWith(`${c.rel} `)) || '';
      const want = holds(c) || c.state === 'missing' ? /is not pending .*there is nothing to record/ : !refused(c) ? /^$/ : c.e === 0 && c.state === 'all back to the old' ? /is the old release's text/ : /holds none of the release's changes/;
      expect(says, JSON.stringify([c.name, c.state])).toMatch(want);
    }
    expect(message).toMatch(new RegExp(`nothing was resolved; ${told.length} of ${list.length} passed`));
    expect(upgrade(dir, { resolve: told }).lines.slice(0, told.length)).toEqual(told.map((rel) => `resolved: ${rel}`));
    const second = verify(dir);
    expect(missing(second).sort()).toEqual(list.filter(refused).map((c) => c.rel).sort());
    expect(second.record.verdict.resolved.sort()).toEqual(told.sort());
    expect(second.lines.join('\n')).toMatch(/resolved by hand \(upgrade --resolve; review these in the update PR\): /);

    // The record holds for what was recorded: the file back to the old release, or emptied, fails again.
    const [back, emptied] = told;
    write(dir, back, reworded(release(back)));
    write(dir, emptied, '\n');
    expect(missing(verify(dir))).toEqual(expect.arrayContaining([back, emptied]));
    // A record of another release is not one of this one.
    put(dir, list);
    const m = manifest(dir);
    write(dir, '.ai-dev-helm.json', JSON.stringify({ ...m, resolved: m.resolved.map((r) => ({ ...r, version: OLD_VERSION })) }));
    expect(missing(verify(dir)).sort()).toEqual(missing(first).sort());
  }, 120000);

  test('a place where the release only took a line out', () => {
    const { notAnEdit } = require('./upgrade');
    const text = (...lines) => `${['# Title', '', ...lines, '', 'the end'].join('\n')}\n`;
    const [above, gone, below] = ['the line above it', 'a line the release took out', 'the line below it'];
    const judge = (...lines) => notAnEdit({ base: text(above, gone, below), next: text(above, below), text: text(...lines) });
    const none = /holds none of the release's changes/;
    expect(judge(`${above}${OURS}`, gone, below)).toMatch(none);
    expect(judge(`${above}${OURS}`, gone + OURS, below)).toMatch(none);
    expect(judge(`${above}${OURS}`, below)).toBeNull();
    expect(judge(`${above}${OURS}`, 'quite another sentence', below)).toBeNull();
  });

  test('a recorded document back to the old release fails again, also with a block of the product\'s own in it', () => {
    const dir = copy();
    const doc = [...documents(ROOT).keys()].find((rel) => rel.startsWith('documents/') && !rel.endsWith('README.md') && LINES.includes(rel));
    expect(doc).toBeDefined();
    write(dir, doc, STATES['all of it'](release(doc), 2));
    upgrade(dir, { resolve: [doc] });
    expect(missing(verify(dir))).toEqual([]);
    write(dir, doc, `${reworded(release(doc)).trimEnd()}\n\n<!-- ai-dev-helm:local:start -->\nours\n<!-- ai-dev-helm:local:end -->\n`);
    expect(missing(verify(dir))).toEqual([doc]);
  }, 60000);

  test('before the upgrade is recorded, nothing is accepted', () => {
    const dir = copy();
    const list = cases().filter((c) => c.text !== null);
    put(dir, list);
    write(dir, '.ai-dev-helm.json', JSON.stringify({ ...manifest(dir), version: OLD_VERSION, upgradedFrom: undefined }));
    const result = verify(dir);
    expect(result.lines.join('\n')).not.toContain('upgrade --resolve');
    expect(missing(result)).toEqual(expect.arrayContaining(list.filter((c) => c.state !== 'all of it' || c.e === 2).map((c) => c.rel)));
    expect(() => upgrade(dir, { resolve: [list.find((c) => c.e === 2).rel] })).toThrow(/is at 3\.5\.99, not at this release .*run upgrade first/);
  }, 60000);

  test('half a merge, and a list with one that fails, record nothing', () => {
    const dir = copy();
    const [good, half, empty] = LINES;
    write(dir, good, STATES['all of it'](release(good), 2));
    write(dir, half, STATES['all of it'](release(half), 2).replace(own(release(half))[1], (l) => `<<<<<<< product\n${l}\n=======\n${OLD_B}\n>>>>>>> release`));
    write(dir, empty, '\n');
    const before = read(dir, '.ai-dev-helm.json');
    expect(() => upgrade(dir, { resolve: [half] })).toThrow(/still has conflict markers/);
    expect(() => upgrade(dir, { resolve: [empty] })).toThrow(/is empty/);
    expect(() => upgrade(dir, { resolve: [good, half] })).toThrow(/nothing was resolved; 1 of 2 passed/);
    expect(read(dir, '.ai-dev-helm.json')).toBe(before);
    // The same file named in two ways is one record.
    upgrade(dir, { resolve: [good, good.replace(/\//g, '\\')] });
    expect(manifest(dir).resolved).toEqual([{ path: good, version: manifest(dir).version, conflict: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
  }, 60000);

  test('the old release beside a line the product already had from the new one is refused', () => {
    const dir = copy();
    write(dir, LINES[0], `${own(release(LINES[0]))[0]}\n\n${reworded(release(LINES[0]))}`);
    expect(() => upgrade(dir, { resolve: [LINES[0]] })).toThrow(/holds none of the release's changes/);
  }, 60000);

  test('a file whose conflict nobody resolved stays pending, also with both texts in it', () => {
    const dir = copy();
    const rel = LINES[0];
    const line = own(release(rel))[1];
    write(dir, rel, release(rel).replace(line, () => `<<<<<<< product\nours\n=======\n${line}\n>>>>>>> release`));
    write(dir, '.ai-dev-helm.json', JSON.stringify({ ...manifest(dir), version: OLD_VERSION, upgradedFrom: undefined, pending: [{ path: rel, baseVersion: OLD_VERSION, conflict: 'a'.repeat(64) }] }));
    const result = upgrade(dir);
    expect(result.exitCode).toBe(1);
    expect(manifest(dir).pending.map((p) => p.path)).toEqual([rel]);
  }, 60000);

  test('a managed block the same way', () => {
    const dir = copy();
    const last = (text, fn) => { const { body } = blocks.findBlocks(text).blocks.refs; const lines = body.split('\n'); const at = refLines(body).at(-1); lines[at] = fn(lines[at]); return text.replace(body, () => lines.join('\n')); };
    edit(dir, 'CLAUDE.md', (text) => last(text, (line) => `${line} (ours)`));
    edit(dir, 'AGENTS.md', (text) => last(text, () => OLD_B));
    expect(missing(verify(dir)).sort()).toEqual(['AGENTS.md#refs', 'CLAUDE.md#refs']);
    expect(upgrade(dir, { resolve: ['CLAUDE.md#refs'] }).lines[0]).toBe('resolved: CLAUDE.md#refs');
    expect(() => upgrade(dir, { resolve: ['AGENTS.md#refs'] })).toThrow(/is the old release's text/);
    const result = verify(dir);
    expect(missing(result)).toEqual(['AGENTS.md#refs']);
    expect(result.record.verdict.resolved).toEqual(['CLAUDE.md#refs']);
    edit(dir, 'CLAUDE.md', (text) => last(text, () => OLD_B));
    expect(missing(verify(dir)).sort()).toEqual(['AGENTS.md#refs', 'CLAUDE.md#refs']);
  }, 60000);
});
