# Development Guidelines

Development policies, standards, and processes for this project.

## 1. AI-Driven Development

### 1.0 設計思想（必読）

本節はハーネスを利用する全プロダクトの前提であり、テンプレート（CLAUDE.md / AGENTS.md / .cursorrules）の「How Work Proceeds」「When to Ask」の節はこの要約である。矛盾する場合は本節が正。

再開時は、引き継いだ目的・判断理由・保留事項を現在の案件、枝、差分、最新の合意と実物に照らす。撤回済みの案、解決済みの課題、別作業の許可を引き継がない。同じ範囲で有効な承認は取り直さない。

- 前提: 各種 AI モデル・AI ツール上で動作し、単一モデルに依存しない。品質は構造で担保する。テストは根拠を添えれば信用してよい（ミューテーションはそのための道具で必須ではない）。
- 1 Issue とブランチ。
- 2 設計（brainstorming）: 設計が完了したら、実装に入る前に必ず「設計レビュー → ユーザーへのレビュー依頼と承認」を行う（brainstorming の Design Gate）。設計レビューは専任レビュアー（`document-reviewer`）による基本 1 回で、よほどの問題や大規模のときだけ複数回。ユーザーへは設計・レビュー指摘とその対応を 1 通で示し、明示の承認を得るまで実装しない。小さな変更も対象。指示に「スピード優先」とある作業（会話の中のユーザー本人の発言に限る。quality-check「スピード優先モード」）では設計・計画の文書レビューを省き、設計を示して承認を受ける 1 通だけを残す。設計レビューの前に、守る決まりが起こり得るすべての場合に成り立つかを機械で調べる（`formal-verification`。動きが変わる設計はすべて対象で、スピード優先でも省かない）。実装が設計どおりかは自動テストで確かめる。免除（正本）: 設計上の選択を含まない誤字の修正と、明らかに正しい数行の修正。ただし数行の修正でも、お金・数量、権限、状態、同時操作・再実行に触れるときは、この検査だけは行う（最初の検査で違反も未確認も無ければ、承認を取らずに進める。あれば設計ゲートを通す）。承認済みの設計の範囲内の修正（quality-check の指摘への対応など。承認済みの設計を変えないもの）は、新しい設計ゲートを要しない。設計が存在する前の「実装して」は設計の承認ではない。ここのレビューがタスク単位レビューを不要にする。ユーザーへの確認は纏める — 質問は 1 通に纏めて聞き（質問機能かテキストかは下の「承認後の進め方」の 9）、重要な設計判断は一括提示する。一問一答・節ごとの承認はしない。承認の後は再確認しない（下の「承認後の進め方」）[^batch]。
- 3 計画（writing-plans）: 設計済みが前提。計画のレビューはしてよいが、その後のユーザー確認は不要。
- 4〜6 実装: 親が直接実装するか、独立した課題を委譲するかを、計画・引き継ぎ・再探索・統合・手戻りを含む総労力で選ぶ。親モデルの直接実装を禁止しない。計画は影響範囲・契約・検証に必要な深さとし、コードの二重執筆を求めない。開発中のレビューループはしない（設計意図との合致は 7 で見る）。テストは先に書き、想定どおりの理由で落ちるのを見てから実装する（不具合は、再現するテストから始める）。不具合は原因を確かめてから直し、3 回直して駄目なら、直し方ではなく作りを疑う。
- 7 quality-check: まず機械的チェック（ビルド、テスト、Lint / CheckStyle 等の静的チェック）。通ってから体制レビュー（体制・巡の数・優先度の基準・完了条件は quality-check スキルが正本）。実装内容に応じて体制を絞り、不要なレビュアーは動かさない。指示に「スピード優先」とあれば（会話の中のユーザー本人の発言に限る）、レビューと追加テストの実行を後回しの Issue にする。認証・認可、課金・決済、DB マイグレーション、ハーネス自体の変更には使わない（条件の全文は quality-check「スピード優先モード」）。
- 8 hook: quality-gate は main（相当ブランチ）への直接 push / merge を禁止する装置。別の review-budget フックはレビューだけの回数上限を制御し、実装・探索・通常テストを数えない（`harness-runtime.md`）。加えて 7 の状態・実装状態に応じてミューテーション / E2E を判定し、推奨が強く範囲が小さいものと、無料・副作用なし・短時間のもの（quality-policy §2）は確認なしで実施し、それ以外は最後の報告で確認する（test-recommendation）[^8]。
- 通過判定: レビュー結果・品質チェックの結果。AI の申告でもよいが必ず根拠を添える[^report]。
- 品質原則と製品固有の保護条件は維持する。スキルは適用条件に合うものを使う。自己改善は通常の完了条件から外し、必要時に改善候補を記録する。恒久対応では文章規則の追加より設定・ラッパー・hook 等の原因箇所の修正、既存ルールの削除・統合を先に検討する。

