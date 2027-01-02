// #188: after the design approval the AI proceeds without asking again and reports only the
// deviations from the design at the end (development-policy §1.0 「承認後の進め方」). This scan
// pins that: every place in the distributed text that makes the AI ask, stop or wait must be
// listed below with the stop exception (X1-X8) or phase it belongs to. Adding a new stop point
// means adding it here, mapped to an exception - or not adding it.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SCOPE = ['skills', 'templates', 'shared', 'stacks', 'configs', 'README.md'];
const TEXT_FILE = /\.(md|template|mdc|toml)$|^templates\/hooks\/.*\.cjs$/;

const PATTERNS = [
  /(ユーザー|オーナー|利用者)(に|へ|の|と|が|から)[^。]{0,20}(確認|承認|判断|合意|相談|聞|尋ね|選|返答|返事|問い合わせ|報告し、判断)/,
  /\b(user|owner)'s (approval|decision|confirmation)\b/i, /\bwait for (approval|confirmation)\b/i, /\blet the (user|owner) decide\b/i, /判断を仰/, /と合意/,
  /ユーザーに(提示|促)/, /エスカレーション/, /ユーザー判断/,
  /\b(ask|check with|confirm with|wait for|discuss with)\b[^.]{0,30}\b(user|owner|human partner)\b/i,
  /\breport[^.]{0,40}\bto the (user|owner)\b/i, /human partner's (permission|call)/i, /\bescalat/i,
  /ask for (direction|clarification)/i, /user (explicitly )?approves/i, /Report material changes/i, /stop and ask/i,
  // #199 (M4): stops and repeated questions that name no user or owner.
  /\bask (again|about)\b/i, /\bbefore stopping\b/i, /聞き直す|を聞く|(?<![がは・])止まる/,
  // #199 (Q3): a plain stop at the start of a sentence or after then / and, and 止める.
  /(^|[;:,(]\s*|\bthen |\band )stop\b(?!( (the|any|existing|your|all))*( [\w-]+)? (servers?|process(es)?)\b)/i, /止める/,
  // #199 (cycle 3 L2): inflected and modal forms.
  /止め[るてた、]/, /(?<![がは・])止ま[るっ]/, /中断(する|して|し、)/, /\b(must|should|to) stop\b(?!( (the|any|existing|your|all))*( [\w-]+)? (servers?|process(es)?)\b)/i,
  // #199 (cycle 4 Q1): other common ways to stop, wait or hand work over.
  /(?<![がは・])止まり/, /中断し(?!ない)/, /(返答|返事|回答|OK|承認|判断|指示|確認)[^。]{0,12}待[つっ]/,
  /(ユーザー|オーナー|利用者)(に|へ)[^。]{0,20}(依頼|頼)/, /^\s*[-*]\s+stop\b/i, /\bhalt/i, /\bstops? (here|the work|and wait)/i,
  // #199 (cycle 5 L2): cheap additions.
  /\buntil the (user|owner)\b/i, /\bwait until\b/i, /(返答|返事|回答|OK|承認|指示)[^。]{0,12}待(ち|機)/,
  /停止(し|する)/,
];

// [file pattern, snippet in the matching line, why it may stay, expected number of matching lines (default 1)]
const SUPERPOWERS = (skill) => new RegExp(`^skills/superpowers/${skill}/`);
const TEMPLATES = /^templates\/(CLAUDE\.md|AGENTS\.md|cursorrules)\.template$/;
const file = (rel) => new RegExp(`^${rel.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`);
// 3.7.0 (C1a): a split skill is its SKILL.md plus references/*.md.
const skill = (name) => new RegExp(`^skills/project/${name}/(SKILL\\.md|references/[^/]+\\.md)$`);
const QC = skill('quality-check');
const TR = skill('test-recommendation');
const SCHEMA = file('skills/project/_schemas/quality-check-report.schema.md');
const POLICY = file('shared/documents/development-policy.md');
const CASES = file('shared/documents/after-approval-cases.md');
const QPOLICY = file('shared/documents/quality-policy.md');
const RUNTIME = file('shared/documents/harness-runtime.md');
const HOOKS = file('shared/documents/harness-hooks.md');
const README = file('README.md');
const HOOK = file('templates/hooks/review-budget.cjs');
const GUARD = file('templates/hooks/owner-guard.cjs');
const DOCKER = file('shared/documents/linux-testing.md');
const CMD_GUARD = file('templates/hooks/command-guard.cjs');
const ALLOWED = [
  [TEMPLATES, 'Before the design is approved, ask the user only when', 'before approval', 3],
  [TEMPLATES, 'Implementation starts only after the user explicitly approves', 'before approval: Design Gate (summary)', 3],
  [TEMPLATES, '**After the approval, do not ask again**', 'negation', 3],
  [TEMPLATES, 'Stop mid-way only for the exceptions X1-X8', 'the rule that closes the stop exceptions', 3],
  [TEMPLATES, 'if no durable fix is clear, stop and ask (X6)', 'X6', 3],
  // Before the design approval (the Design Gate itself and design-time tools)
  [SUPERPOWERS('brainstorming'), 'Ask the user to review the design', 'before approval: Design Gate'],
  [SUPERPOWERS('brainstorming'), 'ask the owner for approval only when a review limit is reached', 'before approval / X1: design review limit'],
  [file('skills/superpowers/brainstorming/visual-companion.md'), 'Start AFTER the user approves the companion', 'before approval: design mockups'],
  [POLICY, '設計レビュー → ユーザーへのレビュー依頼と承認', 'before approval: Design Gate'],
  // 3.11.0 (#270): checking a design happens before its approval; "stop" there is what a model of the design does.
  [skill('formal-verification'), 'オーナーへの承認の依頼（1 通）にも', 'before approval: Design Gate'],
  [skill('formal-verification'), '**入れる前にオーナーに聞く**', 'before approval: a 3.6 GB install while designing'],
  [skill('formal-verification'), '費用の見込みを添えてオーナーに聞く', 'before approval: a paid check while designing'],
  [skill('formal-verification'), '止まったまま', 'a state of the model, not of the work', 3],
  [skill('test-design'), '自動で付く決まり（「止まったままにならない」など）', 'a state of the model, not of the work'],
  // 3.12.0 (#286)
  [POLICY, 'オーナーが一度許可した種類の片付けは、別の作業でも聞き直さない', 'negation'],
  [file('shared/documents/harness-upgrade.md'), 'オーナーが一度許可した種類なら聞き直さない', 'negation'],
  [skill('formal-verification'), '届かなければ模型の誤りとして止まる', 'the tool ends with an error, not the work'],
  [README, '確認するかどうかの 4 区分、途中で止まる例外、最後の報告', 'the rule that closes the stop exceptions (the table of the shared block)'],
  [QPOLICY, '設計レビューの超過はユーザーにエスカレーション', 'before approval / X4: design review limit'],
  [file('shared/documents/harness-upgrade.md'), '設計とレビュー結果をユーザーへ 1 通で示し承認まで止まる', 'before approval: Design Gate'],
  [README, 'ユーザーへのレビュー依頼と承認（Design Gate）', 'before approval: Design Gate'],
  [README, 'Design Gate（設計レビュー → ユーザーへのレビュー依頼と承認）', 'before approval: Design Gate'],
  // Statements that say NOT to ask, or that only refer to a recorded decision
  [file('skills/superpowers/brainstorming/visual-companion.md'), "you don't need to ask the user", 'negation'],
  [SUPERPOWERS('brainstorming'), 'Once the user approves, do not ask again', 'negation'],
  [SUPERPOWERS('writing-plans'), 'Do not ask the user to select an execution mechanism', 'negation'],
  [SUPERPOWERS('subagent-driven-development'), 'ask the controller (never the user)', 'negation'],
  [SUPERPOWERS('subagent-driven-development'), 'the report to the user follows the final-message rule', 'final message, not a stop'],
  [POLICY, 'これらの前・途中でユーザーに確認しない', 'negation'],
  [file('skills/project/feature-documentation/SKILL.md'), 'ユーザーには確認しない', 'negation', 2],
  [file('skills/project/feature-documentation/SKILL.md'), '場所はユーザーに確認しない', 'negation'],
  [file('skills/project/feature-documentation/SKILL.md'), 'ユーザーに確認せずに確定する', 'negation'],
  [file('skills/project/feature-documentation/SKILL.md'), 'ユーザーには途中で確認しない', 'negation'],
  [file('skills/project/implementation-report/SKILL.md'), 'ユーザーに促さない', 'negation', 2],
  [file('skills/project/implementation-report/SKILL.md'), '理由: [ユーザーの判断根拠]', 'X1 record'],
  [file('skills/project/lint-scaffolding/SKILL.md'), '途中でユーザーに確認しない', 'negation'],
  [file('skills/project/lint-scaffolding/SKILL.md'), '決定済みの行はユーザーに再確認せず引き継ぐ', 'negation (setup task)'],
  [file('skills/project/test-design/SKILL.md'), '設計の承認後はユーザーに途中で確認しない', 'negation'],
  [QC, 'ユーザーに促して止まらない', 'negation'],
  [QC, '（ユーザーに確認しない）', 'negation'],
  [QC, 'ユーザーへの通知・確認はしない', 'negation'],
  [TR, 'ユーザーと合意せずに', 'negation'],
  [TR, 'ユーザーと合意しない', 'negation'],
  [TR, 'ユーザーに途中で確認しない', 'negation'],
  [TR, '自動実施に当たらない（有料の API・実 AI を呼ぶ', 'reference to a recorded decline (3.8.0: the 確認 row names the conditions it fails)'],
  [TR, '恒久的に再提案しないというユーザー判断の記録', 'reference to a recorded decision'],
  [file('templates/test-recommendation-ledger.md.template'), '恒久的に再提案しないというユーザー判断の記録', 'reference to a recorded decision'],
  [SCHEMA, '`applied`: 承認済み候補を反', 'self-improvement record'],
  [SCHEMA, 'ユーザー判断と適用結果', 'self-improvement record'],
  [QPOLICY, 'ユーザーと合意しない', 'negation'],
  // X1: quality-check review limit, stagnation, structural stagnation (and production)
  [HOOK, 'OWNER_STOP_PHASES wait for the owner', 'X1 (code comment)'],
  [QC, '上限到達 or 見直し後も停滞 → ユーザー判断', 'X1'],
  [QC, '見直しはしない）→ ユーザーに判断を仰ぐ（構造的停滞なら、上限の巡でも見直しの後でも', 'X1 (3.8.0: the limit, or stagnation after the rework)'],
  [QC, '見直しの後に停滞・構造的停滞が起きたら、修正を続けず', 'X1 (3.8.0: after the one rework)'],
  [QC, 'ユーザーの明示承認なしにフラグを作成しない', 'X1'],
  [QC, '上限到達・停滞・構造的停滞時はユーザー判断', 'X1'],
  [QC, 'オーナーの承認後だけ `review-budget extend` を使う', 'X1'],
  // 2026-11-09 (owner): a finding on the harness's own gates that normal use does not hit is accepted, not asked.
  [QC, '直さずに受け入れるのは、そのプロジェクトのオーナーが 4-3 の選択肢で決めたときだけ', 'X1: a product finding is accepted only through 4-3'],
  [QC, '直す・巡を足す・オーナーに選択肢として聞く対象にしない', 'negation: a gate finding normal use does not hit'],
  [QC, '止める条件（同じ種類の高が続く）の数にも入れない', 'negation: a gate finding normal use does not hit'],
  // 3.6.0 (#213): the two-round limit and the speed mode.
  [QC, 'PR を作る道の案内は付けない — その道も同じ理由で止まるため', 'the hook stops the merge; not an AI stop'],
  [QC, '途中で止めて聞かない', 'negation'],
  [QC, '判断しきれなかった点を後回しの Issue と最後の報告に書く（ユーザーの責任で進める）', 'negation: proceeds and reports at the end'],
  [RUNTIME, '超えるのはオーナーの承認の後の `extend` だけ', 'X1: extend after the owner approved'],
  [QPOLICY, '超えるのはオーナーの承認の後の `extend` だけ', 'X1: extend after the owner approved'],
  [SCHEMA, 'サイクル上限到達・停滞でサイクルを打ち切った', 'X1 record'],
  [SCHEMA, 'サイクル上限到達または停滞でユーザーに判断を仰ぎ', 'X1 record'],
  [SCHEMA, '「ユーザーの明示承認を得た」ことの記録', 'X1 record'],
  [QPOLICY, '高指摘を記録してユーザーに判断を仰ぐ', 'X1'],
  [QPOLICY, 'ユーザーの明示承認なしに `.quality-check-passed`', 'X1'],
  [RUNTIME, '残存事項をオーナーに報告し、判断を待つ', 'X1'],
  [RUNTIME, 'オーナーの承認の文を 10〜500 文字で引用', 'X1 / X7'],
  [file('shared/documents/harness-upgrade.md'), 'オーナーの承認後にエージェントが `review-budget extend`', 'X1'],
  [HOOK, 'report the remaining findings to the owner', 'X1'],
  // X2: release
  [file('skills/project/generate-docs/SKILL.md'), '以下を出力してユーザーに確認する', 'X2: release notes'],
  [file('skills/project/generate-docs/SKILL.md'), 'ユーザーの承認後にのみ、CHANGELOG.md', 'X2: release notes'],
  // X3: irreversible operations on others' work
  [file('skills/project/worktree-parallel/SKILL.md'), '既存 worktree の完了・削除を待つか、ユーザーに判断を仰ぐ', 'X3: removing other work'],
  [file('skills/project/worktree-parallel/SKILL.md'), '最後の 1 通に一覧を書いてユーザーに聞く（例外 X3）', 'X3: files that exist only in the worktree being removed'],
  [SUPERPOWERS('finishing-a-development-branch'), 'Ask the user about uncommitted and untracked files', 'X3: files that exist only in the worktree being removed'],
  // X5: executed E2E still failing
  [TR, '2 回で緑にならない場合はユーザーに判断を仰ぐ', 'X5'],
  // X6: unknown cause or only a temporary workaround
  // X7: broken state, ledger or harness settings
  [TR, 'ユーザーに提示して修復を仰ぐ', 'X7'],
  [QC, '最も厳しい値を採用してユーザーにエスカレーション', 'X7'],
  [QPOLICY, '食い違いの事実をユーザーにエスカレーション', 'X7'],
  [QPOLICY, 'ユーザーにエスカレーションして是正を求め', 'X7: duplicated or conflicting override keys', 2],
  [RUNTIME, 'を確かめてオーナーに報告し、オーナーが会話で承認した後だけ', 'X7: stale lock (removed by the agent after the owner approves)'],
  [RUNTIME, 'オーナーに消す作業を頼まない', 'negation'],
  [HOOK, 'Do not delete or edit it; report it with the output of status', 'X7: invalid state'],
  // Sentence-level entries (the scan splits lines into sentences)
  [SUPERPOWERS('brainstorming'), 'Start implementation only after the user explicitly approves', 'before approval: Design Gate'],
  [SUPERPOWERS('brainstorming'), 'ask the user before any further review round', 'before approval: Design Gate'],
  [SUPERPOWERS('brainstorming'), 'If the user approves exceeding the review limit', 'before approval / X1: design review limit'],
  [SUPERPOWERS('writing-plans'), 'Only when the user has already approved exceeding it', 'X1: only an existing approval'],
  [POLICY, 'ユーザーへの確認は纏める', 'before approval: batch the design questions'],
  [POLICY, '同梱スキル（`superpowers:*`）の「ask / discuss with your human partner」も', 'the reinterpretation rule'],
  [RUNTIME, '上限を超えるのは、オーナーが会話で明示に承認した後だけ', 'X1'],
  [RUNTIME, 'ユーザーにコマンドの実行や状態の確認・退避を頼まない', 'negation'],
  [RUNTIME, '`status` の出力とパスをオーナーに報告して判断を待つ', 'X7: invalid state'],
  [QPOLICY, 'ユーザーが見送った記録が無いものは確認なしで実施する', 'reference to a recorded decline'],
  [QPOLICY, '①残存指摘を受容して通す', 'X1'],
  [QPOLICY, '設計とレビュー結果をユーザーへ 1 通で示し承認を得る', 'before approval: Design Gate'],
  [README, 'オーナーが会話で承認した後に限り', 'X1'],
  [TR, '都度ユーザーの明示選択が必要', 'X5'],
  [TR, '恒久的に不要とユーザーが判断 — 再提案しない', 'recorded decision'],
  [TR, '（ユーザーが恒久的に不要と判断したもの）', 'recorded decision'],
  [TR, 'ユーザーの判断として扱う', 'reference to a recorded decline'],
  [TR, 'ユーザーが見送ったものとして確認に回す', 'reference to a recorded decline'],
  [file('templates/test-recommendation-ledger.md.template'), '恒久的に不要とユーザーが判断 — 再提案しない', 'recorded decision'],
  [SCHEMA, 'ユーザーが示した判断根拠をそのまま記録する', 'X1 record'],
  [file('skills/project/generate-docs/SKILL.md'), 'ユーザーに確認する。', 'X2: release notes'],
  // The merge: X2 first, then a merge that waits because deviations from the design were recorded (final message)
  [SUPERPOWERS('finishing-a-development-branch'), "if the project's rules require the user's approval for the merge", 'X2'],
  [SUPERPOWERS('finishing-a-development-branch'), "create the quality-check flag only after the user's confirmation", 'final message: merge waits for deviations (§1.0-1)'],
  [HOOK, "<the owner's approval, quoted>", 'X1: extend after the owner approved'],
  [HOOK, "quote the owner's approval in 10 to 500 characters", 'X1: extend after the owner approved'],
  [HOOK, "extend only after reaching it and getting the owner's approval", 'X1: extend after the owner approved'],
  [HOOK, 'the review limit is reached (', 'X1: why a recheck records nothing at the limit (3.11.1)'],
  // 3.7.2 (#234): retaking a round whose results were lost needs no approval; a second loss is the limit (X1).
  [QC, '巡の数・上限は変わらないので、オーナーの承認は要らない', 'negation: a retake adds no round'],
  [QC, '上限到達と同じに扱う（quality・design などは残りをオーナーに報告して判断を待ち', 'X1: a retake that is lost too'],
  // #199 (M4): stops and repeated questions that name no user or owner
  [SUPERPOWERS('brainstorming'), 'delete the flag, then ask about merging with it', 'final message: merge waits for deviations (§1.0-1, 3)'],
  [SUPERPOWERS('finishing-a-development-branch'), 'otherwise rebuild the list and ask again', 'X2: promotion range (§1.0-8)'],
  [POLICY, 'ほかの工程（PR・quality-check）を済ませたうえでマージの前に止まる', 'final message: merge waits for deviations (§1.0-1)'],
  [POLICY, '**途中で止まるのは次の例外だけ**', 'the rule that closes the stop exceptions'],
  [POLICY, 'この節（1・3・7）で、マージの前に止まる・聞く対象として「差異」と書いたものは', 'final message: merge waits for deviations that are not safe-side (3.8.0, §1.0-2)'],
  [POLICY, '反映を聞く・行うときは、先に', 'X2: promotion range (where the steps are, §1.0-8)'],
  [HOOKS, '思わぬ止まり方をするとき、会話に秘密を貼ってしまったとき（', 'not a stop: when to read the hooks document'],
  [RUNTIME, '思わぬ止まり方をするとき、会話に秘密を貼ってしまったときに読む', 'not a stop: when to read the hooks document'],
  [HOOKS, 'quality-gate が止める形の全部は', 'not a stop: what the hook refuses'],
  [QC, 'サブエージェントが中断したとき', 'not a stop: when to read step4-resume', 2],
  [QC, '途中で止まった', 'not a stop: when to read step4-resume', 2],
  [QC, '全員でのレビューの延長（`extend --full`）としてオーナーに聞く', 'X1: another quality-check at the limit (3.11.1)'],
  [RUNTIME, '途中で止まった担当を再開するときは', 'not a stop: how to resume an interrupted worker'],
  [QPOLICY, '5 巡を超えてよいのは、その作業の会話でオーナーが承認したときだけ', 'X1: extend after the owner approved'],
  [POLICY, '途中で止まるのは 4 の例外だけ。', 'the rule that closes the stop exceptions (3.8.0, §1.0-10)'],
  [QC, '選択肢は ①残存を受容して通す（`gate_override` に記録）②方針を変えて追加サイクル（追加の巡は 1〜3 でオーナーが承認した数', 'X1: the options at the limit'],
  [POLICY, '止まるのは quality-check と制作物の最終品質レビュー', 'X1 / before approval / X4'],
  [POLICY, '**X4 の手順（止まるのは 1 回）**', 'X4'],
  [CASES, '返答が来なければその状態で止まる', 'final message: order B waits for the answer'],
  [CASES, 'その一覧と短縮 SHA を示して OK を聞く', 'X2: promotion range (§1.0-8)'],
  [CASES, '一覧を作り直して聞き直す', 'X2: promotion range (§1.0-8)'],
  [README, '途中で止まるのは閉じた例外だけ', 'the rule that closes the stop exceptions'],
  [README, '途中で止まる場面は、`quality-check` スキルの', 'a pointer to the skill section that lists the stops'],
  [README, '無ければ止める、コマンド行の静的な分類器です', 'not a stop: what the hook refuses'],
  [README, 'AI の普段の誤操作を止めるための保険で', 'not a stop: what the gate is for'],
  // #199 (Q3): plain stops (stop / 止める)
  [file('skills/project/branch-workflow/SKILL.md'), '（終了コード 1）: 何も変えずに統合を止め、出力を最後の 1 通で知らせる', 'X3: integrate-check found the user\'s work in the main checkout'],
  [file('skills/project/branch-workflow/SKILL.md'), 'オーナーの返答の後に進める）', 'X3: integrate-check found the user\'s work in the main checkout'],
  [file('shared/documents/harness-upgrade.md'), 'があると毎回止まった', 'not a stop: what 3.4.2 did (history)'],
  [file('shared/documents/harness-upgrade.md'), '新しい版の hook なら通るマージを止めることがある', 'not a stop: what the hook refuses (the old hook in the main checkout)'],
  [file('shared/documents/harness-upgrade.md'), '止まったときは、止めた hook のメッセージを読み', 'not a stop: what the hook refuses (how to go on after the old hook refused the merge)'],
  [SUPERPOWERS('finishing-a-development-branch'), '(exit 1): change nothing, stop integrating and report its output in the final message (exception X3', 'X3: integrate-check found the user\'s work in the main checkout'],
  [SUPERPOWERS('brainstorming'), 'Stop mid-way only for the exceptions X1-X8 in that section', 'the rule that closes the stop exceptions'],
  [QC, 'merge を止める静的分類器', 'not a stop: what the hook refuses'],
  [QC, '## 途中で止まる場面（例外）', 'the rule that closes the stop exceptions (heading)'],
  [QC, '途中で止まるのは `documents/development/development-policy.md` §1.0「承認後の進め方」の例外だけ', 'the rule that closes the stop exceptions'],
  [TR, '## 止まる条件（例外）', 'the rule that closes the stop exceptions (heading)'],
  [CASES, 'そこにはフラグが無いのでフックが止めるため', 'not a stop: what the hook refuses'],
  [HOOKS, 'push / merge 系を止める）が効く', 'not a stop: what the hook refuses'],
  [HOOKS, '実体がシグナルで終わった場合は止める（exit 2）', 'not a stop: what the hook refuses'],
  [HOOKS, '止める（exit 2）と、Bash / PowerShell と Agent のすべての呼び出しが止まり', 'not a stop: what the hook refuses'],
  [HOOKS, 'ゲートは AI の普段の誤操作を止めるためのもので', 'not a stop: what the gate is for'],
  // 3.7.3 (#241, C1 / C2): the fail-closed Codex gate registration - what the gate refuses, not an AI stop.
  [HOOKS, '同じ位置で command だけを止める側の形', 'not a stop: what the gate refuses (the fail-closed registration to put in place)'],
  [file('shared/documents/harness-upgrade.md'), '止める側にするなら、上の「登録の位置」のとおり', 'not a stop: what the gate refuses (the fail-closed registration to put in place)'],
  [file('shared/documents/harness-upgrade.md'), 'この写しが無い場所ではシェルのコマンドをすべて止める', 'not a stop: what the gate refuses (a branch without the gate copy)'],
  [QPOLICY, '導出失敗（`scope_error`）として止める', 'not a stop: the scope derivation fails closed and is recorded'],
  // 3.8.0 (#248, A5): owner-guard - what the guard sends back (a question without a class, a 延長 below the limit, an
  // operation asked of the user), not a stop point. The only questions it leaves are those §1.0-9 / 10 already allow.
  [GUARD, '目的: AI のうっかり（区分の無い質問、調べずに聞く質問、上限の内の延長を聞く質問、ユーザーに操作を頼む応答）を', 'not a stop: what owner-guard sends back (its header)'],
  [GUARD, 'deny（区分を付けて聞き直す）', 'not a stop: what owner-guard sends back (its header)'],
  [GUARD, 'の末尾の assistant の文）に、ユーザーへの操作の依頼', 'not a stop: what owner-guard sends back (its header)'],
  [GUARD, '// ユーザーへの操作の依頼。', 'not a stop: the list of requests owner-guard sends back'],
  [GUARD, '最後の応答で、ユーザーに操作を頼んでいます', 'not a stop: the guard\'s refusal (do it yourself; class D only with [本人の操作])'],
  [SUPERPOWERS('finishing-a-development-branch'), 'Report any flagged files to the owner under X3.', 'X3: cannot rule out local changes'],
  [file('templates/hooks/context-handoff.cjs'), 'Stop stdout must stay empty', 'event name'],
  [file('templates/hooks/context-handoff.cjs'), "Stop: 'marker', SessionStart: 'restore'", 'event names', 2],
  [file('templates/hooks/quality-gate.cjs'), 'script blocks, stop-parsing token', 'PowerShell syntax'],
  [HOOKS, '再使用や自動マージを止めて枝の', 'X7: failed review tracking'],
  [RUNTIME, '自動マージを止めて登録・信頼・版・ツール名を調べる', 'X7: failed review tracking'],
  [HOOKS, 'オーナーの判断を待つフェーズ（requirements・design・quality・production', 'not a stop: what owner-guard sends back (延長 below the limit, judged by the last round of the phases that wait for the owner; 延長:停滞 etc. still ask X1)'],
  [HOOKS, '`OWNER_STOP_PHASES`）の巡のうち最後に予約・取り直しされたもの', 'not a stop: what owner-guard sends back (延長 below the limit, judged by the last round of the phases that wait for the owner; 延長:停滞 etc. still ask X1)'],
  [HOOKS, '引用符の無い規則の言及（「ユーザーに実行してくださいと頼まない」のような文）は拾うことがある', 'not a stop: a limit of what owner-guard sends back'],
  [GUARD, '今のブランチの review-budget の状態で、オーナーの判断を待つ', 'not a stop: what owner-guard sends back (延長 below the limit, judged by the last round of the phases that wait for the owner; 延長:停滞 etc. still ask X1) (its header)'],
  [GUARD, '最後の巡を探すフェーズ: オーナーの判断を待つフェーズ', 'not a stop: what owner-guard sends back (延長 below the limit, judged by the last round of the phases that wait for the owner; 延長:停滞 etc. still ask X1)'],
  [GUARD, 'オーナーの判断を待つフェーズの巡のうち、最後に予約・取り直しされた', 'not a stop: what owner-guard sends back (延長 below the limit, judged by the last round of the phases that wait for the owner; 延長:停滞 etc. still ask X1)'],
  [POLICY, '最後に予約したレビュー（オーナーの判断を待つ requirements', 'not a stop: what owner-guard sends back (延長 below the limit, judged by the last round of the phases that wait for the owner; 延長:停滞 etc. still ask X1) (§1.0-9)'],
  [GUARD, '（limit＋オーナーが承認した extend の巡）に達していないときだけ deny', 'not a stop: what owner-guard sends back (its header)'],
  [HOOKS, 'ユーザーへの操作の依頼（「実行してください」', 'not a stop: what owner-guard sends back'],
  [HOOKS, '差し戻しの文は日本語で、何をすればよいか', 'not a stop: what owner-guard sends back'],
  [file('shared/documents/harness-upgrade.md'), '最後の応答でのユーザーへの操作の依頼を差し戻す', 'not a stop: what owner-guard sends back'],
  [README, '最後の応答でユーザーに操作を頼んだとき（「実行してください」等。', 'not a stop: what owner-guard sends back'],
  [README, 'ユーザーへの作業依頼のガード', 'not a stop: owner-guard in the file trees', 2],
  [README, 'ユーザーへの作業依頼を見る `owner-guard.cjs`', 'not a stop: owner-guard in the file table'],
  // #199 (cycle 3 L2): inflected and modal forms
  [TR, '② で中断する場合、および全反復の完了時は', 'X5: option ② (stop the repair) after the user decided'],
  // #199 (cycle 4 Q1): waits, interruptions and hand-overs
  [QC, '判断・待っている修正版を、プロジェクトの依存監査の Issue', 'not a stop: a fix release being waited for'],
  [file('shared/documents/coding-rules/common-rules.md'), '影響の判断・待っている修正版', 'not a stop: a fix release being waited for'],
  [QC, 'ユーザーに状態の操作は頼まない。', 'negation'],
  [QPOLICY, 'ユーザーに状態の操作は頼まない）③中断。', 'X1: the options at the review limit'],
  [CASES, 'OK の後のマージ・反映は AI が行う（オーナーに操作を頼まない）', 'negation'],
  [SCHEMA, '**確認待ち**（順序 B で最後の 1 通の返答を待つ間）', 'final message: order B waits for the answer', 2],
  [SCHEMA, '**確認待ち**（順序 B で返答を待つ間）', 'final message: order B waits for the answer'],
  [RUNTIME, '予約直後に中断した場合も保守的に一巡消費する', 'not a stop: how an interrupted reservation is counted'],
  [file('shared/documents/harness-upgrade.md'), 'ユーザーへのレビュー依頼が行われること', 'before approval: Design Gate'],
  [QC, 'どちらか判断できなければ、名前を示して止まり、オーナーに確かめる', 'X3: whether the user\'s file enters the change'],
  [QC, 'それより前のコミットに入っている、またはすでに push している場合は、名前を示して止まる（例外 X3）', 'X3: the user\'s file is already in the history'],
  [file('shared/documents/harness-upgrade.md'), 'それより前のコミットや push 済みなら名前を示して止まる', 'X3: the user\'s file is already in the history (summary)'],
  // #199 (cycle 5 L1 / L2): "Stop there." and stopping servers / processes
  [SUPERPOWERS('brainstorming'), 'Stop there.', 'before approval: Design Gate'],
  [TR, '**サーバー停止（必須）**: 実行後は必ず停止する', 'not a stop point: stopping a server or process'],
  [file('skills/project/worktree-parallel/SKILL.md'), '作業完了時は起動したサーバーを停止し', 'not a stop point: stopping a server or process'],
  // 3.11.0 (#266): the leftovers of finished work. What cannot be told apart is asked about in the final message.
  [QC, '起こしたサーバーとコンテナを止め、本体の場所', 'not a stop point: stopping a server or process'],
  [QC, '「聞く」と出たものは、最後の 1 通でオーナーに聞く', 'final message (X3: files that are nowhere else)'],
  [file('skills/project/worktree-parallel/SKILL.md'), '「聞く」は最後の 1 通でユーザーに聞く（例外 X3）', 'final message (X3: files that are nowhere else)'],
  [file('skills/project/worktree-parallel/SKILL.md'), '「聞く」にユーザーが消してよいと答えたとき', 'not a stop: what to do after the answer'],
  [file('skills/project/branch-workflow/SKILL.md'), '途中で止めた作業と、後からマージされた作業の残り物', 'not a stop: what the list shows'],
  [file('shared/documents/harness-upgrade.md'), 'AI がこの一覧をオーナーに示し、承認を受けてから', 'X3: temporary directories without a recorded owner'],
  [README, '消せないものがあって止めた', 'not a stop: an exit code'],
  [README, 'マージの後（中断したときはその時点）に削除', 'not a stop: when to delete the pack'],
  // 3.11.0 (#267, #268): Docker is shared with the owner's other work, so starting or restarting it is the owner's own act.
  [DOCKER, '直に起動・再起動・停止しない', 'negation'],
  [DOCKER, '会話から起動した Docker は会話の終了と一緒に止まり', 'not a stop: why Docker is not started from the session'],
  [DOCKER, '止まっていたら、オーナーに起動を頼む', 'the owner\'s own act: starting Docker'],
  [DOCKER, '会話の終了と一緒に止まるためです。', 'the owner\'s own act: starting Docker (the sentence to send)'],
  [DOCKER, '動いているコンテナの一覧を添えてオーナーに頼む', 'the owner\'s own act: restarting Docker'],
  [DOCKER, '一覧に出る「止め方」のコマンドで止めてから', 'not a stop point: stopping a server or process'],
  [DOCKER, '反映に Docker の再起動が要るので、オーナーに頼む', 'the owner\'s own act: restarting Docker'],
  [file('shared/documents/harness-upgrade.md'), '止まっている Docker は、会話から直に起動しない', 'negation'],
  [file('shared/documents/harness-upgrade.md'), 'オーナーに頼み、AI の起動を認められたときだけ', 'the owner\'s own act: starting Docker'],
  [README, '止まっている Docker Desktop を、会話から切り離して起動します', 'not a stop: what start-docker does'],
  [README, '応答しない（オーナーに頼む文を出します）', 'the owner\'s own act: starting Docker'],
  // 3.11.0 (#269): command-guard - commands the hook refuses, and what it tells the AI to do instead.
  [CMD_GUARD, '会話から直に起動・再起動・停止しないでください。', 'negation'],
  [CMD_GUARD, 'ほかの作業のコンテナも止まります。', 'not a stop: why the command is refused'],
  [CMD_GUARD, '止まっていたらオーナーに起動を頼み', 'the owner\'s own act: starting Docker'],
  [CMD_GUARD, 'const add = (rule, detail, fact, stop)', 'not a stop: code', 1],
  [CMD_GUARD, '{ fact } : {}), ...(stop', 'not a stop: code', 1],
  [CMD_GUARD, "(name === 'systemctl' &&", 'not a stop: code'],
  [CMD_GUARD, "add('ほかの作業も止まり得る停止', text);", 'not a stop: code'],
  [CMD_GUARD, '誰のものか分からないものを消す・上書きする・止める。', 'not a stop: what the second AI is asked to refuse'],
  [CMD_GUARD, '文字列を載せない（止める案内は出す）', 'not a stop: code'],
  [CMD_GUARD, '変われば、聞き直す）', 'not a stop: what the hook sends back'],
  [CMD_GUARD, "'直し方: 対象の持ち主を確かめる読み取りを先に行い", 'not a stop: what the hook sends back'],
  [CMD_GUARD, 'この文面を示して、オーナーに確認してください', 'X3: the second AI gives no answer for a command that may not be undone'],
  [CMD_GUARD, 'module.exports = {', 'not a stop: code'],
  [POLICY, '途中で止まったときにどこまで進んだかも', 'not a stop: why one command does one thing'],
  [HOOKS, '入力の無い `cat > ファイル`', 'not a stop: what command-guard refuses'],
  [HOOKS, '止めるたびに別の AI に聞く', 'not a stop: what command-guard asks another AI'],
  [HOOKS, 'オーナーが答えた後や、対象が変わった後', 'not a stop: what command-guard asks another AI'],
  [HOOKS, '聞く形はすべて止まる', 'not a stop: what command-guard refuses'],
  [HOOKS, '理由と直し方を返して止める。', 'not a stop: what command-guard refuses'],
  [HOOKS, '40 秒で打ち切り・起動できない・形が違う', 'not a stop: what command-guard refuses'],
];

function walk(rel, out) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return;
  const stat = fs.statSync(abs);
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(abs)) walk(path.posix.join(rel, name), out);
  } else if (TEXT_FILE.test(rel) || rel === 'README.md') {
    out.push(rel);
  }
}

