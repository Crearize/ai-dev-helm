// 決まり同士の矛盾、書き直しの前後の一致、2 人が同時に返金するときの 1 手ずつの証明
export default ({ prove, compatible }) => [
  compatible({
    name: '編集できる人の決まり',
    notCovered: '閲覧の権限',
    model: ({ Bool, And, Not, Implies }) => {
      const [admin, closed, edit] = ['管理者', '締め済み', '編集できる'].map((v) => Bool.const(v));
      const lock = Implies(closed, Not(edit));
      return {
        assume: [],
        outcomes: [edit],
        situations: { 締める前: Not(closed), 締めた後: closed },
        rules: { '管理者は、締める前なら編集できる': Implies(And(admin, Not(closed)), edit), '締めた後は、だれも編集できない': lock },
        broken: [{ name: '管理者はいつでも編集できる', rules: { '管理者は、いつでも編集できる': Implies(admin, edit), '締めた後は、だれも編集できない': lock } }],
      };
    },
  }),
  prove({
    name: '送料の判定を書き直しても、結果が変わらない',
    notCovered: '離島の送料',
    model: ({ Int, Bool, And, Not, If }) => {
      const total = Int.const('合計');
      const member = Bool.const('会員');
      const [free, fee] = [Int.val(0), Int.val(500)];
      const before = If(member, free, If(total.ge(5000), free, fee));
      const after = (charged) => If(And(Not(member), charged), fee, free);
      return {
        assume: [total.ge(0)],
        cases: { '5000 円未満': total.lt(5000), 'ちょうど 5000 円': total.eq(5000), '5000 円を超える': total.gt(5000) },
        claim: before.eq(after(total.lt(5000))),
        broken: [{ name: '境目の取り違え', claim: before.eq(after(total.le(5000))) }],
      };
    },
  }),
  prove({
    name: '2 人が同時に返金しても、どの 1 手の後も合計が支払額を超えない',
    notCovered: '3 人以上の同時の返金',
    model: ({ Int, Bool, And, Not, Implies }) => {
      const [paid, done, r1, r2] = ['支払額', '返金済み', '甲の額', '乙の額'].map((v) => Int.const(v));
      const [b1, b2] = ['甲が確認済み', '乙が確認済み'].map((v) => Bool.const(v));
      const no = Bool.val(false);
      const yes = Bool.val(true);
      // いつでも成り立つこと。保たれることを 1 手ずつ示せば、何回続けても成り立つ（甲と乙は入れ替えても同じ）
      const holds = (total, a, b, lock) => And(total.ge(0), total.le(paid), Implies(a, And(r1.gt(0), total.add(r1).le(paid))),
        Implies(b, And(r2.gt(0), total.add(r2).le(paid))), ...(lock ? [Not(And(a, b))] : []));
      const kept = (lock) => And(
        Implies(b1, holds(done.add(r1), no, b2, lock)),
        Implies(And(Not(b1), ...(lock ? [Not(b2)] : []), r1.gt(0), r1.le(paid.sub(done))), holds(done, yes, b2, lock)),
      );
      return {
        assume: [holds(done, b1, b2, true)],
        cases: { '甲が記録する': b1, '甲が確認する': Not(b1) },
        claim: kept(true),
        broken: [{ name: 'ロックなし', assume: [holds(done, b1, b2, false)], claim: kept(false) }],
      };
    },
  }),
];
