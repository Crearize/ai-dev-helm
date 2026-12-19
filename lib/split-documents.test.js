// 3.9.0 (#256): documents were split so that each is read only where it is needed. These tests keep the split whole:
// a moved section is named by its new file, and the document that stays says when to read the other one.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const DOCS = 'shared/documents';
const headings = (rel) => read(rel).split('\n').filter((l) => /^#{2,4} /.test(l)).map((l) => l.replace(/^#+ /, '').replace(/（.*$/, '').trim());

// Old file -> the files its sections moved to.
const SPLITS = { 'harness-runtime.md': ['harness-hooks.md'] };
// The places named by text, not by a heading, that moved with a section.
const MOVED_NAMES = { 'harness-hooks.md': ['Codex のフックの信頼', 'Codex の登録ラッパー', '全体設定と重ねるとき'] };

describe('split documents (#256)', () => {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter((f) => /\.(md|mdc|js|cjs|template|toml|json|sh)$/.test(f))
    .filter((f) => f !== 'CHANGELOG.md' && f !== 'lib/split-documents.test.js' && fs.existsSync(path.join(ROOT, f)));

  for (const [old, targets] of Object.entries(SPLITS)) {
    test(`no text names a section that left ${old} by the old file name`, () => {
      const stays = new Set(headings(`${DOCS}/${old}`));
      const moved = targets.flatMap((t) => [...headings(`${DOCS}/${t}`), ...(MOVED_NAMES[t] || [])]).filter((h) => !stays.has(h));
      expect(moved.length).toBeGreaterThan(3);
      const stale = [];
      for (const file of files) {
        read(file).split('\n').forEach((line, i) => {
          // "<old file>" followed by the section name with only punctuation and particles between them.
          for (const name of moved) {
            const at = line.indexOf(name);
            if (at < 0) continue;
            const before = line.slice(Math.max(0, at - old.length - 12), at);
            if (new RegExp(`${old.replace('.md', '(?:\\.md)?').replace('-', '\\-')}[^A-Za-z0-9ぁ-んァ-ヶ一-龠]*(?:の)?[^A-Za-z0-9ぁ-んァ-ヶ一-龠]*$`).test(before)) stale.push(`${file}:${i + 1}: ${name}`);
          }
        });
      }
      expect(stale).toEqual([]);
    });
  }

  test('harness-runtime keeps only what work needs and says when to read harness-hooks', () => {
    const runtime = read(`${DOCS}/harness-runtime.md`);
    expect(runtime).toContain('harness-hooks.md');
    expect(runtime).toContain('複数のリポジトリを統括');
    // Break (#256): the form the marker takes where the hook cannot see `message` went to harness-hooks.md alone, which
    // nobody starting a review reads - the start was refused again and again.
    expect(runtime).toContain('`task_name` に `helm_review_<token>_');
    // Both documents give the same cases for reading the other one.
    const when = 'hook を入れる・調べるとき、hook が動かない・思わぬ止まり方をするとき、会話に秘密を貼ってしまったとき';
    for (const doc of ['harness-runtime.md', 'harness-hooks.md']) expect([doc, read(`${DOCS}/${doc}`).includes(when)]).toEqual([doc, true]);
    expect(runtime.length).toBeLessThanOrEqual(9500);
  });

  test('development-policy names every section of after-approval-cases where the case comes up', () => {
    const policy = read(`${DOCS}/development-policy.md`);
    const cases = read(`${DOCS}/after-approval-cases.md`);
    expect(headings(`${DOCS}/after-approval-cases.md`)).toEqual(['X4 の手順', '(B) 確認の対象があるとき', '(C) スピードモード', 'リモートが無い・PR を使わないプロジェクト', '本番への反映']);
    expect(policy).toContain('`documents/development/after-approval-cases.md`「X4 の手順」を読む');
    expect(policy).toContain('先に `documents/development/after-approval-cases.md` の該当の節を読む（MUST）');
    expect(policy).toContain('`documents/development/after-approval-cases.md`「本番への反映」を読む（MUST）');
    for (const label of ['   - (B) ', '   - (C) ', '   - リモートが無い（PR を受けない remote（公開用・デプロイ先・バックアップ）しか無い場合を含む。そこへ feature ブランチを push しない）・PR を使わないプロジェクト']) expect([label, policy.includes(label)]).toEqual([label, true]);
    expect(cases).toContain('`development-policy.md` §1.0「承認後の進め方」');
  });

  // What one quality-check makes the agent read, each file once. Before 3.9.0 both totals were 96,634 characters.
  // Raise a limit only for a rule that must be read every time; anything else goes to a file read at its own moment.
  test('a quality-check reads no more than its budget', () => {
    const QC = 'skills/project/quality-check';
    const everyTime = [`${QC}/SKILL.md`, ...['harness-exemption', 'step0-step1', 'step2-step3', 'step4-review', 'reviewer-prompts', 'report-example', 'step5-step6', 'checklist']
      .map((n) => `${QC}/references/${n}.md`), `${DOCS}/harness-runtime.md`];
    const moreRounds = [`${QC}/references/step4-fix.md`, `${QC}/references/step4-cycle2.md`];
    const size = (list) => list.reduce((sum, rel) => sum + read(rel).length, 0);
    expect(size(everyTime)).toBeLessThanOrEqual(64000);
    expect(size([...everyTime, ...moreRounds])).toBeLessThanOrEqual(76000);
  });

  test('quality-check says when to read each file that is not read every time, where the case comes up', () => {
    const ref = (n) => read(`skills/project/quality-check/references/${n}.md`);
    const pointers = {
      'step4-review': ['**高が 1 件でも出たら（誤検出・対象外と考えるものを含む）、裁定と修正の前に [step4-fix.md](step4-fix.md) を読む（MUST）**', '**2 巡目に入るときは、先に [step4-cycle2.md](step4-cycle2.md) を読む（MUST）**', '個別に直さず、[step4-cycle2.md](step4-cycle2.md)「停滞・構造的停滞・上限」を読む（MUST）', '起動し直す前に [step4-resume.md](step4-resume.md) を読む（MUST', '- 客先に出る部分にかかる中を直すとき（確かめ方は同「客先に出る部分の中の確かめ方」）、修正をサブエージェントに任せるとき、性能の指摘を直すときも [step4-fix.md](step4-fix.md) を読む（MUST）'],
      'step0-step1': ['[step1-special.md](step1-special.md)「nextjs-react の領域」', '[step1-special.md](step1-special.md)「E2E 用固定ポートの占有確認」', '[step1-special.md](step1-special.md)「hook の実体の差分」', '[step1-special.md](step1-special.md)「ハーネスの更新の PR」を読み'],
      'step5-step6': ['[step6-exceptions.md](step6-exceptions.md)「確認待ち」を読む（MUST', '[step6-exceptions.md](step6-exceptions.md)「未追跡の確認が OK でないとき」を読む（MUST）', '「打ち切ったとき」', '「設計との差異があるとき」'],
    };
    for (const [file, texts] of Object.entries(pointers)) for (const text of texts) expect([file, text, ref(file).includes(text)]).toEqual([file, text, true]);
    // The judgements that choose the file stay in the file read every time.
    expect(ref('step4-review')).toContain('- **確認の巡を省けない修正差分**は、production コード（下の定義）');
    expect(ref('step4-review')).toContain('ここでいう **production コード**は');
    expect(ref('step4-review')).toContain('踏まない形は、直さず・巡を足さず・停滞や構造的停滞の数に入れずに');
    expect(ref('step4-review')).toContain('客先に出る差分で中を直さずに終えるとき（`PR に記録` など）は、`detail` に理由を必ず書く');
    expect(ref('step5-step6')).toContain('統合レビュアーか検証レビュアーが分類を確かめた安全側の差異だけなら、確認せずに進める');
    // The condition SKILL.md gives for a file is the one the file gives for itself.
    expect(read('skills/project/quality-check/SKILL.md')).toContain('| hook に止められた、単独の push / merge 以外の形を使う | [references/hook-contract.md]');
    expect(read('skills/project/quality-check/SKILL.md')).toContain('| 高が 1 件でも出た（誤検出と考えるものも）、客先に出る部分の中が出た | [references/step4-fix.md]');
    expect(ref('hook-contract')).toContain('hook に止められたとき、単独の push / merge 以外の形を使うときに読む。');
    // Every [file](file) / "「heading」" pair of the split resolves.
    for (const [file, heading] of [['step1-special', 'nextjs-react の領域'], ['step1-special', 'E2E 用固定ポートの占有確認'], ['step1-special', 'hook の実体の差分'], ['step1-special', 'ハーネスの更新の PR'], ['step6-exceptions', '確認待ち'], ['step6-exceptions', '未追跡の確認が OK でないとき'], ['step6-exceptions', '打ち切ったとき'], ['step6-exceptions', '設計との差異があるとき'], ['step4-cycle2', '停滞・構造的停滞・上限'], ['step4-cycle2', 'サイクルと `review_mode`'], ['step4-cycle2', '検証レビュアーの指示文']]) {
      expect([file, heading, ref(file).includes(`\n## ${heading}\n`)]).toEqual([file, heading, true]);
    }
  });

  test('the customer_facing decision is written before 4-0, and covers a production deliverable (#256, 62 / 63)', () => {
    const step01 = read('skills/project/quality-check/references/step0-step1.md');
    expect(step01).toContain('**記録してから Step 4-0 に進む**');
    expect(step01).toContain('制作物の最終品質レビュー（`production`）では、客先に渡す成果物そのものの全体が客先に出る部分で、制作メモ・生成スクリプト・社内の確認の記録は含まない');
    expect(read(`${DOCS}/harness-runtime.md`)).toContain('`references/step0-step1.md`「客先に出る差分か」を見る（客先に渡す成果物の全体）');
  });

  test('the rules only the shared block had now live where they are used', () => {
    const runtime = read(`${DOCS}/harness-runtime.md`);
    expect(runtime).toContain('途中で止まった担当を再開するときは、先にその担当のコミット済み・未コミットの変更を確かめ');
    expect(runtime).toContain('自分の見積りを超えただけなら止まらず、最後の報告に書く');
    expect(runtime).toContain('導入先でこの表を上書きする規則を足さない');
    for (const root of ['scripts/skill-overlays', 'skills/superpowers']) {
      expect(read(`${root}/writing-plans/SKILL.md`)).toContain('do not commit them, and clean them up after the merge');
      expect(read(`${root}/brainstorming/SKILL.md`)).toContain('check it in the official documentation');
    }
    // Only the local working notes: a project that keeps its plans elsewhere may commit them.
    for (const root of ['scripts/skill-overlays', 'skills/superpowers']) expect(read(`${root}/writing-plans/SKILL.md`)).toContain('Plan files under docs/superpowers/plans/ are local working notes');
    const shell = read(`${DOCS}/windows-shell.md`);
    for (const text of ['$LASTEXITCODE', "$body = @'", 'Join-Path', 'temporary script file']) expect([text, shell.includes(text)]).toEqual([text, true]);
  });
});