#### 承認後の進め方（正本）

テンプレート（CLAUDE.md / AGENTS.md / .cursorrules）・配布スキルはこの節を要約・参照する。

1. **承認の範囲**: 設計の承認は、その設計を完成させるための工程すべての承認を含む — spec の更新、計画と計画レビュー、実装（親か委譲か）、テスト設計、機能ドキュメントの更新、quality-check（レビュー上限の範囲内のサイクル、Step 5 の自動実施）、コミット、feature ブランチへの push、PR の作成。これらの前・途中でユーザーに確認しない。main への統合（マージ）も承認の範囲に含む。まず、導入先の規則がオーナー承認を求めるマージと、マージで自動的に本番（客先・利用者に影響する環境）へのリリース・公開・デプロイが起きるマージは例外 X2（本番の DB・本番の決済・実際の客先への送信等を使わない、動作確認用の環境（staging 等）への自動デプロイは X2 に当たらない。名前ではなく、客先・利用者に影響するかで決める）。それ以外は、quality-check の完了後、設計との差異（3 の記録と、PR 本文の「設計・計画との差異」— PR が無ければ作業記録 — の両方）が無ければ、AI がプロジェクトの手順でマージする。差異が 1 件でもあれば、承認した内容からの差分なので、ほかの工程（PR・quality-check）を済ませたうえでマージの前に止まる: 最後の 1 通の「判断が必要なこと」に独立した項目として「この差異を認めてマージしてよいか」を書き、その項目への OK を受けてからフラグを作り、AI がマージする。OK の後に新しい差異が生じたら、もう一度確認する。設計の承認は、レビュー回数の上限を超える承認ではない（`extend --reason` に設計の承認の文を引用しない）。
2. **差異の扱い**: 設計どおりにできない・設計より良い方法が分かった場合は、設計の目的と承認済みの決定に最も沿う案を AI が選んで作業を続け、「設計との差異」として記録する。途中で報告・相談しない。差異とは、設計に書いた外部の振る舞い・契約・範囲・ファイル構成・決定事項を変えたもの。設計が決めていない実装の細部（関数名・内部構造・テストの書き方）は差異ではない。
   **安全側の差異**: 次のすべてを満たす差異は安全側の差異とし、3 のとおり記録したうえで、差異が無いときと同じ流れで進めてマージする（確認しない）。最後の 1 通と PR 本文の「設計との差異」には「安全側（確認なしでマージ）」と書く: ①承認済みの設計の目的と受け入れ条件をすべて満たしたまま ②利用者が今できている操作をできなくしない（既存の業務の操作を止めない・狭めない。今は通る入力を新たに断る変更は②を満たさない）③費用・外部への送信・データの保存先・権限が変わらない ④客先に約束した仕様（客先の資料・合意・客先に送った文面）と食い違わない ⑤取り消せない操作を含まない。承認された「設計の検査」の守る決まりを弱める・消す差異は、①を満たさない。調べた動きを変える差異と、調べていない動きを足す差異は、変わった部分を調べ直し、結果を 3 の記録に書く（`formal-verification`「設計が変わったとき」）。調べ直していない差異、違反か未確認が残る差異は、安全側に当てない。利用者から見える振る舞いの変更（新しい機能の対象を絞った・画面の順番を変えた等）も①〜⑤を満たせば含める（オーナー決定）。1 つでも満たさない・判定に迷う差異、範囲を広げる差異（設計に無い機能・画面・API・設定の追加）、quality-check の統合レビュアーか検証レビュアーが分類を確かめていない差異（スピードモードの作業、最後のレビューの巡の後・Step 5 の修正・フラグの後に分かったもの）は、安全側に当てない。安全側かどうかは、3 の記録の時点で書く（記録に「分類: 安全側（①〜⑤の根拠を 1 行）」か「分類: 安全側でない」）。X2・X3 は安全側の差異でも外れない。分類は quality-check の統合レビュアー（1 巡目）と検証レビュアー（その巡の修正で足された・変わった差異）が確かめる（満たさないのに安全側としたのは高）。確認しないのは、この種の差異の確認がほぼすべて承認だったため。
   この節（1・3・7）で、マージの前に止まる・聞く対象として「差異」と書いたものは、安全側でない差異を指す。
