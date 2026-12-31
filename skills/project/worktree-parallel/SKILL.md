---
name: worktree-parallel
description: Git worktree を使った並列開発時に使用。配置・ポート割当・環境コピー・クリーンアップを標準化する。
---

# Worktree Parallel Skill - Git Worktree 並列開発支援

導入先の補足ファイル `documents/development/project/worktree-parallel.md` があれば、その段で読む。補足ファイルは製品への当てはめ（コマンド・パス・ポート等）だけを持ち、本スキルの規則を緩めない。食い違えば本スキルが優先する。

worktree の作成・管理にはチェックアウトを管理する環境の Git を使う。コマンド例は Bash で示す。

## 目的

同一リポジトリ内で複数の独立タスクを並列に進める際、worktree の配置、ブランチ、ポート、環境ファイル、終了処理を統一する。

---

## 最重要ルール

- **1 worktree = 1 ブランチ = 1 Issue** を原則とする
- worktree はリポジトリルートの `.worktrees/` 配下に作成する
- worktree 名はブランチ名の `/` を `-` に置換したものにする
- worktree 内のエージェントは自分の worktree 外のファイルを変更しない
- 書き込みをするエージェントやセッションは、1 つの worktree に 1 つだけ。HEAD や index を共有しない
- 他の作業のファイルを stash・restore・clean しない
- worktree でサーバーを起動する場合は、必ずメインチェックアウト直下のポートレジストリで割り当てられたポートのみを使う
- 作業完了後は `leftovers --clean --branch <枝>` で片付ける（Step 7）

---

## Step 0: 前提確認

```bash
git branch --show-current
git status --short --untracked-files=no
git worktree list
```

`--untracked-files=no` は、ユーザーの未追跡ファイルの長い一覧を出さないため（前提確認に要るのは追跡ファイルの変更だけ）。

確認すること:

- 現在のブランチが `main` / `master` ではない、またはこれから新規ブランチを作る
- 未コミット変更がある場合、その変更が現在のタスクに関係する
- 既に同じ Issue / ブランチ用の worktree が存在しない
- 既に worktree の中にいない。`git rev-parse --path-format=absolute --git-dir --git-common-dir` の 2 行が違えば、今いる場所が worktree なので、新しく作らずにそこで作業する

---

## Step 1: `.worktrees/` の安全確認

`.worktrees/` は必ず Git 追跡対象外にする。

```bash
# パスは末尾スラッシュ付きで指定すること（ディレクトリ未作成でも正しく判定するため）
git check-ignore -q .worktrees/ || echo ".worktrees/" >> .gitignore
```

`.gitignore` を変更した場合は、worktree 作成前にその変更をコミット対象として扱う。未追跡の worktree 内容が誤ってコミットされないことを最優先する。

---

## Step 2: Worktree 作成

```bash
BRANCH_NAME="[type]/[description]-[issue-number]"
WORKTREE_NAME="${BRANCH_NAME//\//-}"
WORKTREE_PATH=".worktrees/${WORKTREE_NAME}"

git worktree add "${WORKTREE_PATH}" -b "${BRANCH_NAME}"
```

既にブランチが存在する場合は `-b` を外して同じパスに追加する:

```bash
git worktree add "${WORKTREE_PATH}" "${BRANCH_NAME}"
```

作成後は対象 worktree に移動し、以降の変更はその中だけで行う。

`EnterWorktree` 等はリモートの既定ブランチから始まる場合がある。未 push 分が必要なら作成前に `git rev-parse HEAD` を控え、作成後に対象内で `git merge-base --is-ancestor <控えた SHA> HEAD` を確認。含まなければ `git merge --ff-only <控えた SHA>`、分岐済みなら控えた SHA から作り直す。

clone 直後、追加した worktree、更新後の本体で各々 `npx -y @crearize/ai-dev-helm@<version> link-skills` を実行する（`<version>` は `.ai-dev-helm.json` の `version`。導入済みの版に固定する。`skillTargets` を全て宣言してもローカルリンクは Git に含まれない）。

新しいセッションで Claude の `.claude/skills/<名前>`、Codex の検出先と不足分の `.agents/skills/<名前>` が同じ worktree の `SKILL.md` を示すか確かめる。競合は上書きしない。

---

## Step 3: ポートレジストリ

worktree ごとのポートは、**メインチェックアウト直下**の `.worktrees/.ports.json` で管理する。

worktree 内からの相対パス（`../.ports.json` など）は worktree の配置に依存して壊れやすいため、メインチェックアウトで作成時に絶対パスを控えてエージェントへ渡す。

```bash
PORT_REGISTRY="$(pwd -P)/.worktrees/.ports.json"
```

