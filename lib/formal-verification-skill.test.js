'use strict';

// 3.11.0 (#270): the skill that checks a design before its review, and the places that send the agent to it.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { verifyDesign } = require('./verify');
// describe / it / expect come from vitest globals (see vitest config).

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replaceAll('\r\n', '\n');
const SKILL = 'skills/project/formal-verification';

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'formal-verification-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('the examples in the guide', () => {
  const examples = [...read(`${SKILL}/references/model-guide.md`).matchAll(/^```js\n([\s\S]*?)^```$/gm)].map((m) => m[1]);
  const needsZ3 = (code) => /export default \(\{[^}]*\b(prove|compatible)\b/.test(code);
  const check = async (codes) => {
    const files = codes.map((code, i) => { const file = path.join(dir, `example-${i}.mjs`); fs.writeFileSync(file, code); return file; });
    const result = await verifyDesign(files);
    expect(result.lines.join('\n')).not.toMatch(/ ! /);
    expect(result.exitCode, result.lines.join('\n')).toBe(0);
  };

  it('cover the four ways to check', () => {
    for (const name of ['explore', 'enumerate', 'prove', 'compatible']) expect(examples.some((code) => code.includes(`  ${name}({`)), name).toBe(true);
  });
  it('pass as written', () => check(examples.filter((code) => !needsZ3(code))), 60000);
  it.skipIf(!process.env.AI_DEV_HELM_TEST_Z3)('pass as written, with the real Z3', () => check(examples.filter(needsZ3)), 120000);
});

describe('where the check is asked for', () => {
  it('comes before the design review, in speed mode too', () => {
    const gate = read('skills/superpowers/brainstorming/SKILL.md');
    const at = (text) => { const i = gate.indexOf(text); expect(i, text).toBeGreaterThan(-1); return i; };
    expect(at('1. **Check the design.** Follow the `formal-verification` skill')).toBeLessThan(at('2. **Reserve the review.**'));
    expect(at('2. **Reserve the review.**')).toBeLessThan(at('3. **Request the design review.**'));
    expect(at('3. **Request the design review.**')).toBeLessThan(at('4. **Ask the user to review the design.**'));
    at('skip steps 2 and 3 - do not reserve or dispatch the design review. Steps 1 and 4 stay');
    at('still do step 1; when the first check finds no violation and nothing undecided, go on without asking for approval');
  });

  // Break (found by checking this design with verify-design): the design was changed at the user's request and presented
  // again without another check, so a hole that came in with the change went on to the implementation.
  it('comes again after every change of the design', () => {
    const gate = read('skills/superpowers/brainstorming/SKILL.md');
    expect(gate).toContain('When a fix changes a rule or the behavior that was checked, check that part again.');
    expect(gate).toContain('If the user requests changes, revise the design, do step 1 again for what changed, and present it again with the new result');
    const skill = read(`${SKILL}/SKILL.md`);
    expect(skill).toContain('設計レビューの指摘、オーナーの要望、実装中の気づきのどれで変わったときも');
    expect(skill).toContain('未確認が残ったら、安全側の差異にならない');
  });

  it('names the same three reasons to leave a part out in the skill only', () => {
    const skill = read(`${SKILL}/SKILL.md`);
    for (const reason of ['守る決まりを式にできない', '模型では分からない', '文書だけの変更']) expect(skill).toContain(`**${reason}**`);
    expect(read('skills/superpowers/brainstorming/SKILL.md')).toContain('what may be left out, and the reason to give for it, is in that skill');
  });
});

describe('installing', () => {
  const init = (skills) => {
    const run = spawnSync(process.execPath, [path.join(ROOT, 'bin/cli.js'), 'init', '--yes', '--project-name', 'p', '--tools', 'claude-code', '--skills', skills, '--stacks', 'nextjs-react'], { cwd: dir, encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    const has = (rel) => fs.existsSync(path.join(dir, rel));
    return { has, manifest: JSON.parse(fs.readFileSync(path.join(dir, '.ai-dev-helm.json'), 'utf8')) };
  };

  // Break: a product that chose its own skills got the Design Gate, whose first step names a skill it did not have.
  it('puts the skill wherever the Design Gate goes', () => {
    const { has, manifest } = init('quality-check');
    expect(has('skills/superpowers/brainstorming/SKILL.md')).toBe(true);
    expect(has(`${SKILL}/SKILL.md`)).toBe(true);
    expect(has(`${SKILL}/references/model-guide.md`)).toBe(true);
    expect(has('skills/project/test-design')).toBe(false);
    expect(manifest.skills).toEqual(['quality-check']); // what the product chose, not what came with the gate
  });

  it('also with the superpowers skills alone, and keeps the models out of git', () => {
    const { has } = init('superpowers');
    expect(has(`${SKILL}/SKILL.md`)).toBe(true);
    expect(has('skills/project/quality-check')).toBe(false);
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8').split(/\r?\n/)).toContain('docs/superpowers/verification/');
  });
});
