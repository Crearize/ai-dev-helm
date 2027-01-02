# ハーネスの更新（`upgrade`）

導入先のハーネスを新しい版にする手順です。3.7.0 から、更新は `npx @crearize/ai-dev-helm upgrade` 1 つで行います。`upgrade` は、マニフェスト（`.ai-dev-helm.json`）に記録した版の配布物と新しい版の配布物を、同じ構成で描画して比べ、導入先のファイルごとに扱いを決めます。版ごとの移動表は持ちません（旧版の描画をそのまま比較元にするため）。最後に、配布物のすべてのファイルと hook の登録が導入先に入っているかを自動で照合し、入っていないものがあれば終了コード 1 で終わります（「導入されないまま完了になる」ことは無い）。

`init` は初回の導入のためのものです。導入済み（マニフェストがある）のプロジェクトで `init` を実行すると、`upgrade` を案内して何もせずに終わります（`--force` で 3.7.0 より前と同じ上書きの再実行）。

## 更新の手順

AI が行います。オーナーの作業はありません。

1. 更新用のブランチを作る（`chore/harness-<新版>` など）。
2. `npx -y @crearize/ai-dev-helm@<新版> upgrade --plan` で、何が起きるかを確かめる（何も書かない）。扱いの一覧（置換・三者マージ・衝突・新規・削除・削除を保持・seed・宣言で外す・登録の変更）、推した構成（3.7.0 より前のマニフェスト）、「二重登録のおそれ」、警告（`Warnings`）が出る。警告は止めない（終了コードを変えない）が、どれも確かめる:
   - `.cursorrules`・`.cursor/rules/` や `.codex/` があるのに `tools` にそのツールが無い — そのツールのファイルは入らず更新もされない。
   - git が無視する場所に書く（書いた）ファイルがある（`written where git ignores them`） — 追跡していないので、新しい checkout には入らない（その場所ではハーネスが未導入になる）。`git add -f <file>` で追跡するか、`.gitignore` の規則を直す。`init` も同じ警告を出す（その実行が書いたファイルと、配布の中身や hook の登録をすでに持っていたので書き直さなかったファイルだけ。製品が自分で置いたファイル、`*.ai-dev-helm-new`・`*.backup.<時刻>`、リンクの代わりに写した skills は出さない）。`--plan` は今の `.gitignore` で判定するので、新版が `.gitignore` に足す行に当たるファイルは、手順 3 の記録にだけ出ることがある。
   - ルート規則の管理ブロックの外の製品の節に、読み替え（`skillTargets`・`reviewBudgetScript`）が当たりうる語がある（`<file> line …`。そのファイルを書く実行、そのファイルに保留（衝突）を残す実行、読み替えの宣言が前の適用（マニフェストの `layoutRead`）から変わった実行だけが出す。行は今のファイルの行で、手順 3 がそのファイルを書いたときは書いた後のファイルの行（`(as written)`）。`--verify` と、宣言が同じでそのファイルをそのままにする実行は出さない） — 下の「読み替えの書き戻し」。
   - ルート規則の管理ブロックの中で、製品が足した行（新版に無い行。三者マージで残した行や製品の注記）を読み替えで書き換える（`<file> line … (as written)`。`--plan` は `(as it would be written)`。そのファイルを書く実行だけが出す） — 照合はそのブロックを新版と一致とみなすので、その更新の PR で、製品の意図どおりかを確かめる。
   - 配布物の中で実行権の要るスクリプト（brainstorming の `start-server.sh` など）を、git が実行権なし（100644）で持っている、またはまだ追加していない（`the release ships as executable are not executable in git`。`--verify` は追跡済みの 100644 だけ） — `core.fileMode=false` の作業ツリーで新しく足すと 100644 になり、Linux・macOS の checkout ではパスで直接起動できない。`upgrade` は index を変えない（POSIX では、置き先にあるそのファイルに実行権を付ける。スキルの配置先は親ディレクトリを含めて事前に検査し、途中のリンクや、リンクされたファイルを見つけると更新を中止する。付けられなかったファイルは `could not be made executable` の警告に出るので、`chmod +x` で付ける）ので、`git --literal-pathspecs add --chmod=+x -- <パス>` で追加する。全部のパスが英数字と `._-/@+` だけ（先頭は `-`・`@`・`/` 以外）なら警告にそのまま流せるコマンドが出る。それ以外の文字（空白・引用符・`$`・`[` など）を含むパスがあればコマンドは出ず、パスの一覧だけが出るので、1 つずつ、使うシェルの規則でパスを引用して追加する。
3. `npx -y @crearize/ai-dev-helm@<新版> upgrade --record <導入先の外のファイル>` で更新する。最後に照合が自動で走る。その後に、前の作業の残り物の一覧が出る（終了コードは変えない）。`--clean-leftovers` を付けると、一覧で「消せる」と出るものを消す。
4. 保留（`pending`）があれば解消する。各 `<file>.ai-dev-helm-new` を対応するファイルと比べ、導入先の独自の内容を残して新版の変更を取り込み、`.ai-dev-helm-new` を消してから `upgrade --resolve <path>` で保留から外す（`--resolve <path> <path> …` で複数をまとめて外せる。全部を先に確かめ、1 つでも通らなければ何も書かない）。ルート規則のブロックの衝突（`CLAUDE.md#harness` など）は、`CLAUDE.md.ai-dev-helm-new`（新版のファイル全体）の同じブロックの中身を取り込んで `--resolve CLAUDE.md#harness`。目印が無くて囲めなかったブロックは、下の「初回の移行」の 3 に従って囲んでから `--resolve`。保留を解消したら（hook 本体の衝突を直したときは必ず）、`upgrade` をもう一度実行する（保留のファイルは衝突したときの版を比較元にして比べ直すので、新版の変更が抜けていれば保留のまま残る。hook の登録もここで今の形になり、マニフェストの `complete` が更新される）。`--resolve` は、中身が衝突したときから変わっていない（`.ai-dev-helm-new` を取り込まずに消した。消したときは `upgrade` をもう一度実行すると置き直される）・空・マージの道具の衝突の印（行頭の `<<<<<<<`・`=======`・`>>>>>>>` の 3 行。コードブロックの中も数える）が残っているときは拒否する（製品が例として書いた印の行は字下げする）。ルート規則のブロックの衝突は、ほかのファイルの衝突と同じく、解消するまで `upgrade` がそのブロックを書き換えない（3.7.2 から。衝突の後に宣言（`reviewBudgetScript`・`skillTargets`）を変えて `upgrade` をやり直しても、そのブロックは衝突したときのまま残り、新しい読み替えは `.ai-dev-helm-new` の側に入る。同じファイルのほかのブロックと管理ブロックの外の節は今までどおり扱い、保留のブロックしか変わらないファイルは書かない）。そのため衝突のときの形は保留の記録から増えず、途中で終わった `upgrade` の後にマニフェストだけを git で戻しても、取り込まずに消した（または取り込まずに残した）`.ai-dev-helm-new` は `--resolve` が拒否する。それでも、途中で終わった `upgrade` の後に git で戻すときは、マニフェスト（`.ai-dev-helm.json`）と、その実行が書き換えたファイル（記録の Changes に出たもの）を一緒に、パスを指定して戻す（`git checkout -- .ai-dev-helm.json <記録に出たファイル>`。手で進めたマージは先にコミットしておく）。解消したファイル・ブロックは記録に「resolved by hand」として一覧で出る（照合で新版と一致したものも出る。local の区切りやブロックの外の製品の節は照合から外れるため）ので、新版の変更を取り込めているかは更新の PR のレビューで確かめる（手でのマージは規則では判定できないため。照合は、衝突したときの中身に戻っていれば未導入にする）。
5. `npx -y @crearize/ai-dev-helm@<新版> upgrade --verify` が終了コード 0 になることを確かめる（未導入 0・保留 0）。新版が変えた行を製品が直すと、新版に戻し忘れた行と機械では見分けられないので、`lacks the release's changes` の未導入になる。意図どおりの直しなら、`upgrade --resolve <path>`（ルート規則のブロックは `CLAUDE.md#harness` の形）で記録する（3.11.1 から。末尾に `if the product means it so …` と出る場所だけ）。記録した場所は合格になり、`resolved by hand` の一覧に出るので、更新の PR で見直す。中身が空・旧版と同じ・新版の変更が 1 つも残っていない（更新の前に戻った、全部言い換えた・消した）・衝突の印が残っている場所は拒否する。新版の変更を入れたのに拒否されるときは、新版の行をそのまま残し、製品の文を別の行に書く（同じ行の何か所も直すと、見分けられないことがある）。新版の変更を入れないと決めたファイルは、`exclude` に理由を付けて宣言する。記録はその版の間だけ有効で、次の版へ上げると消える。
6. 記録の Changes に `.claude/settings.json` が出たら、導入先で `claude doctor` を実行し、出力に `Invalid settings` の節が無い（設定の読み込みの誤りが無い）ことを確かめる。`claude doctor` は対話なしで終わるが、誤りがあっても終了コードは 0 なので、出力で判断する。
7. `npx -y @crearize/ai-dev-helm@<新版> hook-selftest` が全件通ることを確かめる（hook の判定表に加えて、登録が各 1 回・Codex の登録が呼ぶ実体がある・hook の写しが配布物と一致・スキルの写しが互いに一致。照合した項目は `ok install:` の行で出る。失敗に数えない注意（導入先が書いた fail-open の Codex の gate の登録など）は `WARNING install:` の行で出て、終了コードは変えない）。CLI はマニフェストの版（`.ai-dev-helm.json` の `version`）のものを使う。それより古い CLI（devDependency に入れた古い版など）で流すと、判定表がその CLI の版のもので hook の写しも照合しないので、合格にせず `ACTION REQUIRED` で終了コード 1 になる（3.7.3 から。前は照合を黙って飛ばして合格を出していた）。導入先が独自に CLI の指定（`pnpm exec`・`bunx` で入れた CLI を呼ぶ形など）を書いていれば、この形（`npx -y @crearize/ai-dev-helm@<版>`）に寄せる。新しい CLI で流したときは注記（`NOTE:`）だけが出る。
8. `.codex/hooks.json` が変わったら、Codex を使う人は、Codex の起動時の確認（Hooks need review）か起動後の `/hooks` で信頼し直す（`harness-hooks.md` の「Codex のフックの信頼」と下の「Codex の信頼」）。
9. quality-check（「ハーネスの更新の PR」の扱い — 下）→ PR → マージ。PR の本文に、`--record` の記録の「宣言で外したものの配布元の変更」の一覧を載せる。

