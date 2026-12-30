# 模型の書き方

`formal-verification` の手順 3 で読む。模型は、設計の動きを写した小さなプログラムで、`verify-design` が起こり得る場合を全部調べる。

## 共通の決まり

- 1 ファイルは `.mjs`。`export default` の関数が、呼び出しの配列を返す。
- 製品のコードも npm の部品も import しない。使う関数（`explore` など）は引数で受け取る。
- 名前と決まりは日本語で書く。結果がそのまま報告に使える。
- 決まりの関数は `true` か `false` だけを返す。
- 状態は JSON で表せる値だけ（`Set`・`Map`・`undefined`・関数・`NaN` は使えない）。元の状態は書き換えず、新しい値を返す。
- `scope`（調べた範囲）と `notCovered`（調べていないこと）は、オーナーが読む文として書く。

### わざと壊した設計（`broken`）

どの呼び出しにも `broken` を付ける。設計のロックや条件を 1 つ外したもので、狙った決まりが破れることを道具が確かめる。破れなければ、その検査は何も見ていないので「検査の誤り」になる。

- `explore`・`enumerate` は、すべての決まりが、どれかの `breaks` に入っていること。`explore` では、自動で加わる決まり（下の表）も含む。
- 壊すのは設計の側だけで、決まりの側は差し替えられない。
- **実際にやってしまいそうな誤り**を選ぶ（確かめる前に書く、上限だけを見る、画面の値を全部書き戻す など）。引き継ぐテストの元にもなる。

## `explore`: 起こり得る手順を全部たどる

| 項目 | 書くこと |
|---|---|
| `initial` | 始まりの状態の配列 |
| `actions` | その状態で起こり得る操作の名前の配列を返す |
| `step` | 状態と操作から、次の状態を返す |
| `rules` | どの状態でも守る決まり |
| `stepRules` | 1 つの操作の前後で守る決まり（`(前, 操作, 後)`）。「前に戻らない」「締めた後は変わらない」はこちら |
| `done`・`mustEnd` | 終わった状態か。「止まったままにならない」「最後まで行ける」が自動で加わる。必ず終わるはずなら `mustEnd: true` で「終わらない繰り返しが無い」も加わる。終わりの無い画面は `done: null` と `noEnd: '<理由>'` |
| `reach` | 届くはずの状態。届かなければ模型の誤りとして止まる |

書き方のこつ:

- **1 つの操作を、途中でほかの操作が入り得る単位に分ける。** 「確かめて書く」がロックの中で 1 つなら 1 手、別々なら 2 手。
- 失敗を操作として入れる（時間切れ、二重の送信、途中で落ちてもう一度、通知が 2 回届く、順番が入れ替わる）。
- 回数の上限を状態に持たせる。1 つでは起きない違反があるので、画面・人・送信は 2 つ以上にする。

