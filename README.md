# ai-dev-helm

AI コーディングツール（Claude Code, Cursor, Codex）のための汎用開発基盤テンプレートです。

「AI に開発を手伝ってもらいたいけど、毎回同じことを教えるのが面倒」「チーム全員が同じ品質基準で AI を使いたい」——そんな課題を解決します。

## ai-dev-helm でできること

- **スキル**: AI に「やり方」を教える手順書。設計→計画→実装→テスト→レビューの開発フロー全体をカバー
- **ルール**: AI が守るべきコーディング規約。言語・フレームワークごとに定義
- **レビューガイド**: AI がコードレビューする際のチェックリスト
- **開発ドキュメント**: コーディング規約、命名規則、API 設計規約などのベストプラクティス集
- **セットアップ自動化**: 1 コマンドでプロジェクトに導入。Claude Code / Cursor / Codex に対応

---

## 目次

- [クイックスタート](#クイックスタート)
- [セットアップの流れ（詳細）](#セットアップの流れ詳細)
- [スキル一覧](#スキル一覧)
- [品質チェック（quality-check）の詳細](#品質チェックquality-checkの詳細)
- [安全設計](#安全設計)
- [リポジトリ構造](#リポジトリ構造)
- [セットアップ後のプロジェクト構造](#セットアップ後のプロジェクト構造)
- [共有ドキュメントの詳細](#共有ドキュメントの詳細)
- [レビューガイドの詳細](#レビューガイドの詳細)
- [技術スタック別ルールの詳細](#技術スタック別ルールの詳細)
- [CLAUDE.md テンプレートの設計](#claudemd-テンプレートの設計)
- [カスタマイズ方法](#カスタマイズ方法)
- [技術スタックの追加](#技術スタックの追加)
- [FAQ](#faq)

---

## クイックスタート

### 前提条件

- Node.js 20.19 以上がインストールされていること
- Claude Code または Cursor がインストールされていること

### 1. プロジェクトに導入（npx で即実行）

```bash
# プロジェクトのルートに移動
cd /path/to/your-project

# セットアップ実行（git clone 不要）
npx @crearize/ai-dev-helm init
```

導入済みのプロジェクトを新しい版にするときは `upgrade` を使います（`init` の再実行ではありません）。配布物を旧版と新版の描画で比べて、置き換え・三者マージ・保留を決め、最後に配布物のすべてのファイルと hook の登録が入っているかを照合します（入っていないものがあれば終了コード 1）。

```bash
npx -y @crearize/ai-dev-helm@<新版> upgrade --plan     # 何が起きるかを見る（書き込まない）
npx -y @crearize/ai-dev-helm@<新版> upgrade            # 更新し、照合する
npx -y @crearize/ai-dev-helm@<新版> upgrade --verify   # 照合だけ（終了コード 0 で完了）
```

手順・宣言（`exclude`・`owned`・`seed`）・保留の解消は、導入先の `documents/development/harness-upgrade.md` にあります。

### 2. 個人環境のセットアップ（任意）

破壊的なコマンドの実行を防止するグローバル設定を追加します。

```bash
npx @crearize/ai-dev-helm personal
```

### 3. テキストレベル Lint の実行（任意）

言語を問わずテキストレベルで横断チェックする linter を実行します。ハードコードされたシークレット、コメントアウトされたコード塊、期限なし TODO/FIXME、存在しない import、ファイル・ブランチ・コミットメッセージの命名規約を検査します。

```bash
npx @crearize/ai-dev-helm lint [paths..]

# 例: 特定チェックのみ・JSON 出力
npx @crearize/ai-dev-helm lint --checks secrets,import-exists --json
```

- 設定はプロジェクトルートの `.ai-dev-helm-lint.json` で調整できます（`exclude` グロブ、チェックごとの `enabled` / オプション）
- 終了コード: `0` = 問題なし / `1` = 違反あり / `2` = 実行エラー（設定不正など）

### 4. quality-check の共通コンテキスト生成（コーディネータ AI 向け）

```bash
npx @crearize/ai-dev-helm quality-context --cycle 1 --out <scratchpad>/quality-check   # 基準 ref は origin/main（既定の枝が main でない製品はその枝 — quality-policy §2。無ければ origin/master、リモート追跡の trunk が無いときだけローカルの main / master）
npx @crearize/ai-dev-helm quality-context --cycle 2 --out <scratchpad>/quality-check
```

quality-check Step 4 のレビュアーに渡す共通コンテキスト（`cycle-<N>/context.md`）の決定的な部分を生成します。変更ファイル一覧・差分（長い場合は `diff.patch`）・完全性の証跡・変更ファイルのスナップショット、サイクル 2 以降は前サイクルの統合指摘一覧（`findings.json`）とスナップショットからの修正差分（`fix-diff.patch`）を出力します。リポジトリ内への出力は拒否します。`--out` を省くと、呼ぶたびに OS の一時ディレクトリ配下に新しい専用のディレクトリ（`ai-dev-helm-qc-<リポジトリ名>-<ランダム>/quality-check`。POSIX では本人だけが読める）を作って書き、そのパスを `out:` の行に出します。そのため前のサイクルの出力を読むサイクル 2 以降と `--check-untracked` は、前のサイクルと同じ `--out` が必要です（無いとエラーになります）。生成物には差分全文と変更ファイルのコピーが含まれるため、共有マシンでは `--out` を保護されたディレクトリに向け、マージの後（中断したときはその時点）に削除してください。`--out` を省いた分は、下の `leftovers` が消します。

### 4b. スキルのリンクの作成・確認（clone・worktree の作成後）

```bash
npx @crearize/ai-dev-helm link-skills [--dir .] [--tools claude,codex,cursor] [--dry-run]
```

### 4c. リモートの無い統合の事前確認

feature の worktree で実行する読み取りだけのコマンドです（push・merge・switch はしません）。main のチェックアウトが trunk を開いていないこと、その追跡ファイルの未コミットの変更、main が feature の祖先でないこと、feature が足すパスにある追跡されていないもの（未追跡・ignore 済みのファイル、それらを含むディレクトリ、ファイルになっている親のパス）、feature が変えるファイルに付いた skip-worktree / assume-unchanged（`git status` に出ない手元の変更）を名前つきで出します。関係の無い未追跡ファイルは見ません。最後の行が `integrate-check: OK` / `integrate-check: NG …` の判定です（終了コードは 0 = 問題なし / 1 = 問題あり / 2 = 使い方の誤り。出力が `integrate-check:` で始まらなければ判定ではありません）。`--main` の相対パスはカレントディレクトリを基準にします。手順は branch-workflow スキルの「リモートの無いプロジェクトの取り込み」です。

```bash
npx @crearize/ai-dev-helm integrate-check --main <main のチェックアウト> [--trunk main]
```

clone や `git worktree add` の直後は、それぞれの作業場所で `link-skills` を実行します。`skillTargets` で配置した実体は残し、Claude には `.claude/skills/<名前>`、Codex には既存の場所から検出できない分だけ `.agents/skills/<名前>` を用意します。Windows ではジャンクション、ほかの環境では相対シンボリックリンクを使います。Claude の旧全体リンクは従来の参照先を保って移行します。切れたリンクや別の場所を指すリンク、既存ファイルとの競合は上書きせず報告します。Git の初期化前に作成した場合は初期化後にも実行し、生成したリンクをローカルの除外に登録してください。

```bash
npx @crearize/ai-dev-helm hook-selftest [--dir .]
```

導入先にインストールされている quality-gate・review-budget・command-guard・owner-guard の hook に、同梱の判定表（quality-gate 16 件・review-budget 6 件・command-guard 8 件・owner-guard 19 件。owner-guard は登録したコマンドの形でも判定ごとに 1 件ずつ）を実行します。あわせて登録・hook の写し・スキルの写しを照合し、通った項目を `ok install:` の行で出します。失敗に数えない注意（導入先が書いた fail-open の Codex の gate の登録など）は `WARNING install:` の行で出し、終了コードは変えません。1 件でも違えば終了コード 1 です。導入先では、マニフェストの版の CLI（`npx -y @crearize/ai-dev-helm@<.ai-dev-helm.json の version> hook-selftest`）で流します。それより古い CLI では合格にしません（`documents/development/harness-upgrade.md` の更新の手順 7）。

### 4d. 作業の残り物の片付け

```bash
npx @crearize/ai-dev-helm leftovers [--clean] [--branch <枝>] [--json] [--dir .]
```

ハーネスの一時フォルダ・ブランチ・`.worktrees/` の作業ツリー・ポートの割当と、Docker のコンテナ・ネットワーク・ボリューム・イメージの残り物を、持ち主と統合済みかどうかと一緒に出します。既定は一覧だけで、何も変えません。`--clean` は、この導入先のもので、終わっていて、使用中と分からず、ほかに無いファイルも無いものだけを消します（強制の指定は使いません）。git が無視しているもののうち、作り直せるもの（skill のリンクの一覧、`.worktree-setup-done`、`test-results-*` など）と、本体との違いがポートの番号と足した作業ツリー名だけの `.env` は、ほかに無いファイルに数えません。Linux・macOS では、root やシステム用のアカウントのプロセスと、`ssh-agent` のように自分を隠すプロセスがどこで動いているかは分かりません。作業ツリーとそこで開いているブランチは、`--branch` で名指ししたときだけ消します。ほかの道具が作った `.worktrees/` の外の作業ツリー、持ち主の分からないもの、リモートのブランチは消しません。終了コードは 0 = 終わった / 1 = 消せないものがあって止めた / 2 = 使い方の誤り。

Docker のものの持ち主は、作るときに付けた印（[linux-testing.md](shared/documents/linux-testing.md)「Docker の後片付け」）か、compose を起動した作業ツリーで決めます。名前だけでは決めません。動いているコンテナと、データが入っているかもしれないボリュームは残します。その間は、同じ作業の作業ツリーと、そのブランチも残します。Docker が無い・止まっている・別のマシンのものにつながっているときは、Docker を調べずにほかを片付けます。ただし、compose の設定がある作業ツリーとそのブランチは残すので、Docker が動いてからもう一度流してください。

```bash
npx @crearize/ai-dev-helm start-docker
```

止まっている Docker Desktop を、会話から切り離して起動します（Windows・macOS）。会話から直に起動すると、会話の終了と一緒に Docker が止まるためです。オーナーが AI の起動を認めたときに使います。停止と再起動の機能はありません。終了コードは 0 = Docker が応答する / 1 = 応答しない（オーナーに頼む文を出します）。

### 4e. 設計の検査（形式検証）

設計の模型（`.mjs`）を渡すと、守る決まりが起こり得るすべての場合に成り立つかを調べます。調べ方は 4 つです。`explore` は操作の順番をすべて、`enumerate` は組み合わせをすべて調べ、`prove` はどんな値でも成り立つことを、`compatible` は決まり同士が矛盾しないことを Z3 で証明します。わざと壊した設計で違反が出ることも同時に確かめるので、何も調べていない検査は合格になりません。

```bash
npx @crearize/ai-dev-helm verify-design <模型.mjs> [<模型.mjs> …]
```

終了コードは 0 = すべての決まりが成り立つ / 1 = 違反がある / 2 = それ以外（未確認、模型の誤り、道具の失敗）です。結果は画面と、模型と同じ場所の `<名前>.result.json`・`<名前>.result.md` に出ます。上限は 1 ファイル 60 秒（Z3 を初めて取得する時間は数えません）と、1 つの探索 20 万状態で、超えた分は「未確認」になります。Z3（約 41 MB）は `prove`・`compatible` を初めて使うときに、利用者ごとのキャッシュへ入れます。製品の依存や lockfile には何も足しません。

### 5. Codex のフックの信頼の確認

```bash
npx @crearize/ai-dev-helm codex-trust --dir . [--codex-home <Codex の設定の場所>]
```

Codex は、信頼されていないフック（新しいもの、または `.codex/hooks.json` の登録が変わったもの）を警告なしに飛ばします。フックを信頼するまで（Codex の起動時の確認（Hooks need review）か `/hooks` で信頼します）、quality-gate も review-budget も動きません。`hooks.json` を変えたら再び信頼し、Codex のアカウント・設定の場所（`CODEX_HOME`）を切り替えたら、切り替えた先でも信頼します。このコマンドは、Codex の `config.toml` とプロジェクトの `.codex/hooks.json` を読み取るだけで、Codex の設定には書き込みません。読む場所は `--codex-home` > `CODEX_HOME` > `~/.codex` の順で、読んだファイルを必ず表示します。

- 終了コード: `0` = 問題なし（`.ai-dev-helm.json` の `tools` に codex が無く、Codex が読む `.codex/hooks.json`（linked worktree では本体側のもの）も無いプロジェクトは、Codex の設定を読まずに `NOT APPLICABLE` と出して 0） / `1` = `ACTION REQUIRED`（プロジェクトかフックが信頼されていない、別の綴りのパスでだけ信頼されている、信頼の後に登録が変わった、無効にされている、コマンドを呼ぶフックでないため信頼が今も有効か計算できない、信頼しても動かない `onFailure: "block"`、Codex が `hooks.json` を読み込めない） / `2` = 読めない・確かめられない（読もうとしたパスを表示。空の `--codex-home`、1 MB を超えるファイルも含む。`CANNOT CONFIRM` は、この道具が知らない項目があってハッシュを確かめられないとき）
- git の linked worktree では、Codex と同じく本体（main checkout）側の `hooks.json` を読み、どれを読んだかを表示します
- 詳細は [harness-hooks.md](shared/documents/harness-hooks.md) の「効く範囲と限界」

### ローカルインストールで実行する場合

```bash
# リポジトリを取得
git clone https://github.com/Crearize/ai-dev-helm.git

# プロジェクトのルートに移動して実行
cd /path/to/your-project
node /path/to/ai-dev-helm/bin/cli.js init
```

---

## セットアップの流れ（詳細）

### `ai-dev-helm init` の対話フロー

セットアップは対話形式で進みます。以下が実際の流れです。

#### Step 1: プロジェクト名の入力

```
ai-dev-helm Setup
=================

Project initialization mode

Project name: MyApp
```

ここで入力した名前が `CLAUDE.md` や `.cursorrules` のヘッダーに反映されます。

#### Step 2: AI ツールの選択

```
Select AI tool(s) (enter numbers separated by spaces, e.g. "1 3"; Enter for all three):
  1) Claude Code
  2) Cursor
  3) Codex (OpenAI)
>
```

使用する AI ツールを選びます（複数可、スペース区切り）。何も入力せずに Enter で 3 つすべて（既定）になります。どのツールもプロジェクトで使われうるため、3 つを入れておくのが基本です。使わないツールのルート規則・hook の登録は、そのツールを起動しない限り動かないだけで害はありません。

#### Step 3: スキル範囲の選択

```
Select skill scope:
  1) All skills (superpowers + project)
  2) superpowers skills only
  3) project skills only
  4) Custom selection
> 1
```

| 選択肢 | 内容 |
|--------|------|
| All skills | 開発プロセス（superpowers）+ プロジェクト運用（project）の全スキル |
| superpowers only | 設計・計画・委譲・ブランチの仕上げなど開発プロセスのスキルのみ（設計の段階で呼ぶ `formal-verification` は一緒に入る） |
| project only | 品質チェック・ブランチ管理などプロジェクト運用のスキルのみ |
| Custom selection | superpowers は全て取り込み、project スキルを番号指定で個別選択する（`formal-verification` は選ばなくても入る） |

#### Step 4: 技術スタックの選択

```
Available tech stacks (enter numbers separated by spaces):
  1) java-springboot
  2) nextjs-react
> 1 2
```

プロジェクトで使う技術スタックを選びます（複数可、スペース区切り）。
選んだスタックに応じて、対応するコーディングルール・レビューガイド・ドキュメントが配置されます。

> **Note**: スタックが 1 つしかない場合は自動適用されるため、この選択は表示されません。

#### Step 5: セットアップ完了

```
--- Setting up skills ---
  Skills copied to skills/

--- Setting up documents and review guides ---
  Documents and review guides copied
  Lint assets copied to lint/
  PR template copied
  .gitignore updated (7 entries added)

--- Setting up AI tool configuration ---
  claude: .claude/skills created 19 skill link(s)
  cursor: .cursor/skills created 1 skill link(s)
Setting up Claude Code...
  quality-gate hook copied
  settings.json created
  CLAUDE.md created
  Claude Code setup complete
Setting up Cursor...
  Rule created: backend-coding.mdc
  Rule created: frontend-coding.mdc
  .cursorrules created
  Cursor setup complete

  .ai-dev-helm.json written (applied version: x.y.z)

Setup complete!

Next steps:
  1. Review and customize CLAUDE.md / .cursorrules
  2. Update tech stack and port information
  3. Add project-specific coding rules
  4. Run the lint-scaffolding skill to wire the lint/ assets and create the lint:all command
  5. Commit the generated files
```

#### 適用バージョンの記録（`.ai-dev-helm.json`）

init 完了時、プロジェクトルートに `.ai-dev-helm.json` が生成されます。取り込んだ ai-dev-helm のバージョン・ツール・スタック・適用日時が記録されるため、「今このプロジェクトは何バージョンを取り込んでいるか」をいつでも確認でき、次回の同期時に差分確認の起点として使えます。`upgrade` は、ここに記録した構成（3.7.0 から `projectName`・スキルの一覧・宣言も）で旧版と新版を描画して比べ、版・直前の版（`upgradedFrom`）・保留（`pending`）・完了（`complete`）を書き換えます。導入先が足した独自のキーは残します。

```json
{
  "version": "x.y.z",
  "tools": ["claude-code", "cursor", "codex"],
  "stacks": ["nextjs-react"],
  "skillScope": "all",
  "appliedAt": "2026-06-10T08:00:00.000Z"
}
```

### 非対話モードと再実行時の扱い

質問に答えられない環境（CI・AI エージェント）では、オプションで全部指定します。TTY が無く必須の値（`--project-name`、`--tools`）が欠けていると、質問せずに終了コード 1 で終わります。

```bash
npx @crearize/ai-dev-helm init --yes                                   # 既定値: プロジェクト名=ディレクトリ名、ツール=claude-code,cursor,codex（3 つすべて）、スキル=all
npx @crearize/ai-dev-helm init --project-name my-app --tools claude-code,codex --stacks <stack> --skills all
```

- `--skills` は `all` / `superpowers` / `project` / プロジェクトスキル名のカンマ区切り。`--stacks` は未指定なら、選べるスタックが 1 つのときだけそれを使う（`--yes` で複数あるときは「選ばなかった」と表示）
- 導入済みのプロジェクト（`.ai-dev-helm.json` がある）で `init` を実行すると、`upgrade` を案内して何もせずに終わります。`--force` を付けたときだけ、3.7.0 より前と同じ再実行になります。その扱いは 2 種類です。ハーネス所有のファイル（`skills/`、`documents/development/`（既定の seed — `error-codes.md`・`naming-conventions.md`・`coding-rules/`・`test-recommendation-ledger.md`・`formal-verification-ledger.md` — は無いときだけ作る）、フック、Codex エージェント）は常に最新版で上書きします。利用者が編集する前提のファイル（`.claude/rules/`・`.codex/rules/`、`.github/review-*.md`、`.github/PULL_REQUEST_TEMPLATE.md`、`lint/`）は、`init` が書いた内容の sha256 を `.ai-dev-helm.json` の `files` に記録し、編集されていなければ更新、編集済み・記録なし（3.2.x からの更新など）なら上書きせず `<file>.ai-dev-helm-new` に新しい版を置いて、最後に `ACTION REQUIRED` で一覧を出します。取り込みは AI が `harness-upgrade.md` の手順で行い、オーナーの作業はありません。`*.ai-dev-helm-new` は `.gitignore` に追加されます
- `.gitignore` では、`/.worktrees/` のようなルート固定の行を同じものとして扱い、旧 `reports/mutation/` は `**/reports/mutation/` に置き換えます

### 1.12.x からの移行

1.12.x 以前を取り込んでいるプロジェクトは、次の 3 点で最新版に追随します。

1. **`npx -y @crearize/ai-dev-helm@<更新先の version> init` を再実行する**（`@crearize/` を付けない `npx` は、手元に無いと npm の別の名前を取りに行くので使わない） — 新スキル（`test-recommendation`）・台帳雛形・改訂済みドキュメントが配置されます。台帳（`documents/development/test-recommendation-ledger.md`）は copy-if-missing のため、既存の台帳は上書きされません。あわせて quality-gate フックの登録も修復されます: `.claude/settings.json` は `hooks.PreToolUse` の quality-gate エントリの `timeout` が 30 未満（または未指定）なら 30 に引き上げられ、登録自体が無ければテンプレートのエントリが追記されます（既存のユーザー hook・その他のキーは温存）。`.codex/hooks.json` も同様に timeout が引き上げられ、イベント名がトップレベルにある旧形式は `hooks` キー配下へ移行されます。手動で直す場合は、両ファイルの quality-gate エントリの `timeout` が 30 未満なら 30 にしてください（フック本体の内部デッドラインは 20 秒で、それより短い登録だと途中で kill され、出力が無いまま「許可」と解釈されます）
2. **ハーネス設定ファイル（CLAUDE.md / AGENTS.md / `.cursorrules`）の `### Quality Gate Overrides` から `mutation_threshold_high` / `mutation_threshold_medium` / `mutation_mode_medium` の宣言を削除する** — quality-check はこれらのキーを認識しなくなりました（認識するのは `mutation_budget_minutes` のみ）。hook は `Quality Gate Overrides` / `mutation_budget_minutes` の文字列を含む差分行だけを見るため、旧キーの宣言を削除するだけの差分はハーネスのみ変更として免除されます
3. **`.quality-check-report.json` を読む自作ツールがある場合は追随する** — 旧トップレベルの `e2e_result` / `e2e_issues` は `e2e` オブジェクトに置き換わり、`mutation.mode` / `mutation.score` / `mutation.threshold` は廃止されました（スキーマは `skills/project/_schemas/quality-check-report.schema.md`）

### `ai-dev-helm personal` の対話フロー

個人のグローバル環境に安全設定を追加します。

```
ai-dev-helm Setup
=================

Personal environment setup

Available options:

  1) Claude Code global settings
     Block destructive commands, safety hooks

  2) Cursor global settings guide
     Copy recommended rules to clipboard

  3) Codex global settings
     Merge ~/.codex/config.toml with safe defaults + rules

  4) Claude Code: keep a conversation record across /compact and /clear (context-handoff)
     Copy the hook to ~/.claude/hooks and register it with --scope=global (quiet in projects that register their own)

  5) Claude Code: look at risky commands before they run (command-guard)
     Copy the hook to ~/.claude/hooks and register it with --scope=global (quiet in projects that register their own)

Select options (space-separated): 1 2 3 4 5
```

| 選択肢 | 何が起きるか |
|--------|-------------|
| 1) Claude Code | `~/.claude/settings.json` に破壊的コマンドのブロックルールを追加（既存設定は自動バックアップ） |
| 2) Cursor | 推奨ルールをクリップボードにコピー（Cursor の設定画面に手動で貼り付け） |
| 3) Codex | `~/.codex/config.toml` に安全デフォルト（approval_policy / sandbox_mode / model）と破壊的コマンド拒否 `[[rules]]` をマージ（既存設定は自動バックアップ） |
| 4) context-handoff | `~/.claude/hooks/context-handoff.cjs` に写し、`~/.claude/settings.json` に `--scope=global` で登録（各イベント 1 回。再実行で重ならない）。導入先でないプロジェクトでも、コンパクトと `/clear` の前後で会話の記録を残す。プロジェクト側に登録があるプロジェクトでは何もしない |
| 5) command-guard | 危ないコマンドの検査を、同じ形で `~/.claude/` に入れる（判断に使う `context-handoff.cjs` の本体も写す）。導入先でないプロジェクトにも効く |

**ブロックされるコマンドの例:**
- `rm -rf /`, `rm -rf ~`, `rm -rf .`
- `git push --force` (main/master ブランチ)
- `git reset --hard`
- `git clean -fd`
- `docker system prune`
- `npm publish`, `pnpm publish`, `yarn publish`

---

## スキル一覧

スキルは AI に「どうやって作業するか」を教える手順書です。Claude Code では `/スキル名` で呼び出せます。

### superpowers スキル（開発プロセス）

設計から仕上げまでの進め方のスキルです。[superpowers](https://github.com/obra/superpowers)（MIT License、Copyright (c) 2025 Jesse Vincent）を元にしています。3.9.0 で上流との同期をやめ、このリポジトリの文書として管理しています（元の著作権表示は `skills/superpowers/LICENSE`）。

| スキル名 | 概要 | いつ使うか |
|---------|------|-----------|
| **brainstorming** | アイデアを設計に落とし込む | 実装の前に必ず使う。設計 → 設計レビュー → ユーザーへのレビュー依頼と承認（Design Gate）。承認後は確認せずに最後まで進め、設計との差異が無ければマージまで行う。安全側でない差異があればマージの前に確認 |
| **writing-plans** | 実装計画を策定する | 設計完了後、コードに触る前に計画を書く |
| **subagent-driven-development** | サブエージェントで並列実装 | 独立したタスクを並列に実行する |
| **finishing-a-development-branch** | ブランチ完了処理 | 実装・テスト完了後のマージ/PR/クリーンアップ判断 |

### project スキル（プロジェクト運用）

日々の開発作業を支援するプロジェクト運用スキルです。プロジェクトに合わせてカスタマイズして使います。

| スキル名 | 概要 | いつ使うか |
|---------|------|-----------|
| **branch-workflow** | ブランチ作業フロー | 作業開始時の Issue 作成・ブランチ作成 |
| **formal-verification** | 設計の検査 | 設計がまとまったら、設計レビューの前に使う。守る決まりが起こり得るすべての場合に成り立つかを、設計の模型と `verify-design` で調べる |
| **test-design** | テスト設計 | 実装前に呼ぶ。High/Medium リスク変更のテストオラクル（期待値の根拠）とファルシフィケーション項目を定義する。本番の関数を全部の操作の順序で調べる全探索テストのひな形（TypeScript・Java）も持つ |
| **quality-check** | 品質チェック | マージ前の静的チェック・テスト・レビューと追加テスト |
| **test-recommendation** | 追加テストの判定と実施 | 変更内容からミューテーション/E2E の推奨度を判定し、強く推奨・範囲が小さい・副作用なしのものと、無料・副作用なし・短時間のものは確認なしで実施、それ以外は最後の報告で確認。quality-check Step 5 から参照実行されるほか単体実行も可能 |
| **server-startup** | サーバー起動 | E2E・ブラウザ検証・開発サーバーの起動/停止手順 |
| **worktree-parallel** | Worktree 並列開発 | Git worktree の配置・ポート割当・環境コピー・クリーンアップ |
| **backend-development** | バックエンド開発 | バックエンド実装時の規約・パターン |
| **frontend-development** | フロントエンド開発 | フロントエンド実装時の規約・パターン |
| **database-migration** | DB マイグレーション | マイグレーションファイルの作成手順 |
| **browser-agent** | ブラウザテスト | UI 実装後のブラウザ上の動作検証 |
| **feature-documentation** | 機能・知識ドキュメント化 | 機能/サービス/要件/前提条件を追加・変更したとき。新規ならドキュメント作成、既存があれば更新 |
| **generate-docs** | ドキュメント生成 | コードベースから API・アーキテクチャ等のドキュメントを生成する |
| **lint-scaffolding** | Lint 資産の配線 | init が配置した `lint/` 資産（ast-grep / ESLint / Checkstyle / ミューテーション設定）の採否判断と配線、カバレッジマップ作成 |
| **self-improvement** | 任意の運用改善 | 繰り返す問題を必要時に記録。原因箇所の修正と既存ルールの削除・統合を優先し、通常の完了条件にはしない |
| **implementation-report** | 実装レポート | PR 作成時の実装レポート生成 |

### スキルの仕組み

各スキルは `SKILL.md` というファイルで定義されています。

```
skills/
├── superpowers/
│   ├── brainstorming/
│   │   ├── SKILL.md              ← スキル定義（名前・説明・手順）
│   │   ├── visual-companion.md   ← 補助ドキュメント
│   │   └── spec-document-reviewer-prompt.md
│   ├── writing-plans/
│   │   ├── SKILL.md
│   │   └── plan-document-reviewer-prompt.md
│   └── ...
└── project/
    ├── quality-check/
    │   ├── SKILL.md              ← 毎回守る規則（流れ・完了条件・止まる場面・段ごとの参照先）
    │   └── references/           ← 各段で読む詳細（hook の完全な契約、レビュアーの指示文の雛形など）
    └── ...
```

`SKILL.md` の先頭には YAML フロントマターがあり、AI ツールがスキルの名前と用途を認識します。

```yaml
---
name: quality-check
description: マージ前に必ず実行。静的チェック・テスト・レビューを実施。
---

# Quality Check

（以下、スキルの詳細な手順）
```

---

## 品質チェック（quality-check）の詳細

`quality-check` スキルは、main へのマージ前にローカルで品質を担保するための多段ゲートです。CI はビルド確認のみの位置づけで、静的チェック・テスト・レビューは全てローカルで完結します。レビュー・品質チェックの規則（優先度の基準、巡の数、検証の巡、スピード優先モード、後回しのレビュー、完了条件、hook の完全な契約）の本文は `quality-check` スキル（`skills/project/quality-check/SKILL.md` と `references/`）だけに置いています。この節は、規則の名前と参照先の案内です。

判断基準そのものは共有ドキュメント側に定義されています。リスクレベル（High/Medium/Low）とレベル別のゲート強度、テストオラクル原則、反復工程の打ち切り基準は `shared/documents/quality-policy.md`、静的チェックで機械的に担保すべき項目の標準（A1〜F2 の25カテゴリ）は `shared/documents/static-check-standard.md` を参照してください。

### 実行フロー

Step -1（ハーネスのみの変更なら不要）→ Step 0（ドキュメント更新の確認）→ Step 1（変更領域・リスクレベル・レビュー体制の決定）→ Step 2〜4 のサイクル（ビルドと静的チェック → テスト → 体制レビュー → 指摘の対応）→ Step 5（追加テスト）→ Step 6（レポートとフラグ）の順に進みます。流れ図・各段の手順・途中で止まる場面は、`quality-check` スキルの「実行フロー」「段ごとに読む参照ファイル」「途中で止まる場面（例外）」を参照してください。

### リスク判定・テスト設計照合・追加テスト

リスクレベル（High/Medium/Low）の判定基準とレベル別のゲート強度は `shared/documents/quality-policy.md`、High/Medium の実装前のテスト設計（テストオラクル・ファルシフィケーション項目）は `test-design` スキル、テスト設計メモとの照合は `quality-check` スキルの Step 3、Step 5 の追加テスト（ミューテーション・E2E の推奨度の判定、確認なしで実施する範囲、最後の報告での確認、永続台帳 `documents/development/test-recommendation-ledger.md`）は `test-recommendation` スキルが正本です。

### レビュー体制（統合レビュアー・反証型 QA・専門家）

Step 4 では、変更内容で決まる体制（統合レビュアー・反証型の QA エンジニア・専門家、2 巡目以降は検証レビュアー。上限は 5 巡で、2 巡目以降は直した高があるときだけ）が並列のサブエージェントとしてレビューします。起動条件は `quality-check` スキルの Step 1「レビュー体制の決定」、役割と観点は Step 4「役割定義」、レビュアーへの指示文の雛形は `references/reviewer-prompts.md` にあります。パフォーマンスと要件・仕様整合性には専用のレビューガイド（`.github/review-performance.md` / `.github/review-requirements.md`）が配布されます。コーディネータが各サイクルで作る共通コンテキストの決定的な部分（差分・変更ファイル一覧・完全性の証跡・スナップショット・前サイクルからの修正差分）は `npx @crearize/ai-dev-helm quality-context --cycle <N>` で生成します。

この体制は 2026-09 の実測に基づきます。旧来の 6 体並列構成では、高指摘が出たラウンドの約 6 割で 2 体以上が同じ高を挙げており、単独でしか見つけられなかった高指摘は反証型 QA とアーキテクト系の観点に偏っていました（根拠: Issue #131 に集計を記録）。現行モデルでは観点の分割そのものより「独立した別プロセスで見ること」と「壊す側に立つ構え」に価値が残るため、設計・保守性を主眼とする統合レビュアーと反証型 QA を基本の 2 体とし、専門家は差分内容で条件起動します。モデル階層は変えていません。

### サブエージェントのモデル切り替え

作業に合わせて [モデルと effort の対応表](shared/documents/harness-runtime.md) を使います。利用できる版と effort を先に確認し、使えないときは影響を知らせます。

| 作業 | Codex | Claude Code / Cursor | effort |
|---|---|---|---|
| 探索 | Sol 6.2 | Sonnet 5.6 | low |
| 設計済みの実装 | Sol 6.2 | Sonnet 5.6 | medium |
| 設計・文書レビュー・最終品質レビュー | Astra 6.3 | Opus 5.6 | xhigh |
| ハーネス・権限・移行等の重要な判断とレビュー | Astra 6.3 | Fable 5.2 | xhigh |
| 上記で解けない難所のみ | Astra 6.3 | Fable 5.2 | max |

計画の実行は、**親の直接実装と必要な委譲から選べます**。親がどのモデルでも直接実装でき、独立した作業の並列化やコンテキスト分離に利益がある場合にサブエージェントを使います。計画・引き継ぎ・再探索・統合・手戻りを含む総労力で判断し、実装方法を選ぶためだけの確認は追加しません。

### サイクルルール

レビューの巡の数（上限は quality-policy §5）、優先度の基準（直して確かめるのは高と、客先に出る部分の中）、検証の巡、停滞と構造的停滞の扱いは、`quality-check` スキルの Step 4「指摘の優先度（基準）」と 4-3「サイクルルール」が正本です。

### スピード優先モード

会話の中でユーザー本人が「スピード優先」と指示した作業は、体制レビューとミューテーション・E2E の実行を、PR ごとに 1 件の後回しの Issue（ラベル `deferred-review`）に回すモードで進みます。使える条件・行うこと・フラグ・後回しのレビューの実行は、`quality-check` スキルの「スピード優先モード」「後回しのレビューの実行」を参照してください。

自動テスト（単体・結合）では、モードに関係なく製品が呼ぶ AI を実際に呼ばず、実際の応答を記録したスタブを使います。AI を使う動線は、システムテスト・E2E で実 AI を少なくとも 1 回通します（quality-policy §3）。

### 実行環境の診断

`npx @crearize/ai-dev-helm runtime-check --dir .` は本体・作業ツリーと CLI の版、実体、Codex のフックの信頼と有効性、スキルの読込元、モデルと effort、AGENTS.md のバイト数を点検します。任意の `--session <rollout.jsonl>` でその会話の最後の実行権限と圧縮後の復帰を照合できます。診断は会話本文を出力せず、実行権限や信頼を変更しません。0 は構成一致または対象外、1 は不一致、2 は検査不能です。起動の実績は該当ブランチで `review-budget status` の `used` を確認します。

### レビュー起動の制御と Codex 設定の更新

`init` は Claude Code / Codex に共通の `review-budget.cjs` と起動前フックを配布します。レビュー開始前に一巡を予約し、返されたロール別の起動情報を依頼文に付けます。回数は Git common directory に保存され、セッション再開やツール切り替えではリセットされません。起動情報の使い回しと上限超過を拒否し、実装・探索の起動は数えません。上限は自動では延長されません。オーナーが会話で承認した後に限り、エージェントが `review-budget extend` で足します（状態ファイルを手で消したり編集したりしません）。

Codex には `.codex/agents/helm-*.toml`（designer / doc-reviewer / implementer / visual-producer / explorer / reviewer）と、指定漏れ時の `gpt-6.2-sol` / medium の既定を生成します。旧版が配布したまま変更されていないエージェント定義と、旧既定値 `gpt-5.6-terra` / `gpt-6.1-sol` は新しい値へ更新し、独自に変更したものは保持します。モデル指定は実行環境の利用可能一覧を正とし、Astra が利用できない環境で自動的に品質レビューを下位モデルへ落とすことはしません。再初期化は既存の独自指示を残して管理ブロックを更新します。

### 会話の記録の引き継ぎ（context-handoff、Claude Code・Codex）

`init` は `.claude/hooks/context-handoff.cjs` を配り、`.claude/settings.json` の `PreCompact`・`SessionStart`（compact / clear）・`SessionEnd`（clear）・`Stop` に登録します。コンパクトと `/clear` の直前に、ユーザーの指示の原文・質問への回答・直近のやり取り・変更したファイル・git と PR の操作を会話記録からプログラムで抜き出して `~/.claude/context-handoff/` に保存し、直後にその要点（1 万文字未満）と記録の場所を文脈に戻します。秘密情報らしい文字列（URL の中のパスワード、よくあるトークンの形）は `[REDACTED]` に置き換えて保存します。文脈が 30 万トークンを超えると、区切りで `/clear` してよいことを画面に知らせます。環境変数 `AI_DEV_HELM_HANDOFF=off` で止められます。長い会話を、やり取りを失わずに整理するための仕組みです（フックから `/clear`・`/compact` は起こせないので、打つのはユーザーです）。Codex を使う導入先には、同じ本体を `.codex/hooks/context-handoff.cjs` に配り、`.codex/hooks.json` の `PreCompact`・`SessionStart`（compact / clear）・`Stop` に登録します（記録は `~/.codex/context-handoff/`、戻す要点は Codex の上限の 2,500 トークン以内。新しい 3 件は Codex の起動時の確認で信頼します）。詳細は [harness-hooks.md](shared/documents/harness-hooks.md) の「会話の記録の引き継ぎ」。

### 質問と作業依頼のガード（owner-guard、Claude Code・Codex）

`init` は `.claude/hooks/owner-guard.cjs` を配り、`.claude/settings.json` の `PreToolUse`（`AskUserQuestion`）と `Stop` に登録します（3.8.0）。質問の各問いの header の先頭に区分（`業務` `客先` `費用` `資源` `取消` `範囲` `本番` `差異` `設計` `延長` `テスト` `その他`）が無いとき、`業務` `客先` `範囲` の問いに「（調べたもの: …）」が無いとき、最後に予約した quality・production のレビューが上限の内なのに `延長` を聞いたとき（X1 の停滞などは `延長:停滞` 等で聞ける）に差し戻し、`テスト` には「無料・副作用なし・30 分以内なら聞かずに実施」の注意を出します。最後の応答でユーザーに操作を頼んだとき（「実行してください」等。`[本人の操作]` と理由が無いとき）も差し戻します。AI のうっかり防止で、読めない入力は通します。3.10.0 から Codex でも `.codex/hooks/owner-guard.cjs` を登録し、`title` と `Stop` を検査します。質問時のフックを確認できない場合は送信前に `question-check` に質問 JSON を渡します。詳細は [harness-hooks.md](shared/documents/harness-hooks.md) の「質問と作業依頼のガード」。

### 危ないコマンドの検査（command-guard、Claude Code・Codex）

`init` は `command-guard.cjs` を配り、コマンドの実行の直前（Claude Code では許可の確認にも）に登録します（3.11.0）。共用の一時フォルダの他人のファイルの上書き、Docker の一括の片付け、認証情報の丸ごとの表示などは、決まった案内を返して止めます。作ったと確かめられないものの削除や、戻せない git の操作は、別の AI が判断し、問題なければそのまま進み、問題があれば理由と直し方を返します。別の AI の呼び出しは、利用者の契約の使用量を使います。`AI_DEV_HELM_COMMAND_GUARD=off` で切れます。詳細は [harness-hooks.md](shared/documents/harness-hooks.md)「危ないコマンドの検査」。

詳細と起動例は [harness-runtime.md](shared/documents/harness-runtime.md)。レビューの別名への偽装、親自身の思考内レビュー、外部 CLI、無効化したフックや改ざんまで防ぐセキュリティ境界ではありません。フックを信頼・有効化した実行環境で使用してください。

### 自己改善ハーネス

自己改善は通常の完了条件から外しています。明示された改善依頼や繰り返す問題があるときに `self-improvement` を使い、現在のスコープ外の候補は記録して通常タスクを完了します。配布物の不具合は設定・ラッパー・hook 等の原因箇所で修正し、必要な製品固有ルールを維持します。

### レポート出力

結果は `.quality-check-report.json` に保存されます。各サイクルの指摘内容・対応状況・E2E 結果に加え、リスクレベル・静的チェックのサイクル数・テスト設計メモとの照合結果・ミューテーションテスト結果・ゲート打ち切り/上書きの記録も含まれ、`implementation-report` スキルで PR 説明文の生成にも活用されます。フィールドの完全な定義は `skills/project/_schemas/quality-check-report.schema.md` を参照してください。

---

## 安全設計

### プロジェクトレベルの保護（settings.json）

#### 破壊的コマンドのブロック

`init` で生成される `.claude/settings.json` には、以下のコマンドがブロックリストとして設定されます。

- `rm -rf /`, `rm -rf ~`, `rm -rf .`（`~/`・`./` 形式も含む）
- `sudo rm -rf`, `sudo dd`, `sudo mkfs`, `sudo fdisk`（引数付きの形式も含む）
- `git push --force origin main/master`（`-f` 短縮形・`--force-with-lease` も含む）
- `git reset --hard`（引数付きも含む）
- `git clean -fd`（追加フラグ付きも含む）
- `docker system prune`
- `npm/pnpm/yarn publish`

#### マージ前の品質チェック強制フック

`settings.json`（Codex は `hooks.json`）に登録する `quality-gate.cjs` は、main 相当への直接の push・マージを、品質チェックのフラグ（`.quality-check-passed`）が無ければ止める、コマンド行の静的な分類器です。AI の普段の誤操作を止めるための保険で、意図して組み立てた回避は対象外です。feature ブランチへの push は止めません。ハーネスのみの変更とリリースの差分は免除されます。止められたときは、拒否の理由に書かれた書き直し方に従います。

対象・判定する形・無条件ブロック・通す条件・fail-open・worktree 上の main の扱いの完全な定義は `quality-check` スキルの「hook の完全な契約」（`skills/project/quality-check/references/hook-contract.md`）に、免除の範囲（ゲート制御面を含む）は「ハーネスのみ変更の免除」（`references/harness-exemption.md`）にあります。README には写していません。

### グローバルレベルの保護（personal コマンド）

`ai-dev-helm personal` で個人環境にも安全設定を適用できます。

#### Claude Code グローバル設定

`~/.claude/settings.json` に以下を安全にマージします。

- **破壊的コマンドのブロック**: プロジェクトレベルと同じブロックリスト
- **モデル設定**: `opus`（Claude Code 2.1.354 以降で Opus 5.6 への解決を確認）
- **Effort Level**: Opus 5.6 と Fable 5.2 の `modelSettings` は `xhigh`。旧環境変数 `CLAUDE_CODE_EFFORT_LEVEL` が残っていると担当別の指定より優先されます。
- **思考モード**: 常時有効（`alwaysThinkingEnabled: true`）

**マージ時の安全策:**
- 既存ファイルがある場合はタイムスタンプ付きバックアップを自動作成
- 既存の設定値は上書きしない（テンプレートの値はデフォルトとして追加）
- `permissions.deny` はユニオンマージ（既存ルール + テンプレートルールの和集合）
- `hooks` や他の `permissions` 設定は既存のものを保持

**モデルバージョンのアップグレード:**

既存設定の `model` がテンプレート値と異なる場合、対話プロンプトでアップグレードを確認します。

```
Model version mismatch detected:
  Current:  claude-fable-5
  Template: claude-opus-5-5
Upgrade model? (y/N):
```

非対話で強制アップグレードしたい場合は `--upgrade-model` フラグを使用します。

```bash
npx @crearize/ai-dev-helm personal --upgrade-model
```

#### Cursor グローバル設定

Cursor はコードベースでの設定が困難なため、推奨ルールをクリップボードにコピーする方式です（macOS: pbcopy, Windows: clip, Linux: xclip）。設定画面（Settings → Rules → User Rules）に手動で貼り付けてください。

#### Codex グローバル設定

`CODEX_HOME` が指定されていればその配下、なければ `~/.codex/config.toml` に以下を安全にマージします（TOML フォーマット）。

- **モデル**: `gpt-6.3-astra`（既存設定は保持、`--upgrade-model` で強制上書き）
- **推論レベル**: `model_reasoning_effort = "xhigh"`
- **承認ポリシー**: `approval_policy = "on-request"`
- **サンドボックス**: `sandbox_mode = "read-only"`（プロジェクトごとに `workspace-write` 等へ昇格可能）
- **サブエージェント既定**: `gpt-6.2-sol` / `medium`（既存値は保持。旧既定値 `gpt-5.6-terra` / `gpt-6.1-sol` のままなら更新）
- **コマンド保護**: 対応する `rules/ai-dev-helm-safety.rules` を配布。接頭辞一致による保護であり、任意のシェル表記すべてを判定するものではありません

変更前にバックアップを作成します。現行CLIが認識しない旧 `[[rules]]` は、旧配布内容と一致する項目だけ移行し、独自項目は削除せず手動移行の警告を出します。独自に変更したエージェント定義・安全ルールも保持します。

---

## リポジトリ構造

```
ai-dev-helm/
├── package.json                # npm パッケージ定義
├── bin/
│   └── cli.js                  # CLI エントリポイント
├── lib/
│   ├── init.js                 # init モードのロジック
│   ├── personal.js             # personal モードのロジック
│   ├── merge-settings.js       # JSON 設定ファイルのマージ
│   ├── merge-toml.js           # TOML 設定ファイルのマージ（Codex グローバル設定）
│   ├── lint/                   # 横断リンター（`ai-dev-helm lint`）本体とチェック群
│   ├── quality-check-context.js # quality-check の共通コンテキスト生成（`ai-dev-helm quality-context`）
│   ├── verify/                 # 設計の検査（`ai-dev-helm verify-design`）
│   └── utils.js                # 共通ユーティリティ
│
├── skills/                     # AI スキル定義
│   ├── superpowers/            #   開発プロセス系（4 スキル）
│   └── project/                #   プロジェクト運用系（15 スキル）
│
├── stacks/                     # 技術スタック別リソース
│   ├── java-springboot/        #   Java + Spring Boot
│   │   ├── rules/              #     コーディングルール
│   │   ├── review-guides/      #     review-backend.md（Java 版）
│   │   ├── documents/          #     詳細な規約ドキュメント
│   │   └── lint/               #     Checkstyle / ArchUnit / PIT（mutation）設定
│   ├── nextjs-react/           #   Next.js + React
│   │   ├── rules/
│   │   ├── review-guides/      #     review-frontend.md / review-backend.md（Node 版。java-springboot と併用時は配らない）
│   │   ├── documents/
│   │   └── lint/               #     ESLint / ast-grep / Stryker（mutation）設定
│   └── _template/              #   新規スタック追加用テンプレート
│
├── shared/                     # 技術スタック非依存のリソース
│   ├── review-guides/          #   共通レビュー基準
│   │   ├── review-docs.md      #     ドキュメントレビュー
│   │   ├── review-infra.md     #     インフラ/CI レビュー
│   │   ├── review-performance.md #    パフォーマンスレビュー
│   │   ├── review-security.md    #    Web アプリ基本対策のセキュリティレビュー
│   │   ├── review-requirements.md #   要件・仕様整合性レビュー
│   │   └── review-prompt.md    #     統合レビュー指示
│   ├── lint/                   #   横断・汎用の事前ビルド Lint 資産（ast-grep ルール群ほか）
│   ├── verify/z3/              #   verify-design が使う Z3 の版の固定（導入先には配らない）
│   └── documents/              #   共通開発ドキュメント
│       ├── development-policy.md
│       ├── quick-checklist.md
│       ├── error-codes.md
│       ├── naming-conventions.md
│       ├── quality-policy.md
│       ├── static-check-standard.md
│       └── coding-rules/
│           ├── common-rules.md
│           └── api-design-rules.md
│
├── templates/                  # 生成ファイルの雛形
│   ├── CLAUDE.md.template
│   ├── cursorrules.template
│   ├── AGENTS.md.template
│   ├── settings.json.template
│   ├── settings-global.json.template
│   ├── codex-config.toml.template
│   ├── codex-config-global.toml.template
│   ├── codex-hooks.json.template
│   ├── hooks/quality-gate.cjs      # 品質ゲートフック本体（Node 製・クロスプラットフォーム）
│   ├── hooks/review-budget.cjs     # レビューだけの回数制御
│   ├── hooks/context-handoff.cjs   # コンパクト・/clear の前後の会話の記録の保存と引き継ぎ（Claude Code・Codex）
│   ├── hooks/owner-guard.cjs       # 質問の区分・調べたもの・延長と、ユーザーへの作業依頼のガード（Claude Code）
│   ├── hooks/command-guard.cjs     # 危ないコマンドの検査（Claude Code・Codex）
│   └── PULL_REQUEST_TEMPLATE.md
│
├── configs/                    # AI ツール別ドキュメント
│   ├── claude-code/README.md
│   ├── cursor/README.md
│   └── codex/README.md
│
└── .github/workflows/
    ├── test.yml               # Linux の Node 各版と Gradle の検査、macOS の互換性確認、Windows の verify-design
    └── publish.yml            # release-please と npm 公開
```

---

## セットアップ後のプロジェクト構造

`ai-dev-helm init` を実行すると、以下のファイルがプロジェクトに生成されます。

### Claude Code + Cursor を両方選択した場合

```
your-project/
├── CLAUDE.md                       # Claude Code のメイン設定ファイル
├── .cursorrules                    # Cursor のメイン設定ファイル
│
├── .claude/                        # Claude Code 用ディレクトリ
│   ├── skills/                     #   各スキルのリンクと互換パス、または宣言した実体
│   ├── rules/                      #   コーディングルール
│   │   ├── frontend/coding.md
│   │   └── backend/coding.md
│   ├── hooks/quality-gate.cjs      #   品質ゲートフック（Node 製）
│   ├── hooks/review-budget.cjs     #   レビューだけの回数制御
│   ├── hooks/context-handoff.cjs   #   コンパクト・/clear の前後の会話の記録
│   ├── hooks/owner-guard.cjs       #   質問の区分とユーザーへの作業依頼のガード
│   ├── hooks/command-guard.cjs     #   危ないコマンドの検査
│   └── settings.json               #   フック・権限設定
│
├── .cursor/                        # Cursor 用ディレクトリ
│   ├── skills -> ../skills         #   スキルへのシンボリックリンク
│   └── rules/                      #   コーディングルール（.mdc 形式）
│       ├── frontend-coding.mdc
│       └── backend-coding.mdc
│
├── skills/                         # AI スキル（両ツール共有）
│   ├── superpowers/                #   開発プロセススキル
│   └── project/                    #   プロジェクト運用スキル
│
├── lint/                           # 事前ビルド Lint 資産（配置のみ・配線は lint-scaffolding スキル）
│   ├── README.md                   #   資産全体の説明
│   ├── README-<stack>.md           #   スタック別の配線ガイド（選択スタック分）
│   ├── ast-grep/                   #   汎用 + スタック別 ast-grep ルール
│   └── ...                         #   eslint/ checkstyle/ archunit/ mutation/（選択スタックに依存）
│
├── .ai-dev-helm.json               # 適用バージョンの記録（同期の起点）
│
├── .github/                        # GitHub 設定
│   ├── PULL_REQUEST_TEMPLATE.md    #   PR テンプレート
│   ├── review-frontend.md          #   フロントエンドレビューガイド（nextjs-react を選んだとき）
│   ├── review-backend.md           #   バックエンドレビューガイド（java-springboot は Java 版、nextjs-react は Node 版。両方選ぶと Java 版）
│   ├── review-docs.md              #   ドキュメントレビューガイド
│   ├── review-infra.md             #   インフラレビューガイド
│   ├── review-performance.md       #   パフォーマンスレビューガイド
│   ├── review-security.md       #   Web アプリ基本対策のセキュリティレビューガイド
│   ├── review-requirements.md      #   要件・仕様整合性レビューガイド
│   └── review-prompt.md            #   統合レビュー指示
│
└── documents/development/          # 開発ドキュメント
    ├── development-policy.md
    ├── quick-checklist.md
    ├── error-codes.md
    ├── naming-conventions.md
    ├── quality-policy.md
    ├── static-check-standard.md
    ├── test-recommendation-ledger.md   # 追加テストの永続台帳（copy-if-missing: 既存があれば上書きしない）
    ├── formal-verification-ledger.md   # 今ある機能を一度調べた記録（copy-if-missing）
    └── coding-rules/
        ├── common-rules.md
        ├── api-design-rules.md
        ├── frontend-rules.md       # (nextjs-react 選択時)
        └── backend-rules.md        # (java-springboot 選択時)
```

`.github/` のレビューガイドのうち、`review-docs.md`・`review-infra.md`・`review-performance.md`・`review-security.md`・`review-requirements.md`・`review-prompt.md` は共通で、どのスタックでも配られます。領域別ガイドはスタックごとです: java-springboot は `review-backend.md`（Java 版）だけ、nextjs-react は `review-frontend.md` と `review-backend.md`（Node/TypeScript 版）を配ります。両方を選ぶと `review-backend.md` がぶつかるため、**ほかの選択スタックが `review-backend.md` を持つときは nextjs-react 版を配らず、Java 版を使います**（Next.js 側のサーバーコードは frontend ガイドと統合レビューで見ます）。領域のガイドが無い導入先（例: java-springboot だけで frontend を変更）では、quality-check はその領域別ガイドを使わずに各役割の観点と専用ガイドで進め（レビュー体制・専用ガイドは変えません）、ガイドが無かった事実を `_notes` に記録します。

### Codex を含めた場合の追加ファイル

```
your-project/
├── AGENTS.md                       # Codex のメイン設定ファイル（プロジェクトルート）
└── .codex/                         # Codex 用ディレクトリ
    ├── skills -> ../skills         #   スキルへのシンボリックリンク
    ├── rules/                      #   コーディングルール / コマンド保護
    ├── agents/helm-*.toml           #   設計・実装・制作・探索・レビューのモデル設定
    ├── config.toml                 #   承認・サンドボックス / subagent 既定
    ├── hooks/quality-gate.cjs       #   main への push/merge ゲート
    ├── hooks/review-budget.cjs      #   レビューだけの回数制御
    └── hooks.json                  #   起動前判定 / レビュアーIDの記録
```

### 各ファイルの役割

| ファイル | 役割 |
|---------|------|
| `CLAUDE.md` | Claude Code が会話開始時に読み込む設定ファイル。プロジェクト概要、ルール、コマンド一覧を記述 |
| `.cursorrules` | Cursor が参照するプロジェクト設定ファイル |
| `AGENTS.md` | Codex CLI が会話開始時に読み込む設定ファイル（プロジェクトルートからチェーンマージ） |
| `.claude/settings.json` | Claude Code のフック設定。品質チェック未実施のマージ（main への取り込み）をブロックするフックや、質問と作業依頼のガード（owner-guard。`PreToolUse` の `AskUserQuestion` と `Stop`）など |
| `.claude/hooks/` / `.codex/hooks/` | 品質ゲートフック本体（`quality-gate.cjs`）とレビューの回数制御（`review-budget.cjs`）。コンパクト・`/clear` の前後で会話の記録を保存して戻す `context-handoff.cjs` も入る。`.claude/hooks/` には、質問の区分とユーザーへの作業依頼を見る `owner-guard.cjs` と、危ないコマンドを見つける `command-guard.cjs` も入り、Codex にも同じ本体を配布する。Node 製のため Windows / macOS / Linux で同一動作（`jq` 等の外部ツール不要） |
| `.codex/config.toml` | Codex のプロジェクトローカル設定（approval/sandbox） |
| `.codex/hooks.json` | Codex のフック設定。PreToolUse の品質ゲートは、有効な `.quality-check-passed` がないと main へのマージ・直接 push をブロック。ほかに review-budget・owner-guard・command-guard と context-handoff（`PreCompact`・`SessionStart`・`Stop`） |
| `.claude/rules/` | Claude Code が自動読み込みするコーディングルール |
| `.cursor/rules/*.mdc` | Cursor が自動読み込みするコーディングルール（glob パターンで適用ファイルを制御） |
| `.codex/rules/` | Codex 用のコーディングルール（AGENTS.md から参照） |
| `skills/` | AI スキル。`.claude/skills` / `.cursor/skills` / `.codex/skills` からシンボリックリンクで参照 |
| `.github/review-*.md` | AI がコードレビューする際に参照するチェックリスト |
| `documents/development/` | コーディング規約・命名規則などの開発ドキュメント |

---

## 共有ドキュメントの詳細

`shared/documents/` に含まれるドキュメントは、技術スタックに依存しない共通の開発基準です。`init` 実行時に `documents/development/` へコピーされます。

| ファイル | 内容 |
|---------|------|
| **development-policy.md** | AI 駆動開発の基本方針、開発フロー（ブランチ確認→プロンプト→実装→PR→レビュー→マージ）、プロジェクト構造、API 設計（RESTful エンドポイント規約）、エラーハンドリング（統一レスポンス形式）、ログ戦略（レベル定義、機密情報マスキング）、テスト戦略（カバレッジ目標: 全体 80%+、ビジネスロジック 90%+） |
| **naming-conventions.md** | ファイル・クラス・メソッド・DB・API・Git など全領域の命名規約を統一的に定義。Java（UpperCamelCase/lowerCamelCase）、TypeScript/React（PascalCase コンポーネント、use プレフィックス Hook）、DB（snake_case、複数形テーブル名）、API（/api/v1/resources）など |
| **quick-checklist.md** | 作業前（Issue 作成、ブランチ確認）・作業中（規約遵守、テスト記述）・マージ前（quality-check 実行）・PR 作成（implementation-report 実行）のクイックリファレンス |
| **error-codes.md** | エラーコード体系の定義。`[FEATURE]_[TYPE]_[DETAIL]` 形式で HTTP ステータスコードとの対応（400/401/403/404/409/500）を含む |
| **quality-policy.md** | 「何をもって品質を確認したと言えるか」を定義する品質ポリシー。リスクレベル定義（High/Medium/Low）、レベル別ゲートマトリクス（静的チェック、ユニットテスト、test-design、体制レビュー、追加テスト = ミューテーション / E2E — test-recommendation スキルによる自動実施または確認（範囲の上限の数値はここが正本）・非ブロック・差分スコープ = 変更行 / 変更クラス・通過判定なしのトリアージ）、テスト層選択の原則（テストトロフィー）、テストオラクル原則、反復工程のループ防護（打ち切り基準）、開発プロセスのレビュー一本化（§5.5: タスク単位レビューの廃止・文書レビューの維持・マージ前 quality-check への品質レビュー集約） |
| **static-check-standard.md** | 静的チェック基準カタログ。決定的チェック（Lint / 静的解析）で担保すべき項目を A1〜F2 の25カテゴリ（正しさ・セキュリティ・設計/保守性・パフォーマンス・テスト品質・その他）に整理し、必須 / 推奨 / 任意の採用基準と、AI 生成コードで頻発するカテゴリ（🤖）を定義 |
| **test-recommendation-ledger.md**（配布先: `documents/development/test-recommendation-ledger.md`） | test-recommendation スキルの永続台帳。E2E シナリオ未整備の導線一覧とミューテーション見送り履歴を保持する。copy-if-missing で配布され、`init` を再実行しても既存の台帳は上書きされない（プロダクトの蓄積データのため） |
| **coding-rules/common-rules.md** | Git/GitHub 規約（Conventional Commits 形式）、コメント規約（TODO/FIXME にデッドライン必須）、環境変数管理、セキュリティルール（OWASP Top 10 全項目の対策指針、CSRF 対策、依存パッケージセキュリティ）、パフォーマンスルール（N+1 防止、インデックス設計、ページネーション必須）、アーキテクチャ・設計原則（レイヤー責務、DRY、仕様ベースのテスト）、言語横断の禁止パターン（ワイルドカード import、完全修飾名の直書き、未使用 import、マジックナンバー）。各項目には静的チェック基準カタログの対応カテゴリを示す `> Catalog:` 注記が付く |
| **coding-rules/api-design-rules.md** | REST API 設計ルール。エンドポイント命名（lowercase + hyphen-case、複数形）、URL ネスト上限（2 階層まで）、HTTP メソッドと冪等性、パス vs クエリパラメータの使い分け、ページネーション仕様（page/size/sort）、エラーレスポンス統一形式、後方互換性ポリシー |

---

## レビューガイドの詳細

`.github/` に配置されるレビューガイドは、AI がコードレビューする際に参照するチェックリストです。

| ファイル | 内容 |
|---------|------|
| **review-prompt.md** | レビューのメタガイド。変更ファイルに応じて該当するガイドのみ適用する。出力は指摘事項のみ（通過した項目は非表示）。Must-Fix / Recommended / Minor / Good Points の 4 段階で分類 |
| **review-backend.md** | バックエンド固有の観点。スタックで中身が違う。java-springboot: Google Java Style Guide 準拠、Spring Boot のアノテーション・DI・`@Transactional` の正しい使い方、ORM/クエリ最適化（N+1、インデックス）、DB マイグレーションルール、セキュリティ（Spring Security、JWT、IDOR、CORS）、テストカバレッジ（80%+ ライン、90%+ ビジネスロジック）。nextjs-react 単独: Node/TypeScript のサーバー側（Route Handlers・Server Actions の入力検証と認可、mass assignment、`server-only` と `NEXT_PUBLIC_*`、キャッシュと再検証、DB アクセス、ログ）。両方を選ぶと java-springboot 版を配る |
| **review-frontend.md** | フロントエンド固有の観点。TypeScript strict mode 必須、Server/Client Component の適切な選択、React Hook Form + Zod でのバリデーション、TanStack Query の設定（staleTime/gcTime）、パフォーマンス最適化（不要な再レンダリング防止、バンドルサイズ）、アクセシビリティ（WCAG 2.1 AA: コントラスト比 4.5:1、キーボード操作、セマンティック HTML） |
| **review-docs.md** | ドキュメントレビューの観点。構造の一貫性（見出しレベル、目次）、技術的正確性（コード例の動作確認、リンク切れ）、CLAUDE.md との整合性、DB 設計ドキュメント（テーブル定義、インデックス、外部キー） |
| **review-infra.md** | インフラ/CI レビューの観点。GitHub Actions（バージョン固定、timeout 設定、最小権限、シークレット管理）、Docker（マルチステージビルド、非 root ユーザー、ヘルスチェック）、ビルド設定（依存バージョン固定、脆弱性チェック）、セキュリティ（ハードコード秘密鍵の検出、CORS/SSL 設定） |
| **review-performance.md** | パフォーマンスレビューの観点。アルゴリズム計算量（O(n²) の混入、ループ内の重複計算）、DB/クエリ性能（N+1、不要カラム取得、ページネーション）、メモリ・リソース使用、フロントエンドの再レンダリング・バンドルサイズ |
| **review-security.md** | Web アプリの基本対策（S-1〜S-6）のレビュー観点。本番依存の監査結果、セキュリティヘッダの基準値と全経路の確認、外部 CSS・フォント・スクリプトの自前配信、ログイン失敗の応答の区別不能性と仮パスワードの期限、認証済み API の `Cache-Control: no-store`、メソッド許可リストと 405。統合レビュアー・セキュリティエンジニアが使う |
| **review-requirements.md** | 要件・仕様整合性レビューの観点。Issue との整合（実装内容・スコープ逸脱）、受け入れ基準の充足とテストによる証明、要件に記載されたエッジ条件の処理 |

---

## 技術スタック別ルールの詳細

各技術スタックには、AI ツールが自動読み込みするコーディングルールと、レビュー用の詳細ガイドが含まれています。

### Java + Spring Boot

**コーディングルール** (`.claude/rules/backend/coding.md`):
- インデント 2 スペース、行長上限 100 文字
- コンストラクタインジェクション必須（`@RequiredArgsConstructor`）
- Controller にビジネスロジック禁止、Repository の直接呼び出し禁止
- `@Transactional`（書き込み）/ `@Transactional(readOnly = true)`（読み取り）の使い分け
- DTO は Request/Response/SearchCriteria のサフィックス、バリデーションアノテーション必須
- テストは仕様ベース（実装依存禁止）、モックは外部依存のみ
- パフォーマンス: `EXPLAIN ANALYZE` でクエリ検証、カバリングインデックス、バッチ処理、接続プール設定
- セキュリティ: Spring Security FilterChain、`@PreAuthorize`/`@Secured`、BCrypt、PII マスキング、レートリミット、CORS 明示ホワイトリスト

### Next.js + React

**コーディングルール** (`.claude/rules/frontend/coding.md`):
- TypeScript strict mode 必須、`any` 型禁止（`unknown` を使用）
- Server Component / Client Component の適切な選択、`'use client'` の正しい配置
- ルートに `loading.tsx` / `error.tsx` / `not-found.tsx` を配置
- React Hook Form + Zod（`zodResolver`）でフォーム管理
- 状態管理: TanStack React Query（サーバー状態）、Jotai/Zustand（クライアント状態）
- 1 ファイル 1 コンポーネント、定義時に export
- パフォーマンス: `React.memo`/`useMemo`/`useCallback` で再レンダリング防止、100 件以上のリストは仮想化、`next/image` でサイズ指定、動的 import
- アクセシビリティ: セマンティック HTML（nav/main/section/article）、キーボード操作対応、WCAG 2.1 AA（コントラスト比 4.5:1）、rem ベースのフォントサイズ

### Cursor ルールの自動変換

Cursor を選択した場合、スタック固有のコーディングルール（`.md`）は自動的に `.mdc` 形式に変換されます。

- Markdown の見出しから `description` を抽出
- ディレクトリ名に基づく glob パターンの自動付与（例: `frontend/` → `**/*.ts`, `**/*.tsx` 等）
- glob の有無に応じた `alwaysApply` の自動設定
- YAML フロントマター付きの `.mdc` ファイルとして `.cursor/rules/` に配置

---

## CLAUDE.md テンプレートの設計

`init` で生成される `CLAUDE.md` は、Claude Code が会話開始時に読み込む設定ファイルです。毎回読むので、何かを読む前に知らないと困る規則だけを置き、細かい手順は場面ごとの文書と skill に分けています。

### 設計思想（必読）

本ハーネスの設計思想は `documents/development/development-policy.md` §1.0 を正とします。複数モデル・ツールで使える品質原則を維持し、実装方法は親または委譲から選びます。設計の質問はまとめ、設計を一度承認したら確認せずに実装・レビュー・PR まで進め、設計との差異が無ければマージまで行い、最後に報告します。安全側でない差異があれば、マージの前に差異を示して最終確認を求めます（途中で止まるのは閉じた例外だけ）。開発中のレビューループを加えず、機械チェック通過後の最終 quality-check で根拠に基づいて判断します。自己改善は通常の完了条件に含めません。

### SuperPowers 適用ルール

- 適用条件が作業に合うスキル、またはユーザーが指定したスキルを読む
- 設計と計画は影響・不確実性に合わせた深さにする。親による直接実装も選べる
- 実装方法にかかわらず、独立したテスト期待値と必要な品質チェックを維持する

スキルの適用条件から、順番や引き継ぎのある作業には writing-plans などを選びます。実装を伴う変更は、規模にかかわらず brainstorming の Design Gate（設計レビュー → ユーザーへのレビュー依頼と承認）を通してから実装します。免除は誤字と設計判断を含まない数行の明白な修正、および承認済みの設計の範囲内の修正（quality-check の指摘への対応など）だけです。配布する superpowers 本文にも同じ方針を適用しています。既存導入先への反映は [更新ガイド](shared/documents/harness-upgrade.md) を参照してください。

### 毎回読む共通ブロック

導入先の `CLAUDE.md`・`AGENTS.md`・`.cursorrules` の共通ブロック（`<!-- ai-dev-helm:harness:start -->` から `end` まで）は、Codex のフックの信頼（`AGENTS.md`）と圧縮の指示（`CLAUDE.md`）を除いて、3 つとも同じ文です。どの会話でも最初に読まれるため、先に知らないと困ることだけを置き、手順と理由は使う場面で読む文書とスキルに置いています。

| 節 | 内容 |
|---|---|
| How Work Proceeds | Issue とブランチ、設計の承認、承認後は確認しないこと、実装・テスト・quality-check |
| When to Ask | 確認するかどうかの 4 区分、途中で止まる例外、最後の報告 |
| Quality Check | ゲートの使い方、スピードモードの条件、数値の上書き |
| Agents and Models / Environment | 使うモデル、ポート、エラーコード、Linux での検査 |

スキルは、その下の表の「When」に当たるときに読みます。ブロックには字数の上限があり（`lib/shared-block.test.js`）、足すときは先に移せる文が無いかを見ます。

### 計画ファイルの管理

- 計画ファイル（`docs/superpowers/plans/*.md`）は**リポジトリにコミットしない**
- 実装中はローカルで保持し、PR マージ後に削除する

---

## カスタマイズ方法

セットアップ後、プロジェクトに合わせてカスタマイズしてください。

### 1. CLAUDE.md / .cursorrules の編集

生成された `CLAUDE.md` にはプレースホルダーやテンプレート的な記述が含まれています。以下を更新してください。

- プロジェクト概要・アーキテクチャの説明
- 技術スタック（使用ライブラリ、バージョン）
- ポート番号
- よく使うコマンド
- プロジェクト固有のルール

### 2. コーディングルールの追加

**Claude Code の場合:**

`.claude/rules/` にカテゴリ別のディレクトリを作成し、`.md` ファイルを追加します。

```markdown
---
title: My Custom Rule
description: プロジェクト固有のルール
globs:
  - "src/**/*.ts"
---

# My Custom Rule

ルールの内容...
```

**Cursor の場合:**

`.cursor/rules/` に `.mdc` ファイルを追加します。

```markdown
---
description: "My Custom Rule"
globs:
  - "src/**/*.ts"
alwaysApply: false
---

# My Custom Rule

ルールの内容...
```

### 3. スキルのカスタマイズ

`skills/project/` 内のスキルはプロジェクトに合わせて編集してください。例えば:

- `server-startup/SKILL.md` — 起動コマンドやポート番号を実際のものに変更
- `worktree-parallel/SKILL.md` — worktree 配置、ポート割当、環境コピー方針をプロジェクトに合わせて調整
- `self-improvement/SKILL.md` — 自己改善の反映先や判断基準をプロジェクトに合わせて調整
- `quality-check` などの大きいスキル — 製品への当てはめ（コマンド・パス・ポートなど）は、補足ファイル `documents/development/project/<スキル名>.md` に書く（各スキルは、そのファイルがあれば該当する段で読む）
- `backend-development/SKILL.md` — 使用フレームワークに合わせた規約に変更

> **Note**: `skills/superpowers/` は汎用的な開発プロセススキルのため、通常はカスタマイズ不要です。

### 4. レビューガイドの調整

`.github/review-*.md` のチェックリストを、プロジェクトの技術スタックや要件に合わせて調整してください。

---

## 技術スタックの追加

ai-dev-helm に新しい技術スタック（例: Python + Django）を追加する方法です。

### 1. テンプレートをコピー

```bash
cp -r stacks/_template stacks/python-django
```

### 2. ファイルを編集

```
stacks/python-django/
├── rules/
│   └── coding.md            ← コーディングルール（AI が自動読み込み）
├── review-guides/
│   └── review.md            ← レビューチェックリスト
└── documents/
    └── coding-rules/
        └── rules.md         ← 詳細なコーディング規約
```

各テンプレートファイルにはセクション構成のガイドが含まれているので、それに沿って記述してください。

### 3. セットアップで選択可能に

`stacks/` ディレクトリに配置するだけで、セットアップが自動的に検出します。
次回 `ai-dev-helm init` を実行すると、選択肢に表示されます。

---

## FAQ

### Q: Claude Code / Cursor / Codex のどれを使えばいいですか？

どれでも問題なく使えます。複数併用する場合は、セットアップ時に対応する番号をスペース区切りで入力してください（例: `1 2 3` で 3 つすべて）。スキルは共有ディレクトリ（`skills/`）を通じて全ツールで共有されます。

### Q: Codex でもマージ前の品質チェックは強制されますか？

されます。`.codex/hooks.json` の `PreToolUse` フックが `gh pr merge` / main 上での `git merge`・`git pull`・`git rebase` / main への直接 push を検査し、有効な `.quality-check-passed` フラグ（commit 紐付け JSON）がなければブロックします。feature ブランチへの push はゲートされません。現在のトランク自身のリモートからの同期（引数なしの `git pull` / `git pull origin <trunk>` / `git merge origin/<trunk>` と `--ff-only` 付きの形。`master` トランクなら `master` 形。コマンド全体がその 1 つだけで、merge 形は `origin/<trunk>` がリモート追跡ブランチとして解決される場合）はフラグ不要です。トランク名は `main` / `master` 固定です。Claude Code と同等の仕組みで、Codex 側がプロジェクトを trusted としてロードする必要があります（Codex 起動時に確認されます）。

### Q: セットアップ後に ai-dev-helm リポジトリは必要ですか？

`ai-dev-helm init` はファイルをコピーするため、セットアップ後は不要です。ただし、以下の場合に再度必要になります:

- 新しいプロジェクトにセットアップしたい時（`npx` なら都度ダウンロードされるので不要）
- `personal` モードでグローバル設定を更新したい時
- 新しいバージョンのスキル・ルールを取得したい時

### Q: 既存の CLAUDE.md や .cursorrules がある場合は？

既存の独自本文は保持します。CLAUDE.md / AGENTS.md はランタイム規約への参照を管理ブロックとして追加・更新し、変更前にバックアップします。`.cursorrules` は従来どおり既存ファイルを保持します。

### Q: スキルが多すぎて全部は使わない場合は？

セットアップ時にスキル範囲を選択できます。また、セットアップ後に不要なスキルディレクトリを削除しても問題ありません。

### Q: Windows で動作しますか？

Windows 上でも CLI、フック、スキルのリンクを利用できます。ビルド、静的検査、テストは Linux で実行します。配布元の開発では、Docker を起動し、検査するファイルをステージして `npm run test:linux` を実行します。導入先では [Linux でのテスト](shared/documents/linux-testing.md) と案件の手順に従ってください。

### Q: 技術スタックが Next.js + Spring Boot 以外の場合は？

共通のドキュメント（`shared/`）はどの技術スタックでも活用できます。スタック固有のルール・ガイドは、`stacks/_template/` をベースに新しいスタックを追加してください。

---

## ライセンス

MIT
