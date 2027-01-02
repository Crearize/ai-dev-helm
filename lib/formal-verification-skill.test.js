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
    expect(skill).toContain('設計レビューの指摘とオーナーの要望のどちらで変わったときも');
  });

  // Break (quality-check cycle 1): what the agent reads while implementing did not mention the check, so a departure that
  // changed the checked behavior was recorded as safe-side and merged without being checked.
  it('comes again when the implementation departs from the design, wherever departures are handled', () => {
    expect(read(`${SKILL}/SKILL.md`)).toContain('調べ直していない差異と、違反か未確認が残った差異は、安全側の差異にならない');
    expect(read('skills/superpowers/brainstorming/SKILL.md').split('## After Approval')[1]).toContain('check that part again (`formal-verification`, "設計が変わったとき") before going on');
    const policy = read('shared/documents/development-policy.md');
    expect(policy).toContain('調べ直していない差異、違反か未確認が残る差異は、安全側に当てない');
    expect(policy).toContain('守る決まりを弱める・消す差異は、①を満たさない');
    // Both the first review and the review of the fixes, whose departures are new.
    for (const file of ['reviewer-prompts.md', 'step4-cycle2.md']) {
      expect(read(`skills/project/quality-check/references/${file}`)).toContain('調べ直した結果の記録が無い、または違反か未確認が残るのに安全側としたものも高');
    }
    expect(read('shared/documents/after-approval-cases.md')).toContain('①差異の部分の設計を自己点検し、「設計の検査」もやり直して書く');
  });

  it('may leave a part out for three reasons only, all of them in the skill', () => {
    const skill = read(`${SKILL}/SKILL.md`);
    const reasons = skill.split('外せる理由は次の 3 つだけ')[1].split('1 つの設計の中に')[0].match(/^\d+\. \*\*[^*]+\*\*/gm);
    expect(reasons).toEqual(['1. **守る決まりを式にできない**', '2. **模型では分からない**', '3. **文書だけの変更**']);
    expect(skill).toContain('「小さい」「簡単」「時間がかかる」「テストで足りる」は、外す理由にならない。迷ったら調べる');
    expect(read('skills/superpowers/brainstorming/SKILL.md')).toContain('what may be left out, and the reason to give for it, is in that skill');
  });

  // 3.12.0 (#286). Break: the template is distributed, and no step of the work leads to it.
  it('hands what `explore` checked to the exhaustive tests of the real code, at every step that plans or checks tests', () => {
    for (const file of [`${SKILL}/SKILL.md`, 'skills/project/test-design/SKILL.md', 'skills/project/test-design/references/memo-template.md', 'skills/project/quality-check/references/step2-step3.md']) {
      expect(read(file), file).toContain('exhaustive-tests.md');
      expect(read(file), file).toContain('使わない');
    }
    expect(read('shared/documents/quality-policy.md')).toContain('全探索テスト — `test-design`');
  });

  it('is not skipped in speed mode or for a few lines, and the quality check looks for it at every risk level', () => {
    expect(read(`${SKILL}/SKILL.md`)).toContain('スピード優先でも省かない');
    expect(read('shared/documents/development-policy.md')).toContain('この検査だけは行う');
    expect(read('shared/documents/quality-policy.md')).toContain('設計の検査（`formal-verification`）→ 予約');
    expect(read('skills/project/quality-check/references/speed-mode.md')).toContain('| 設計の検査（`formal-verification`） | 省かない');
    const step3 = read('skills/project/quality-check/references/step2-step3.md');
    expect(step3).toContain('### 3-2b. 設計の検査の引き継ぎ（すべてのリスク）');
    expect(step3).toContain('3 つの理由のどれかを書けなければ、設計に戻って検査する');
    expect(read('skills/project/quality-check/SKILL.md')).toContain('設計の検査の引き継ぎ（全リスク）');
    expect(read('skills/project/quality-check/references/reviewer-prompts.md')).toMatch(/守る決まりとの照合.*実装が決まりを破る、または記録の無いまま決まりを弱めていれば高/);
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
    expect(has('skills/project/_schemas/quality-check-report.schema.md')).toBe(true); // the chosen skill refers to it
    expect(manifest.skills).toEqual(['quality-check']); // what the product chose, not what came with the gate
  });

  it('also with the superpowers skills alone, and keeps the models out of git', () => {
    const { has } = init('superpowers');
    expect(has(`${SKILL}/SKILL.md`)).toBe(true);
    expect(fs.readdirSync(path.join(dir, 'skills/project'))).toEqual(['formal-verification']);
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8').split(/\r?\n/)).toContain('docs/superpowers/verification/');
  });
});

