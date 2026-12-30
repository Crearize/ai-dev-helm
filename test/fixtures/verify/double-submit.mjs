// 1 件の入金を、2 つの画面（2 人、または 2 つのタブ）から登録する。通信の失敗と、応答を待つ間に画面を閉じる操作も入れる
const SCREENS = 2;
const SENDS = 2;
const blank = {
  open: false, input: false, closed: 0, submitting: false, after: 'なし', afterFrom: 0, request: null, confirmFrom: null, knows: false, sends: 0,
};
const start = { screens: Array.from({ length: SCREENS }, () => blank), plain: 0, forced: 0, lock: -1 };

// waitRefresh・waitSubmit: 読み直しの間・送信中は、もう一度送れない / serverCheck: サーバーが重複を調べ、記録まで 1 件ずつ通す
// sameWindow: 応答は、送った窓がまだ開いているときだけ使う
const now = { waitRefresh: true, waitSubmit: true, serverCheck: true, sameWindow: true };

const actionsOf = (d) => (s) => s.screens.flatMap((x, screen) => {
  const does = [];
  const r = x.request;
  if (r && r.state === '送った' && (!d.serverCheck || s.lock === -1)) does.push('サーバーが調べる', '要求が届かない');
  if (r && r.state === '調べた') does.push('サーバーが記録する');
  if (x.confirmFrom !== null) does.push('確認で「はい」', '確認で「いいえ」');
  else {
    if (r && r.state === '記録した') does.push('成功の応答が届く', '応答だけ失われる');
    if (r && r.state === '断った') does.push('重複ありの応答が届く');
    if (x.after === '読み直し中') does.push('読み直しが終わる');
    if (x.after === '知らせる前') does.push('成功を知らせて、窓を片付ける');
    if (!x.open && !x.knows && x.sends < SENDS) does.push('窓を開いて入力する');
    const waiting = (d.waitRefresh && x.after === '読み直し中') || (d.waitSubmit && x.submitting);
    if (x.open && x.input && !x.knows && r === null && x.sends < SENDS && !waiting) does.push('送信する');
    if (x.open && x.closed < 1) does.push('窓を閉じる');
  }
  return does.map((does_) => ({ screen, does: does_ }));
});

const stepOf = (d) => (s, action) => {
  const x = { ...s.screens[action.screen] };
  let { plain, forced, lock } = s;
  const r = x.request;
  const clear = () => Object.assign(x, { open: false, input: false, submitting: false });
  const finish = (from) => { if (!d.sameWindow || x.closed === from) clear(); };
  switch (action.does) {
    case '窓を開いて入力する': Object.assign(x, { open: true, input: true }); break;
    case '送信する': Object.assign(x, { request: { from: x.closed, force: false, state: '送った' }, submitting: true, sends: x.sends + 1 }); break;
    case '窓を閉じる': clear(); x.closed += 1; break;
    case 'サーバーが調べる':
      if (d.serverCheck && !r.force && plain + forced > 0) x.request = { ...r, state: '断った' };
      else {
        x.request = { ...r, state: '調べた' };
        if (d.serverCheck) lock = action.screen;
      }
      break;
    case 'サーバーが記録する':
      if (r.force) forced += 1; else plain += 1;
      x.request = { ...r, state: '記録した' };
      lock = -1;
      break;
    case '要求が届かない':
    case '応答だけ失われる': x.request = null; finish(r.from); break;
    case '成功の応答が届く': Object.assign(x, { after: '読み直し中', afterFrom: r.from, request: null }); break;
    case '読み直しが終わる': x.after = '知らせる前'; break;
    case '成功を知らせて、窓を片付ける': Object.assign(x, { after: 'なし', knows: true }); finish(x.afterFrom); x.afterFrom = 0; break;
    case '重複ありの応答が届く': if (!d.sameWindow || r.from === x.closed) x.confirmFrom = r.from; x.request = null; break;
    case '確認で「はい」': Object.assign(x, { confirmFrom: null, request: { from: x.closed, force: true, state: '送った' } }); break;
    default: Object.assign(x, { confirmFrom: null, submitting: false, knows: true });
  }
  return { screens: s.screens.map((other, i) => (i === action.screen ? x : other)), plain, forced, lock };
};

const ONCE = '確認なしの記録は 1 件まで';
const CONFIRM = '確認は、いま開いている窓の送信にだけ出す';
const INPUT = '前の送信の応答で、次の入力を消さない';

export default ({ explore }) => [
  explore({
    name: '入金の登録',
    scope: `画面 ${SCREENS} つ、送信は各 ${SENDS} 回・窓を閉じるのは各 1 回まで`,
    notCovered: '決済会社からの通知の経路',
    initial: [start],
    actions: actionsOf(now),
    step: stepOf(now),
    done: (s) => s.lock === -1 && s.screens.every((x) => x.request === null && x.confirmFrom === null && x.after === 'なし'),
    mustEnd: true,
    rules: {
      [ONCE]: (s) => s.plain <= 1,
      [CONFIRM]: (s) => s.screens.every((x) => x.confirmFrom === null || x.confirmFrom === x.closed),
    },
    stepRules: {
      [INPUT]: (from, action, to) => {
        const [a, b] = [from.screens[action.screen], to.screens[action.screen]];
        const sentFrom = a.request ? a.request.from : a.afterFrom;
        return action.does === '窓を閉じる' || !(a.input && !b.input && sentFrom !== a.closed);
      },
    },
    reach: { 登録できる: (s) => s.plain === 1 && s.screens.some((x) => x.knows), '確認のうえで 2 件目を登録できる': (s) => s.forced > 0 },
    broken: [
      { name: '画面の守りだけ（読み直しの間）', breaks: [ONCE, INPUT], actions: actionsOf({ waitRefresh: true }), step: stepOf({ waitRefresh: true }) },
      { name: '画面の守りだけ（読み直しの間と送信中）', breaks: [ONCE], actions: actionsOf({ ...now, serverCheck: false }), step: stepOf({ ...now, serverCheck: false, sameWindow: false }) },
      { name: '応答がどの窓のものかを見ない', breaks: [CONFIRM, INPUT], step: stepOf({ ...now, sameWindow: false }) },
      { name: '記録の後にロックを外し忘れる', breaks: ['止まったままにならない', '最後まで行ける'], step: (s, a) => (a.does === 'サーバーが記録する' ? { ...stepOf(now)(s, a), lock: a.screen } : stepOf(now)(s, a)) },
      { name: '確認で「はい」の後に、また確認する', breaks: ['終わらない繰り返しが無い'], step: (s, a) => {
        const next = stepOf(now)(s, a);
        return a.does === '確認で「はい」' ? { ...next, screens: next.screens.map((x, i) => (i === a.screen ? { ...x, request: { ...x.request, force: false } } : x)) } : next;
      } },
    ],
  }),
];