3. **差異の記録**: 差異が生じた時点で、spec ファイルがあればその末尾の節「## 実装時の差異」に、無ければ計画ファイルに、どちらも無ければ作業メモに、「何を（設計の該当箇所）→ どうしたか / 理由 / 影響 / 分類（安全側（①〜⑤の根拠を 1 行）か、安全側でない。2）」の形で書く。ファイルへの記録は quality-check Step 6（フラグ作成）より前に済ませる（`docs/` 配下はハーネス免除の対象外）。フラグの後に分かった差異も、同じ記録先（spec / 計画 / 作業メモ）と PR 本文に書き、1 に従って `.quality-check-passed` を削除してから確認する。記録のコミットでフラグは無効になるので、OK を受けてから、その HEAD で quality-check の Step 6 を行う（前回のチェックからの差分が記録だけのとき。ほかの変更があれば quality-check をやり直す）。記録先は quality-check の共通コンテキストに含め、要件整合の観点で妥当性を見る。PR 本文（`implementation-report`）の「設計・計画との差異」に転記する。
4. **途中で止まるのは次の例外だけ**。ほかの確認は最後の 1 通に回すか、AI が決める。

   | # | 例外 |
   |---|---|
   | X1 | quality-check のレビュー回数の上限・停滞・構造的停滞（quality-policy §5。停滞・構造的停滞は、止まらずに「作りの見直し」を 1 回した後も続いたとき）。制作物の最終品質レビュー（`production`）の上限も同じ |
   | X2 | リリース（マージで自動的に本番（客先・利用者に影響する環境）へのリリース・公開・デプロイが起きる場合を含む。本番の DB・本番の決済・実際の客先への送信等を使わない、動作確認用の環境（staging 等）への自動デプロイは X2 に当たらない。名前ではなく、客先・利用者に影響するかで決める）、GHSA を閉じる操作、導入先の規則がオーナー承認を求めるマージ。X2 の OK として扱うのは、その項目への返答か、操作と対象（範囲）を明示した指示だけ。設計の承認・汎用の継続指示（「続けて」等）・範囲を示さない指示は OK にしない。本番への反映の OK の範囲は下の 8 |
   | X3 | 設計に含まれない、取り消せない操作（データ・他人の作業の削除、force push、共有環境の変更（staging の環境変数の手作業の変更など）、外部への公開）。未公表の脆弱性の修正を公開リポジトリへ push・PR・main へ統合すること（GHSA の private fork を使う） |
   | X4 | 承認済みの設計では目的を達成できない。または達成するには、オーナーが明示に決めた事項を覆す、設計に無い機能・互換性を壊す変更を足す、ユーザーが明示した上限（予算・範囲）を超える必要がある（下の「X4 の手順」） |
   | X5 | 実施した E2E の失敗が、修正 → 再検証の反復 2 回で直らない（`test-recommendation` Step 4） |
   | X6 | 失敗・エラーの原因が分からず進められない、または恒久対応が分からず一時しのぎ（テストの無効化・エラーの握りつぶし等）しか無い |
   | X7 | 状態ファイル・永続台帳・ハーネス設定（上書きキーの重複等）が壊れていて、規則どおりに直せない |
   | X8 | 実装に要るもの（認証情報、有料の外部サービス、アカウント、手作業のログイン等）を AI が自分で用意できない |

   テンプレートの「When to Ask」の、承認前に聞いてよい 2 つ（1: 調べても答えが決まらない、2: 想定外の事態で進めない）は設計の承認前の規定とする。承認後は、1 → 設計の目的に最も沿う案を選んで差異として記録する（設計に無い重要な製品判断で、どの案も設計の目的に沿うと言えないときは X4）、2 → X6。同梱スキル（`superpowers:*`）の「ask / discuss with your human partner」も、承認後は「承認済みの設計の範囲で決め、設計と違えたら差異として記録し、最後に報告する」と読み、例外に当たるときだけ止まる。

