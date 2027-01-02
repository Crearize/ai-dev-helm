---
name: implementation-report
description: PR作成時に使用。実装レポート（計画との対応、品質チェック結果、レビュー指摘対応）をPR descriptionに出力する。
---

# Implementation Report Skill - 実装レポート生成

導入先の補足ファイル `documents/development/project/implementation-report.md` があれば、その段で読む。補足ファイルは製品への当てはめ（コマンド・パス・ポート等）だけを持ち、本スキルの規則を緩めない。食い違えば本スキルが優先する。

## 概要

PR作成時に実装レポートを生成するスキル。`quality-check` スキル通過後、push → PR作成時に実行する（**feature ブランチへの push はゲートされない**。品質ゲートはマージ時および main への直接 push 時に `.quality-check-passed` を検証する）。

承認済みの設計・実装計画と実際の変更差分を比較し、設計との差異・品質チェック結果・レビュー指摘への対応をまとめたレポートを生成する。チャットで伝えるのは最後の 1 通の型（完了・確かめたこと・設計との差異・残・判断が必要なこと。`documents/development/development-policy.md` §1.0「承認後の進め方」7）だけで、テスト結果やレビュー対応の詳細はこのレポート（PR 本文）に書く。

---

## 前提条件

- `quality-check` スキルが完了し `.quality-check-report.json` が存在すること
- `.quality-check-report.json` が見つからない場合はエラーとし、先に `quality-check` スキルを実行する（AI が実行する。ユーザーに促さない）。例外: 差分がハーネスのみの免除（quality-check「ハーネスのみ変更の免除」）に当たる場合はエラーにしない（Step 1 を参照）
- **スピードモードの場合**（quality-check「スピード優先モード」）: レビューは行っていないので、「レビューの中の指摘」は「レビュー未実施（後回し: Issue #n）」と書く。PR を作った後に後回しの Issue を作り、PR 本文にリンクを書き足す（`gh pr edit <n> --body-file <file>`）
- **Step 5 の確認待ちで PR を作る場合**（`documents/development/development-policy.md` §1.0「承認後の進め方」 7 の順序 B）: quality-check はフラグ作成の前だが、`.quality-check-report.json` があれば通常の PR を作ってよい（draft にはしない）。確認の対象は「確認待ち（判断は最後の 1 通）」と書く。返答を受けて実行・記録し、追加するテストなどを同じ PR にコミットした後、レポートを再生成して PR 本文を更新する（`gh pr edit <n> --body-file <file>`）

---

## 実行手順

```
Step 1: .quality-check-report.json を読み取る
  ↓
Step 2: 実装計画ドキュメントを検索・参照
  ↓
Step 3: 計画とGit変更差分を比較し判定
  ↓
Step 4: レポートを生成
  ↓
Step 5: PR descriptionに実装レポートを含めてPR作成
  ↓
Step 6: マージの前に CI の成功を確かめる（PR をマージするとき）
```

---

## Step 1: `.quality-check-report.json` を読み取る

プロジェクトルートの `.quality-check-report.json` を読み取る。

> フォーマットの詳細は [`_schemas/quality-check-report.schema.md`](../_schemas/quality-check-report.schema.md) を参照。

**ファイルが存在しない場合**: 差分（`git diff --name-only <基準 ref>...HEAD`。基準 ref は `documents/development/quality-policy.md` §2。例 `origin/main`）がハーネスのみの免除に当たるときは、レポートに「品質チェック: 免除（ハーネスのみの変更。変更ファイルの一覧）」と書いて作成を続ける。それ以外は、レポートを作らずに先に `quality-check` スキルを実行し（AI が実行する。ユーザーに促さない — 前提条件と同じ）、そのレポートでこの手順をやり直す。

---

## Step 2: 設計・実装計画ドキュメントを検索・参照

`docs/superpowers/specs/` 配下の設計（spec）と `docs/superpowers/plans/` 配下の計画ドキュメントを検索し、設計の末尾の「## 実装時の差異」（無ければ計画の同じ節、作業メモ）を読む。現在のブランチ・Issue に関連する計画を特定する（Issue を使わない運用では、ブランチ名だけで探す）。