### 形式

```json
{
  "base": {
    "frontend": 3000,
    "backend": 8080
  },
  "allocations": {
    "feat-example-123": {
      "slot": 2,
      "frontend": 3010,
      "backend": 8090
    }
  }
}
```

### 割当ルール

- メインチェックアウトは常にプロジェクト標準のベースポートを使う
- worktree は空いている `slot` を 2 から順に割り当てる
- **同時に維持する worktree は最大 3 個（slot 2〜4）まで**。CPU・メモリ・ディスクの消費が worktree 数に比例するため、上限を超える場合は既存 worktree の完了・削除を待つか、ユーザーに判断を仰ぐ
- `slot` ごとのポートは `base + ((slot - 1) * 10)` とする
- 既存割当がある worktree は同じポートを再利用する
- 割当ポートは固定。`server-startup` に従い所有元と用途を調べ、別作業・所有元不明なら触れず、同じ割当ポートで隔離する

### 手順

1. `CLAUDE.md` / `AGENTS.md` / `.cursorrules` の Development Server Ports を確認する
2. メインチェックアウト直下の `.worktrees/.ports.json` がなければ作成する
3. 現在の worktree 名に対応する割当を追加または再利用する
4. `.env.local` などの PORT 系変数に割当ポートを反映する

---

## Step 4: 環境ファイルと依存関係

worktree 作成後、メインチェックアウトから未追跡のローカル設定をコピーする。

対象例:

- `.env`
- `.env.local`
- `.env.development`
- `*.local`

注意:

- 秘密情報を含むファイルをコミットしない
- worktree ごとのポート割当がある場合、コピー後に PORT 系変数だけ上書きする
- DB 名、Redis DB、キュー名など共有状態を壊す可能性がある値は worktree ごとに分離する

### 依存セットアップの原則（遅延 + キャッシュ共有）

worktree 作成直後に無条件で install / build を実行しない。

テスト・ビルド・検証用サーバーの起動は `documents/development/linux-testing.md` の「実行環境」に従う。Linux から対象の worktree と Git の管理ディレクトリを参照でき、そのブランチと作業ツリーを認識できることを確認する。依存は検証を実行する Linux 内で用意し、製品の Linux 向けセットアップ手順があれば優先する。

- **遅延セットアップ**: install は、その worktree で最初にテスト・ビルド・サーバー起動が必要になった時点で実行する。ドキュメント修正やコードリーディングのみのタスクでは実行しない
- **キャッシュ共有**: パッケージマネージャの共有キャッシュを必ず活用する（pnpm store / npm cache / Gradle ユーザーホームキャッシュはマシン内で worktree 間共有される）
- **フルビルドをセットアップとして実行しない**: ビルドはテスト実行やサーバー起動が要求した時点で、必要なモジュールのみ行う

### Node.js（install が必要になった時点で実行）

```bash
if [ -f pnpm-lock.yaml ]; then
  pnpm install --prefer-offline    # 共有 store からハードリンクされ高速
elif [ -f yarn.lock ]; then
  yarn install --prefer-offline
elif [ -f package-lock.json ]; then
  npm ci --prefer-offline
elif [ -f package.json ]; then
  npm install --prefer-offline
fi
```

本体の `node_modules` を借りると pnpm のワークスペースリンクや `pnpm exec` が本体の版を指す。製品の検証には対象の Linux 環境で install した依存か、製品の Linux 向け CI を使う。異なる OS で作った `node_modules` は共用しない。

### Gradle（worktree 作成時にはビルドしない）

Gradle のキャッシュ（`~/.gradle`）は worktree 間で共有されるため、事前のフルビルドは不要。テスト実行などでビルドが必要になった時点で実行する。

```bash
# ビルドが必要になった時点でのみ（例: テスト実行前）
./gradlew build -x test --build-cache
```

### Python（install が必要になった時点で実行）

```bash
if [ -f requirements.txt ]; then pip install -r requirements.txt; fi
if [ -f poetry.lock ] || grep -q '^\[tool\.poetry\]' pyproject.toml 2>/dev/null; then poetry install; fi
```

---

## Step 5: 並列エージェント運用

2 つ以上の独立タスクを並列化する場合は、worktree 単位で分離する（委譲するかどうかは `superpowers:subagent-driven-development` に従う）。

各エージェントへの必須指示:

```text
あなたの作業場所は <worktree path> です。
ポートレジストリは <absolute path to .worktrees/.ports.json> です。
この worktree 外のファイルを変更してはいけません。
サーバーを起動する場合はポートレジストリの割当ポートだけを使用してください。
作業完了時は起動したサーバーを停止し、変更内容と検証結果を報告してください。
```