5. **レビュー上限（quality-check 以外）**: 設計の承認後、計画レビュー（`plan`）などのフェーズが上限に達したら、追加のレビューを求めずに進み、残った指摘と扱いを記録する。ミューテーションの分類検証（`mutation`、上限 1）も、上限なら残りを記録して進む。止まるのは quality-check と制作物の最終品質レビュー（`production`）の打ち切り（X1）と、承認前・X4 の設計レビュー（`requirements` を含む）だけ。
6. **X4 の手順（止まるのは 1 回）**: 差異の部分の設計を書き、その承認と、要るならレビューの追加の承認を 1 通にまとめて受けてから実装に戻る。X4 に当たったら `documents/development/after-approval-cases.md`「X4 の手順」を読む。
7. **最後の報告（1 通）と順序**: 実装 → quality-check Step 1〜4 → Step 5 の自動実施分 → Step 5 の差分のコミット → 未追跡の確認（`quality-context --check-untracked`。最初の push の前。最後の行が `untracked-check: OK` のときだけ先へ進む — quality-check Step 6 の手順。フラグの前の確認とは別に行う）→ (A) 確認の対象が無い: 設計との差異が無ければ、フラグ作成 → push → PR 作成 → マージ → 最後の 1 通。差異があれば、push → PR 作成 → 最後の 1 通（「この差異を認めてマージしてよいか」を独立した項目で聞く。フラグは作らない）→ OK → フラグ作成 → PR 本文の Flag commit を更新 → マージ → 短い報告。次の 3 つの場面は順序が違うので、当たるときは先に `documents/development/after-approval-cases.md` の該当の節を読む（MUST）。

   - (B) 確認の対象がある（Step 5 の確認の区分があるとき）: フラグを作らずに PR まで進めて最後の 1 通で聞き、返答の後に同じ PR を仕上げてからマージする。
   - (C) スピードモード: レビューと追加テストを後回しの Issue にし、フラグはスピードモード用のコマンドで作る。
   - リモートが無い（PR を受けない remote（公開用・デプロイ先・バックアップ）しか無い場合を含む。そこへ feature ブランチを push しない）・PR を使わないプロジェクト: push・PR 作成を省き、プロジェクトの統合手順で統合する。

   最後の通知だけで結論、依頼への答えや成果物の中身、検証済みと未確認の範囲、残る判断が分かるようにする。ID・リンクだけで済ませず、PR の詳細は繰り返さない。本人しかできない操作が必要なときは、必要な操作と理由を先頭に置く。

   ```
   完了: <マージ済み / マージ前（設計との差異の最終確認待ち）/ 確認待ち（quality-check は未完了） 等 1 行。PR の URL を添える>
   確かめたこと: <「済み・反映した・送った・直した」と書いたものごとに 1 行: 何を → どう確かめたか（コマンドの出力・画面・SHA・URL）>
     （確かめていないものは「確かめていない」と書く）
   設計との差異: なし
     （ある場合は 1 件ずつ: 何を → どうしたか / 理由 / 影響。安全側の差異は「安全側（確認なしでマージ）」と添える）
   残: 0（突き合わせたもの: この作業で作った Issue・答えをもらっていない質問・足した TODO）
     （ある場合は一覧: 何が・どこに（Issue の URL・ファイルと行）残っているか）
   判断が必要なこと: なし
     （ある場合: 確認が必要な追加テスト、設計との差異を認めてマージしてよいか、X2 のマージ承認、self-improvement の候補の採否 等。選択肢を添える。質問機能でも出すかは下の 9）
   ```

   **確かめたことと残**: 確かめていないことは確かめていないと書く（推測を事実として書かない）。「確かめたこと」は、最後の 1 通と PR 本文のそれぞれで、その中で「済み・反映した・送った・直した」と書いたものごとに（同じ本文の別の欄に確かめ方があるもの（テスト結果・検証レビュアーの確認）は、その欄を指す）、確かめ方（コマンドの出力・画面・SHA・URL）を添える。確かめ方の無い「済み」は書かない。「残」は、この作業で作った Issue・答えをもらっていない質問・足した TODO を突き合わせて数え、突き合わせたものを括弧に書く（0 でも書く）。確かめずに「済み」と書く・残りを書き忘れる、が繰り返し起きたための規則。

   テスト結果・レビューの指摘と対応・自動で実施した追加テストの結果は PR 本文に書き、チャットでは繰り返さない（「確かめたこと」は、最後の 1 通で「済み」と書いたものの確かめ方だけを書く）。ただし生存ミュータントを持ち越した場合・E2E の失敗を直した場合は、その事実を 1 行書く。返答の後の操作は AI が行う。

