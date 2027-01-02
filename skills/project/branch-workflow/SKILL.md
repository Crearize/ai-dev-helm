---
name: branch-workflow
description: 作業開始時に使用。mainブランチでの作業禁止。Issue先行作成必須。
---

# Branch Workflow Skill - ブランチ・Issue作業フロー

導入先の補足ファイル `documents/development/project/branch-workflow.md` があれば、その段で読む。補足ファイルは製品への当てはめ（コマンド・パス・ポート等）だけを持ち、本スキルの規則を緩めない。食い違えば本スキルが優先する。

## 禁止事項（最重要）

> **以下は絶対に禁止。違反は許容されない。**

- **mainブランチでの直接作業禁止**: すべての変更は機能ブランチで行う
- **Issue番号なしのブランチ作成禁止**: 必ずIssue番号をブランチ名に含める

## 作業開始前の必須チェック

### Step 0: 前の作業の残り物を見る

```bash
npx -y @crearize/ai-dev-helm@<version> leftovers
```

途中で止めた作業と、後からマージされた作業の残り物（一時フォルダ・ブランチ・作業ツリー・ポートの割当・Docker のもの）が、持ち主と統合済みかどうかと一緒に出る。一覧だけで、何も消さない。「消せる」に出たものと、名前が変わったままと知らせが出たフォルダは、同じコマンドに `--clean` を付けて片付ける。「終わった作業」と出た作業ツリーは、下に書かれているコマンドで片付ける。「聞く」「確かめられない」と、そのほかの「残す」には触れない。長くなるときも、作業は止めずに進める。

### Step 1: 現在のブランチを確認

```bash
git branch --show-current
```

- `main` と表示された場合 → **作業禁止！** Step 2へ
- `main` 以外の場合 → 作業内容とブランチ名が一致しているか確認

### Step 2: Issue作成（mainの場合必須）

```bash
gh issue create --title "機能名" --body "詳細説明"
```

### Step 3: ブランチ作成

```bash
git checkout -b [タイプ]/[作業内容]-[Issue番号]
```

## ブランチ命名規則

| タイプ | 用途 | 例 |
|--------|------|-----|
| `feature/` | 新機能開発 | `feature/add-login-123` |
| `fix/` | バグ修正 | `fix/auth-bug-456` |
| `docs/` | ドキュメント更新 | `docs/update-readme-789` |
| `refactor/` | リファクタリング | `refactor/user-service-101` |
| `test/` | テスト追加・修正 | `test/add-api-tests-102` |

## main への取り込み

main への取り込みは quality-check を完走してから行う。quality-gate の hook は、フラグ（`.quality-check-passed`）が**取り込む commit** を指しているかを確かめる（前回のフラグが残っていても、チェックしていないブランチは取り込めない）。

**宣言した保護ブランチ**（`.ai-dev-helm.json` の `workflow.protectedBranches`。例: release）: hook は main と同じくゲート対象にする。main を通った内容だけの反映（release の上で `git merge <main の SHA>` → `git push origin release`）はフラグ無しで通るので、保護ブランチへは main を通してから反映する。判定の詳細は quality-check の「hook の完全な契約」の「宣言した保護ブランチ」。

**既定の枝が main でない製品**（例: 普段の PR の行き先が develop）: 既定の枝を `workflow.protectedBranches` に宣言すると、hook も差分の基準もその枝を main と同じに扱う。このスキルの「main」は、その枝に読み替える。作業の枝を main へ直接出すとき（緊急の修正など）は、`quality-context` に `--base origin/main` を付ける（`documents/development/quality-policy.md` §2「基準 ref」）。