### 結果の見方

- **新版と一致**: そのまま。
- **三者マージ**: 導入先が変えたファイルに新版の変更を取り込んだ（`git merge-file`）。照合は、新版で入った変更が残っていることを確かめる。
- **衝突（保留）**: 書き換えず、隣に `<file>.ai-dev-helm-new`（新版）を置き、マニフェストの `pending` に記録する。ルート規則のブロックの衝突も、そのブロックは書き換えない（3.7.2 から。手順 4）。衝突の目印はファイルに書かない（制御面のファイルが壊れたまま hook が動かないように）。hook の本体（`.claude/hooks/*.cjs` など）は三者マージせず、導入先が変えていれば衝突にして、その hook の登録も更新しない。
- **導入先が消したファイル**: 足す（記録は `added (the product had deleted it; …)`）。入れたくない部品は `exclude` に理由を付けて宣言する（下）。`--tools` で足したツールのファイル（初めて入るもの）は `added (new for the tool added to tools)` と出る（消したものではないので宣言は要らない）。そのツールのファイルのうち旧版が描画するもの（ルート規則・skills の写し・`.claude/settings.json` や `.codex/config.toml` などの設定を除く）が 1 つでもあれば、前から入っていたものとして、無いファイルは従来どおり「消した」と出る。
- **配布物から消えたファイル**: 導入先が旧版のままなら消す。変えていれば残して一覧に出す。
- **宣言で外したもの**: 触らない。配布元で変わっていれば、記録に差分付きで出す（止めない）。取り込むかを PR のレビューで判断する。
- **未導入**: どれにも当たらないもの。終了コード 1。`upgrade` をやり直すか、理由があれば宣言する。新版の行を製品が直したものは、手順 5 の `--resolve` で記録する。
- **更新の実行が途中で終わったとき**: 原因を直して、同じ `upgrade` をもう一度流す。もう新版が入っているファイルとブロックは書き換えず、`kept (already holds the release)` と記録する（3.11.1 から。前は、製品が直したファイルに新版の節が 2 回入ることがあった）。1 回目は衝突しなかったファイルが流し直しで保留になったときは（新版が消した行のすぐ下に製品の節があると起きる）、そのファイルを更新の前の内容へ戻して（`git checkout -- <ファイル>`）、`.ai-dev-helm-new` を消してから `upgrade` を流し直す。
- **`.codex/config.toml`**: 製品のファイルなので、ハーネスの行（`[agents]` の 3 項目と、昔の配布の `[[rules]]`）だけを直し、コメント・順番・書き方は残す（3.11.1 から）。`agents = { … }` のように行だけでは直せない書き方のときは書かずに、手で足す行を警告に出す。
- **製品が直した Codex の役割ファイル**（`.codex/agents/helm-*.toml`）: 書き換えず、警告（`Preserved customized managed role file`）と、照合の `the product's own` に出す（止めない）。新版の内容とモデルは入らないので、取り込むかを判断する。
- **読み替えの書き戻し**（記録の `references read as the layout`）: `skillTargets`・`reviewBudgetScript` の読み替え（文書の `skills/<木>/`、ルート規則の `.claude/skills/<木>/`・`.codex/skills/<木>/`・`.cursor/skills/<木>/`、review-budget の呼び出し）で文が変わるファイルを、読み替えた形で書き戻した。ルート規則では管理ブロックの中にだけ当てる（ブロックの中に製品が足した行も読み替えるので、その行は記録の `Warnings` に出る）。スキルの置き場所とリンクの案内の文（AGENTS.md の「Located under …」、.cursorrules の「Skills are installed under …」、`link-skills` の文）も、宣言した木の置き先と「`skillTargets` の写し（リンクではない）」の形になる。管理ブロックの外の製品の節は書き換えない（3.7.1 は書き換えていた）。読み替えが当たりうる語があれば、そのファイルを書く・そのファイルに保留を残す・宣言が変わった後の最初の実行（版を上げる `upgrade`、宣言を足した後の `upgrade` など）が記録の `Warnings` にその行を出すので、その更新の PR で製品の意図どおりかを確かめ、必要なら手で直す（次の `upgrade` も書き換えない。宣言が同じでファイルをそのままにする実行と `--verify` は同じ警告を繰り返さない）。宣言した後の最初の `upgrade`（案内の文は、宣言のある導入先がこの版に上げるとき）で一度だけ起き、2 回目からは変わらない。

比べるときは BOM を除いて改行を LF にそろえ、書き戻すときは導入先のそのファイルの改行（CRLF / LF）と BOM に合わせます。BOM の付いた JSON（`.ai-dev-helm.json`・`.claude/settings.json`・`.codex/hooks.json`・`.cursor/hooks.json`）も読めます（3.11.1 から。ただし Codex は BOM の付いた `hooks.json` を読めないので、`--verify` と `hook-selftest` は不合格にします）。UTF-8 でない `.gitignore` は、元のバイトを残して、足りない行だけを末尾に足します。git で管理しているファイルには `.backup.<時刻>` を作りません（git の履歴で戻せるため）。

旧版の配布物は `npm pack` で取ります（3 回まで取り直し、取れなければ何も書かずに終了する）。オフラインのときは、展開した旧版のパッケージを `--base-dir <dir>` で渡します。旧版のパッケージと描画は、版と構成ごとに利用者のキャッシュ（Windows は `%LOCALAPPDATA%\ai-dev-helm\render-cache`、ほかは `$XDG_CACHE_HOME` か `~/.cache` の下の `ai-dev-helm/render-cache`）に残し、同じ版の `--plan`・`upgrade`・`--verify` では作り直しません。キャッシュは実行するコードを含むので、共有の一時フォルダーには置かず、持ち主が自分でない・ほかの利用者が書ける場所なら使いません。キャッシュは別々に作ってから置くので、並行して動く upgrade どうしが互いの置き先を消すことはありません。3.7.2 からは、置き先をキャッシュの中の `placed` の下に、旧版（3.7.1 まで。キャッシュの直下）とは分けて置きます。`placed` の下には、作り終えた置き先が丸ごと置かれるだけなので、旧版の実行が置き先を作ったり置き換えたりして混ざることはありません（旧版の置き先は使わず、触れもしません）。置き先が未完成のとき（手で触った、壊れたなど）は、消さず、その上に置きもせずに待ち、30 秒たっても未完成ならその実行はキャッシュを使わずに進めて、警告にその置き先を出します。upgrade が動いていないときに、その置き先を手で消してください。強制終了などで残った作業用の一時フォルダーのうち、`placed` の下（`placed` と `placed/packages` の `.tmp-*`）のものは、1 日より古ければ、次に取得・描画する実行が消します。**3.7.2 より前の版が残した、キャッシュの直下の一時フォルダー（直下と `packages` の下の `.tmp-*`）は掃除しません**（`AI_DEV_HELM_CACHE_DIR` でキャッシュをほかのツールと共用の場所に向けたとき、そのツールのフォルダーを消さないため）。要らなければ、upgrade が動いていないときに手で消してください。

`upgrade` は、マニフェストより古い版では実行しません（新しい版の導入先を古い版で戻さない）。`--plan`・`--verify` と `--resolve` は一緒に使えません。

`GIT_DIR` と `GIT_WORK_TREE` の片方だけが環境にある（または片方が空の）ときは、`init`・`upgrade`（適用・`--resolve`）は何も書かずにエラーで終わります（`upgrade` は終了コード 2）。git のフックの中などがこの形で、git は今のディレクトリを作業ツリーの最上位とみなすため、どのファイルを git が追跡・無視しているかを正しく読めないからです。フックの外で実行するか、両方を設定してください（両方を設定して管理フォルダーを作業ツリーの外に置く使い方は、`.git` がある場合と同じに動きます）。`--plan`・`--verify`・`init --dry-run`・`hook-selftest` は警告を出して続けます。ハーネスが作る一時のリポジトリ（旧版・新版の描画、`hook-selftest`）と一時ファイルの git には、git の場所を指す環境変数（`GIT_DIR` など。設定を渡す `GIT_CONFIG_COUNT` などは除く）を渡しません。

### ハーネスの更新の PR の quality-check