8. **本番への反映の OK の範囲（X2）**: main から本番ブランチ（`release` 等）へ反映する運用のプロジェクトでは、反映で本番に出るのは、その時点の反映元の内容全体である。OK はその範囲全体に対して受ける。 聞く前に反映元の終点の SHA を固定し、未反映の PR の一覧と SHA を示して聞き、その SHA だけを反映する（後から増えた分は含めない）。反映を聞く・行うときは、先に `documents/development/after-approval-cases.md`「本番への反映」を読む（MUST）。
9. **質問の聞き方（質問機能かテキストか）**: 設計の承認前の質問（1.0 の「2 設計（brainstorming）」の「質問は 1 通に纏めて聞き」）と、最後の 1 通の「判断が必要なこと」の両方に当てる。
   - 設計承認や選択の問いは一つだけ読んでも判断できるようにする。何をどう変えるか、誰にどんな影響があるか、選択肢の違いを必要な範囲で書き、推奨案と理由を先に示す。直前の説明やパスの参照だけで済ませない。自由回答に無理に選択肢を付けない。
   - 質問・確認の依頼・決めてほしいこと（承認、マージしてよいか、追加テストを実施するか、A／B のどちらにするか等）は、質問機能で聞く（Claude Code は `AskUserQuestion`）。纏めて聞くものは 1 回の呼び出しに纏める。
   - 選択式で答えられないもの、ひとつの問いに様々な判断が絡むもの（前提や範囲から決め直す必要がある等）は、テキストで聞く。
   - 最後の 1 通の本文（完了・確かめたこと・設計との差異・残・判断が必要なこと）はこれまでどおり書き、そのうえで、選択式で答えられる項目を質問機能でも出す。質問機能でその項目に答えたものは、その項目への返答（4 の X2 の OK を含む）として扱う。そのため選択肢の文には操作と範囲（SHA・PR の一覧など）を入れる。
   - 上位指示と実際に使える機能を優先。モード名で推定しない。Codex は `request_user_input_async` または `request_user_input`、Cursor は、Agent の「Ask questions」のツールが利用できれば使う。自由回答・複合判断、機能が使えない場合は、問いの先頭に区分を付けた本文で聞く。回答済みの問いを繰り返さない。
   - **質問機能の各問いの header または title の先頭に区分を付ける**: `業務` `客先` `費用` `資源` `取消` `範囲` `本番` `差異` `設計` `延長` `テスト` `その他` のどれか。区分だけか、`区分:…`・`区分：…`（例: `業務:単価`）の形にする（header は 12 文字まで）。テキストで聞くときも、問いの頭に同じ区分を書く。
     - `業務` `客先` `範囲`（10 の区分 C のうち、オーナーしか知らない事実・客先・範囲の増減）は、聞く前にリポジトリの文書・会話に貼られた資料・過去の会話の記録・Drive などを調べ、問いの文に「（調べたもの: …）」の形で何を見たかを書く。調べて答えが分かったなら聞かない。
     - `延長` は、最後に予約したレビュー（オーナーの判断を待つ requirements・design・quality・production のうち。plan・mutation は数えない）が quality・production で上限の内なら聞かない（上限の内の巡は 10 の区分 A。直した高があれば次の巡を回し、最後の報告に書く）。上限に達した後の延長は `延長` で聞く。上限の内でも聞いてよいものは、区分の後ろで分ける: X1 の停滞・構造的停滞（作りの見直しの後も続くとき）は `延長:停滞`・`延長:構造的停滞`（「停滞」を含めばよい）、設計・要件のレビューの延長は `延長:設計`・`延長:要件`、全員のレビュー（`extend --full`）は `延長:全員`。区分と後ろの文は空白で区切ってもよい（`延長 停滞`）。
     - `テスト` は、無料・副作用なし・30 分以内の追加テスト（10 の区分 A）に当たらないときだけ聞く。
     - Claude Code と Codex の owner-guard が、区分・具体的な調査先・延長条件・本人の操作依頼と最終文の明確な選択依頼を検査する（`documents/development/harness-hooks.md`「質問と作業依頼のガード」）。Codex などで質問時のフックが未確認・非対応なら、送信前に質問 JSON を `question-check` の標準入力に渡し、差し戻しを直す。別の作業ツリーの延長は対象枝で確認し、区分に続けて `[wt:<枝識別子>]` を付ける。