| 状況 | 手順 |
|------|------|
| リモートがある（PR を作る remote（通常は origin）の trunk の remote-tracking ref、例: `origin/main` がある） | feature ブランチを push して PR を作る（`git push -u origin HEAD` → `gh pr create`）。merge は PR で行う |
| リモートが無く、1 つのチェックアウトで作業している | feature 上で quality-check を完走する → `git switch main` → `git merge <feature>`（`--no-ff` 可。main が feature に無いコミットを持っていれば拒否されるので、main を feature に取り込んで quality-check をやり直す）→ `.quality-check-passed` を削除する（公開用・デプロイ先・バックアップへの送り出しは、下の「公開用・デプロイ先・バックアップの remote への main の送り出し」） |
| リモートが無く、main を別の worktree で開いている | 下の「リモートの無いプロジェクトの取り込み」 |
| リモートが無く、main がどの作業ツリーでも開かれていない（`git worktree list` に `[main]` が無い。ユーザーのチェックアウトが別のブランチで作業中など） | feature の worktree で quality-check を完走してフラグを作る → 同じ worktree で `git push . HEAD:main` だけを実行する（ユーザーのチェックアウトには触れない — detach・switch をせず、`integrate-check --main` にも渡さない。上書きされる作業ツリーが無いので、integrate-check が守るものは無い）→ `.quality-check-passed` を削除する。push が `non-fast-forward` で拒否されたら、main を feature に取り込んで quality-check をやり直す。`branch is currently checked out` で拒否されたら、main を開いた作業ツリーができているので、`git worktree list` を見直して上の行に切り替える。`git push` が使えなければ、下の「`git push` が使えない場合」の 2 と 4（main を開いたチェックアウトが無いので 1 と 3 は要らない） |

**PR をセッションの中でマージするとき（PR の head の照合）**: hook は、PR の head が quality-check の見た commit かを確かめない。feature ブランチ上で `git fetch origin <branch>` を実行し、`git rev-parse HEAD origin/<branch>` が同じ commit を 2 回出すことを確かめてから、`gh pr merge` を PR 番号を付けずに実行する（gh が今のブランチの PR を選ぶ）。番号を付けるときは、`gh pr view <n> --json headRefName,headRefOid` が今のブランチ名と今の HEAD を出すことも確かめる。fetch・rev-parse・`gh pr merge` は別々のコマンドで実行する（`git fetch` を `gh pr merge` と同じコマンドに置くと hook が拒否する）。

ここで「リモートが無い」は、PR を作る remote（通常は origin）の trunk の remote-tracking ref（例: `origin/main`）が無いことを言う。`<remote>/main` があっても、PR を受けない remote（公開用・デプロイ先・バックアップ。push 専用の remote は一度 push すると `<remote>/main` ができる）しか無ければ、リモートの無い取り込みを使う。そのような remote に feature ブランチを push しない（PR の道は無い）。hook の案内は origin の trunk の追跡 ref（`origin/main` / `origin/master`）だけを見る。PR を受ける remote が origin 以外の名前なら、hook の案内ではなく、この表で判断する。

### リモートの無いプロジェクトの取り込み

1. feature の worktree で quality-check を完走し、フラグを作る（フラグは feature の HEAD を指す）
2. main のチェックアウトに触る前に、feature の worktree で事前確認を実行する: `npx --no ai-dev-helm integrate-check --main <main のチェックアウト>`（CLI が手元に無ければ `npx -y @crearize/ai-dev-helm@<.ai-dev-helm.json の version> integrate-check --main <main のチェックアウト>`。trunk が main 以外なら `--trunk <名前>`）
   - 読み取りだけのコマンドで、何も変更しない（push・merge・switch もしない）。git を引数の配列で呼ぶので、シェル・引用・文字コードの違いを受けない
   - 確かめること（見つけたものは名前つきで出す）: main のチェックアウトが trunk を開いている、その追跡ファイルに未コミットの変更が無い、trunk が feature の祖先である、feature が足すパス（名前の変更先を含む）と同じ場所に main のチェックアウトで追跡されていないもの（未追跡・ignore 済みのファイル、それらを含むディレクトリ、ファイルになっている親のパス）が無い、feature が変えるファイルに main のチェックアウトで skip-worktree / assume-unchanged が付いていない（`git status` に出ない手元の変更）。大文字小文字の違いはファイルシステムの実際の挙動で判定する
   - 関係の無い未追跡ファイル（ユーザーの資料など）は見ない。統合を妨げないので、触れずにそのまま残す
   - 出力の最後の行が `integrate-check: OK`（終了コード 0）: 次へ進む
   - 最後の行が `integrate-check: NG (<trunk> is not an ancestor only)`: main を feature に取り込み、quality-check をやり直してから、手順 1 からやり直す（integrate-check も再実行する。main のチェックアウトには触れないので止まらない）
   - 最後の行が `integrate-check: NG - change nothing …`（終了コード 1）: 何も変えずに統合を止め、出力を最後の 1 通で知らせる（例外 X3。オーナーの返答の後に進める）
   - 出力が `integrate-check:` で始まらなければ、判定ではない（使い方の誤りは終了コード 2。CLI が手元に無い・古い devDependency の `Unknown argument` なども判定ではない）。`--main` の場所などを直すか、`npx -y @crearize/ai-dev-helm@<.ai-dev-helm.json の version> integrate-check …` で実行し直す
