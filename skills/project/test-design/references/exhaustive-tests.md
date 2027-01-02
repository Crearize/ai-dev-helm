# 実装の全探索テスト

本番の関数を、できる操作の全部の順序で呼び、決まりがいつも成り立つかを確かめる自動テスト。製品のテストとしてコミットし、毎回のテストで流す。

`formal-verification` の `explore` は、実装の前に、設計を写した模型を調べる。コードは見ていない。全探索テストは、同じ決まりを本番のコードで調べる。どちらも、もう片方の代わりにはならない。

## 使うとき

次の両方に当たるとき（High・Medium）。Low では任意。

- 設計の検査で、`explore` を使って調べた決まりがある
- その判断（状態と操作から、次にどう変えるかを決める所）を、DB・通信・画面なしで、本番の関数として呼べる

使わないとき（テスト設計メモに、理由を 1 行書く）:

- 判断が、DB の制約・ロック・外部サービスにある → 統合テストで確かめる
- 設計の検査が `enumerate`・`prove`・`compatible` だった → 境界値のテストと場合分けのテストで足りる
- 今あるコードから判断を切り出すのに、このテストのためだけの作り替えが要る → 変更の範囲に入っていなければ、しない

新しく書くコードでは、判断と保存を分けて書く（判断の関数は、状態と操作を受け取り、次の状態か断る理由を返す）。保存・ロック・取引は、このテストでは確かめられない。代表の手順を実際の DB で流す統合テストを、少なくとも 1 本残す（`quality-policy.md` §3）。

今ある機能へ、後から付けることは求めない。

## 始め方

1. 同じ役割の探索器が製品にもうあれば、それを使う。無ければ、ひな形を製品のテスト用のフォルダへ写し、`.template` を取ってコミットする。写した後は製品のファイルで、`upgrade` は書き換えない。
   - TypeScript: [assets/state-explorer.ts.template](../assets/state-explorer.ts.template)（依存なし。Vitest・Jest・Bun・Node のどれでも使える）
   - Java 21 以降: [assets/StateExplorer.java.template](../assets/StateExplorer.java.template)（依存なし。先頭に `package` の行を足す）
2. 設計の検査の模型から、始まりの状態・操作・決まり・`reach`・`broken` を写す。`step` の中だけを、本番の関数の呼び出しに替える。模型の判断を `step` に写さない（模型を試験することになる）。
3. 流して、違反が出たら本番のコードを直す。違反の手順は、その手順だけのテストとしても残す。

| 項目 | 書くこと |
|---|---|
| `initial` | 始まりの状態。1 つ以上 |
| `actions` | その状態でできる操作の全部。断られるはずの操作（2 回目の取消など）も入れる |
| `step` | 本番の関数を呼び、次の状態を返す。断られたら元の状態を返す。渡された状態は書き換えない |
| `rules`・`stepRules` | どの状態でも成り立つ決まり・1 回の操作の前後の決まり。本番の関数を使わずに書く |
| `reach` | 届くはずの状態。試験が空振りしていないことの確かめ |
| `broken` | わざと壊した動き。本番のコードは書き換えず、`step` を差し替える。どの決まりも、どれかの `breaks` に入れる |

模型の `done`・`mustEnd` と、自動で付く決まり（「止まったままにならない」など）は、探索器には無い。設計の検査で確かめてあるので、写すときに `breaks` から外す。

## 例（TypeScript）

本番の関数。

```ts
export type Status = 'new' | 'reserved' | 'shipped' | 'cancelled';
export type Stock = { free: number; orders: Record<string, Status> };
export type Command = { order: string; to: 'reserve' | 'ship' | 'cancel' };

/** 次の状態。できない操作なら null。 */
export function decide(stock: Stock, { order, to }: Command): Stock | null {
  const now = stock.orders[order];
  const move = (status: Status, change: number): Stock => ({ free: stock.free + change, orders: { ...stock.orders, [order]: status } });
  if (to === 'reserve') return now === 'new' && stock.free > 0 ? move('reserved', -1) : null;
  if (to === 'ship') return now === 'reserved' ? move('shipped', 0) : null;
  return now === 'reserved' ? move('cancelled', 1) : null;
}
```

全探索テスト。

```ts
import { test } from 'vitest';
import { exploreAll } from './state-explorer';
import { type Command, decide, type Stock } from '../src/stock';

const TOTAL = 2;
const ORDERS = ['A', 'B', 'C'];
const count = (stock: Stock, ...statuses: string[]) => Object.values(stock.orders).filter((s) => statuses.includes(s)).length;
const step = (stock: Stock, command: Command) => decide(stock, command) ?? stock;

test('引き当て・出荷・取消を、どの順で繰り返しても在庫の数が合う', () => {
  exploreAll<Stock, Command>({
    initial: [{ free: TOTAL, orders: { A: 'new', B: 'new', C: 'new' } }],
    actions: () => ORDERS.flatMap((order) => (['reserve', 'ship', 'cancel'] as const).map((to) => ({ order, to }))),
    step,
    rules: {
      '空きと引き当て済みの合計は変わらない': (stock) => stock.free + count(stock, 'reserved', 'shipped') === TOTAL,
      '空きはマイナスにならない': (stock) => stock.free >= 0,
    },
    stepRules: {
      '出荷した注文は変わらない': (before, { order }, after) => before.orders[order] !== 'shipped' || after.orders[order] === 'shipped',
    },
    reach: {
      '売り切れる': (stock) => stock.free === 0,
      '取り消した分を、別の注文が引き当てる': (stock) => count(stock, 'cancelled') > 0 && stock.free === 0,
    },
    broken: [
      { name: '取消を 2 回受け付ける', breaks: ['空きと引き当て済みの合計は変わらない'], step: (stock, command) => (command.to === 'cancel' && stock.orders[command.order] === 'cancelled' && stock.free < 9 ? { ...stock, free: stock.free + 1 } : step(stock, command)) },
      { name: '空きを見ずに引き当てる', breaks: ['空きはマイナスにならない'], step: (stock, command) => (command.to === 'reserve' && stock.orders[command.order] === 'new' ? { free: stock.free - 1, orders: { ...stock.orders, [command.order]: 'reserved' } } : step(stock, command)) },
      { name: '出荷の後でも取り消せる', breaks: ['出荷した注文は変わらない'], step: (stock, command) => (command.to === 'cancel' && stock.orders[command.order] === 'shipped' ? { free: stock.free + 1, orders: { ...stock.orders, [command.order]: 'cancelled' } } : step(stock, command)) },
    ],
  });
});
```