- 完了条件に「`upgrade --verify` が終了コード 0」を入れる。
- レビューの対象は、三者マージしたファイル・衝突を直したファイルとブロック（記録の `resolved by hand`）・宣言（`.ai-dev-helm.json`）の変更・製品側の手修正・devDependency と lockfile・導入先の補足ファイル（`documents/development/project/`）・記録の `Warnings` に出た、管理ブロックの中で読み替えた製品の行だけ（読み替えの書き戻しは管理ブロックの中だけで、配布の文は照合で新版と一致を確かめる）。照合で「新版と一致」と分かったファイルは、配布元の quality-check で確認済みなので見ない。共通コンテキストは `--record` の記録からこの範囲を作る。対象が無ければ（すべて新版と一致）、Step 4 は統合レビュアー 1 体が記録と宣言だけを確かめる。
- 「宣言で外したものの配布元の変更」の一覧をレビュアーに渡し、取り込みの要否を見る。
- 更新の PR の品質チェックとマージは、`upgrade` を実行した作業ツリーを作業ディレクトリにしたセッションで行う。セッションは起動した場所の hook（`.claude/settings.json` の登録と `.claude/hooks/` の本体など）で動くので、本体のチェックアウト（更新前の版のまま）で起動したセッションでは古い hook（導入先の独自のゲートを含む）が効き、新しい版の hook なら通るマージを止めることがある。止まったときは、止めた hook のメッセージを読み、そのゲートが新しい版では無くなった・変わったものであることを確かめる（新しい版にも同じゲートがあり、その理由で止まっているなら、セッションを替えずにその理由を解消する）。そのうえで、フラグ（`.quality-check-passed`）の `commit`・作業ツリーの HEAD・PR の HEAD が一致することを確かめてから、その作業ツリーで起動したセッションでマージし直す。作業ツリーごとに依存をインストールし、作業ツリーの外に移動してから片付ける。手順は `worktree-parallel` スキルの Step 4・Step 7 を参照する。

### 更新の PR の書き方

- 統合の後に残る作業（本体のフォルダへの反映、Codex のフックの信頼など）は、PR の本文の「統合の後に行うこと」に書く。
- Issue を使わない製品（`workflow.issues` が `"none"`）では、手順が Issue に書くと言うものを、PR の本文に書く。PR も無い製品（`workflow.remote` が `"none"`）では、最後の報告に書く。
- 配布物を lint・整形から外すときは、ファイルを並べず、配布物のフォルダ単位で書く（版ごとにファイルが増減するため）。
- 本番反映などの事前確認は、進め方の規則（`development-policy.md` §1.0 の X2）で行う。更新のついでに、コマンドごとに確認を出す設定（`permissions.ask`）を足さない。

### CI で hook-selftest を流す（任意）

hook の写しの書き換え・登録の重複や欠け・Codex の gate の fail-open の登録を、PR ごとに CI で確かめたい導入先は、マニフェストの版の CLI で `hook-selftest` を流す 1 手順を足せます（例は GitHub Actions。Node.js の入った job で、リポジトリを checkout した後）。

```yaml
- shell: bash
  run: |
    v=$(node -p "require('./.ai-dev-helm.json').version")
    [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || { echo "not a release version: $v" >&2; exit 1; }
    npx -y "@crearize/ai-dev-helm@$v" hook-selftest
```

判定・照合のどれかが通らなければ、終了コード 1 で落ちます。版の形を確かめるのは、マニフェストの値（`github:…`・URL など）で別のパッケージを取って実行しないためです。PR の head を checkout する `pull_request_target` の job では流しません（hook-selftest は導入先の hook を実行するため）。配布物は CI のファイルを書きません（導入先の CI の構成はまちまちなため）。導入先が独自に書いた同じ照合（登録が 1 回か、hook の写しが配布物と同じか）は、この手順に置き換えて消せます。

## 構成と宣言（`.ai-dev-helm.json`）

`upgrade` はマニフェストの構成を読み、同じ構成で描画します。引数（`--project-name`・`--tools`・`--stacks`・`--skills`）で上書きできます（上書きはマニフェストに記録される）。`upgrade` は `tools` を勝手に足しません（導入先の宣言を変えるのは更新の作業として `--tools` で行う）。配布元が書くキーだけを書き換え、導入先の独自のキー（`reviewBudgetScript` など）は残します。

| キー | 中身 |
|---|---|
| `version` / `upgradedFrom` / `appliedAt` / `complete` / `layoutRead` | 記録した版・直前の版・適用の時刻・未導入と保留が無いか・その適用が読んだ読み替えの宣言（`skillTargets`・`reviewBudgetScript`）のハッシュ（3.7.2。宣言が変わった後の最初の実行が、管理ブロックの外の節の警告を出すため） |
| `tools` / `stacks` / `skillScope` / `skills` / `projectName` | 描画の構成。配布元に無いスタック名（`custom-*`）は、エラーにせずそのスタックの部品を入れないだけ。`tools` は全導入先で claude-code・codex・cursor の 3 つを前提にする（どれも使われうるため。`init` の既定も 3 つ）。使わないツールのルート規則・hook の登録は、そのツールを起動しない限り動かないだけで害は無い |
| `exclude` | 入れない部品（`{ "part": "lint" | "review-guides" | "superpowers" | <スキル名>, "reason": "…" }`）かパス（`{ "path": "<glob>", "reason": "…" }`）。設計ゲートが呼ぶ `formal-verification` は、`superpowers` も外すときだけ外せる（名指しで外す宣言はエラー。`skills/project/**` のような広い宣言は、このスキルにだけ効かず、警告に出る）。`skills` で選んでいなくても一緒に入る |
| `owned` | 配布元が書かないパス（`{ "path": "<glob>", "reason": "…" }`）。既定で `documents/development/project/**` |
| `seed` | 無いときだけ作るパス。既定で `documents/development/error-codes.md`・`naming-conventions.md`・`coding-rules/**`・`test-recommendation-ledger.md`・`formal-verification-ledger.md` |
| `pending` | 衝突が残ったファイル（`{ path, baseVersion }`、ルート規則のブロックは `block` 付き） |
| `skillTargets` | スキルの木ごとの置き先（例 `{ "project": [".claude/skills"] }`）。文書とルート規則の `skills/<木>/`、ルート規則の `.claude/skills/<木>/`・`.codex/skills/<木>/`・`.cursor/skills/<木>/` は置き先に読み替えて入れる（ツールのパスは、そのツールが読む場所の置き先 — Claude は `.claude/`、Codex は `.codex/` か `.agents/`、Cursor は `.cursor/` の下 — があればそれに、無ければ 1 つ目の置き先に。3.7.3 から `.claude/skills/<木>/` と Codex の `.agents/` を足した）。置き先、または git で追跡しているファイルがあるスキルのディレクトリ（`/.claude/skills`・`/.codex/skills`・`/.cursor/skills`）は `.gitignore` に足さない（既に足された行は消さないので、要らなければ更新の PR で消す） |
| `settings.mergeDeny` | `false` で `permissions.deny` をマージしない（下の保護ブランチの拒否も足さない。無い `permissions` / `allow` も作らない） |
| `gate.script` / `reviewBudgetScript` | 配布の `quality-gate.cjs` / `review-budget.cjs` の代わりに登録する導入先のゲート・review-budget の実体（リポジトリ直下からの相対パス。`.cjs` / `.mjs` / `.js`）。登録は配布と同じ形のラッパーで宣言のパスを呼び、配布の本体は写さない（どれかの登録（Codex など）が配布の写しを呼び続けていれば、その写しは普通の hook 本体として更新・照合する。どの登録も呼ばない写しは更新しないので、宣言した実体が配布の本体を `require` するなら、宣言をやめるか、その実体の側で版をそろえる）。`hook-selftest` は配布の判定表をこの実体に当てる（判定表の一時リポジトリは main が origin/main より 1 コミット進んでいるので、送るものを見て判定するゲートでも「main への push」が意味を持つ。読めないペイロードは、配布の hook では通す（fail-open）が、宣言した実体では拒否も合格にする）。配布の文書・スキルで `.claude/hooks/review-budget.cjs`（`.codex` も）を `node` で呼ぶ箇所は、宣言した実体の呼び出し（`node <reviewBudgetScript>`）に読み替えて入れる（`init --force` の再実行では、その実行で書いた配布の文書・スキルに当てる） |
| `gate.denyCommands` | フラグ・ゲート語によらず hook が拒否するコマンドの形（`[{ "all": ["<正規表現>", …], "reason": "…" }]`）。例: クラウドのホスティングの環境変数の API の全置換（`PUT /env-vars`）の拒否。形・上限・例の全文は `quality-check`「hook の完全な契約」の「拒否するコマンドの宣言」。3.7.1 |
| `gate.controlPlane` / `gate.exemptDocs` / `gate.harness` | ゲート制御面・ハーネスのみの免除（文書だけ）・スピードモードのハーネスの分類に足すパスの glob の配列。hook が判定するリポジトリの `.ai-dev-helm.json` から読み、読めない・コミットしていない変更があるときはゲート対象のコマンドを block する（`quality-check`「hook の完全な契約」の「導入先の拡張点」）。`.ai-dev-helm.json` 自体はゲート制御面 |
| `settings.enabledPlugins` | `.claude/settings.json` の `enabledPlugins` に書くプラグインの有効・無効（例 `{ "superpowers@claude-plugins-official": false }`。書いたキーだけを入れ、ほかは残す） |
| `workflow` | 運用の形。`remote: "none"`・`issues: "none"`（リモートなし・Issue なし。development-policy の当てはめが変わる）、`protectedBranches`（main・master のほかに守るブランチ。force push と削除の拒否が deny と Codex の rules に入り、3.7.1 から hook も main と同じくゲート対象にする — main を通った内容だけの反映はフラグ無しで通る。普段の PR の行き先（リポジトリの既定の枝）が main でない製品は、その枝をここに書くと、hook と差分の基準がその枝を main と同じに扱う（3.12.0）。`quality-check`「hook の完全な契約」の「宣言した保護ブランチ」） |
| `apps` | アプリの置き場所（`{ "frontend": "apps/web", "backend": "api" }`）。Cursor の `.mdc` の globs をここから作る（既定は `frontend`・`backend`）。宣言の理由は `reason`（文字列、任意）に書ける |