10. **確認の 4 区分**（正本。テンプレートは要約と参照だけ）: 確認するかどうかは次の区分で決める。区分 C だけを最後の 1 通の「判断が必要なこと」に積み、最後の 1 通を送る前に、答えに関係しない作業はすべて終えておく。途中で止まるのは 4 の例外だけ。

   | 区分 | 対象 | 扱い |
   |---|---|---|
   | A | 承認の範囲内の作業、上限の内のレビューの巡（quality-policy §5）、無料で短い追加テスト（quality-policy §2「無料で短いもの」）、staging への自動デプロイ（X2 に当たらないもの。手作業の設定変更・共有環境への書き込みは X3）、コミット・PR、片付け（`leftovers` が「消せる」と出したものと、自分が作った一時物。オーナーが一度許可した種類の片付けは、別の作業でも聞き直さない） | 実行して最後の報告に書く |
   | B | 安全側の差異（2） | 実行して、差異として 1 行書く |
   | C | オーナーしか知らない事実（業務の実績・単価・契約）、客先から見える・客先へ送るもの、費用、他人・他社のアカウントや資源、取り消せない操作（消すものなら、ほかに無いファイル・未統合の作業・リモートの枝・共有や本番のデータ）、範囲を狭める・広げる（安全側の差異（B）に当たるものを除く）、X2、ほかの規則が最後の 1 通で聞くと定めたもの（test-recommendation の確認の区分、安全側でない差異、self-improvement の候補の採否 等） | 最後の 1 通の「判断が必要なこと」にまとめる。聞く前に、リポジトリの文書・会話に貼られた資料・過去の会話の記録を調べ、何を調べたかを問いに書く |
   | D | 本人にしかできない操作（MFA・SSO・VPN・本人の確認を必須にしている仕組み。X8 の一部） | 準備はすべて AI が行い、本人の操作だけを 1 回にまとめて頼む。頼む文に `[本人の操作]` と理由を書く |

   聞く価値のある確認は区分 C の種類に集中し、それ以外はほぼ推奨どおりに答えられていたための区分。区分は全導入先で同じで、導入先ごとに変える宣言は設けない。

[^8]: 後半（ミューテーション / E2E の判定・自動実施・確認）は hook ではなく quality-check Step 5 → `test-recommendation` スキルが担う。hook はコマンド行の静的分類のみで、提案機能を持たない。
[^report]: quality-check スキル の「実装 Agent の自己申告を Quality Gate にしない」は、「実装に合わせて期待値を修正した」型の申告を根拠と認めない規定であり、本項と両立する。
[^batch]: 配布する brainstorming / writing-plans の本文に同じ確認手順を適用する。外部プラグインを直接読む導入先は、その読み込み経路にも同じ方針の対応が必要。project スキルも既存の承認を再取得せず、承認後の確認は「承認後の進め方」の例外か最後の 1 通に限る。配布物に新しい停止点を足すときは、`lib/approval-scan.test.js` の許可の一覧に例外との対応を足す。

#### 充足済み項目（既存配布物で対応済み・変更なし）

| 項目 | 充足箇所 |
|---|---|
| 1 Issue とブランチ | `CLAUDE.md`（ルートの規則）How Work Proceeds の 1、quick-checklist |
| テストは根拠を添えれば信用 / ミューテーションは必須でない | quality-policy §2（推奨度・範囲で自動実施または確認・非ブロック） |
| 通過判定は根拠を添える | quality-check スキル「実装 Agent の自己申告を Quality Gate にしない」（脚注参照） |

