'use strict';

// 3.11.1 (#279): what an install or an update may touch of the product's files - the table the design's model counted
// (small.mjs) run through the real functions, compared byte for byte.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { linkSkills } = require('./link-skills');
const { setupRuntimeHooks, setupCursorHooks, declaredCommand, reviewMatcher } = require('./runtime-hooks');
const { mergeSettings } = require('./merge-settings');
const { ensureGitignoreEntries, writeVersionManifest, upgradeCodexHooksFile, ensureClaudeGateRegistration } = require('./init');
const { addProtectedDenies, applyEnabledPlugins } = require('./workflow');
const { readJsonFile, writeJsonFile, PACKAGE_ROOT } = require('./utils');

const BOM = '\uFEFF';
const ID = '01234567-89ab-cdef-0123-456789abcdef';
let root;
let dir;
let count = 0;
beforeAll(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'helm-install-files-'))); });
beforeEach(() => {
  dir = path.join(root, String(count += 1));
  fs.mkdirSync(dir);
  for (const method of ['log', 'warn']) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const at = (rel) => path.join(dir, ...rel.split('/'));
const write = (rel, content) => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), content); };
const link = (to, rel) => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.symlinkSync(to, at(rel), 'junction'); };
const isLink = (rel) => !!fs.lstatSync(at(rel), { throwIfNoEntry: false })?.isSymbolicLink();
/** Everything under `dir`: bytes of files, targets of links. */
function snapshot(from = dir, out = {}) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const file = path.join(from, entry.name);
    const rel = path.relative(dir, file).replace(/\\/g, '/');
    if (rel === '.git') continue;
    if (fs.lstatSync(file).isSymbolicLink()) out[rel] = `link to ${path.relative(dir, fs.readlinkSync(file))}`;
    else if (entry.isDirectory()) { out[rel] = 'folder'; snapshot(file, out); }
    else out[rel] = fs.readFileSync(file).toString('hex');
  }
  return out;
}