宣言には理由が必須です。ハーネスの規則を持つファイル（スキルの本体と references、hook、ルート規則、配布文書の本文など、既定の seed 以外の配布物）は `owned` にも `seed` にもできません（`upgrade` が拒否する）。ルート規則（`CLAUDE.md`・`AGENTS.md`・`.cursorrules`）と専用のマージのファイル（`.claude/settings.json`・`.codex/hooks.json`・`.cursor/hooks.json`・`.codex/config.toml`・`.codex/agents/`・`.gitignore`）は、`exclude` にもできません（ルート規則は管理ブロックの中だけをマージし、外の製品の節には触れないため（3.7.2 から読み替え（`skillTargets`・`reviewBudgetScript`）も当てない）。専用のマージは導入先のキーを残すため）。`skillTargets` と `pending` のパスは導入先の中の相対パスに限ります（`..`・絶対パス・`.git` は拒否する）。導入先の製品の内容は、補足ファイル `documents/development/project/<スキル名>.md` に置きます。配布文書（`documents/development/` の `.md`。スキルの中は補足ファイルを使う）の中に導入先の節を残すときは、`<!-- ai-dev-helm:local:start -->` 〜 `<!-- ai-dev-helm:local:end -->` で囲みます。`upgrade` は区切りの中を三者マージの前に取り出し、マージの後に同じ場所（同じ見出しの節の中で、直前の行と同じ行の同じ番目の後。その行が消えていれば節の末尾、その場所がコードブロックの中になっていれば節の末尾で記録に出る、見出しも消えていればファイルの末尾で記録に出る）へ戻します。照合（`--verify`）は区切りの中を除いて比べます。

local の区切りと導入先の独自の文書（製品の開発の手引きなど）には、配布物（hook・hook の登録・CLI）の挙動を書き写しません。書くのは製品への当てはめ（どのコマンド・パス・ポートを使うか）だけにし、挙動は配布文書（`harness-runtime.md`・`harness-hooks.md`・`quality-check` の「hook の完全な契約」など）を参照します。書き写すと版が上がるたびに古くなり、`upgrade` は区切りの中と独自の文書を書き換えないので、古くなっても照合では分かりません。

## 初回の移行（3.6.0 以前から）

1回だけ行います。2 回目からは「更新の手順」だけです。

1. `upgrade --plan` で扱いと推した構成を確かめ、マニフェストに `projectName`・スキルの一覧（custom のとき）・必要な宣言（`exclude`・`owned`・`seed`・`skillTargets`）を足す。`stacks` は実際に入っている部品に直す。
2. スキルに足した独自の節（製品の当てはめ・コマンド・パス・ポート）を `documents/development/project/<スキル名>.md` へ移す（スキルの本体は配布物と一致させる）。
3. ルート規則（`CLAUDE.md`・`AGENTS.md`・`.cursorrules`）のハーネスの節は、`<!-- ai-dev-helm:harness:start -->` 〜 `end`、Skills の節は `ai-dev-helm:skills`、Reference Documents の節は `ai-dev-helm:refs` の管理ブロックになる。`upgrade` は、テンプレートの `##` の見出しが導入先で 1 続きに見つかれば自動で囲む。導入先の節が間に挟まっている・見出しを訳している場合は囲まずに保留にするので、その範囲を目印で囲み（中は新版のテンプレートのブロックにそろえ、導入先の節は目印の外へ出す）、`upgrade --resolve CLAUDE.md#harness` で外す。
4. 導入先の手順書の「版ごとの記録」や、`init` を禁じる規則など、更新の流れの独自の規則は消す（`--record` の記録が置き換える）。
5. 上の「更新の手順」の 3 以降を行う。

## Codex の信頼

Codex では、`.codex/hooks.json` のフックを信頼するまで、quality-gate も review-budget も context-handoff も動かない（警告も出ない）。信頼のしかた（起動時の確認か `/hooks`）は `harness-hooks.md` の「Codex のフックの信頼」に従う。`upgrade` は、ゲートと review-budget を呼ぶ登録が既にあれば `.codex/hooks.json` のその登録に触れない（matcher も変えない）。例外は、配った形のままの登録を新しくする次のものだけ: review-budget の登録（3.10.0 から。`reviewBudgetScript` を宣言した導入先では matcher だけ。3.11.1 から）と、3.7.2 の quality-gate の登録。後者は、3.7.1 までに配った文字列のまま（実体が動かせないときに通していたラッパー）なら、同じ場所で実体が動かせないときに拒否するラッパーに置き換える（matcher・timeout・順番は変えない。導入先が書き換えた登録には触れない。3.3.0 のラッパーのまま別の実体を呼ぶもの・配った文字列を書き換えたものは警告に出る — 下）。このため 3.7.2 に上げたら、Codex の利用者は quality-gate の hook を 1 件だけ信頼し直す（`harness-hooks.md` の「Codex の登録ラッパー」）。context-handoff（3.7.1 から。`PreCompact`・`SessionStart`・`Stop`）は、それを呼ぶ登録の無いイベントにだけ、その配列の末尾に足す（既存の登録の中身と順番は変えないので、今のフックの信頼は外れない）。足した 3 件は、利用者が信頼する（信頼するまで context-handoff だけが動かない。MCP の承認には影響しない）。無いときだけ足すので、`hooks.json` が変わったら（matcher・command・timeout・順序）、再び信頼する（`.cjs` の中身だけの更新では信頼は外れない）。信頼は Codex の設定の場所（`CODEX_HOME`）ごとに記録されるので、Codex のアカウント・設定の場所を切り替えたら（orca のアカウントの切り替えなど）、切り替えた先でも信頼する。その端末で Codex を使うなら、`npx @crearize/ai-dev-helm codex-trust --dir <導入先> [--codex-home <設定の場所>]` で、プロジェクトとフックが信頼されているかを読み取りだけで確かめ、終了コード 0 になるまで対応する（Codex を使わない端末では Codex の設定が無く 2 で終わるので、使い始めるときに確かめる）。`tools` に codex が無く、Codex が読む `.codex/hooks.json`（linked worktree では本体側のもの）も無い導入先では、Codex の設定を読まずに `NOT APPLICABLE`（対象外）と出して終了コード 0 で終わる（3.7.0 までは 2）。

**登録の位置**: Codex はフックの信頼を登録の位置（イベント・グループの番号・ハンドラーの番号）で記録するので、登録を消す・並べ替えると、それより後ろの登録の信頼も外れる。独自の登録を配布の形に替えるときは、消して `upgrade` に足させずに、同じ位置で command だけを替える。`upgrade` が足す登録（quality-gate・review-budget・context-handoff）は、既存の登録の位置を変えないよう、各イベントの配列の末尾に入る。

`upgrade` の警告（`Warnings`）のうち Codex の登録に関わるもの（止めないが、どれも確かめる）:

- **導入先が書いた fail-open の gate の登録**（3.7.3 から。`.codex/hooks.json PreToolUse[<i>].hooks[<j>] runs <path> through the 3.3.0 wrapper …`。`hook-selftest` も `WARNING install:` で出し、失敗には数えない）: 3.3.0 のラッパーの quality-gate の登録のうち、配った文字列（`upgrade` が置き換えるもの）と違うもの。`.claude/hooks/quality-gate.cjs` など別の実体を呼ぶ形のほか、`node.exe` で呼ぶ・前後に空白があるなど、配った文字列を書き換えた形も当たる（`upgrade` は配った文字列と 1 字でも違えば置き換えないため）。実体が動かせないとき（git が無い・実体が無い・落ちた）にコマンドを通す。`upgrade` は導入先が書いた登録を変えない。止める側にするなら、上の「登録の位置」のとおり同じ位置で command だけを、`--record` の記録の「Codex gate registrations to replace in place」に出る文字列に替えて、信頼し直す。review-budget の登録は、配布の登録も同じ fail-open の形（ゲートでない）なので警告しない。
- **Codex のゲートの写しを初めて足す**（3.7.3 から。`.codex/hooks/quality-gate.cjs is new here …`。記録には `added (hook body): .codex/hooks/quality-gate.cjs` も出る）: Codex のゲートの登録は、この写しが無い場所ではシェルのコマンドをすべて止める。移行の前に切ったブランチと既存の linked worktree（Codex は本体の `hooks.json` を読むので、本体を上げた時点で当たる）では、Codex の外で main を取り込んでから、そこで Codex を使う。

## 診断（`harness-inventory`）

`upgrade` の前に、配布物と導入先の読込元の差を調べたいときに使います（更新の手順には要りません）。

```powershell
node <配布元>/bin/cli.js harness-inventory --dir <導入先> --baseline <比較する版の配布元>
```