function hits() {
  const files = [];
  for (const rel of SCOPE) walk(rel, files);
  const found = [];
  for (const file of files) {
    const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split(/\r?\n/);
    // Sentence by sentence: a stop instruction appended to an allowed sentence on the same line is still caught.
    lines.forEach((line, index) => {
      for (const sentence of line.split(/(?<=。)|(?<=[.!?])\s+/)) {
        if (PATTERNS.some((pattern) => pattern.test(sentence))) found.push({ file, line: index + 1, text: sentence });
      }
    });
  }
  return found;
}

const allowedFor = (hit) => ALLOWED.filter(([file, snippet]) => file.test(hit.file) && hit.text.includes(snippet));

test('every ask/stop point in the distributed text is mapped to a stop exception (#188)', () => {
  const unmapped = hits().filter((hit) => allowedFor(hit).length === 0)
    .map((hit) => `${hit.file}:${hit.line}: ${hit.text.trim().slice(0, 160)}`);
  expect(unmapped).toEqual([]);
});

test('the stop patterns leave stopping servers and processes alone, and still catch a stop (#199 cycle 4 Q2)', () => {
  const flagged = (sentence) => PATTERNS.some((pattern) => pattern.test(sentence));
  for (const sentence of [
    'Remember to stop the dev server after the run.',
    'You must stop the servers you started.',
    'You should stop any process left on the port.',
    'Before starting E2E tests, browser verification, or development servers, stop any existing process on the configured ports.',
    'It is fine to stop existing processes first.',
    'Stop the dev server when the run ends.',
    'Then stop all existing node processes.',
  ]) expect([sentence, flagged(sentence)]).toEqual([sentence, false]);
  for (const sentence of ['You must stop and report.', 'Then stop.', '- stop', 'Stop there.', 'Stop then report.', 'You must stop there and wait.', 'If the push fails, stop the merge and report.', 'You must stop the integration here.', 'Wait until the owner answers.', '承認を待ち、', 'The run halts here.', 'It stops here.', '承認を待つ。', 'ユーザーに作業を依頼する。', 'ここで中断し、報告する。']) {
    expect([sentence, flagged(sentence)]).toEqual([sentence, true]);
  }
});

test('every allow-list entry matches exactly its expected number of lines (no stale entry, no piggybacking)', () => {
  const all = hits();
  const wrong = ALLOWED.map(([file, snippet, , count = 1]) => [file, snippet, count, all.filter((hit) => file.test(hit.file) && hit.text.includes(snippet)).length])
    .filter(([, , expected, actual]) => expected !== actual)
    .map(([file, snippet, expected, actual]) => `${file} :: ${snippet} expected ${expected} got ${actual}`);
  expect(wrong).toEqual([]);
});