describe('skills/ and the whole-folder link of 3.9.0 and earlier', () => {
  beforeEach(() => {
    execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
    write('skills/project/quality-check/SKILL.md', 'skill');
    write('skills/superpowers/brainstorming/SKILL.md', 'skill');
    write('skills/notes/README.md', 'no skill here');
  });
  const run = (dryRun = false) => linkSkills({ dir, tools: ['claude'], dryRun, manifest: {} });

  for (const dryRun of [false, true]) {
    describe(dryRun ? 'looking only' : 'writing', () => {
      test.each(['README.md', '.DS_Store', 'Thumbs.db'])('a plain file in skills/ (%s) is left alone and stops nothing', (name) => {
        write(`skills/${name}`, 'ours');
        link(at('skills'), '.claude/skills');
        const before = snapshot();
        const result = run(dryRun);
        expect(result.problems).toEqual([]);
        expect(result.exitCode).toBe(0);
        if (dryRun) { expect(snapshot()).toEqual(before); return; }
        expect(fs.readFileSync(at(`skills/${name}`), 'utf8')).toBe('ours');
        expect(fs.existsSync(at(`.claude/skills/${name}`))).toBe(false);
        for (const rel of ['project', 'superpowers', 'quality-check', 'brainstorming', 'notes']) expect(isLink(`.claude/skills/${rel}`), rel).toBe(true);
        expect(run().changes).toEqual([]);
      });

      test('a link in skills/ still stops the move', () => {
        fs.mkdirSync(at('elsewhere'));
        link(at('elsewhere'), 'skills/linked');
        link(at('skills'), '.claude/skills');
        const before = snapshot();
        expect(run(dryRun).problems).toEqual([{ path: 'skills/linked', why: 'cannot migrate a custom skill entry safely' }]);
        expect(snapshot()).toEqual(before);
      });

      test('the link a stopped move left goes; whatever only looks like it stays', () => {
        link(at('skills'), '.claude/skills');
        run();
        const clean = snapshot();
        fs.mkdirSync(at('other/skills'), { recursive: true });
        link(at('other/skills'), `.claude/skills.previous-${ID.replace('0', 'f')}`); // another target
        write(`.claude/skills.previous-${ID.replace('0', 'e')}/own.md`, 'ours'); // a real folder
        link(at('skills'), '.claude/skills.previous-mine'); // another name
        link(at('skills'), `.claude/skills-previous-${ID}`);
        const kept = snapshot();
        link(at('skills'), `.claude/skills.previous-${ID}`);
        const left = snapshot();
        const result = run(dryRun);
        expect(result.exitCode).toBe(0);
        expect(result.setAside).toEqual([{ path: `.claude/skills.previous-${ID}`, removed: !dryRun }]);
        expect(result.lines.join('\n')).toContain(`.claude/skills.previous-${ID}: ${dryRun ? 'still there' : 'removed'}`);
        expect(snapshot()).toEqual(dryRun ? left : kept);
        expect(fs.readFileSync(at('skills/project/quality-check/SKILL.md'), 'utf8')).toBe('skill');
        for (const [rel, was] of Object.entries(clean)) expect(snapshot()[rel], rel).toBe(was);
      });
    });
  }

  test('the left link stays while the move has a problem, and it is told', () => {
    link(at('skills'), `.claude/skills.previous-${ID}`);
    write('.claude/skills/quality-check/SKILL.md', 'the product\'s own');
    const result = run();
    expect(result.exitCode).toBe(1);
    expect(result.setAside).toEqual([{ path: `.claude/skills.previous-${ID}`, removed: false }]);
    expect(linkSkills({ dir, tools: ['claude-code', 'codex'] }).setAside).toEqual(result.setAside); // the next tool has no problem
    expect(isLink(`.claude/skills.previous-${ID}`)).toBe(true);
  });

  test('a move stopped before any of its changes is finished by the next run, as one run does it', () => {
    write('skills/README.md', 'ours');
    link(at('skills'), '.claude/skills');
    const first = dir;
    const fresh = () => {
      dir = path.join(root, String(count += 1));
      fs.cpSync(first, dir, { recursive: true, filter: (src) => path.basename(src) !== '.claude' });
      link(at('skills'), '.claude/skills');
    };
    const CHANGES = ['writeFileSync', 'appendFileSync', 'symlinkSync', 'renameSync', 'unlinkSync', 'rmdirSync', 'rmSync', 'copyFileSync', 'mkdirSync'];
    /** Runs until the `stop`-th change, then refuses every later one too: what the run undoes on an error is not undone. */
    const stopped = (stop) => {
      let n = 0;
      const spies = CHANGES.map((name) => {
        const real = fs[name];
        return vi.spyOn(fs, name).mockImplementation((...args) => { n += 1; if (n >= stop) throw new Error('stopped'); return real(...args); });
      });
      try { run(); } catch { /* stopped */ } finally { spies.forEach((spy) => spy.mockRestore()); }
      return n;
    };
    fresh();
    const total = stopped(Infinity);
    const want = snapshot();
    let left = 0;
    expect(total).toBeGreaterThan(8);
    for (let stop = 1; stop <= total; stop += 1) {
      fresh();
      stopped(stop);
      if (Object.keys(snapshot()).some((rel) => /previous-/.test(rel))) left += 1;
      const again = run();
      expect(again.problems, `stopped at ${stop}`).toEqual([]);
      expect(snapshot(), `stopped at ${stop}`).toEqual(want);
    }
    expect(left).toBeGreaterThan(5);
  });
});