JSON を導入先の外へ保存します。診断はファイルを読み、raw SHA-256 と BOM・改行正規化後の SHA-256 を返します。導入先を書き換えません。`AGENTS.override.md` / `CLAUDE.local.md` / `.claude/CLAUDE.md` / `.claude/CLAUDE.local.md`、親ディレクトリ・ユーザー共通の指示、設定から参照される任意の外部 hook は自動解決しないので、使う導入先では実際の読込元を確認します。

## 新しく導入したとき

`init` の後、設計の検査を受けていない、今ある機能をすべて、`formal-verification` スキルの「既存機能の一巡」で一度だけ調べます。**一巡が終わるまでを、導入の作業とします。** お金・数量、権限、状態の変化と同時操作、AI に許す操作の決まりをすべて書き出し、今の作りで守られているかを調べて、`documents/development/formal-verification-ledger.md` に記録します。見つかった問題は、一巡の中では直さず 1 件ずつ Issue にします（Issue を使わない製品の記録先は `existing-features.md` §3）。その間も通常の開発は止めません。

これは新しい導入の作業です。すでに導入している製品には、更新では求めません（行うかどうかと時期は、その製品が決める）。機能がまだ 1 つも無い製品では、「対象」に「全体」、判定に「対象なし（調べた入口）」と書いた 1 行と、「洗い出し完了」で終わりにします。

## 3.12.0 への更新

動きが変わる所:

- **既定の枝が main でない製品**（`origin/HEAD` が develop などを指し、その枝を `workflow.protectedBranches` に宣言している製品）では、その枝を main と同じに扱う。その枝への push・取り込み・`gh pr merge` はその枝からの差分で判定し、`quality-context`・`lint` のコミット文の検査・変異テストの範囲も、既定でその枝と比べる（`quality-policy.md` §2「基準 ref」、`quality-check`「hook の完全な契約」の「既定の枝が main でない製品」）。main の製品は変わらない。
- **実装の全探索テスト**のひな形（TypeScript・Java）が `test-design` に入る。設計の検査で `explore` を使った決まりを、本番の関数を全部の操作の順序で呼んで確かめる。製品のテストには、使うときに AI が写す。`upgrade` は製品のテストに何も足さない。今ある機能へ後から付けることは求めない。
- **今ある機能の検査**は、新しい導入でだけ求める。`upgrade` の `Design checks` の知らせは無くなった。台帳があれば、そのまま残る。
- **危ないコマンドの検査**が、移動に失敗したときに元の場所で消えるもの（`cd build; rm -rf src`）も見る。
- **片付け**は、オーナーが一度許可した種類なら聞き直さない（`development-policy.md` §1.0 の 10）。

更新のときに行うこと:

1. 既定の枝が main でない製品は、その枝が `workflow.protectedBranches` にあるかと、`git symbolic-ref refs/remotes/origin/HEAD` がその枝を指すかを確かめる（無ければ `git remote set-head origin -a`）。製品の文書に「`--base origin/<その枝>` を付ける」「`MUTATION_BASE_REF` を指定する」という当てはめがあれば、外してよい。
2. 製品が独自に持つ全探索の検査器は、本番の関数を呼ぶ自動テストなら、そのまま残す。ひな形に置き換えなくてよい。
3. `.codex/hooks.json` が変わらなければ、フックの信頼のやり直しは要らない。変わったかは更新の差分で見る。

## 3.11.1 への更新

動きが変わる所:

- 片付け（`leftovers --clean`）が、作り直せるファイル（ポート番号などだけが本体と違う `.env`、自動生成の一覧）で止まらない。人が変えた値や足した行があれば、今までどおり残す。
- push の検査が、手順書どおりの命令と、読むだけの `git merge-base` を止めない。
- 終了時の質問の検査（owner-guard）が、応答の全体でなく 1 文ずつ見る。
- 一度通った枝で品質チェックをもう一度行うときは、前のフラグ（`.quality-check-passed`）を消す前に `review-budget recheck` を流す（quality-check の Step 0）。全員でのレビューを、合計の上限の内で予約できる。
- `upgrade` は、途中で失敗しても同じ命令で流し直せる。更新の後に製品が直したファイルは `upgrade --resolve <場所>` で記録できる。
- `.codex/config.toml` の製品のコメントが残る。
- `codex-trust` が `onFailure`・`includeWorkspaceRoots` を読む。

更新のときに行うこと:

1. 3.10.0 以降の更新で `.codex/config.toml` から消えた製品のコメントは、`git log -p -- .codex/config.toml` で探して戻す。戻すのは製品が書いたものだけで、ひな形の説明文は戻さない。
2. 製品の文書に「`leftovers --clean` を使わない」という当てはめがあれば外す。
3. `.codex/hooks.json` が変わらなければ、フックの信頼のやり直しは要らない。変わったかは更新の差分で見る。
4. `.claude` と `.codex` の両方に hook がある製品は、両方を同じ版にする。
5. 更新の前に切った枝は、基準を取り込んで hook を新しくしてから、2 回目の品質チェックを始める。
6. `recheck` の出力に `"fullRound"` も `Not recorded:` も無いとき（前の版の hook は、終了コード 0 のまま `"permissionDecision":"deny"` を含む JSON を出す）、または `Invalid review budget state` と出たときは、**フラグを消さずに**、まず本体のフォルダと作業ツリーの hook の版を比べ、新しい方にそろえる（前の版の review-budget は、`recheck` を使った枝の台帳を読めない）。
7. オーナーが前の版に戻すと決めたときだけ、`recheck` を使った枝の名前を変える（台帳が新しくなる。ほかの枝には影響しない）。レビューの上限を避けるためには使わない。

## 3.11.0 の更新

1. 設計ゲートの最初に、守る決まりを機械で調べる段が入る（`formal-verification`）。動きが変わる設計はすべて対象で、スピード優先でも省かない。**作業中の設計は、次に設計レビューを予約するときから当てる。** 承認済みの設計は、やり直さない。
2. 今ある機能の検査（「新しく導入したとき」の一巡）は、更新では求めない（3.12.0 で改めた）。行うかどうかと時期は、その製品が決める。
3. Z3（約 41 MB）は、`prove`・`compatible` を初めて使うときに、利用者ごとのキャッシュに入る。製品の依存と lockfile は変わらない。CI で流す必要は無い（模型は設計のときだけ使い、git に入れない）。
4. 製品が独自に持つ、設計や状態の全探索の検査は、守っている決まりを「設計の検査」と自動テストに移してから外す。先に外さない。
5. 3.11.0 より前に残った一時フォルダには持ち主の記録が無く、`leftovers` は「持ち主の分からない一時フォルダ」として個数・容量・最も新しい日付を出すだけで、消さない。中身はハーネスが作った写しで、元の情報は失われない。更新のときに、AI がこの一覧をオーナーに示し、承認を受けてから、7 日以上動いていないものを名前を挙げて、OS の一時フォルダから 1 つずつ消す（名前・場所・最後の更新・容量は `leftovers --json` の `name`・`path`・`lastChange`・`bytes`。時間内に測り切れなかったものには `lastChange`・`bytes` が出ないので、消す前に自分で確かめる）。
6. Docker のコンテナ・ボリュームなどは、作るときに持ち主の印を付ける（`linux-testing.md`「Docker の後片付け」）。印の無い残り物は `leftovers` が個数だけを出し、消さない。`docker inspect` で使っている作業を確かめた一覧をオーナーに示し、消すものを決めてもらう。
7. 止まっている Docker は、会話から直に起動しない。オーナーに頼み、AI の起動を認められたときだけ `start-docker` を使う（`linux-testing.md`「Docker の起動」）。
8. 危ないコマンドの検査（`command-guard.cjs`）が、Claude Code と Codex の実行前の hook に加わる（`harness-hooks.md`「危ないコマンドの検査」）。Codex では登録が変わるので、フックを信頼し直し、`codex-trust` で確かめる。同じ目的の独自の hook や個人の設定があれば、二重に聞かないよう、入れた後に外すか、この登録があるときは黙るようにする。判断を別の AI に聞くたびに利用者の契約の使用量を使う。支障があれば `AI_DEV_HELM_COMMAND_GUARD=off` で切れる。

## 3.10.0 の更新

1. `upgrade --plan` で配布元と一致する更新と、製品固有の手修正・未解決・除外を分ける。削除済みスキルの名前を `git grep` し、`.gitattributes`・lint 除外・製品文書・スキル・分離された節への参照も確認する。lint と整形から除く品質記録は直下の `/.quality-check-report.json` と `/.quality-check-passed` だけ。追記後も同じ lint を流す。
2. `upgrade --record <記録先>` の後に保留を解消し `upgrade --verify` と再計画を行う。clone 直後、新しい worktree、取り込み後の本体でそれぞれ `link-skills` を実行する。実体と `skillTargets` を維持し、Claude の一段のリンク、Codex の発見用リンクを作る。製品の実体・別のリンクとの衝突は上書きせず解消する。
3. Codex の旧配布の review-budget 登録は同じ位置で移行し、owner-guard を末尾に足す。独自の登録は `hook-selftest` の不足名を調べる。本体の登録と作業先のスクリプトの版を揃え、変更された登録と実体を確認して信頼し直す。古い作業先は新しい版を取り込むまで検証済みに含めない。新旧が混じる更新 PR は独立した同一版のチェックアウトで検査し、製品の枝でのレビュー使用記録はその枝で確認する。
4. 新しい会話で `runtime-check --dir .` を使い、`hooks/list`・`skills/list`・モデル・設定を確認する。実際の権限と圧縮後の復帰は任意の `--session <この作業先の rollout.jsonl>` で検査。既存会話への反映は仮定しない。新しいモデル・effort は [harness-runtime.md](harness-runtime.md) に従い、保持された独自指定は個別に確認する。
5. 製品の必須テストは指定工程で、指定がなければレビュー前に完了。最新の CI が必要なら障害中・中断中のまま統合しない。セキュリティ担当の選定は `step1-special.md` に従う。

