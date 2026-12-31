// 編集の画面を開いている間に、ほかの人や利用者の操作で、同じ行の状態が進む。画面からの保存で、進んだ状態を戻さない
const start = { row: { cancelled: false, stage: 1, trial: true, note: 0 }, screen: null, saves: 0 };

const actions = (s) => [
  ...(s.screen === null && s.saves < 2 ? ['担当者が編集画面を開く'] : []),
  ...(s.screen !== null ? ['担当者がメモを直して保存する'] : []),
  ...(!s.row.cancelled ? ['別の担当者が取り消す'] : []),
  ...(!s.row.cancelled && s.row.stage === 1 ? ['利用者が回答して、段階が進む'] : []),
  ...(s.row.trial ? ['別の担当者が本契約に切り替える'] : []),
];

// onlyChanged: 直した欄だけを書く / rejectCancelled: 取り消し済みの行への保存を断る
const stepOf = ({ onlyChanged, rejectCancelled }) => (s, action) => {
  switch (action) {
    case '担当者が編集画面を開く': return { ...s, screen: s.row };
    case '別の担当者が取り消す': return { ...s, row: { ...s.row, cancelled: true } };
    case '利用者が回答して、段階が進む': return { ...s, row: { ...s.row, stage: 3 } };
    case '別の担当者が本契約に切り替える': return { ...s, row: { ...s.row, trial: false } };
    default: {
      const after = { ...s, screen: null, saves: s.saves + 1 };
      if (rejectCancelled && s.row.cancelled && !s.screen.cancelled) return after;
      const note = s.row.note + 1;
      return { ...after, row: onlyChanged ? { ...s.row, note } : { ...s.screen, note } };
    }
  }
};

const KEEP_CANCEL = '取り消しは、保存で元に戻らない';
const KEEP_STAGE = 'メモの保存で、段階が前に戻らない';
const KEEP_CONTRACT = 'メモの保存で、本契約がお試しに戻らない';

export default ({ explore }) => [
  explore({
    name: '編集画面からの保存',
    scope: '担当者 2 人・利用者 1 人、保存は 2 回まで',
    notCovered: '同じ欄を 2 人が直した場合（後から保存した値が残る決まり）',
    initial: [start],
    actions,
    step: stepOf({ onlyChanged: true, rejectCancelled: true }),
    done: (s) => s.screen === null,
    mustEnd: false,
    stepRules: {
      [KEEP_CANCEL]: (from, _action, to) => !(from.row.cancelled && !to.row.cancelled),
      [KEEP_STAGE]: (from, _action, to) => to.row.stage >= from.row.stage,
      [KEEP_CONTRACT]: (from, _action, to) => !(!from.row.trial && to.row.trial),
    },
    reach: { 保存できる: (s) => s.row.note > 0 },
    broken: [
      { name: '画面の値を全部書く', breaks: [KEEP_CANCEL, KEEP_STAGE, KEEP_CONTRACT], step: stepOf({ onlyChanged: false, rejectCancelled: false }) },
      { name: '全部書くが、取り消し済みは断る', breaks: [KEEP_STAGE, KEEP_CONTRACT], step: stepOf({ onlyChanged: false, rejectCancelled: true }) },
      { name: '画面を閉じられない', breaks: ['止まったままにならない', '最後まで行ける'], actions: (s) => (s.screen === null ? ['担当者が編集画面を開く'] : []) },
    ],
  }),
];
