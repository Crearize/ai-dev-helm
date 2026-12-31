// 件数を決めない証明。「0 件で成り立つ」と「n 件で成り立てば、1 件足しても成り立つ」の 2 つに分ける
export default ({ prove }) => {
  const parts = ({ Int, And }) => {
    const [tax, sum, n, x] = ['税の合計', '明細の合計', '件数', '次の明細'].map((v) => Int.const(v));
    const bound = (t, s, count) => And(t.mul(10).le(s), s.le(t.mul(10).add(count.mul(9))));
    return { Int, tax, sum, n, x, bound };
  };
  return [
    prove({
      name: '税の差の幅（0 件）',
      notCovered: '税率の混在',
      model: (z3) => {
        const { Int, bound } = parts(z3);
        const zero = Int.val(0);
        return { assume: [], noCases: '0 件は 1 通り', claim: bound(zero, zero, zero), broken: [{ name: '始まりの税が 1 円', claim: bound(Int.val(1), zero, zero) }] };
      },
    }),
    prove({
      name: '税の差の幅（1 件足す）',
      notCovered: '税率の混在',
      model: (z3) => {
        const { tax, sum, n, x, bound } = parts(z3);
        const next = (t) => bound(tax.add(t), sum.add(x), n.add(1));
        return {
          assume: [bound(tax, sum, n), n.ge(0)],
          cases: { '端数が無い明細': z3.And(x.ge(0), x.mod(10).eq(0)), '端数がある明細': z3.And(x.ge(0), x.mod(10).gt(0)), '値引き（負の明細）': x.lt(0) },
          // 負の明細は受け付けない設計: 合計は変わらない
          claim: z3.If(x.ge(0), next(x.div(10)), bound(tax, sum, n)),
          broken: [{ name: '明細ごとに切り上げる', claim: z3.If(x.ge(0), next(x.add(9).div(10)), bound(tax, sum, n)) }],
        };
      },
    }),
    prove({
      name: '分割払いの割り当て（1 回分）で、合計が元の金額と合い、残りが負にならない',
      notCovered: '途中の金額の変更',
      model: ({ Int, And }) => {
        const [paid, rest, p, total] = ['割り当て済み', '残り', '今回分', '元の金額'].map((v) => Int.const(v));
        const claim = And(paid.add(p).add(rest.sub(p)).eq(total), rest.sub(p).ge(0));
        return {
          assume: [paid.add(rest).eq(total), rest.ge(0), p.ge(0), p.le(rest)],
          cases: { '残りの一部': p.lt(rest), '残りの全部': p.eq(rest) },
          claim,
          broken: [{ name: '今回分の上限を見ない', assume: [paid.add(rest).eq(total), rest.ge(0), p.ge(0)], cases: { すべて: p.ge(0) } }],
        };
      },
    }),
  ];
};
