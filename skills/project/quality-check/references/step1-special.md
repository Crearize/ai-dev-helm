# quality-check: Step 1 特定の差分のとき

該当する差分のときに、その節だけを読む。

## nextjs-react の領域

ただし nextjs-react を選んだ導入先（`.ai-dev-helm.json` の `stacks` で判定）で `backend/**`・`frontend/**` に当たらないパスは、ブラウザに送られずサーバーでのみ実行されるコード（`route.ts`・`pages/api/**`・`middleware.ts`・`'use server'` を含むファイル・`server-only` を import するモジュール・`src/server/**`・`prisma/**`・`apps/api/**` 等）を backend、それ以外を frontend とする。サーバー側とクライアント側の両方を持つファイル（Server Action をインラインで書いた `page.tsx` 等）は両方の領域とする。java-springboot も選んでいて `.github/review-backend.md` が Java 版の導入先では、Next.js 側のパスはサーバー側も含めて frontend とする（Next.js のサーバー側は `review-frontend.md` §8 の認証・認可と `server-only`、専用ガイド、統合レビューで見る）。

## E2E 用固定ポートの占有確認

変更領域別ステップ適用テーブルで E2E が対象になりうる場合、本 Step 1 で固定ポート（API / frontend / DB）の LISTEN 状態と占有プロセスを確認する（検証用 Linux 環境の `lsof` や `docker ps`）。結果を `.quality-check-report.json` の `_notes` に記録する（ユーザーへの通知・確認はしない）。`server-startup` に従い、同じ案件でも別作業・所有元不明のプロセスは保護する。隔離して指定ポートを使えなければ、その E2E は Step 5 の「確認」に分類する（test-recommendation Step 2）。

## hook の実体の差分

- **hook の実体の差分は High**: `.claude/hooks/**`・`.codex/hooks/**`・`.cursor/hooks/**`、配布元の `templates/hooks/**`、`.ai-dev-helm.json` の `gate.script` / `reviewBudgetScript` で宣言した実体に差分があれば、領域（docs 扱いになるパスでも）・テストだけの変更かに依らず High とする（マージゲートは認可を判定するコードで、その変更は判定の範囲そのものを変えるため。quality-policy §1 の「テストコードのみは High の根拠にしない」の例外）。あわせて、この差分は「コード変更」なので QAエンジニア（ファルシフィケーション型）を必ず起動し（hook の退行は「止めなくなる」という沈黙する失敗で現れるため、どの入力なら素通りするかの反証が要る）、セキュリティエンジニアの観点も縮退させない（ゲート制御面として起動する。脅威の中心は認可のすり抜け — 未検証のマージ・ゲートの自己免除・検出漏れ）。ただし、ハーネスの更新の PR で、hook の実体が新版と一致するとき（`upgrade --record` の記録の照合で「新版と一致」のファイル。下の「ハーネスの更新の PR」）は、この規則から除く（配布元でレビューした本体をそのまま写したもので、そのファイルはレビューの対象にしない）。導入先が宣言した `gate.script` / `reviewBudgetScript` の実体と、三者マージ・衝突を直した hook の実体は除かない

## ハーネスの更新の PR

ハーネスの更新の PR（`upgrade` で配布物を新しい版にした PR）では、レビュー体制の決定（[step0-step1.md](step0-step1.md) の起動条件の表）とレビューの対象を、三者マージしたファイル・衝突を直したファイルとブロック（記録の `resolved by hand`）・宣言（`.ai-dev-helm.json`）の変更・製品側の手修正・devDependency と lockfile・補足ファイル（`documents/development/project/`）・記録の `Warnings` に出た、管理ブロックの中で読み替えた製品の行に絞り、照合で「新版と一致」のファイルは見ない（hook の実体も同じ。上の「hook の実体の差分」の除外）。対象が無ければ統合レビュアー 1 体が `--record` の記録と宣言だけを確かめる。`--record` の「宣言で外したものの配布元の変更」の一覧を PR の本文とレビュアーに渡す（`documents/development/harness-upgrade.md`）。完了条件（`upgrade --verify`）は本体の「完了条件」。

新版と照合でき、宣言の変更が `version`・`appliedAt`・`upgradedFrom` だけなら、その3項目だけを理由にセキュリティ担当を加えない。`AGENTS.md`・`CLAUDE.md`・`.cursorrules` の中の、コマンドに書いた本パッケージの版の数字だけを新しい版に直した差分も同じ（製品が必須にしていれば従う）。配布版と一致する本パッケージの版・integrity 以外の依存変更、実行スクリプト、製品の条件・権限・フック、判別できない差分は通常の選定表で判定。ゲートの免除範囲は変えない。