## 例（Java）

本番の関数を `Stock.decide` とする。JUnit では、`main` の中身をそのまま `@Test` のメソッドに書く。

```java
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.function.BiFunction;
import java.util.stream.Stream;

public class StockExhaustiveTest {
    enum Status { NEW, RESERVED, SHIPPED, CANCELLED }

    enum To { RESERVE, SHIP, CANCEL }

    record Command(String order, To to) {
    }

    record Stock(int free, Map<String, Status> orders) {
        Stock with(int change, String order, Status status) {
            Map<String, Status> next = new TreeMap<>(orders);
            next.put(order, status);
            return new Stock(free + change, Map.copyOf(next));
        }

        /** 本番の関数。できない操作なら空。 */
        static Optional<Stock> decide(Stock stock, Command command) {
            Status now = stock.orders().get(command.order());
            return switch (command.to()) {
                case RESERVE -> now == Status.NEW && stock.free() > 0 ? Optional.of(stock.with(-1, command.order(), Status.RESERVED)) : Optional.empty();
                case SHIP -> now == Status.RESERVED ? Optional.of(stock.with(0, command.order(), Status.SHIPPED)) : Optional.empty();
                case CANCEL -> now == Status.RESERVED ? Optional.of(stock.with(1, command.order(), Status.CANCELLED)) : Optional.empty();
            };
        }
    }

    static long held(Stock stock) {
        return stock.orders().values().stream().filter(s -> s == Status.RESERVED || s == Status.SHIPPED).count();
    }

    public static void main(String[] args) {
        BiFunction<Stock, Command, Stock> step = (stock, command) -> Stock.decide(stock, command).orElse(stock);
        List<Command> commands = Stream.of("A", "B", "C").flatMap(order -> Stream.of(To.values()).map(to -> new Command(order, to))).toList();
        StateExplorer.Result result = StateExplorer
                .of(List.of(new Stock(2, Map.of("A", Status.NEW, "B", Status.NEW, "C", Status.NEW))), stock -> commands, step)
                .rule("空きと引き当て済みの合計は変わらない", stock -> stock.free() + held(stock) == 2)
                .stepRule("出荷した注文は変わらない", (before, command, after) ->
                        before.orders().get(command.order()) != Status.SHIPPED || after.orders().get(command.order()) == Status.SHIPPED)
                .reach("売り切れる", stock -> stock.free() == 0)
                .broken("出荷の後でも、空きを戻さずに取り消せる", (stock, command) ->
                        command.to() == To.CANCEL && stock.orders().get(command.order()) == Status.SHIPPED
                                ? stock.with(0, command.order(), Status.CANCELLED) : step.apply(stock, command),
                        "出荷した注文は変わらない", "空きと引き当て済みの合計は変わらない")
                .check();
        System.out.println(result.states() + " 状態・" + result.transitions() + " 手");
    }
}
```

## 失敗の読み方と直し方

| 出た文 | 意味と直し方 |
|---|---|
| 決まりが破れました | 続く番号が、そこまでの最短の操作。本番のコードの誤りか、決まりの誤りかを、設計書で決める。決まりを実装に合わせて緩めない |
| 打ち切りました | 全部は調べていない。注文の数・数量・日付の種類を、決まりが破れるのに足りる最小まで減らす。次の判断に効かない項目（更新時刻など）を状態から外す。それでも要るなら `maxStates` と `timeLimitMs` を上げ、テストの道具の時間切れ（Vitest・Jest・Bun の既定は 5 秒）も、その 2 倍に延ばす |
| 届くはずの状態に届きません | 操作が足りないか、本番の関数がいつも断っている |
| `breaks` の決まりが破れません | 決まりが甘いか、壊し方が効いていない。壊した動きで破れるまで、合格とみなさない |
| JSON で表せない値があります | `Map`・`Set`・`Date`・`NaN`・`undefined` は、JSON にすると消えるか変わり、違う状態が同じに見える。`key` を書く |
| 渡された状態を書き換えました | 本番の関数が引数を書き換えている。`step` の中で写しを作ってから渡す |
| step の中で例外が起きました | 断るときに例外を投げる関数なら、`step` の中でその例外だけを受けて、元の状態を返す |

同時操作は、「読む」と「書く」を別の操作に分ければ、順序の入れ替わりとして調べられる。その場合も、本番のロックや制約が効くことは統合テストで確かめる。