describe('JSON with a byte order mark (Windows PowerShell 5.1 writes one)', () => {
  const template = (name) => path.join(PACKAGE_ROOT, 'templates', name);
  const settings = { permissions: { deny: ['Bash(own)'], allow: [] }, hooks: {} };
  // [file, its content, what reads and writes it]
  const USES = [
    ['.claude/settings.json', settings, (file) => mergeSettings(file, template('settings.json.template'), { backup: false })],
    ['.claude/settings.json', settings, (file) => ensureClaudeGateRegistration(file)],
    ['.claude/settings.json', settings, () => setupRuntimeHooks(dir, 'claude', { copyScripts: false, backup: false })],
    ['.claude/settings.json', settings, (file) => addProtectedDenies(file, { protectedBranches: ['release'] })],
    ['.claude/settings.json', settings, (file) => applyEnabledPlugins(file, { enabledPlugins: { 'x@y': true } })],
    ['.codex/hooks.json', { PreToolUse: [] }, (file) => upgradeCodexHooksFile(file)],
    ['.codex/hooks.json', { hooks: {} }, () => setupRuntimeHooks(dir, 'codex', { copyScripts: false, backup: false })],
    ['.cursor/hooks.json', { version: 1, hooks: {} }, () => setupCursorHooks(dir, { backup: false })],
    ['.ai-dev-helm.json', { own: 1 }, () => writeVersionManifest(dir, { tools: ['codex'], stacks: [], skillScope: 'all', files: {}, projectName: 'Demo' })],
  ];
  const forms = [['', '\n'], [BOM, '\n'], [BOM, '\r\n'], ['', '\r\n']];
  test.each(USES.flatMap(([rel, json, use], i) => forms.map(([bom, eol]) => [`${rel} (${i}) ${bom ? 'BOM' : 'no BOM'} ${eol === '\n' ? 'LF' : 'CRLF'}`, rel, json, use, bom, eol])))('%s is read, and written in the form it had', (_, rel, json, use, bom, eol) => {
    write(rel, bom + `${JSON.stringify(json, null, 2)}\n`.replace(/\n/g, eol));
    const before = fs.readFileSync(at(rel), 'utf8');
    use(at(rel));
    const after = fs.readFileSync(at(rel), 'utf8');
    expect(after).not.toBe(before);
    expect(after.startsWith(BOM)).toBe(bom !== '');
    expect(after.slice(bom.length).startsWith('{')).toBe(true);
    expect(/(^|[^\r])\n/.test(after)).toBe(eol === '\n');
    expect(after.includes('\r\n')).toBe(eol === '\r\n');
    expect(() => readJsonFile(at(rel))).not.toThrow();
  });

  test('a broken file is still an error, which names a copy only when there is one', () => {
    write('.claude/settings.json', `${BOM}{ "a": `);
    const merge = (options) => () => mergeSettings(at('.claude/settings.json'), template('settings.json.template'), options);
    expect(merge({ backup: false })).toThrow(/^Failed to parse .*Check for JSON syntax errors\.$/);
    expect(merge({})).toThrow(/Backup: .*settings\.json\.backup\.\d+$/);
    expect(fs.readdirSync(at('.claude')).filter((f) => f.includes('.backup.'))).toHaveLength(1);
  });

  test('a file that is not UTF-8 is written as before, with a copy of its bytes beside it', () => {
    const bytes = Buffer.concat([Buffer.from('{ "a": "'), Buffer.from([0x90, 0xbb]), Buffer.from('" }')]);
    write('x.json', bytes);
    writeJsonFile(at('x.json'), { a: 1 });
    expect(console.warn.mock.calls.join()).toMatch(/is not UTF-8.*x\.json\.backup\.\d+/);
    expect(readJsonFile(at('x.json'))).toEqual({ a: 1 });
    const copies = fs.readdirSync(dir).filter((f) => f.startsWith('x.json.backup.'));
    expect(copies.map((f) => fs.readFileSync(at(f)).equals(bytes))).toEqual([true]);
  });
});

describe('.gitignore', () => {
  const SJIS = Buffer.from([0x23, 0x20, 0x90, 0xbb, 0x95, 0x69]); // "# 製品" in Shift_JIS
  const NAME = Buffer.from([0x83, 0x8a, 0x83, 0x5c, 0x81, 0x5b, 0x83, 0x58, 0x2f]); // "リソース/", whose 0x5c is a backslash
  const join = (...parts) => Buffer.concat(parts.map((part) => (typeof part === 'string' ? Buffer.from(part, 'utf8') : part)));
  const LEGACY = 'reports/mutation/';

  test.each([
    ['Shift_JIS, LF', join(SJIS, '\n', NAME, '\nnode_modules/\n'), '\n'],
    ['Shift_JIS, CRLF', join(SJIS, '\r\n', NAME, '\r\nnode_modules/\r\n'), '\r\n'],
    ['Shift_JIS without a last line break', join(SJIS, '\n', NAME), '\n'],
    ['Shift_JIS beside a line earlier releases wrote', join(SJIS, `\n${LEGACY}\n`), '\n'],
  ])('%s: the product\'s bytes stay, and the missing lines go to the end', (_, before, eol) => {
    write('.gitignore', before);
    expect(ensureGitignoreEntries(dir)).toBeUndefined();
    const after = fs.readFileSync(at('.gitignore'));
    expect(after.subarray(0, before.length).equals(before)).toBe(true);
    const added = after.subarray(before.length).toString('latin1');
    expect(added).toContain(`${eol}.quality-check-passed${eol}`);
    expect(added.endsWith(eol)).toBe(true);
    ensureGitignoreEntries(dir);
    expect(fs.readFileSync(at('.gitignore')).equals(after)).toBe(true);
  });

  test('UTF-8 is as before: Japanese and a byte order mark stay, a line earlier releases wrote goes', () => {
    write('.gitignore', `${BOM}# 製品\r\n${LEGACY}\r\n秘密/\r\n`);
    ensureGitignoreEntries(dir);
    const after = fs.readFileSync(at('.gitignore'), 'utf8');
    expect(after.startsWith(`${BOM}# 製品\r\n秘密/\r\n`)).toBe(true);
    expect(after.split('\r\n')).not.toContain(LEGACY);
    expect(/(^|[^\r])\n/.test(after)).toBe(false);
  });

  test('an entry on the first line after a byte order mark is not added again', () => {
    write('.gitignore', `${BOM}.quality-check-passed\n`);
    ensureGitignoreEntries(dir);
    expect(fs.readFileSync(at('.gitignore'), 'utf8').match(/^\uFEFF?\.quality-check-passed$/gm)).toHaveLength(1);
  });

  test('UTF-16 is left as it is, and told', () => {
    const before = Buffer.from(`${BOM}node_modules/\r\n`, 'utf16le');
    write('.gitignore', before);
    expect(ensureGitignoreEntries(dir)).toMatch(/ACTION REQUIRED: \.gitignore .*Save it as UTF-8/);
    expect(fs.readFileSync(at('.gitignore')).equals(before)).toBe(true);
  });
});