```js
// 在庫の引き当て。2 人が同時に注文し、応答の時間切れで送り直すことがある
const start = { stock: 1, sold: 0, users: [{ at: '入力中', sent: 0 }, { at: '入力中', sent: 0 }] };
const put = (s, i, user, rest = {}) => ({ ...s, ...rest, users: s.users.map((u, n) => (n === i ? { ...u, ...user } : u)) });

const actions = (s) => s.users.flatMap((u, i) => [
  ...(u.at === '入力中' && u.sent < 2 ? [`${i + 1} 人目が注文を送る`] : []),
  ...(u.at === '確認済み' ? [`${i + 1} 人目の注文を記録する`] : []),
  ...(u.at === '完了' && u.sent < 2 ? [`${i + 1} 人目が応答を受け取れず、送り直す`] : []),
]);

// oneStep: 在庫の確認と記録を 1 つの更新で行う / once: 送り直しは前の結果を返す
const stepOf = ({ oneStep, once }) => (s, action) => {
  const i = Number(action[0]) - 1;
  const u = s.users[i];
  if (action.endsWith('記録する')) return put(s, i, { at: '完了' }, { stock: s.stock - 1, sold: s.sold + 1 });
  if (action.endsWith('送り直す') && once) return put(s, i, { sent: u.sent + 1 });
  if (s.stock <= 0) return put(s, i, { at: '売り切れ', sent: u.sent + 1 });
  if (oneStep) return put(s, i, { at: '完了', sent: u.sent + 1 }, { stock: s.stock - 1, sold: s.sold + 1 });
  return put(s, i, { at: '確認済み', sent: u.sent + 1 });
};

const LIMIT = '在庫より多く売らない';
const NO_BACK = '売れた数は減らない';

export default ({ explore }) => [
  explore({
    name: '在庫の引き当て',
    scope: '在庫 1 個、注文する人 2 人、送信は 1 人 2 回まで',
    notCovered: '取り消しと返品、在庫の補充',
    initial: [start],
    actions,
    step: stepOf({ oneStep: true, once: true }),
    done: (s) => s.users.every((u) => u.at === '完了' || u.at === '売り切れ'),
    mustEnd: true,
    rules: { [LIMIT]: (s) => s.stock >= 0 },
    stepRules: { [NO_BACK]: (from, _action, to) => to.sold >= from.sold },
    reach: { 売り切れになる人がいる: (s) => s.users.some((u) => u.at === '売り切れ') },
    broken: [
      { name: '確認と記録が別々', breaks: [LIMIT], step: stepOf({ oneStep: false, once: true }) },
      { name: '記録し直すときに 0 に戻す', breaks: [NO_BACK], step: (s, a) => (a.endsWith('送り直す') ? { ...stepOf({ oneStep: true, once: true })(s, a), sold: 0 } : stepOf({ oneStep: true, once: true })(s, a)) },
      { name: '確認の後に進めない', breaks: ['止まったままにならない', '最後まで行ける'], step: stepOf({ oneStep: false, once: true }), actions: (s) => actions(s).filter((a) => !a.endsWith('記録する')) },
      { name: '送り直しを数えない', breaks: ['終わらない繰り返しが無い'], step: (s, a) => (a.endsWith('送り直す') ? s : stepOf({ oneStep: true, once: true })(s, a)) },
    ],
  }),
];
```

## `enumerate`: 組み合わせを全部作る

`cases` は、組み合わせと、設計が出す結果を 1 件ずつ返す。決まりは、結果を作る式の写しにせず、要件の文から書く。

```js
// 申請を編集できる人
const ROLES = ['管理者', '担当者', '閲覧者'];
const STATES = ['下書き', '申請中', '確定'];
const canEdit = ({ role, state, own }) => state !== '確定' && (role === '管理者' || (role === '担当者' && own && state === '下書き'));
const all = (decide) => ROLES.flatMap((role) => STATES.flatMap((state) => [true, false].map((own) => ({ role, state, own, edit: decide({ role, state, own }) }))));

const FIXED = '確定した申請は、だれも編集できない';
const OTHERS = '担当者は、ほかの人の申請を編集できない';
const VIEWER = '閲覧者は、編集できない';

export default ({ enumerate }) => [
  enumerate({
    name: '申請を編集できる人',
    scope: '役割 3 × 状態 3 × 自分の申請かどうか',
    notCovered: '1 人が 2 つの役割を持つ場合',
    cases: () => all(canEdit),
    rules: {
      [FIXED]: (c) => !(c.state === '確定' && c.edit),
      [OTHERS]: (c) => !(c.role === '担当者' && !c.own && c.edit),
      [VIEWER]: (c) => !(c.role === '閲覧者' && c.edit),
    },
    reach: { 編集できる担当者: (c) => c.role === '担当者' && c.edit },
    broken: [
      { name: '管理者は、いつでも編集できる', breaks: [FIXED], cases: () => all((c) => c.role === '管理者' || canEdit(c)) },
      { name: '自分の申請かどうかを見ない', breaks: [OTHERS], cases: () => all((c) => canEdit({ ...c, own: true })) },
      { name: '役割を見ない', breaks: [VIEWER], cases: () => all((c) => canEdit({ ...c, role: '管理者' })) },
    ],
  }),
];
```

## `prove`: どんな値でも成り立つことを証明する