### 1.1 Basic Principles
- **AI as primary developer**: Code development and review driven by AI tools
- **Human role**: Requirements definition, design decisions (one approval per design), reading the final report of deviations from the design, and confirming a merge when there are deviations
- **Prompt-based**: Development instructions communicated via clear prompts

#### 事実・識別子・実測の書き方（実装・修正・文書のすべてで）

- **識別子はコマンドの出力から取る**: コミットの SHA・イメージのタグ・リソースの ID などは、コマンドの出力（`git rev-parse`・`terraform output` 等）の値をそのまま使う。先頭の数桁から残りを推して補わない（推した SHA をタグに書くと、タグがどのコミットも指さない）。並べて実行するコマンドに識別子を埋め込むときは、先にその値だけを単独で取得してから埋め込む。
- **修正で新しい事実を主張しない**: 指摘への対応では、主張を観測が支える範囲まで弱める・未確認を未確認と書く・参照を足す方向に限り、新しい事実・測定の主張を足さない。過去の測定に触れるときは、その時の一次記録（`git show <旧コミット> -- <ファイル>` 等）を自分で確かめてから書く。複数の仕組みが同時に効く構成で「どれが効いているか」、複数の仮説が同じ観測を生む測定からの結論は、片方を外した実測か仕様の排他の定めが無ければ断定しない。レビュアーの訂正も、受け入れる前に一次資料で裏を取る（訂正が過剰なこともある）。保存物・残置物の棚卸しは、訂正文や台帳の転記ではなく、保存する経路の実装と実行の一次データから導く。
- **削除・置換の参照の走査はリポジトリ全体で**: ファイル・ルート・画面の要素を消す・置き換えるときは、実行コードだけでなく文書（`docs/`・`README.md`・`CLAUDE.md` 等）・`Dockerfile` を含むリポジトリ全体で参照を探し、追従するものを設計に列挙する。履歴として残す文書には、置き換え先と日付の行を足す。
- **実測は、数値の前に集計の粒度と測定点を決めて書く**: 集計したメトリクス（例: 60 秒集計の `Maximum`）は「その粒度の中の最大」であって瞬間のピークではないので、粒度を添えずに「ピーク」「飽和なし」と書かない。所要時間は、何から何までを含み何を含まないかを実装で確かめてから書き、手順書の定義と実装が食い違えば逸脱として記録して手順書も同じ変更で直す。文書・コードのコメントに書く実測値は、書き手が一次データ（レポート・ログ）を開いて確かめ、ファイル名と測定点を添える。その挙動を決めるコードを後で直したら、同じ変更で測り直すか「旧実装での値」と書く。

#### コマンドの流し方

書き込み・削除・外部への送信を、1 つのコマンドにまとめない。先頭の書き間違いに気づきにくく、途中で止まったときにどこまで進んだかも分からなくなる。

### 1.2 Development Flow

#### Branch Verification Before Work
Before all development and documentation work:

1. **Check current branch**: `git branch --show-current`
2. **If on main**: Create a new branch before starting
3. **If on another branch**: Verify it matches the task

```
Branch check → Prompt instructions → Design approval → AI implementation → quality-check (AI review) → PR creation → Merge
```

### 1.3 Configuration File Role
- CLAUDE.md / .cursorrules: Initial configuration file loaded by AI tools
- Contains project overview and development guideline references

### 1.4 Prompt Best Practices
- **Clear requirements**: What to build, expected behavior
- **Specific instructions**: Technologies, patterns, constraints
- **Expected results**: Completion criteria, output format, error handling
- **Incremental steps**: Break complex features into small steps

## 2. Architecture

### 2.1 Project Structure

Organize your project with clear separation of concerns:

```
project/
├── backend/               # API server
│   ├── src/main/          # Source code
│   ├── src/test/          # Test code
│   └── src/main/resources/# Configuration, migrations
├── frontend/              # Web application(s)
│   ├── apps/              # Application(s)
│   └── packages/          # Shared packages (utilities only)
├── documents/             # Project documentation
├── .github/               # CI/CD configuration
└── CLAUDE.md              # AI configuration
```

## 3. Development Environment Setup

### Prerequisites
- Language runtime (Java, Node.js, Python, etc.)
- Package manager
- Docker (for databases and services)
- Database

## 4. Development Workflow