describe('Codex\'s review-budget registration with reviewBudgetScript declared', () => {
  const OLD = '^(Agent|Task|spawn_agent|followup_task|send_message|send_input|resume_agent)$';
  const REL = 'scripts/budget.cjs';
  const command = declaredCommand('codex', 'review-budget.cjs', REL);
  const hook = (over = {}) => ({ type: 'command', command, timeout: 30, ...over });
  const setup = (group) => {
    write('.ai-dev-helm.json', JSON.stringify({ reviewBudgetScript: REL }));
    write('.codex/hooks.json', JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'node own.cjs' }] }, group], PostToolUse: [group] } }));
    setupRuntimeHooks(dir, 'codex', { copyScripts: false, backup: false, preserveCodex: true });
    return readJsonFile(at('.codex/hooks.json')).hooks;
  };

  test.each([
    ['as released', { matcher: OLD, hooks: [hook()] }],
    ['with the product\'s timeout and message', { matcher: OLD, hooks: [hook({ timeout: 60, statusMessage: 'ours' })] }],
    ['still running the distributed copy', { matcher: OLD, hooks: [hook({ command: declaredCommand('codex', 'review-budget.cjs', '.codex/hooks/review-budget.cjs') })] }],
  ])('the released matcher becomes the current one, and nothing else changes: %s', (_, group) => {
    const after = setup(group);
    expect(after.PreToolUse[1]).toEqual({ ...group, matcher: reviewMatcher('codex') });
    expect(after.PostToolUse[0]).toEqual({ ...group, matcher: reviewMatcher('codex') });
    expect(after.PreToolUse[0]).toEqual({ matcher: 'Read', hooks: [{ type: 'command', command: 'node own.cjs' }] });
    const once = fs.readFileSync(at('.codex/hooks.json'), 'utf8');
    setupRuntimeHooks(dir, 'codex', { copyScripts: false, backup: false, preserveCodex: true });
    expect(fs.readFileSync(at('.codex/hooks.json'), 'utf8')).toBe(once);
  });

  test('a product that keeps its own body of the hook keeps the registration too', () => {
    const group = { matcher: OLD, hooks: [hook()] };
    write('.ai-dev-helm.json', JSON.stringify({ reviewBudgetScript: REL }));
    write('.codex/hooks.json', JSON.stringify({ hooks: { PreToolUse: [group], PostToolUse: [group] } }));
    setupRuntimeHooks(dir, 'codex', { copyScripts: false, backup: false, preserveCodex: true, keep: new Set(['review-budget.cjs']) });
    const { PreToolUse, PostToolUse } = readJsonFile(at('.codex/hooks.json')).hooks;
    expect([PreToolUse[0], PostToolUse[0]]).toEqual([group, group]);
  });

  test.each([
    ['its own matcher', { matcher: '^spawn_agent$', hooks: [hook()] }],
    ['its own command', { matcher: OLD, hooks: [hook({ command: `node ${REL}` })] }],
    ['another hook beside it', { matcher: OLD, hooks: [hook(), { type: 'command', command: 'node own.cjs' }] }],
  ])('a registration the product wrote stays: %s', (_, group) => {
    const after = setup(group);
    expect(after.PreToolUse[1]).toEqual(group);
    expect(after.PostToolUse[0]).toEqual(group);
  });
});