## 版ごとの補足

以下は各版で変わった規則の要約です。`upgrade` が配布物を入れるので、導入先で手作業の反映は要りません。導入先が独自に書いた同じ趣旨の規則を消すときの手がかりにします。

### 設計ゲートとモデル表の更新

設計完了後のレビュー依頼が省かれる問題と、モデル世代の更新（Claude Opus / Sonnet 5.5、GPT-6.1 Sol）を取り込みます。

- **設計ゲート**: 配布する brainstorming / writing-plans / using-superpowers とレビュー依頼文 2 種、テンプレートの Development Philosophy 2 項・Design Confirmation Rules を反映します。導入先で独自に書き換えた brainstorming がある場合も、「設計完了 → `document-reviewer` による設計レビュー → 設計とレビュー結果をユーザーへ 1 通で示し承認まで止まる」の 3 段と、免除の範囲が development-policy §1.0（承認済み設計の範囲内の修正を含む）に従うことを残します。外部 plugin を直接読む導入先は、その読込元にも同じ変更が必要です。
- **Claude のモデル**: ユーザー設定の `model` は `claude-opus-5-5` へ（`personal --upgrade-model` または対話で確認）。テンプレートやプロジェクト設定に `fable` を既定として書いている箇所は `opus` へ戻し、Fable は難所の格上げに限ります。Opus 5 以前・Sonnet 5 以前・Haiku の指定は削除します。別名が旧版に解決される環境では 5.5 のモデル ID を明示します。
- **Codex のモデル**: `init` / `personal` の再実行で、旧版のまま変更されていない `.codex/agents/helm-*.toml` と、`[agents] default_subagent_model = "gpt-5.6-terra"` を新しい値へ更新し、更新した旨を表示します。`helm-doc-reviewer.toml` と、見た目・編集判断を要する制作用の `helm-visual-producer.toml` が新たに追加されます。プロジェクト独自のモデル指定（制作中心のプロジェクトの実装モデル、Cursor 独自モデル等）は残さず、ハーネスの表に統一します（製品コードが使うモデル ID は対象外）。独自に変更したエージェント定義と、旧既定値以外のモデル指定は保持されるため、`Preserved customized managed role file` と表示されたファイルは手動で確認します。GPT-6 Luna と GPT-5.6 系の指定は残さず、最も軽い作業も `gpt-6.1-sol` / `low` を下限にします。最終品質レビュー（`helm-reviewer`）は `gpt-6-astra` / `high` のままです。

更新後は、小さな実装依頼でも設計レビューの予約・依頼と、ユーザーへのレビュー依頼が行われること、各ツールで実際に選ばれるモデルが上記になっていることを実際の読込元で確認します。

### review-budget の更新（3.3.0）

- phase `production`（制作時のデザインレビュー）と `mutation`（ミューテーション分類の検証）が加わった。独自のローカル回避策（`--phase quality` の読み替え、ミューテーション用の独自スクリプト）は、動作を確かめてから外す。
- `requirements` / `design` / `plan` / `production` の予約は main / master 上で拒否される。先にタスクブランチを作る。
- `HELM_REVIEW:` のマーカーは message / prompt の 1 行目だけが有効。レビュー語を含まない実装の依頼は、予約なしで通る。
- Claude Code の hook の matcher に `SendMessage` が加わった。`init` の再実行で更新される（Codex の matcher は変わらず、信頼の再確認は要らない）。
- 上限を超えるときは、オーナーの承認後にエージェントが `review-budget extend` を実行する。「状態ファイルを退避する」手順は不要になった。
- 配布した hook（`.claude/hooks` と `.codex/hooks`）は全コピーを同時に更新する。古い hook は `extensions` を持つ状態を不正と判定する。

### マージの既定（3.4.1）

3.4.1 から、設計の承認はマージを含む。設計との差異が無ければ AI がマージし、差異があればマージの前に最後の 1 通で確認する（`development-policy.md` §1.0「承認後の進め方」1）。3.4.0 の「プロジェクトの規則がマージを定めていなければマージしない」を前提にしていた導入先は、マージの前にオーナー承認が必要なら、その旨をプロジェクトの規則（CLAUDE.md / AGENTS.md / .cursorrules）に書く（例外 X2 になる）。マージで自動的に本番（客先・利用者に影響する環境）へのリリース・公開・デプロイが走るプロジェクトも X2 として扱われる。

### 3.4.2 の更新

- 本番の DB・本番の決済・実際の客先への送信等を使わない、動作確認用の環境（staging 等）への自動デプロイは X2 に当たらない（名前ではなく、客先・利用者に影響するかで決める）。
- main から本番ブランチ（`release` 等）へ反映する運用の OK の範囲は §1.0「承認後の進め方」8 による。
- 導入先が独自に書いた同じ趣旨の規則（「staging は X2 でない」、本番への反映の範囲の聞き方）は、配布元の文と重なるので、配布元への参照に置き換える。
- `init` の再実行は、`.gitignore` に `.claude/worktrees/`（Claude Code の標準の作業ツリーの置き場所）を足す。
- `init` を再実行しない導入先は、同じ行を手で足す（`git status` の表示に作業ツリーが出ないようにするため。3.4.3 からは、無くてもリモートの無い統合は止まらない）。
- 必要なら（`.gitignore` の更新を統合する前から `git status` の表示を整えたいとき）、`"$(git rev-parse --git-common-dir)/info/exclude"` に `.claude/worktrees/` を足す（追跡されず、すべての作業ツリーに効く）。

### 3.4.3 の更新

- リモートの無い統合の事前確認は、読み取りだけの CLI `ai-dev-helm integrate-check --main <main のチェックアウト>` に変わった（`branch-workflow` の「リモートの無いプロジェクトの取り込み」）。3.4.2 の確認（main のチェックアウトの status が、未追跡ファイルを含めて空であること）は、ユーザーの未追跡ファイル（資料・レポート等）があると毎回止まった。3.4.3 からは、main のチェックアウトが trunk を開いていないこと、その追跡ファイルの未コミットの変更（skip-worktree / assume-unchanged で隠れた変更を含む）、main が feature の祖先でないこと、feature が足すパスにある追跡されていないもの（未追跡・ignore 済みのファイル、それらを含むディレクトリ、ファイルになっている親のパス）だけを、名前つきで出す。祖先でないだけなら止まらず、main を取り込んで quality-check と事前確認をやり直す。関係の無い未追跡ファイルには触れない。リモートの無い導入先は、独自に書いた統合の手順（status を見る・未追跡ファイルを退避する等）を、この CLI を使う配布元の手順への参照に置き換える。
- 「リモートが無い」は、PR を作る remote（通常は origin）の trunk の remote-tracking ref（例: `origin/main`）が無いことを言う。`<remote>/main` があっても、PR を受けない remote（公開用・デプロイ先・バックアップ。push 専用の remote は一度 push すると `<remote>/main` ができる）しか無い導入先は、リモート無しの手順を使い、その remote に feature ブランチを push しない。hook の案内も origin の trunk の追跡 ref（`origin/main` / `origin/master`）の有無で PR とリモート無しを出し分ける。PR を受ける remote が origin 以外の名前の導入先は、hook の案内ではなく branch-workflow の表で判断する。
- 既存の package.json や CI に、`@crearize/` を付けない `npx` で `ai-dev-helm lint` を呼ぶ箇所が残っていれば置き換える（package.json の scripts の中なら `ai-dev-helm lint`、外なら `npx --no ai-dev-helm lint`、導入前や版を固定するなら `npx -y @crearize/ai-dev-helm@<version> …`）。スコープ無しの `npx` は、手元に無いと npm の別の名前を取りに行く。
- `@crearize/ai-dev-helm` を devDependency にしている導入先は、その版を 3.4.3 以上に上げる（古い版の CLI には `integrate-check` が無く、`Unknown argument` になる。出力が `integrate-check:` で始まらなければ判定ではないので、版を固定した `npx -y @crearize/ai-dev-helm@<version> integrate-check …` で実行し直す）。
- `.gitignore` を確かめる。`init` の再実行で `.claude/worktrees/` が足される（3.4.2 の節）。3.4.3 からは、無くてもリモートの無い統合は止まらない（`git status` の表示のため）。
- quality-check の共通コンテキスト（`quality-context`）は、未追跡ファイルを変更に含めず、件数と名前を別の節と WARNING に出す（スナップショットにもコピーしない）。変更に含める新規ファイルは、共通コンテキストを作る前に `git add`（`-N` 可）する。最初の push の前（Step 5 のコミットの後）とフラグの作成前に `quality-context --check-untracked` で、レビュー時に未追跡だったファイルが変更に入っていないことを確かめ、最後の行が `untracked-check: OK` のときだけ push・フラグの作成に進む（NG なら、変更に属するものは新しいサイクルでレビューをやり直す。属さないユーザーのファイルは消さずに外す: ステージしただけなら `git rm --cached` だけ、まだ push していない直前のコミットなら `git rm --cached` → `git commit --amend --no-edit`（そのコミットが NG に出たユーザーのファイルだけなら `git reset --soft HEAD~1` → `git rm --cached`）。それより前のコミットや push 済みなら名前を示して止まる。`untracked-check:` で始まらない出力は判定ではないので、`--out` と版を直して実行し直す。quality-check の 4-0 と Step 6）。Step 5 のコミットはパスを指定して行う（`git add -A` を使わない）。

