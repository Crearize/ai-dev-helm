'use strict';

// 3.11.1 (#279): .codex/config.toml is the product's file. Only the harness's own lines change, byte for byte, in every
// form the design's model counted (upgrade.mjs) - or the file stays and the warning says what to do by hand.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const toml = require('@iarna/toml');
const { setupCodexRuntime } = require('./codex-runtime');

let root;
let count = 0;
beforeAll(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-codex-config-')); });
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/** setupCodexRuntime over `content` (a string or bytes): { text, bytes, warnings, backups }. */
function run(content, options = {}) {
  const dir = path.join(root, String(count += 1));
  const file = path.join(dir, '.codex', 'config.toml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (content !== null) fs.writeFileSync(file, content);
  const setUp = [];
  const warnings = setupCodexRuntime(dir, { rules: false, setUp, ...options });
  const bytes = fs.existsSync(file) ? fs.readFileSync(file) : null;
  return { dir, bytes, text: bytes && bytes.toString('utf8'), warnings, reported: setUp.includes(file), backups: fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith('config.toml.backup')).length };
}

const DEFAULTS = ['enabled = true', 'default_subagent_model = "gpt-6.2-sol"', 'default_subagent_reasoning_effort = "medium"'];
const LEGACY = ['[[rules]]', 'name = "block-npm-publish"', 'match = { tool = "Bash", command_regex = "(npm|pnpm|yarn)\\\\s+publish" }', 'decision = "deny"', 'reason = "Blocked by ai-dev-helm: package publish must be done manually"'];
const OWN_RULE = ['[[rules]]', 'name = "ours"', 'decision = "deny"'];
const block = (lines) => `${lines.join('\n')}\n`;

describe('every form of the file, with and without the product\'s comments', () => {
  // [form, before, after]; `after` null: left as it is, and told. `#` lines are the product's.
  const FORMS = [
    ['missing', null, block(['[agents]', ...DEFAULTS])],
    ['empty', '', block(['[agents]', ...DEFAULTS])],
    ['no [agents]', block(['# why', 'model = "x" # ours', '', '[mcp_servers.a]', "command = 'a'"]), block(['# why', 'model = "x" # ours', '', '[mcp_servers.a]', "command = 'a'", '', '[agents]', ...DEFAULTS])],
    ['[agents] lacks keys', block(['[agents] # roles', '# our limit', 'max_threads = 3', 'enabled = false # off for now', '', '[features]', 'x = true']),
      block(['[agents] # roles', ...DEFAULTS.slice(1), '# our limit', 'max_threads = 3', 'enabled = false # off for now', '', '[features]', 'x = true'])],
    ['[agents] has an old value', block(['[agents]', 'enabled = true', "  default_subagent_model   =  'gpt-6.1-sol'   # the release's", 'default_subagent_reasoning_effort = "high"']),
      block(['[agents]', 'enabled = true', "  default_subagent_model   =  \"gpt-6.2-sol\"   # the release's", 'default_subagent_reasoning_effort = "high"'])],
    ['[agents] complete', block(['# ours', '[agents]', ...DEFAULTS]), block(['# ours', '[agents]', ...DEFAULTS])],
    ['an inline table', block(['agents = { enabled = true } # ours']), null],
    ['dotted names', block(['# ours', 'agents.enabled = true']), null],
    // No key to add, so only the values read back tell that the old one was not replaced.
    ['dotted names with an old value', block(['# ours', 'agents.enabled = true', 'agents.default_subagent_model = "gpt-6.1-sol"', 'agents.default_subagent_reasoning_effort = "high"']), null],
    ['legacy rules', block(['# top', '', ...LEGACY, '# after the rule', '', '# before [agents]', '[agents]', ...DEFAULTS]), block(['# top', '', '# after the rule', '', '# before [agents]', '[agents]', ...DEFAULTS])],
    ['unreadable', 'not valid = [ # ours\n', null],
  ];

  for (const eol of ['\n', '\r\n']) {
    for (const bom of ['', '\uFEFF']) {
      for (const notes of [true, false]) {
        test.each(FORMS)(`%s (${eol === '\n' ? 'LF' : 'CRLF'}${bom ? ', BOM' : ''}${notes ? '' : ', no comments'})`, (_, before, after) => {
          // A comment at the end of a line goes with its blanks; a line of its own goes whole.
          const form = (text) => bom + (notes ? text : text.replace(/^[ \t]*#.*\n/gm, '').replace(/[ \t]*#.*$/gm, '')).replace(/\n/g, before ? eol : '\n');
          if (before === null) {
            if (bom || eol === '\r\n') return;
            expect(run(null)).toMatchObject({ text: after, warnings: [], reported: true, backups: 0 });
            return;
          }
          const first = run(form(before));
          if (after === null) {
            expect(first).toMatchObject({ text: form(before), reported: false, backups: 0 });
            expect(first.warnings.join('\n')).toMatch(/left (it )?unchanged/);
            return;
          }
          expect(first.text).toBe(form(after));
          expect(first.reported).toBe(true);
          expect(first.backups).toBe(before === after ? 0 : 1);
          expect(toml.parse(first.text.replace(/^\uFEFF/, '')).agents).toMatchObject({ default_subagent_model: 'gpt-6.2-sol' });
          // A second run finds nothing to do.
          expect(run(first.bytes)).toMatchObject({ text: first.text, warnings: [], backups: 0 });
        });
      }
    }
  }

  test('what cannot be edited is said in full: the lines to add and the rules to remove', () => {
    const { warnings } = run(`agents = { enabled = true, default_subagent_model = "gpt-6.1-sol" }\nrules = [ { name = "block-npm-publish", match = { tool = "Bash", command_regex = '(npm|pnpm|yarn)\\s+publish' }, decision = "deny", reason = "Blocked by ai-dev-helm: package publish must be done manually" } ]\n`);
    expect(warnings).toEqual(['ACTION REQUIRED: .codex/config.toml was left unchanged: it is written in a form that cannot be edited line by line. By hand, set under [agents]: default_subagent_reasoning_effort = "medium" / default_subagent_model = "gpt-6.2-sol"; and remove the rules ai-dev-helm once wrote there (block-npm-publish).']);
  });
});

describe('the legacy [[rules]]', () => {
  const tail = ['[agents]', ...DEFAULTS];
  test.each([
    ['a comment on a removed line stays as a line', block([...LEGACY.slice(0, 1), `${LEGACY[1]} # from the harness`, ...LEGACY.slice(2), ...tail]), block(['# from the harness', ...tail])],
    ['match as a table of its own', block([LEGACY[0], LEGACY[1], LEGACY[3], LEGACY[4], '# note', '[rules.match]', 'tool = "Bash"', "command_regex = '(npm|pnpm|yarn)\\s+publish'", '', ...tail]), block(['# note', '', ...tail])],
    ['the product\'s own rule between two of them stays', block([...LEGACY, '# ours', ...OWN_RULE, ...LEGACY, ...tail]), block(['# ours', ...OWN_RULE, ...tail])],
    ['at the end of the file, without a last line break', block([...tail, '# note', ...LEGACY]).trimEnd(), block([...tail, '# note'])],
    ['an empty array', block(['rules = [] # none', ...tail]), block(['# none', ...tail])],
  ])('%s', (_, before, after) => {
    expect(run(before).text).toBe(after);
  });

  test('a rule the product changed is its own: nothing is written, and it is told', () => {
    const before = block(['# ours', ...OWN_RULE, ...tail]);
    const { text, warnings, backups } = run(before);
    expect(text).toBe(before);
    expect(backups).toBe(0);
    expect(warnings).toEqual([expect.stringContaining('preserved unknown Codex [[rules]] entry "ours"')]);
  });

  test('a comment inside a value that would go is not lost: the file stays', () => {
    const before = block(['rules = [ # ours', ']', ...tail]);
    const { text, warnings } = run(before);
    expect(text).toBe(before);
    expect(warnings.join('\n')).toMatch(/left unchanged/);
  });
});

// One slip here would not write a wrong value (the result is read again), but leave a file that can be edited to be
// edited by hand.
describe('where a statement ends, and which table it is in', () => {
  const tail = ['[agents]', ...DEFAULTS];
  test.each([
    ['a quote inside a string', block(['list = ["x\\" [",', '  "b"] # ours', '[agents]', 'max_threads = 3']), block(['list = ["x\\" [",', '  "b"] # ours', '[agents]', ...DEFAULTS, 'max_threads = 3'])],
    ['the header at the end, without a last line break', 'x = 1\n[agents]', block(['x = 1', '[agents]', ...DEFAULTS])],
    ['a quoted header', block(['["\\u0061gents"]', 'max_threads = 3']), block(['["\\u0061gents"]', ...DEFAULTS, 'max_threads = 3'])],
    ['rules in another table', block([...LEGACY, '[x]', 'rules = ["a"]', ...tail]), block(['[x]', 'rules = ["a"]', ...tail])],
    ['agents in another table', block(['[x]', 'agents.y = 1']), block(['[x]', 'agents.y = 1', '', '[agents]', ...DEFAULTS])],
    ['an old value in a table under [agents]', block(['[agents]', 'enabled = true', 'default_subagent_model = "gpt-6.1-sol"', 'default_subagent_reasoning_effort = "high"', '[agents.helper]', 'default_subagent_model = "gpt-6.1-sol"']),
      block(['[agents]', 'enabled = true', 'default_subagent_model = "gpt-6.2-sol"', 'default_subagent_reasoning_effort = "high"', '[agents.helper]', 'default_subagent_model = "gpt-6.1-sol"'])],
    ['a list of tables inside the product\'s own rule', block([...OWN_RULE, '[[rules.x]]', 'k = 1', ...LEGACY, ...tail]), block([...OWN_RULE, '[[rules.x]]', 'k = 1', ...tail])],
    ['a comment on the last line, without a last line break', `${block([...tail, ...LEGACY]).trimEnd()} # end`, `${block(tail)}# end`],
  ])('%s', (_, before, after) => {
    const { text, warnings } = run(before);
    expect(text).toBe(after);
    expect(warnings.join('\n')).not.toMatch(/left unchanged/);
  });
});

describe('texts that look like the harness\'s lines', () => {
  const tricky = [
    'notes = """', '[agents]', 'enabled = false # not a comment', '"""',
    "path = 'C:\\x#y'", '"[agents]" = "a # b"', 'list = [', '  "a", # [[rules]]', '  "]",', ']',
    'at = 2026-01-02T03:04:05Z', 'n = nan', 'big = 9007199254740993', '[agents.helper]', 'enabled = false', '[x."agents"]', 'default_subagent_model = "gpt-6.1-sol"',
  ];

  test('strings, arrays, dates and other tables are left alone', () => {
    const before = block(tricky);
    const { text, warnings } = run(before);
    expect(warnings).toEqual([]);
    expect(text).toBe(before + block(['', '[agents]', ...DEFAULTS]));
  });

  test('a file that is not UTF-8 is not written', () => {
    const before = Buffer.concat([Buffer.from('# '), Buffer.from([0x90, 0xbb, 0x95, 0x69]), Buffer.from('\nmodel = "x"\n')]);
    const { bytes, warnings } = run(before);
    expect(bytes.equals(before)).toBe(true);
    expect(warnings).toEqual(['Could not parse .codex/config.toml; left it unchanged: it is not UTF-8']);
  });

  test('a setting that is not a table, and --dry-run, write nothing', () => {
    expect(run('agents = 3\n')).toMatchObject({ text: 'agents = 3\n', warnings: ['Preserved non-table [agents] setting; runtime defaults were not added.'], reported: false });
    expect(run('model = "x"\n', { dryRun: true }).text).toBe('model = "x"\n');
  });
});