### Feature Development Flow
1. **Check current branch** (`git branch --show-current`)
2. **Create new branch if on main**
3. Specify requirements and approach via prompts
4. Implement with AI tools
5. Write tests alongside implementation
6. Local verification
7. Create PR

## 5. Branch Strategy (GitHub Flow)

### Basic Rules

#### Pre-Work Verification (Required)
1. **Check current branch**: `git branch --show-current`
2. **If on main**: Direct work prohibited. Create new branch.
3. **If on other branch**: Verify branch name matches task.

#### Branch Naming
```
feature/[feature-name]     # New feature
fix/[bug-description]      # Bug fix
docs/[document-name]       # Documentation
refactor/[target]          # Refactoring
test/[test-target]         # Test additions/fixes
```

#### Working without Issues (optional)
A project that does not use GitHub Issues keeps the rest of this policy unchanged:
- Branch name is `<type>/<description>` (no Issue number); omit `closes #N` from commits and PRs.
- `implementation-report` finds the plan by branch name only when there is no Issue.
- The default `branch-naming` lint pattern does not require an Issue number. A project that wants one overrides `pattern` (see `lint-scaffolding`).
- The "Create GitHub Issue" and "Issue number required" rules in the three entry files apply only to projects that use Issues.

A project records its shape in `.ai-dev-helm.json` `workflow`: `"issues": "none"` applies the list above, and `"remote": "none"` applies the no-remote path of the final report (no push or PR; `branch-workflow`'s local integration). Either one also rules out the speed-first mode. `workflow.protectedBranches` lists the branches beyond main / master that must not be force-pushed (e.g. `["main", "release"]`); `init` and `upgrade` turn it into the `.claude/settings.json` denials and the Codex safety rules.

### PR Creation and Review
1. Meaningful commit units
2. Follow PR template
3. Automated review (if configured)
4. Merge to main by the AI once quality-check has passed (the user is asked first only where §1.0 says so)

## 6. API Design (RESTful)

### Endpoint Conventions
```
GET    /api/v1/resources          # List resources
GET    /api/v1/resources/{id}     # Get single resource
POST   /api/v1/resources          # Create resource
PUT    /api/v1/resources/{id}     # Full update
PATCH  /api/v1/resources/{id}     # Partial update
DELETE /api/v1/resources/{id}     # Delete resource
```

### Response Format
- **Format**: JSON
- **Content-Type**: `application/json`

## 7. Error Handling

### Error Response Format
```json
{
  "error": {
    "code": "RESOURCE_NOT_FOUND",
    "message": "Resource not found",
    "details": {}
  },
  "timestamp": "2025-01-08T10:00:00Z"
}
```

### HTTP Status Codes
- **200 OK**: Success
- **201 Created**: Resource created
- **204 No Content**: Deletion success
- **400 Bad Request**: Validation error
- **401 Unauthorized**: Authentication error
- **403 Forbidden**: Authorization error
- **404 Not Found**: Resource not found
- **409 Conflict**: Conflict (duplicate, etc.)
- **500 Internal Server Error**: System error

## 8. Logging

### Log Levels
- **ERROR**: System errors, unexpected exceptions
- **WARN**: Recoverable errors, retry operations
- **INFO**: Important business events
- **DEBUG**: Debug information (dev/staging only)

### Sensitive Information
- Never log passwords, API keys, or tokens
- Mask personal information when necessary
- Never log credit card numbers

## 9. Testing Strategy

### Coverage Targets

> カバレッジ目標は**下限**であり、テスト十分性の**証明ではない**。テスト層の選択（Failure Mode 起点）とテストオラクル（期待値の根拠）の原則は `quality-policy.md` §3 / §4 を参照。

- Overall: 80%+
- Business logic (Service layer): 90%+
- Utilities: 100%

### Test Types
- **Unit tests**: Individual component testing with mocks
- **Integration tests**: Component interaction testing
- **API tests**: Endpoint testing
- **E2E tests**: Full workflow testing

## 10. Checklist

### Before Starting Work
- [ ] Check current branch
- [ ] Create new branch if on main
- [ ] Branch name matches task

### During Development
- [ ] Documentation updated (if needed)
- [ ] Test code written
- [ ] Error handling implemented
- [ ] Logging implemented

### PR Creation
- [ ] Commit messages follow conventions
- [ ] All tests pass
- [ ] Coverage targets met
- [ ] Review points documented