- **計画ドキュメントが見つかった場合**: その内容を参照する
- **見つからない場合**: 会話コンテキスト内の計画情報を使用し、レポートに「計画ドキュメント参照不可（会話コンテキストから生成）」と注記する

---

## Step 3: 設計・計画とGit変更差分を比較・判定

```bash
git diff origin/main...HEAD   # origin/main は例。上の基準 ref を使う
```

各Phaseについて以下を判定する：

| 判定 | 条件 |
|------|------|
| 計画通り | 計画に記載された変更内容がdiffに反映されている |
| 差分あり | 設計・計画と実際の変更に差異がある（追加・省略・変更）。記録された「実装時の差異」と照らし、記録に無い差異があれば足す |

---

## Step 4: レポートを生成

「品質チェック結果サマリ」「ゲート上書き・承認」の各項目は、**該当なしの場合も「なし」と明記する**（記載の省略と該当なしを区別できるようにする）。レポートに該当フィールドが存在しない場合は「未記録」と明記する。

### レポートテンプレート

```markdown
## 実装レポート

- モード: 品質優先 / スピード優先（ユーザーの指示の原文: 「…」）（`mode` / `deferred_review.user_instruction`）
- 後回しのレビュー: なし / Issue #n（`deferred_review.issue`。スピードモードのとき）

### 設計・計画との対応
| Phase | 計画内容 | 状態 | 備考 |
|-------|---------|------|------|
| Phase N | [計画内容] | 計画通り / 差分あり | [備考] |

### 設計・計画との差異
- なし / **[設計の該当箇所]** → [どうしたか] / 理由: [理由] / 影響: [影響]（安全側の差異（development-policy §1.0「承認後の進め方」2）は末尾に「安全側（確認なしでマージ）」と、満たす条件①〜⑤を 1 行で添える）

### 確かめたこと
- なし / **[「済み・反映した・送った・直した」と書いたもの]** → [どう確かめたか（コマンドの出力・画面・SHA・URL）] / 確かめていない（[理由]）

### 品質チェック結果サマリ
- リスクレベル: high / medium / low（`risk_level`）
- 客先に出る差分: はい / いいえ（理由: [理由]）（`customer_facing`。はいなら客先に出る部分にかかる中も直した）
- 静的チェック AI 修正パス: N回（打ち切り事由: なし / oscillation）（`lint_cycles` / `lint_abort_reason`）
- テスト設計メモ: verified / retroactive / out_of_scope / not_required（メモ: [パス] または なし）（`test_design.status` / `test_design.memo_path`）
- ミューテーションテスト: 提案 strong / recommended / none（根拠: [`recommendation_basis`]）、判断 executed / declined / not_proposed / deferred と判断者 auto / user（`mutation.recommendation` / `mutation.user_decision` / `mutation.decided_by`。確認待ちなら「確認待ち」）。`declined` の場合は見送り理由（`mutation.decline_reason`）を明記する。実施した場合はスコア N%（生スコア、参考情報。最後の実行がキャッシュを再利用した計測なら「incremental」と付記 — `mutation.incremental`）、実行 N回、生存 N 件（killed n / equivalent n / accepted n / unresolved n / untriaged n / tool_false_negative n）（`mutation.score_raw` / `mutation.runs` / `mutation.survivors`）。判定・実行そのものが不能だった場合は理由（`mutation.reason`: not_configured / out_of_scope / empty_scope / scope_error / tool_error）
- 品質チェックサイクル数: N回（N回目で高指摘ゼロ達成 / 打ち切り事由: なし / cycle_limit / stagnation / structural / 作りの見直し: なし・あり（型と直し方）/ 追加サイクル: N回）（`total_cycles` / `cycle_abort_reason` / `rework` / `cycle_extensions`）
- E2Eテスト: 提案 strong / recommended / none（根拠: [`recommendation_basis`]）、判断 executed / declined / added_only / not_proposed / deferred と判断者 auto / user（`e2e.recommendation` / `e2e.user_decision` / `e2e.decided_by`。確認待ちなら「確認待ち」）。`declined` の場合は見送り理由（`e2e.decline_reason`）を明記する。結果: pass / fail / skipped、検出した問題（`e2e.result` / `e2e.issues`）。新規シナリオがある場合は `e2e.new_scenarios` の各件（シナリオ名と判断: added_and_run / added_only / declined）を明記する
- ドキュメント更新: updated / not_required（`documentation.status`、updated の場合は対象ファイル）
- Flag commit (`.quality-check-passed` `commit`): `<sha>`（本番への反映で、反映元の PR が quality-check を通った commit を PR 本文から探せるようにする。フラグの作成前に PR を作るとき（順序 B・設計との差異の確認待ち）は「未作成」と書き、フラグの作成後に PR 本文を更新する）
- self-improvement: 実施した場合のみ `self_improvement.status` を記載。未実施なら省略（通常の完了条件ではない）

### ゲート上書き・承認
- ゲートパラメータ上書き: なし / [キー: 値]（理由: [理由]）（`gate_parameter_overrides`）
- 打ち切り承認: なし / [打ち切り事由（`gate_override.abort_reasons`: cycle_limit / stagnation）]（理由: [ユーザーの判断根拠]）
- リスクレベル引き下げ: なし / [メモ自己判定 → 採用レベル]（理由: [根拠]）（`risk_level_downgrade`）

### レビュー指摘への対応
| サイクル | 指摘内容 | レビュアー | 対応 |
|---------|---------|---------|------|
| N回目 | [指摘内容] | [レビュアー名（統合レビュアーは観点も）] | 対応済: [詳細] / 対応不要（理由後述） |

### 対応不要と判断したもの
- **[指摘内容]**（[レビュアー名]指摘）: [判断理由]

### レビューの中の指摘（直していないもの）
- なし / **[場所]** [指摘内容]（[レビュアー名]。中 / 既存（差分外）の高）（`action: "PR に記録"` の指摘。スピードモードでは「レビュー未実施（後回し: Issue #n）」）
```