3. このプロジェクトで `git push . HEAD:main` が使えるかを確かめる（エージェントの設定の deny 規則（`Bash(git push:*)` 等）・プロジェクトの規則）。使えなければ、下の「`git push` が使えない場合」の手順に替える
4. main を開いているチェックアウトで `git switch --detach` を実行する（チェックアウト中のブランチは更新できないため）
5. feature の worktree で `git push . HEAD:main` を実行する（fast-forward 以外は git が拒否する。hook はフラグ = HEAD で通す）。deny 規則で止められたら、detach したまま下の「`git push` が使えない場合」の 2 に進む
6. main のチェックアウトで `git switch main` を実行する（失敗したときは下の「最後の `git switch main` が失敗したとき」）
7. `.quality-check-passed` を削除する

**公開用・デプロイ先・バックアップの remote への main の送り出し**: プロジェクトの規則に従う。
- 本番に影響する（例外 X2）なら、統合に入る前（手順 4 の detach の前。1 つのチェックアウトでは `git switch main` の前）に最後の 1 通で OK を受け、OK の後に統合と送り出しを続けて行う（途中で止まらない。detached のまま待たない）。OK を受けた後、detach（1 つのチェックアウトでは `git switch main`）の前に integrate-check をもう一度実行する（待つ間に main のチェックアウトが変わっていないか確かめる）
- 送るのは統合の後（手順 5 の `git push . HEAD:main` の後。「`git push` が使えない場合」では手順 2 の `git merge --no-ff` の後、`git switch <feature>` の前。1 つのチェックアウトでは `git merge` の後）で、`.quality-check-passed` を消す前。フラグのある作業ツリーから送る: feature の worktree が feature にいるなら `git push <remote> HEAD:<trunk>`、trunk にいるなら `git push <remote> <trunk>`。main のチェックアウトにはフラグが無く、フラグを消した後は、hook に止められる。送り出しが拒否・失敗したら（デプロイ先の拒否、ネットワーク・認証の失敗等）、`.quality-check-passed` を消さずに残し、git の出力を最後の 1 通で知らせる（例外 X3）。再送はフラグのある作業ツリーから行う
- 送らない運用（origin が bare のバックアップで、統合のたびには送らない等）では、origin/main が古いまま差分の基準 ref になり、次の feature の共通コンテキストに前の変更が入る。quality-check の 4-0 と Step 6 の両方で `--base <trunk>` を付ける

実際の detach・push・merge・switch は、上のとおり手順に書いた git コマンドで行う（quality-gate の hook に見える形を保つ。integrate-check の中では行わない）。

**最後の `git switch main` が失敗したとき**: integrate-check を通っても、その後に main のチェックアウトにファイルが置かれた等で失敗することがある。ファイルの移動・削除や `git switch -f` はしない。main のチェックアウトは統合前の commit で detached のまま残し（この場合だけ）、git の出力（妨げているファイルの名前）と状態を最後の 1 通で知らせる（例外 X3）。

**`git push` が使えない場合**: 上の表の「1 つのチェックアウト」と同じローカルのマージ（`git merge --no-ff <feature>`）を、フラグのある feature の worktree で行う。hook はコマンドを実行したチェックアウトのフラグを読むので、フラグの無い main のチェックアウトでの `git merge` は止まる。

1. main を開いているチェックアウトで `git switch --detach` を実行する（detach 済みならそのまま）
2. feature の worktree で `git switch main` → `git merge --no-ff <feature>` → `git switch <feature>` を実行する
3. main のチェックアウトで `git switch main` を実行する（失敗したときは上と同じ）
4. `.quality-check-passed` を削除する

deny 以外の理由（quality gate、git の non-fast-forward 拒否 等）で push / merge が拒否されたら、両方を元に戻し（feature の worktree が main にいれば `git switch <feature>`、main のチェックアウトは `git switch main`）、quality-check をやり直す（main が先に進んでいれば、main を取り込んでから）。main のチェックアウトを detached のまま残さない（例外は上の「最後の `git switch main` が失敗したとき」だけ）。

`git branch -f main <feature>`・`git fetch . <feature>:main` も、フラグが `<feature>` の先端を指していれば通るが、手順は上の 2 つにそろえる。

## PR作成時の必須事項

```bash
git commit -m "feat: [機能名]の実装 (closes #[Issue番号])"
```