独立していないタスク、共有ファイルへの頻繁な変更が必要なタスク、DB マイグレーション競合が起きるタスクは並列化しない。

---

## Step 6: サーバー起動時の連携

worktree 内で E2E テスト、ブラウザ検証、開発サーバー起動が必要な場合は、必ず `server-startup` スキルを併用する。

順序:

1. メインチェックアウト直下の `.worktrees/.ports.json` の割当ポートを確認
2. `server-startup` の手順で割当ポートの PID と用途を調べ、今回起動したものだけを必要に応じて終了。隔離できなければ影響する検証を保留
3. 割当ポートでサーバーを起動
4. テストまたは検証を実行
5. 今回起動したサーバーと子プロセスの終了、一時物の片付けを確認
6. ポートが LISTEN していないことを確認

---

## Step 7: 完了・クリーンアップ

マージ / PR 作成 / 破棄の判断は `superpowers:finishing-a-development-branch` スキルに従う。
PR がマージされたら、起動したサーバーとコンテナを止め（compose は `down` でなく `stop`）、本体で次を流す。作業ツリー・ブランチ・ポートの割当・一時フォルダと Docker のもののうち、統合済みで、使用中と分からず、ほかに無いファイルも無いものだけを消す。Linux・macOS では、root などのプロセスは見えない。残したものは理由と一緒に出る。「聞く」は最後の 1 通でユーザーに聞く（例外 X3）。

```bash
npx -y @crearize/ai-dev-helm@<version> leftovers --clean --branch "<branch-name>"
```

作業ツリーを先に消したときも同じ。残る Docker のものは `linux-testing.md`「Docker の後片付け」に従う。

この道具が使えないとき、「聞く」にユーザーが消してよいと答えたとき、作業を破棄する判断をしたときは、下の確認を済ませてから手作業で削除する。

削除直前に本体から `npx -y @crearize/ai-dev-helm@<version> integrate-check --before-remove --dir ".worktrees/<worktree-name>"` を実行する。対象の `skip-worktree`・`assume-unchanged` に隠れた変更を検査する。終了 0 かつ `integrate-check: OK` と下の確認が必須。判定不能や NG ならフラグと作業ツリー、枝を残す（X3）。

```bash
git worktree remove ".worktrees/<worktree-name>"
git worktree prune
git branch -d "<branch-name>"   # マージ済みを確認してから削除。破棄時のみ -D を使用
```

worktree の削除対象は `.worktrees/<name>` の中だけとする。空のディレクトリが残った場合は、`git worktree list` から外れ、使用中のセッションが終了し、ディレクトリが空であることを確認してから削除する。

メインチェックアウト直下の `.worktrees/.ports.json` から該当 worktree の割当を削除する。

削除前に、起動中のサーバーが無いこと、PR / Issue / ブランチの最終状態、その worktree にしか無いファイルが無いこと（下）を確認する。

worktree の中で次を見て分ける: `git status --porcelain -uall`（未コミット・未追跡）と `git status --porcelain -unormal --ignored`（`!!` が ignore 済み。`git worktree remove` は拒まずに消す。フォルダなら、作り直せると分かるもの以外は中も見る）。

- **聞くもの**: 未コミット・未追跡のファイル、`.superpowers/` の残り、worktree の中で変えた設定など、ほかに残っていない ignore 済みのファイル。worktree とブランチをそのまま残し、最後の 1 通に一覧を書いてユーザーに聞く（例外 X3）。返事が無ければ残す。`rm`・`git clean`・`git stash` で先に消すのも `--force` と同じ扱いにする
- **聞かずに消すもの**: 作り直せるもの（`node_modules`・ビルド結果・skill のリンク・`.quality-check-*`・ミューテーションの出力）、本体からコピーしたままの設定、マージ済みの作業の計画ファイル（`docs/superpowers/plans/`）と設計の模型（`docs/superpowers/verification/`）

---

## チェックリスト

- [ ] `.worktrees/` が Git 追跡対象外である
- [ ] worktree 名がブランチ名と対応している
- [ ] メインチェックアウト直下の `.worktrees/.ports.json` に割当がある
- [ ] 同時 worktree 数が上限（3 個）以内である
- [ ] PORT 系 env が割当ポートに更新されている
- [ ] 依存セットアップが遅延 + キャッシュ共有の原則に従っている（無条件の install / build をしていない）
- [ ] 並列エージェントが worktree 外を変更しないよう指示されている
- [ ] 今回のサーバーと子プロセス、一時物が残っていないことを確認した
- [ ] PR マージ後に worktree・ブランチ・ポート割当を削除した