### 3.5.0 の更新

- `init` の再実行で、`.claude/hooks/context-handoff.cjs` が入り、`.claude/settings.json` の `PreCompact`・`SessionStart`（matcher `compact|clear`）・`SessionEnd`（matcher `clear`）・`Stop` に登録される（既存のユーザーのフックは残る。再実行で重複しない）。コンパクトと `/clear` の前後で会話の記録を保存して戻す（`harness-hooks.md` の「会話の記録の引き継ぎ」）。Codex だけの導入先には何も入らない。
- テンプレートの CLAUDE.md に「Compact Instructions」の節が増えた。導入先の CLAUDE.md にも同じ節を足す（独自の節が既にあれば、同じ趣旨を残して一つにまとめる）。
- 全体設定（`~/.claude/settings.json`）にも同じフックを `--scope=global` で入れている環境では、導入先ではプロジェクトの登録だけが動く。
- 導入先が独自に、コンパクトの前後で記録を残す仕組み（フック・手順）を持っていれば、この仕組みに寄せて消す。

### 3.6.0 の更新

- レビューは最大 2 巡になり、直して確かめるのは高の指摘だけになった（中は PR の本文に残し、低は出させない。優先度の基準は `quality-check` SKILL.md Step 4「指摘の優先度（基準）」）。`review-budget.cjs` は `quality` / `production` の既定の上限を 2 にし、初回の `--limit` に 2 を超える値を拒否する。3.6.0 より前に予約を始めたブランチは上限 3 のまま読む。
- 「スピード優先」モード（`quality-check`「スピード優先モード」）が入った。quality-gate hook はフラグの `mode` を読み、スピードモードのフラグではハーネスの変更を通さない。
- 自動テストで製品の AI を呼ばない原則と、E2E で実 AI を通す判定（quality-policy §3、test-recommendation）。
- `init` は既存の `CLAUDE.md` / `AGENTS.md` / `.cursorrules` を上書きしない。テンプレートの次の部分を導入先に写す: 開発思想の「Automated tests ... never call the product's AI」の行、Quality Check Flow の Step 4、Review Roster の表の Verification Reviewer の行・Completion criteria・「At most 2 review rounds」・Finding severity の行、「Speed Mode (「スピード優先」)」の節、Merge Gate の What passes の括弧書き。導入先に独自のレビューの回数・指摘の対応の規則があれば、ハーネスの規則に寄せて消す。
- PR テンプレート（`.github/PULL_REQUEST_TEMPLATE.md`）に Mode・Deferred review issue・Unaddressed Review Findings の欄を足す。
- 導入先が独自にレビュー結果を照合する仕組み（受領書の検証など）を持っていれば、中の `open` を通し、スピードモードの受領書（レビューの記録が無く、後回しの Issue がある）を受け付けるように合わせる。

### 3.7.0 の更新

- quality-check に「取り込みの再確認」が入った。フラグの後に main を取り込んだ（merge・rebase）だけなら、`quality-context --merge-only`（前回のフラグの commit と比べる）が YES のとき、レビューと追加テストをやり直さず、Step 2〜3 だけでフラグを作り直す（`references/carried-recheck.md`）。導入先が独自に「main の取り込みのたびに品質チェックをやり直す」規則を書いていれば消す。
- 更新は `upgrade` で行う（この文書の前半）。初回の移行（3.6.0 以前から）で、マニフェストに構成と宣言を足し、ルート規則のハーネスの節を管理ブロックにする。`init` の再実行は `--force` が要る。PR テンプレートと `.github/review-prompt.md` は常に上書きから、編集を残す扱い（`init` はハッシュで守り、`upgrade` は三者マージ）になった。
- hook の登録は、コマンドの文字列ではなく呼ぶ実体（`.claude/hooks/<名前>.cjs`）で見分けるようになった。手で書き換えた登録・旧い版の登録は、`upgrade` で今の形の 1 件に置き換わる（導入先が足した `statusMessage` などのキーは残る）。導入先の独自の照合（登録が 1 回か、hook の写しが配布物と同じか）は、`hook-selftest` の照合に置き換えて消す。
- レビュー・品質チェックの規則（優先度の基準、巡の数、検証の巡、スピード優先モード、後回しのレビュー、完了条件、hook の完全な契約）の本文は `quality-check` スキル（本体と `references/`）だけに置くようになった。テンプレート（CLAUDE.md・AGENTS.md・.cursorrules）の「Quality Check Rules」「Design Confirmation Rules」「Autonomy Principles」は、規則の名前・1〜2 行の要約・正本への参照だけになった。導入先のルート規則の同じ節も、テンプレートの新しい節に置き換える（導入先の独自の節は残す）。
- `quality-check`・`test-recommendation`・`lint-scaffolding`・`test-design` は、本体（`SKILL.md`）と、その段で読む `references/` に分かれた。スキルを実コピーで持つ導入先は `references/` も写す。
- 各スキルは、導入先の補足ファイル `documents/development/project/<スキル名>.md` があれば、その段で読む。補足ファイルは製品への当てはめだけを持ち、スキルの規則を緩めない（食い違えばスキルが優先する）。導入先がスキルの本体に足した製品の当てはめ（コマンド・パス・ポートなど）は、このファイルへ移す。
- ゲート制御面に、リポジトリ直下の `.mcp.json` が入った。release-please のリリースの PR の差分は、条件を満たせば免除される（`quality-check`「ハーネスのみ変更の免除」の「リリースの差分の免除」）。
- hook の拡張点（設計 C3h）: 導入先の独自のゲート・review-budget は `gate.script`・`reviewBudgetScript` で宣言し、制御面・免除・スピードモードの分類に足すパスは `gate.controlPlane`・`gate.exemptDocs`・`gate.harness` に書く（上の表）。hook の写しへのローカルパッチ（パターンを足す・実体を差し替える）は、これに移して消す。`.ai-dev-helm.json` はゲート制御面になったので、マニフェストを変える PR（ハーネスの更新の PR を含む）は免除されない。
- 導入先のローカルパッチの取り込み（設計 C3i）: quality-gate は `git push --dry-run` / `-n` をゲート対象から外し、同じコマンドの別の行の `git merge` / `git pull` / `git rebase` を、trunk に届く push / merge の前にあれば拒否するようになった。review-budget はロックを最大 2 秒待ち、古さでロックを外さなくなり（自分のロックは名前を変えてから消す）、Codex の `agent_name`・下線区切りの名前・`collaboration` で始まるツール名を読むようになった（配布の Codex の登録では `collaboration` の名前は届かない — `harness-hooks.md`）。同じ趣旨のパッチを hook の写しに当てていた導入先は、`upgrade` で配布物に置き換えて消す。

### 3.7.2 の更新

- `quality-context` で `--out` を省くと、呼ぶたびに OS の一時ディレクトリ配下に新しい専用のディレクトリを作って書く（前は決まった名前のディレクトリを見つけたまま使っていた）。そのため、前のサイクルの出力を読むサイクル 2 以降と `--check-untracked` は、前のサイクルと同じ `--out` が要る（無いとエラーになる）。quality-check の手順はどれも `--out <scratchpad>/quality-check` を渡すので変わらない。CLI を直接使う手順を導入先が独自に書いていれば、`--out` を足す。
- quality-check の 4-0 で、セッション一時ディレクトリ（scratchpad）が無い環境の置き場を変えた。前は OS の一時ディレクトリの下の決まった名前（`ai-dev-helm/<リポジトリ名>/`）だったが、共有のマシンではほかの利用者が先に作れるため、サイクル 1 の最初の実行だけを `--out` なしで行い、コマンドが作った本人だけが読めるディレクトリ（出力の `out:` の行）を以降の実行（同じサイクルの作り直し・以降のサイクル・`--check-untracked`）の `--out` に渡す。片付けでは、そのディレクトリの親ごと消す。scratchpad のある Claude Code では変わらない。

### 3.7.3 の更新

- `quality-check`「hook の完全な契約」の「拒否するコマンドの宣言」の例を直した。curl の短いオプションをまとめた `-sX PUT`・`-fsSX PUT` を拒否し、語末だけに t がある長い PowerShell のパラメータ（`-UserAgent` など）を付けた GET を誤って拒否しなくなった（t までが 7 文字以下の `Select-Object -First` などは前と同じく当たる）。`gate.denyCommands` に例を写した導入先は、例から写し直す（`reason` は導入先の文のままでよい）。`upgrade` はマニフェストの宣言を書き換えない。
- quality-check の Step 4-2 に「振る舞いの高は、落ちるテストで再現してから直す」が入った（正本は 3.9.0 から `references/step4-fix.md`）。導入先が独自に同じ趣旨の手順（指摘を直す前に再現テストを書く）を書いていれば消す。

### 3.8.0 の更新