`model` が Z3 の道具（`Int`・`Bool`・`And`・`Or`・`Not`・`Implies`・`If` など）を受け取り、式を返す。初めて使うときに Z3（約 9 MB）を利用者ごとの置き場に取得する。製品の依存には入らない。

| 項目 | 書くこと |
|---|---|
| `assume` | 前提の式の配列。無ければ `[]`。要件や、データベースの制約で本当に守られているものだけを書く。前提が強すぎると、証明の意味が無くなる |
| `cases` | 場合分け。抜けが無いことも道具が証明する。境目が無ければ `noCases: '<理由>'` |
| `claim` | 成り立つはずの式 |

- 比べるときは `x.ge(0)`・`x.gt(0)`・`x.le(y)`・`x.lt(y)`・`x.eq(y)`、計算は `add`・`sub`・`mul`・`div`。JavaScript の `>=` や `===` は使わない。
- お金は整数（円、または最小の単位）で書く。`div` は、割る数が正なら切り捨て（負の数は小さい方へ）。実装の丸め方と合うかを確かめる。
- 件数を決めない性質は、「0 件で成り立つ」と「成り立っているところに 1 件足しても成り立つ」の 2 つに分けて証明する。
- 変数どうしの掛け算が多いと、判定できないことがある。税率などは、実際に使う値ごとの場合分けにする。

## `compatible`: 決まり同士が矛盾しないか

どの場面でも、すべての決まりを同時に守れる結果があるかを調べる。`outcomes` は、設計が決める結果の変数。ほかの変数は、起こり得る条件として全部の値を調べる。

```js
// 割引の額と、クーポンの決まりの矛盾
export default ({ prove, compatible }) => [
  prove({
    name: '割引した後の額は、0 円以上で、元の額を超えない',
    notCovered: '外貨',
    model: ({ Int, And, If }) => {
      const [price, coupon] = ['元の額', 'クーポンの額'].map((v) => Int.const(v));
      const after = (discount) => And(price.sub(discount).ge(0), price.sub(discount).le(price));
      return {
        assume: [price.ge(0), coupon.ge(0)],
        cases: { 'クーポンなし': coupon.eq(0), '元の額まで': And(coupon.gt(0), coupon.le(price)), '元の額を超える': And(coupon.gt(0), coupon.gt(price)) },
        claim: after(If(coupon.gt(price), price, coupon)),
        broken: [{ name: '元の額で止めない', claim: after(coupon) }],
      };
    },
  }),
  compatible({
    name: 'クーポンと最低額の決まり',
    notCovered: 'クーポンの併用',
    model: ({ Int, Bool, And, Or, Not, Implies }) => {
      const [price, pay] = ['元の額', '支払う額'].map((v) => Int.const(v));
      const member = Bool.const('会員');
      const floor = pay.ge(100);
      return {
        assume: [price.ge(500)],
        outcomes: [pay],
        situations: { 会員: member, 会員でない: Not(member) },
        rules: { '支払う額は 100 円以上': floor, '会員は半額以下': Implies(member, pay.mul(2).le(price)), '元の額を超えない': pay.le(price) },
        broken: [{ name: '会員は 9 割引き以下', rules: { '支払う額は 100 円以上': floor, '会員は 9 割引き以下': Implies(member, pay.mul(10).le(price)) } }],
      };
    },
  }),
];
```

## 結果のファイル

模型の隣に `<名前>.result.md`（読む用）と `<名前>.result.json` ができる。どちらも git に入れない。残すのは、設計書の「設計の検査」の節に書く決まり・判定・範囲だけ。

## よくある直し方

| 出たもの | 見るところ |
|---|---|
| `broken` で違反が出ない | 壊し方が決まりと関係ない。または、決まりがいつも真になる |
| 届くはずの状態に届かない | 操作の条件が狭すぎる。上限が小さすぎる |
| 上限（20 万状態・60 秒）で打ち切り | 状態から、決まりに関わらない値を外す。人や回数を減らし、減らしたことを `scope` に書く |
| `prove` の前提どうしが矛盾 | 前提の書き誤り。このままでは何でも証明できてしまう |
