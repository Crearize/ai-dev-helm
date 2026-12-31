# Linux でのテスト

## 実行環境

ビルド、静的検査、テストは Linux で実施する。手元の OS が違う場合も、プロジェクトで定めた Linux コンテナ、開発環境または CI を使う。ホスト側でハーネスを動かすためのフック、信頼設定、権限、スキルの参照先は実際の作業場所で確認する。

1. プロジェクトの手順、ランタイムの版、ロックファイル、必要なデータベースと環境変数を確認する。既存の Linux 用テストコマンドを優先する。
2. Linux のファイルシステムに作業コピーを用意する。未コミットの変更も対象に含める。Git の履歴・基準ブランチが必要な検査では、それらを参照できるようにする。
3. ロックファイルから Linux 用の依存を用意する。ホストの `node_modules` や仮想環境を使い回さない。テスト用データと認証情報は必要なものに絞り、作業コピーを本番サービスから分離する。
4. 対象の検査を実行し、終了コード、失敗・スキップ件数と理由を確認する。環境を用意できないときは、検査を未実施として記録する。テストに使った一時リソースだけを片付ける（「Docker の後片付け」）。

## Docker の起動

Docker のような、ほかの作業も使う常駐サービスを、AI の会話から直に起動・再起動・停止しない（`docker desktop start`、`open -a Docker`、`systemctl restart docker`、`wsl --shutdown` など）。会話から起動した Docker は会話の終了と一緒に止まり、ほかの作業のコンテナも落とす。

- 止まっていたら、オーナーに起動を頼む:
  > Docker Desktop が止まっています。テストに使うので、起動をお願いします。[本人の操作] 会話から起動すると、会話の終了と一緒に止まるためです。
- オーナーが「AI が起動してよい」と答えたときだけ、`npx -y @crearize/ai-dev-helm@<導入版> start-docker` を使う。会話から切り離して起動し、応答するまで最大 3 分待つ。Linux では起動しない。
- 再起動が要るときは、動いているコンテナの一覧を添えてオーナーに頼む。

## Docker の後片付け

作ったものに持ち主の印を付けると、統合の後に `npx -y @crearize/ai-dev-helm@<導入版> leftovers --clean --branch <枝>` がその作業の分だけを消す。印の無いものは、誰のものか分からないので消さない。

- `docker run`・`docker build`・`docker volume create`・`docker network create` には、次の 2 つを付ける。compose で作るものは、起動した場所の記録で分かるので要らない。
  ```bash
  --label ai-dev-helm.worktree="<作業ツリーの絶対パス>" --label ai-dev-helm.branch="<枝>"
  ```
- 使い捨てのコンテナは `--rm`、テスト用 DB の中身は `--tmpfs <DB のデータの場所>` にして、残さない。
- 自分で作ったボリュームは、消してよいときだけ `--label ai-dev-helm.disposable=true` も付ける。無ければ、データが入っている前提で残る。compose のボリュームは、その作業ツリー専用と確かめられたものだけが消える。
- 動いているコンテナは消えず、作業ツリーと枝も残る。自分が起こしたものを名指しで止めてから、もう一度流す。
- `docker system prune`・`docker volume prune` などの一括削除は使わない。ほかの作業のものも消える。
- ビルドキャッシュは作業ごとに分けられない。増え続けるときは、Docker の設定（`builder.gc.defaultKeepStorage`。Docker Desktop では Settings の Docker Engine）で上限を決める。全作業に効き、反映に Docker の再起動が要るので、オーナーに頼む。
- Windows では、中身を消しても、Docker の仮想ディスクのファイルが自動では縮まないことがある。ディスクの空きが戻らないときは、そのことをオーナーに伝える。

## 検査内容とコミットの一致

ステージした内容を検査するときは `git status --short --untracked-files=all` で新規ファイルを含めて確認し、対象のパスを指定する。たとえば `git add -- src/example.js test/example.test.js` のあと、`git diff --cached --check` と `git diff --cached` で確認する。検査後に対象が変わった場合は影響範囲を再検査する。
