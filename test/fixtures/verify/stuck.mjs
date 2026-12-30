// 時間のかかる処理（待ち → 処理中 → 終わり）。悪いことが起きないだけでなく、途中で止まらず、いつかは終わることを調べる
const LIMIT = 2;
const ended = (s) => ['保存済み', '対象外', '失敗'].includes(s.status);

const actionsOf = ({ recover }) => (s) => {
  if (s.status === '待ち') return ['処理を始める'];
  if (s.status !== '処理中') return [];
  if (s.worker) return ['保存する', '対象外にする', '通信に失敗する', '処理中にサーバーが落ちる'];
  return recover ? ['放置を回収する'] : [];
};

const stepOf = ({ countRetry }) => (s, action) => {
  const retry = () => {
    const tries = countRetry ? s.tries + 1 : s.tries;
    return { status: tries > LIMIT ? '失敗' : '待ち', worker: false, tries };
  };
  switch (action) {
    case '処理を始める': return { ...s, status: '処理中', worker: true };
    case '保存する': return { ...s, status: '保存済み', worker: false };
    case '対象外にする': return { ...s, status: '対象外', worker: false };
    case '処理中にサーバーが落ちる': return { ...s, worker: false };
    default: return retry();
  }
};

const design = { recover: true, countRetry: true };

export default ({ explore }) => [
  explore({
    name: '分析の処理の状態',
    scope: `再試行は ${LIMIT} 回まで`,
    notCovered: '2 台のサーバーが同時に回収する場合',
    initial: [{ status: '待ち', worker: false, tries: 0 }],
    actions: actionsOf(design),
    step: stepOf(design),
    done: ended,
    mustEnd: true,
    rules: { '終わった処理に、担当が残らない': (s) => !(ended(s) && s.worker) },
    reach: { 保存できる: (s) => s.status === '保存済み', 失敗で終わる: (s) => s.status === '失敗' },
    broken: [
      { name: '放置の回収なし', breaks: ['止まったままにならない', '最後まで行ける'], actions: actionsOf({ recover: false }) },
      { name: '再試行の回数を数えない', breaks: ['終わらない繰り返しが無い'], step: stepOf({ countRetry: false }) },
      { name: '保存の後に担当を外し忘れる', breaks: ['終わった処理に、担当が残らない'], step: (s, a) => (a === '保存する' ? { ...s, status: '保存済み' } : stepOf(design)(s, a)) },
    ],
  }),
];