- `quality`・`production` のレビューの上限が 2 巡から 5 巡になった（1 巡目は全体、2 巡目以降は直前の巡で直した高の確認。直した高が無ければ巡は回さない）。`review-budget.cjs` は初回の `--limit` に 1〜5 を受ける（その他のフェーズは 1〜3 のまま）。3.8.0 より前に予約を始めたブランチは、その時の上限（2）のまま読む（上限は自動では上がらない）。逆に、3.8.0 より前の `review-budget.cjs` は上限 4・5 の状態を不正と読むので、`.claude` と `.codex` の両方の写しを同じ版にする。更新を戻すときは、そのブランチで quality・production の予約を始める前に戻す。導入先が独自の review-budget の写し（`reviewBudgetScript`）を宣言しているときは、その写しの上限のまま。
- 停滞・構造的停滞は、すぐには止まらず、ブランチ・フェーズごとに 1 回だけ「作りの見直し」をする（quality-policy §5。レポートの `rework`）。
- 設計との差異のうち「安全側の差異」（development-policy §1.0「承認後の進め方」2 の①〜⑤）は、確認せずにマージし、報告に「安全側（確認なしでマージ）」と書く。
- 追加テストは、無料・副作用なし・30 分以内のもの（quality-policy §2「無料で短いもの」）を確認せずに実施する。
- 確認の 4 区分（development-policy §1.0「承認後の進め方」10）が入った。
- `npx` で入る推移依存が固定された。実行時の依存（`@iarna/toml`・`yargs` とその依存）を tarball に同梱する（`bundleDependencies`）ので、`package-lock.json` と同じ版が使われる。導入先の操作は要らない。
- 最後の 1 通の型に「確かめたこと」（「済み・反映した・送った・直した」と書いたものごとの確かめ方。確かめていないものは「確かめていない」）と「残」（この作業で作った Issue・答えをもらっていない質問・足した TODO を突き合わせた数）が入った（development-policy §1.0「承認後の進め方」7）。PR の本文（implementation-report と `.github/PULL_REQUEST_TEMPLATE.md`）にも「確かめたこと」の欄が入った。
- 客先に出る差分（客先が読む文書・客先や利用者が使う画面・客先に送る文面に触れる差分）は、客先に出る部分にかかるレビューの中の指摘も直す（同じ差分の社内の部分の中は今までどおり記録）。quality-check の Step 1 で AI が差分から決めてレポートの `customer_facing` に記録し（迷ったら客先に出る差分に倒す）、直した中は、修正差分が確認の巡を省けないもの（production コード、スキップ不可の設定・ゲート制御面ファイル）なら確認の巡で照合し、そうでなければ Step 2〜3 を流し直す（中のためだけに上限を超えて巡は足さない）。社内のものは今のまま中を PR の本文に記録する。レポートの指摘の `action` は決まった値（`対応済`・`PR に記録`・`未対応`・`対象外`・`対応不要`）のどれかをそのまま書く（決まった値でない中は、`quality-context` が直したものとして照合し、警告を出す）。導入先が独自にレポートを作る・読む仕組みを持っていれば、この値に合わせる。あわせて、ハーネスの更新の PR で hook の実体が新版と一致するときは、「hook の実体の差分は High・反証型 QA を必ず起動」から外れる（照合で一致のファイルは見ない）。
- Claude Code に新しいフック `owner-guard.cjs` が入った（`.claude/hooks/` に本体、`.claude/settings.json` の `PreToolUse`（`^AskUserQuestion$`）と `Stop` に登録。harness-hooks.md「質問と作業依頼のガード」）。質問の header に区分（development-policy §1.0「承認後の進め方」9）が無い・`業務` `客先` `範囲` に「（調べたもの: …）」が無い・上限の内の `延長`、最後の応答でのユーザーへの操作の依頼を差し戻す。`upgrade` が本体と登録を足し、`upgrade --verify`・`hook-selftest` が照合する。Codex・Cursor には入らない（Codex の `hooks.json` は変わらないので、信頼のやり直しは要らない）。導入先が `Stop` に独自のフックを登録していても、そのまま残る。
- どれも全導入先に同じように効く。導入先ごとに選ぶ宣言は無い。導入先の独自の規則・メモリのうち同じ趣旨のもの（「延長は聞かずに」等）は、更新のときにハーネスに寄せて消す。

### 3.9.0 の更新

- 使われていなかった skill 11 個を配布から外した: superpowers の `dispatching-parallel-agents`・`executing-plans`・`receiving-code-review`・`requesting-code-review`・`systematic-debugging`・`test-driven-development`・`using-git-worktrees`・`using-superpowers`・`verification-before-completion`・`writing-skills` と、project の `log-design`。要点は `development-policy.md` §1.0 の 4〜6（テストを先に書く、原因を確かめてから直す）と `worktree-parallel`（worktree の判定、`link-skills`）に残した。
- 開発の進め方の skill 4 個（`skills/superpowers/` の brainstorming・writing-plans・subagent-driven-development・finishing-a-development-branch）は、元にした superpowers との同期をやめ、ハーネスの文書として管理する。置き場所と名前は変わらない。元の著作権表示（`skills/superpowers/LICENSE`）が入り、使われていなかった subagent-driven-development のスクリプト 4 本（`scripts/` の `review-package`・`sdd-repo`・`sdd-workspace`・`task-brief`）は消える。
- `upgrade` は、導入先が変えていないものを、空になったフォルダーごと消す（`skills/` と `skillTargets` の置き先の中だけ）。導入先が変えたファイルは残して一覧に出す（`kept (gone from the release, edited by the product)`）ので、要る内容を補足ファイル（`documents/development/project/`）か製品の文書へ移してから消す。
- 導入先の独自の参照を直す: ルート規則の製品の節・製品の文書・独自の skill が上の 11 個を指していれば、外すか、残った文書への参照に替える。消えた skill の補足ファイル（`documents/development/project/<名前>.md`）は読まれなくなるので、要る内容を製品の文書へ移して消す。`exclude` の `"part": "log-design"` は残っていても止まらない（不要なので消してよい）。
- worktree を片付ける前に、その worktree にしか無いファイル（`git worktree remove` が拒まずに消す ignore 済みのファイルを含む）を確かめるようになった（`worktree-parallel` Step 7、`finishing-a-development-branch`）。
- 方針文書を、読む場面で分けた。`harness-runtime.md` から `harness-hooks.md` へ移したのは「効く範囲と限界」「会話の記録の引き継ぎ（context-handoff）」「質問と作業依頼のガード（owner-guard）」。`development-policy.md` §1.0「承認後の進め方」6〜8 の手順の全文（X4 の手順・順序 B・スピードモード・リモートなし・本番への反映）は `after-approval-cases.md` へ移した。§1.0 の番号は変わらない。製品の文書・skill が移った内容を元の文書の名前で指していれば、指す先を替える。製品の区切り（`ai-dev-helm:local`）は、移動前の位置にかかわらず内容を読んで移し先を決める。フックの説明は `harness-hooks.md`、モデルや予約は `harness-runtime.md`、§1.0 全体の補足は `development-policy.md`、分離された個別手順は `after-approval-cases.md` に置く。複数の話題は分け、製品の文書からの節名・リンクも確認する。
- `quality-check` の手順を、読む場面ごとのファイルに分けた（`references/step4-fix.md`・`step4-cycle2.md`・`step4-resume.md`・`step1-special.md`・`step6-exceptions.md`）。補足ファイル（`documents/development/project/quality-check.md`）・製品の文書・独自の skill が `step4-review.md`・`step0-step1.md`・`step5-step6.md`・`reviewer-prompts.md` の節を指していれば、`SKILL.md` の表で今のファイルを確かめて直す。
- 毎回読む共通ブロック（ルート規則の `harness` と `skills`）を、合わせて約 18,500 字から約 9,000 字にした（`harness` は約 17,500 字から約 6,700 字）。規則は変えず、場面で読む文書・skill へ移した。節の名前が変わったので（`Language Setting`・`Critical Rules`・`Autonomy Principles` などは無くなった）、製品の文書や skill が旧い節の名前を指していれば直す。ブロックの中を製品が書き換えていると衝突になりやすい: 製品だけの行はブロックの外（製品の節）へ移してから新しいブロックを採り、`--resolve` する。区切りの無いルート規則（3.6.0 以前）に製品の `## Environment`・`## Language`・`## Quality Check` の節があると、自動では囲めず保留になる: 案内どおり手で 1 回囲む。
- skill の一覧はこの表 1 つにまとめた。ツールが一覧に出さない skill もあるので、表が入口になる。製品が自分で足した skill は、ブロックの外の製品の節に書く。

## 計測の範囲

`quality-context --cycle N` は `measurements.json` に生成処理の実測時間と取得時点のファイルハッシュを保存します。並列エージェント時間やタスク全体の時間には換算しません。棚卸し失敗は `inventory_error` に記録し、追加の品質ゲートにしません。

親子別トークン、最初の編集までの時間、人間の待ち時間・介入回数、実際にロードされたルールの記録は、この版では自動取得しません。実行基盤に受け取り口がある場合の連携が今後必要です。未取得値を推測で埋めず、モデルによる手書きの計測を完了条件に追加しません。したがって、この変更だけで工程別の総費用比較が完成したとは扱いません。

`quality-report --input <旧レポート.json>` は既存レポートの正規化結果を stdout、注意事項を stderr へ返します。元ファイルを上書きせず別ファイルへ保存してください。「指摘なし」は空配列、統合元は `sources`、根拠のない裁定・再掲判定は `unknown` とします。失われた検出者や過去の誤指摘判定は復元できません。正規化は通過判定の代わりにはなりません。
