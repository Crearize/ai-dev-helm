// 返金の額と、税の端数。値を並べず、すべての整数について証明する
export default ({ prove }) => [
  prove({
    name: '返金しても、返金済みの合計は減らず、支払額を超えない',
    notCovered: '外貨、手数料',
    model: ({ Int, And, If }) => {
      const [paid, done, req] = ['支払額', '返金済み', '今回の返金'].map((v) => Int.const(v));
      const rest = paid.sub(done);
      // 受け付けたときだけ足される
      const claim = (accept) => {
        const next = If(accept, done.add(req), done);
        return And(next.ge(done), next.le(paid));
      };
      const cases = { '0': req.eq(0), '負': req.lt(0), '残り以下': And(req.gt(0), req.le(rest)), '残り超え': And(req.gt(0), req.gt(rest)) };
      const { 0: _zero, ...withoutZero } = cases;
      return {
        assume: [paid.ge(0), done.ge(0), done.le(paid)],
        cases,
        claim: claim(And(req.gt(0), req.le(rest))),
        broken: [
          { name: '上限だけを見る', claim: claim(done.add(req).le(paid)) },
          { name: '今回の額だけを支払額と比べる', claim: claim(And(req.gt(0), req.le(paid))) },
          { name: '場合分けに 0 が無い', cases: withoutZero },
        ],
      };
    },
  }),
  prove({
    name: '明細ごとに切り捨てた税の合計と、合計から切り捨てた税の差は、0 円か 1 円',
    notCovered: '明細が 3 件以上（件数を決めない証明は anycount.mjs）、税率の混在',
    model: ({ Int, And }) => {
      const [a, b] = ['明細1', '明細2'].map((v) => Int.const(v));
      const tax = (x) => x.div(10);
      const gap = tax(a.add(b)).sub(tax(a).add(tax(b)));
      return {
        assume: [a.ge(0), b.ge(0)],
        noCases: '0 以上の整数で、決まりが変わる境目が無い',
        claim: And(gap.ge(0), gap.le(1)),
        broken: [{ name: '必ず一致するとみなす', claim: gap.eq(0) }],
      };
    },
  }),
];
