# Harness runtime: models and review admission

この文書はモデル選択・レビュー起動の共通規約です。テンプレートと配布スキルから参照し、同じモデル表を重複管理しません。ユーザーが指定した小さいレビュー上限は常に優先します。実装・探索・テストをレビュー回数に含めません。

## 親の実装と委譲の選択

親が直接実装することを認めます。実装のためだけに別モデルへ渡す必要はありません。計画の詳細化、引き継ぎ、再探索、統合、手戻りを含む総労力で選び、独立した課題の並列化やコンテキスト分離に利益があるときに委譲します。委譲する計画には担当範囲・契約・検証方法を記し、実装コードの転記を求めません。

以下は**委譲時の推奨**です。利用可能なモデルとユーザー指定を確認して使います。品質レビューには十分な能力を維持し、仕様・外部契約・実動作など作者と独立した根拠を渡します。別モデルであることだけを独立性の証明にしません。

- 途中で止まった担当を再開するときは、先にその担当のコミット済み・未コミットの変更を確かめ、担当範囲を伝え直す（確かめずに再開すると、済んだ作業をやり直したり消したりするため）。
- 委譲するときは使う量を見積もる。ユーザーが明示した上限は超えない（超える必要があれば例外 X4）。自分の見積りを超えただけなら止まらず、最後の報告に書く。

## 使わないモデル

この方針は、エージェント・サブエージェント・委譲で使うモデルの選択にだけ適用する。製品のコードや設定が呼び出すモデル ID（製品の LLM 機能）は対象外で、書き換えない。

- 導入先でこの表を上書きする規則を足さない（どのモデルを使うかが導入先ごとにずれ、表の更新が届かなくなるため）。
- Claude は Sonnet 5.6、Opus 5.6、Fable 5.2 を使う。旧版、Haiku、GPT-6 Luna、Cursor 固有のモデルは選ばない。

## Claude Code / Cursor のモデル選択