// #270: the one-time check of the features a product already has.
describe('the check of the existing features', () => {
  const GUIDE = 'skills/project/formal-verification/references/existing-features.md';
  const LEDGER_TEMPLATE = 'templates/formal-verification-ledger.md.template';
  const UPGRADE = 'shared/documents/harness-upgrade.md';

  it('covers every feature that was never checked, also those made after the harness came in', () => {
    // Break: "features from before the harness" is an empty list for a product that started with it.
    for (const file of [GUIDE, LEDGER_TEMPLATE, UPGRADE]) {
      expect(read(file), file).toContain('設計の検査を受けていない、今ある機能');
      expect(read(file), file).not.toMatch(/ハーネスを入れる前からある機能|前からある機能を/);
    }
    expect(read(GUIDE)).toContain('ハーネスを入れた後に作った機能も、設計の検査を受けていなければ入れる');
  });

  // 3.12.0 (#286). Break: every `upgrade` of a product that had the harness for months asked for the check again.
  it('is asked for where the harness is new, and not by an upgrade', () => {
    for (const file of ['AGENTS.md', 'CLAUDE.md', 'cursorrules']) expect(read(`templates/${file}.template`), file).toContain('The harness was just set up here with `init`: check the existing features once');
    for (const file of [GUIDE, UPGRADE]) expect(read(file), file).toContain('更新では求め');
    const LEDGER = 'documents/development/formal-verification-ledger.md';
    const cli = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/cli.js'), ...args], { cwd: dir, encoding: 'utf8' });
    const init = (...args) => cli('init', '--yes', ...args, '--project-name', 'p', '--tools', 'cursor', '--skills', 'all', '--stacks', 'nextjs-react');
    const ledger = () => fs.readFileSync(path.join(dir, LEDGER), 'utf8').replaceAll('\r\n', '\n');
    const asked = /existing features|Design checks/;

    const first = init();
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain('Check the existing features once with the formal-verification skill (references/existing-features.md');
    expect(ledger()).toBe(read(LEDGER_TEMPLATE));
    expect(cli('upgrade', '--verify').stdout).not.toMatch(asked); // not started, and not asked for
    expect(init('--force').stdout).not.toMatch(asked);

    // What the product wrote stays as it is, and is not reported.
    fs.appendFileSync(path.join(dir, LEDGER), '| 返金 | 支払額を超えない | 証明 | 全額 | 外貨 | 2027-01-03 abc1234 | |\n');
    const own = ledger();
    const upgraded = cli('upgrade');
    expect(upgraded.status, upgraded.stderr).toBe(0);
    expect(upgraded.stdout).not.toContain('formal-verification-ledger');
    expect(ledger()).toBe(own);

    // A product without one gets the empty ledger, and no request.
    fs.rmSync(path.join(dir, LEDGER));
    const seeded = cli('upgrade');
    expect(seeded.status, seeded.stderr).toBe(0);
    expect(seeded.stdout).toContain(`seed (created): ${LEDGER}`);
    expect(seeded.stdout).not.toMatch(asked);
    expect(ledger()).toBe(read(LEDGER_TEMPLATE));
  }, 240000);

  it('does not let the ledger of a public repository point at a hole that is still open', () => {
    // Break: a verdict used only for such rows lists them for anyone who reads the ledger.
    for (const file of [GUIDE, LEDGER_TEMPLATE]) {
      expect(read(file), file).not.toContain('オーナーに報告済み');
      expect(read(file), file).toContain('未確認の行はすべて「未確認（報告に記載）」');
      expect(read(file), file).toContain('悪用できる違反の行も、判定はこの文にする');
    }
  });

  it('leads to the way to write a model, and says how open questions end', () => {
    expect(read(GUIDE)).toContain('(model-guide.md)');
    expect(read(GUIDE)).toContain('「未定」が残る間は、終わりではない');
  });
});