「確かめたこと」には、PR 本文（設計・計画との対応、レビュー指摘への対応 等）で「済み・反映した・送った・直した」と書いたものごとに、確かめ方を 1 行で書く。同じ本文の別の欄に確かめ方があるもの（品質チェック結果サマリのテスト結果、検証レビュアーの確認）は、その欄を指す（例: 「→ 品質チェック結果サマリ」「→ 検証レビュアー N 巡目」）。確かめていないものは「確かめていない」と書き、推測を事実として書かない（`documents/development/development-policy.md` §1.0「承認後の進め方」7「確かめたことと残」）。テストとレビューの結果は下の各欄にあるので、ここでは繰り返さない。

「レビュー指摘への対応」に書くのは直した指摘（高と、客先に出る部分の中）と対応不要と判断したもの。直していない中と既存（差分外）の高は「レビューの中の指摘（直していないもの）」に一覧で書く（quality-check Step 4「指摘の優先度（基準）」）。

---

## Step 5: PR descriptionに実装レポートを含めてPR作成

- 既存のPRテンプレート（`.github/PULL_REQUEST_TEMPLATE.md`）がある場合、テンプレートの実装レポートセクションを実データで埋める
- テンプレートがない場合、Step 4で生成したレポートをそのままPR descriptionに含める

```bash
gh pr create --title "[PRタイトル]" --body "[テンプレート + 実装レポート]"
```

## Step 6: マージの前に CI の成功を確かめる（PR をマージするとき）

PR をマージするときは、PR の CI（必須のチェック）の結論がすべて success になったことを確かめてからマージする。CI が終わる前のマージは、失敗する CI を main に入れる（導入先で、CI が終わる 22 秒前のマージで赤い CI が main に入った）。

```bash
gh pr checks [PR番号] --watch
```

- すべてのチェックが success になるまでマージしない（実行中・失敗中はマージしない）
- CI が失敗したら原因を直し、push した後に、もう一度 CI の成功を確かめる。障害・中断・保留は CI 未設定と区別する。復旧後の再実行で、PR の最新 HEAD に必要な全件の成功を確認するまでマージしない
- CI の無いリポジトリ・PR を使わない取り込みでは、この Step は無い（品質は quality-check とマージゲートで確かめる）