Claude Code は 2.1.354 以降で `opus` / `sonnet` が 5.6 を指すことを確認する。`fable` は接続先によって別の版を指し得る。別名・ID・[サブエージェント設定](https://code.claude.com/docs/en/sub-agents)は実際のクライアントが受け付ける形式を使う。Cursor では利用できる同じ Claude モデルを名前で選ぶ。

## Codex のモデル選択と Claude との対応

変更の影響が大きい場合は、該当する判断と独立レビューを表の下段へ移す。作業の長さや行数だけで上げない。

| 作業 | Codex | Claude Code / Cursor | effort | 通常用の Codex 担当 |
|---|---|---|---|---|
| 探索・資料収集 | `gpt-6.2-sol` | Sonnet 5.6 | low | `helm-explorer` |
| 設計済みの実装・テスト | `gpt-6.2-sol` | Sonnet 5.6 | medium | `helm-implementer` |
| 見た目・編集の判断を伴う制作 | `gpt-6.2-sol` | Opus 5.6 | high | `helm-visual-producer` |
| 設計・計画・文書レビュー | `gpt-6.3-astra` | Opus 5.6 | xhigh | `helm-designer` / `helm-doc-reviewer` |
| 最終品質・制作物のレビュー | `gpt-6.3-astra` | Opus 5.6 | xhigh | `helm-reviewer` |
| ハーネス、権限、移行等の重要な判断とレビュー | `gpt-6.3-astra` | Fable 5.2 | xhigh | モデルと effort を直接指定 |
| 重要な判断で反例や矛盾が解決しない箇所だけ | `gpt-6.3-astra` | Fable 5.2 | max | 同上。解決したら通常に戻す |

この表は運用上の推奨値で、ベンダー間で同じ effort に同等の性能や価格を仮定しない。モデル単価や利用環境は [Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra)、[Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)、[Claude のモデル設定](https://code.claude.com/docs/en/model-config) と [effort](https://platform.claude.com/docs/en/build-with-claude/effort) を確認する。

**Codex でのみ検討する任意のモード**。固定の推論量は `max` まで。下のモードへ自動的に切り替えない。利用可能なモデルとモードをその場で確認し、既存の時間・費用・委譲・レビュー回数・承認の範囲を守る。Claude に同名の設定を渡さない。

- `ultra`（ウルトラ）は最大の推論と自動分担を組み合わせる。独立した複数の調査を分担でき、再委任が許される場合に限る。独立レビューの担当枠には使わない。
- `persistent`（持続）は Astra で再現と検証に長時間かかる課題で、到達条件と作業時間の上限を決めて使う。単純な待機には使わない。[Astra の説明](https://openai.com/index/introducing-gpt-6-3-astra/)を参照。

**設定と確認**

- 通常設計と最終レビューは主担当が直接行うときも `xhigh`。設計では前提と対象ファイルを、レビューでは指摘の根拠と実際の検査結果を照合する。
- Claude Code では `modelSettings` で Opus 5.6 と Fable 5.2 の既定を `xhigh` にし、非フォークの委譲ごとに表のモデルと `effort` を指定する。旧設定などの `CLAUDE_CODE_EFFORT_LEVEL` はこの指定にも優先するため、固定が残っていれば影響を報告する。[モデル設定](https://code.claude.com/docs/en/model-config) と [委譲時の優先順位](https://code.claude.com/docs/en/sub-agents) を参照。
- 指定する版・effort の片方でも使えない、または選択結果が確認できないときは、見つからない項目と影響を報告する。下位モデルへの自動切替や、固定 high の役割を xhigh で実行済みと扱うことは禁止する。
- 起動時に利用可能モデルの一覧を確認する。表のモデルが未提供なら、黙って他モデルへ変更せず制約と代替案を報告する。品質レビュー・設計を下位の設定へ落とさない。
- 実際のツール定義を正とする。`spawn_agent` が `reasoning_effort` を受ける環境ではその名前を使う。設定 TOML のキーは `model_reasoning_effort`。`model` と effort の両方を指定する。
- モデル指定の委譲は `fork_turns: "none"`（または必要最小限の履歴）で行う。全履歴フォークでのモデル上書きを前提にしない。課題、対象ファイル、入出力、禁止事項、検証方法を短い依頼に含める。
- `agent_type` を受ける環境では `.codex/agents/helm-*.toml` を選べる。未対応なら上表のモデル・effort を直接指定する。カスタム定義に書かれたモデルが起動時指定を上書きする点に注意する。
- `[agents]` の既定は `gpt-6.2-sol` / `medium`。省略による親モデル継承を避けるための補助であり、役割別指定を省略する理由にはしない。
- 機能の有無はツール一覧で確認する。独立した課題を子へ渡し、親は別の統合作業を進める。子の出力を根拠・テスト結果と照合して統合する。子へ追加レビューや更なる委譲を一律に許可しない。
- スキルは AGENTS.md に書いた場所（既定は `.codex/skills`。`skillTargets` を宣言した導入先ではその写しの場所）から読み込める。起動時のスキル一覧に現れることを確認し、現れない場合は AGENTS.md の明示パスで必要な SKILL.md を読む。未発見を読み込み済みとして扱わない。

下記レビュー制御は両ツール共通です。

## レビューだけを数える

設計・要件・計画・最終品質チェックのレビューは、**起動直前**に一巡を予約する。設計等は通常一巡。必要性が事前に認められる文書レビューのみ初回予約で `--limit 3` を指定できる。ユーザーが「一度だけ」と指定した場合は必ず `--limit 1`。品質レビューの既定の絶対上限は5巡（2 巡目以降は直前の巡で直した高があるときだけ回す。各巡で何を見るかは quality-check の 4-3「サイクルルール」、上限の値は quality-policy §5 を正とする）。制作時のデザインレビューは phase `production`（既定の上限は5巡）。どこが客先に出る部分かは quality-check の `references/step0-step1.md`「客先に出る差分か」を見る（客先に渡す成果物の全体）。`quality`・`production` では初回予約の `--limit` に 5 を超える値は指定できない（超えるのはオーナーの承認の後の `extend` だけ）。ほかのフェーズの `--limit` は 1〜3。それより前の版で予約を始めたブランチは、その時の上限（3.6.0 より前は 3、3.6.0〜3.7.x は 2）のまま読む。ミューテーション分類の検証は phase `mutation`（`falsification-qa` 1 体・上限は 1 に固定）で予約する。`requirements` / `design` / `plan` / `production` の予約はブランチごとなので、main / master 上では拒否される（先にタスクブランチを作る）。工程内の通常テスト、修正、探索、結果待ちは予約不要。

プロジェクトルートで実行（Codexのみのプロジェクトでは `.claude` を `.codex` に置き換える）:

```sh
node .claude/hooks/review-budget.cjs status
node .claude/hooks/review-budget.cjs begin --phase quality --roles integrated-reviewer,falsification-qa
```

正式な呼び方は上の形（配布の写しを使い Codex のみなら `.claude` を `.codex` にする。`reviewBudgetScript` を宣言した導入先では、上の行は宣言した実体の呼び出しになっている）。パッケージ CLI（`npx --no ai-dev-helm review-budget …`。CLI が入っていなければ `npx -y @crearize/ai-dev-helm@<.ai-dev-helm.json の version> review-budget …`）は同じ状態を扱い、`.ai-dev-helm.json` の `reviewBudgetScript`、`.claude/hooks/review-budget.cjs`、`.codex/hooks/review-budget.cjs` の順に見つけたスクリプトへ処理を任せる。どれも無いときだけ同梱のスクリプトを警告つきで使う。未インストールの旧リリースを `npx` で取得して回避しない。

1. チェックが通り、レビューを行う場合にだけ `begin` を呼ぶ。戻り値の `round` はレビュー回数であり、レポートの `total_cycles`（機械チェックを含む工程数）とは別。`quality-context --cycle` には継続中の工程番号を渡す。例えば失敗した3工程の次で初めてレビューする場合、工程番号は4、予約の round は1となる。レビュー開始のために工程番号を1へ戻したり、継続中のレポートやスナップショットを初期化したりしない。
2. `begin` / `retake` の `markers` の該当ロールの行（`HELM_REVIEW:…:integrated-reviewer` 等）を **message / prompt の1行目**に置く。Claude は `Agent` / `Task` の起動名に reviewer を含める。Codex は同じ役割の `task_names` をそのまま使い、`task_name` に `helm_review_<token>_<role>_wt_<枝識別子>` を渡す。橋渡しで本文が届かない場合も起動名で照合する。両者が見えるときは一致が必要。制作・修正の名前や description にレビュー語や印を使わない。
3. 共通コンテキスト生成と結果統合は既存 quality-check に従う。初回は `integrated-reviewer`、コード変更なら `falsification-qa`、専門家は `security-engineer` / `requirements-analyst` / `performance-engineer` の最大1体。2巡目以降は `verification-reviewer` と条件付き `falsification-qa`（`extend --full` か `recheck`（quality-check の Step 0）の次の 1 巡だけは、初回と同じ名簿）。文書レビューは phase `requirements` / `design` / `plan`、role `document-reviewer`。制作時のデザインレビューは phase `production`（1 巡目 `integrated-reviewer` + 任意で `falsification-qa`、2 巡目以降 `verification-reviewer` + 任意で `falsification-qa`。専門家の席は無い）。ミューテーション分類の検証は phase `mutation`、role `falsification-qa`。
4. 同じ一巡の複数ロールは1回。各ロールの起動情報は一度限り。既存レビュアーへの再検証依頼（`followup_task` / `send_message` / `send_input` / `SendMessage` / Agentの `resume`）も新しい一巡を予約する。待機・結果取得は追加レビューではない。レビュー依頼の追記は起動前にまとめ、起動後の連絡で実質的な再レビューを増やさない。
5. 起動直後に予約した作業ツリーで `review-budget status` の該当巡の `used` と全役割を照合する。起動できても記録がなければ印を使い直さず、自動マージを止めて登録・信頼・版・ツール名を調べる。Post の失敗は再起動で補わない。本文が見えない再依頼は新しい巡の新規起動にする。Cursor など手動予約の経路はその旨を記録する。
6. 拒否されたら迂回しない。上限に達したら、`quality`（quality-check）・`production`（制作物の最終品質レビュー）・`design` と `requirements`（設計の承認前のレビュー）は残存事項をオーナーに報告し、判断を待つ。設計の承認後のほかのフェーズ（`plan`・`mutation`）は、追加のレビューを求めずに残った指摘と扱いを記録して進む（`development-policy.md` §1.0「承認後の進め方」5）。実装・探索・通常テストはこの上限では止めない。構造的問題や停滞は別の報告理由であり、無根拠な修正の繰り返しを求めるものではない。

状態は Git common directory の `ai-dev-helm-reviews/<branch-hash>.json` に保存され、再起動・コミット・別ツール・同一ブランチのworktreeで共有される。予約直後に中断した場合も保守的に一巡消費する（セッションが落ちてレビュアーの結果が失われた最後の巡は、巡を足さずに 1 回だけ取り直せる。`retake`。手順と条件は quality-check の 4-2.5）。**上限を超えるのは、オーナーが会話で明示に承認した後だけ。** 承認されたら、エージェントが `review-budget extend --phase <phase> --rounds <1-3> --reason "<オーナーの承認の文を 10〜500 文字で引用>"` を実行する（`group.limit` は書き換えず、`extensions` に追記して有効な上限を足す。上限に達した phase だけ拡張でき、`mutation` は拡張できない）。引用した承認の文が次の巡を全員のレビューと指定したときだけ、`--full` を付ける（quality・production だけ。その延長で増えた最初の 1 巡が 1 巡目と同じ名簿になる。使う場面は quality-check の 4-3。`--full` は値を付けずに 1 回だけ書く。3.7.2 より前の review-budget は全員の巡を含む状態を不正と読むので、`.claude` と `.codex` の両方に hook がある導入先は `upgrade` で版を揃える）。承認なしに `extend` を実行しない（自己承認の禁止は変えない）。状態ファイルやロックを手で消したり編集したりしない。ユーザーにコマンドの実行や状態の確認・退避を頼まない。状態ファイルが不正と報告されたときだけ、消さず・編集せず、`status` の出力とパスをオーナーに報告して判断を待つ。並行した PreToolUse / PostToolUse がロックを取り合うときは、hook が最大 2 秒待つ。ロックは古さでは外さない（作成の時刻ではロックが捨てられたと判断できず、外すと次の持ち主のロックを消しうるため）。それでも取れないロックは、AI は手で消さずに待つか、エラーに出たロックのパス（状態ファイルと同じ場所の `<branch-hash>.json.lock`）をオーナーに報告する。取り残されたロック（hook の強制終了・書き込みの失敗の後など）は、ロックのファイルに書かれた `pid` のプロセスがもう無いこと（Windows は `tasklist /FI "PID eq <pid>"`、POSIX は `ps -p <pid>`）を確かめてオーナーに報告し、オーナーが会話で承認した後だけ、エージェントがその `.lock` のファイルだけを消す（状態ファイルの `.json` は消さない。オーナーに消す作業を頼まない）。

1 つのセッションから複数のリポジトリを統括するとき、hook は統括側のリポジトリでしか働かない。レビューの起動と merge は、対象プロジェクトを作業ディレクトリにした別のセッションで行う。作業ディレクトリ外の worktree にある main への merge は、hook からは見えない。

hook の効く範囲と限界（Codex の信頼、登録のラッパー、状態ファイルの権限）、会話の記録の引き継ぎ（context-handoff）、質問と作業依頼のガード（owner-guard）、危ないコマンドの検査（command-guard）は [harness-hooks.md](harness-hooks.md) にある。hook を入れる・調べるとき、hook が動かない・思わぬ止まり方をするとき、会話に秘密を貼ってしまったときに読む。
