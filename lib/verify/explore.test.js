'use strict';

const { runExplore, STUCK, FINISH, ENDLESS } = require('./explore');
const { runEnumerate } = require('./enumerate');
const { canonical } = require('./state');
const { settle } = require('./verdict');

const options = { deadline: Infinity, maxStates: 10000 };

// A counter from 0 to 3, one step at a time. Small enough that every expected value here is worked out by hand.
const counter = (over = {}) => ({
  name: 'counter', scope: 'up to 3', notCovered: 'nothing',
  initial: [{ n: 0 }],
  actions: (s) => (s.n < 3 ? ['add'] : []),
  step: (s) => ({ n: s.n + 1 }),
  done: (s) => s.n === 3,
  mustEnd: true,
  rules: { 'at most 3': (s) => s.n <= 3 },
  reach: { three: (s) => s.n === 3 },
  broken: [
    { name: 'no limit', breaks: ['at most 3'], actions: (s) => (s.n < 5 ? ['add'] : []) },
    { name: 'stops early', breaks: [STUCK, FINISH], actions: (s) => (s.n < 2 ? ['add'] : []) },
    { name: 'goes back', breaks: [ENDLESS], step: (s) => ({ n: s.n === 2 ? 1 : s.n + 1 }) },
  ],
  ...over,
});
const verdicts = (result) => Object.fromEntries(result.rules.map((r) => [r.name, r.verdict]));
const rule = (result, name) => result.rules.find((r) => r.name === name);

describe('explore', () => {
  it('visits every state once and finds nothing wrong in a good design', () => {
    const result = runExplore(counter(), options);
    expect(result.problems).toEqual([]);
    expect(result.covered).toBe(4);
    expect(verdicts(result)).toEqual({ 'at most 3': 'bounded', [STUCK]: 'bounded', [FINISH]: 'bounded', [ENDLESS]: 'bounded' });
    expect(rule(result, STUCK).teeth).toEqual(['stops early']);
  });

  it('shows a shortest way to a violation', () => {
    // Two ways to 4: four steps of 1, or two of 2.
    const result = runExplore(counter({ actions: (s) => (s.n < 4 ? [{ add: 1 }, { add: 2 }] : []), step: (s, a) => ({ n: s.n + a.add }), done: (s) => s.n >= 3, broken: counter().broken.map((b) => (b.name === 'goes back' ? { ...b, actions: () => ['add'] } : { ...b, step: counter().step })) }), options);
    expect(rule(result, 'at most 3')).toMatchObject({ verdict: 'violated', steps: ['{"add":2}', '{"add":2}'], state: '{"n":4}' });
  });

  it('checks a rule about a step with the state before, the action and the state after', () => {
    const NAME = 'never down';
    const back = (s, a) => (a === 'reset' ? { n: 0 } : { n: s.n + 1 });
    const actions = (s) => (s.n === 2 ? ['add', 'reset'] : s.n < 3 ? ['add'] : []);
    const result = runExplore(counter({ actions, step: back, mustEnd: false, rules: undefined, stepRules: { [NAME]: (from, action, to) => action !== 'reset' || to.n >= from.n },
      broken: [{ name: 'same', breaks: [NAME], step: back }, { name: 'stops early', breaks: [STUCK, FINISH], actions: () => [] }] }), options);
    expect(rule(result, NAME)).toMatchObject({ verdict: 'violated', steps: ['add', 'add', 'reset'], state: '{"n":0}' });
  });

  it('finds a state that stays stuck, one that can no longer finish, and a loop that never ends', () => {
    const [, stops, back] = counter().broken;
    const stuck = runExplore(counter({ actions: stops.actions, reach: { two: (s) => s.n === 2 } }), options);
    expect(rule(stuck, STUCK)).toMatchObject({ verdict: 'violated', steps: ['add', 'add'] });
    expect(rule(stuck, FINISH)).toMatchObject({ verdict: 'violated', steps: [] });
    const loop = runExplore(counter({ step: back.step, reach: { two: (s) => s.n === 2 } }), options);
    expect(rule(loop, STUCK).verdict).toBe('bounded');
    expect(rule(loop, ENDLESS)).toMatchObject({ verdict: 'violated', steps: ['add', 'add', 'add', '（同じ状態に戻る）'] });
  });

  it('a loop is allowed where the design says it need not end, as long as the end stays reachable', () => {
    const spec = counter({ mustEnd: false, actions: (s) => (s.n === 2 ? ['add', 'back'] : s.n < 3 ? ['add'] : []), step: (s, a) => ({ n: a === 'back' ? 1 : s.n + 1 }) });
    spec.broken = spec.broken.slice(0, 2);
    expect(verdicts(runExplore(spec, options))).toEqual({ 'at most 3': 'bounded', [STUCK]: 'bounded', [FINISH]: 'bounded' });
  });

  it('a search that is cut off says "unknown", except for what it already found', () => {
    const endless = counter({ actions: () => ['add'], done: () => false, reach: { far: (s) => s.n > 1e9 }, rules: { 'at most 3': (s) => s.n <= 3, 'not negative': (s) => s.n >= 0 } });
    endless.broken = [...endless.broken.map((b) => ({ ...b, breaks: b.breaks.filter((x) => x !== FINISH) })), { name: 'negative', breaks: ['not negative', FINISH], initial: [{ n: -1 }], actions: () => [] }];
    endless.broken[1].actions = () => [];
    const result = runExplore(endless, { ...options, maxStates: 50 });
    expect(rule(result, 'at most 3').verdict).toBe('violated');
    expect(rule(result, 'not negative')).toMatchObject({ verdict: 'unknown', detail: '50 状態で打ち切り' });
    expect(rule(result, FINISH).verdict).toBe('unknown');
    expect(rule(runExplore(counter(), { ...options, deadline: 0 }), 'at most 3').verdict).toBe('unknown');
  });

  // Break: what the time limit cut off was reported as a mistake in the model, because the broken designs were cut off too.
  it('stays "unknown", not "a mistake in the model", when the time is up', () => {
    const late = settle(runExplore(counter(), { ...options, deadline: 0 }));
    expect(late.problems).toEqual([]);
    expect(late.rules.map((r) => [r.verdict, r.detail])).toEqual(Array(4).fill(['unknown', '時間の上限で打ち切り']));
  });

  it('a broken design that could not be searched to its end leaves its rule undecided', () => {
    // The good design has 4 states; the broken one goes on for ever without breaking the rule.
    const spec = counter({ rules: { 'at most 3': (s) => s.n <= 3 } });
    spec.broken[0] = { name: 'below zero for ever', breaks: ['at most 3'], actions: () => ['add'], step: (s) => ({ n: s.n - 1 }) };
    const result = settle(runExplore(spec, { ...options, maxStates: 50 }));
    expect(result.problems).toEqual([]);
    expect(rule(result, 'at most 3')).toMatchObject({ verdict: 'unknown', detail: 'わざと壊した設計「below zero for ever」を調べ切れません（50 状態で打ち切り）' });
    expect(rule(result, STUCK).verdict).toBe('bounded');
  });

  it('says that the end was not looked at, and why, when the design has none', () => {
    const spec = counter({ done: null, noEnd: 'a list that is always open', mustEnd: undefined });
    spec.broken = spec.broken.slice(0, 1);
    const result = runExplore(spec, options);
    expect(verdicts(result)).toEqual({ 'at most 3': 'bounded' });
    expect(result.notes).toEqual(['終わりが無い設計として、止まったままになるか・最後まで行けるかは調べていません（理由: a list that is always open）']);
  });

  it('reports a check that proves nothing', () => {
    const unreachable = runExplore(counter({ reach: { nine: (s) => s.n === 9 } }), options);
    expect(unreachable.problems).toEqual(['届くはずの状態に届きません: nine']);
    const harmless = counter();
    harmless.broken[0] = { ...harmless.broken[0], actions: harmless.actions };
    expect(runExplore(harmless, options).problems).toEqual(['broken「no limit」で「at most 3」が破れません']);
  });

  it.each([
    ['no rule', { rules: {}, broken: [] }, /決まり（rules・stepRules）が 1 つもありません/],
    ['no broken design', { broken: [] }, /broken（わざと壊した設計）が 1 つもありません/],
    ['a rule no broken design breaks', { broken: counter().broken.slice(1) }, /どの broken の breaks にも入っていない決まりがあります: at most 3/],
    ['a built-in rule no broken design breaks', { broken: counter().broken.slice(0, 2) }, new RegExp(ENDLESS)],
    ['a broken design that replaces a rule', { broken: [{ ...counter().broken[0], rules: {} }] }, /知らない項目があります: rules/],
    ['a broken design that replaces nothing', { broken: [{ name: 'x', breaks: ['at most 3'] }] }, /何も差し替えていません/],
    ['breaks naming no rule', { broken: [{ ...counter().broken[0], breaks: ['at most 4'] }] }, /breaks に無い決まり/],
    ['a misspelt key', { rule: {} }, /知らない項目があります: rule/],
    // Break: states taken as the same were not checked, and a design with a violation passed. A step can drop a value.
    ['a way to take different states as the same', { keyOf: (s) => String(s.n) }, /知らない項目があります: keyOf/],
    ['no reach', { reach: undefined }, /reach.*1 つもありません/],
    ['no scope', { scope: ' ' }, /scope/],
    ['nothing said about what is not covered', { notCovered: undefined }, /notCovered/],
    ['no done', { done: undefined }, /done/],
    ['no end without a reason', { done: null, mustEnd: undefined }, /noEnd/],
    ['mustEnd left open', { mustEnd: undefined }, /mustEnd/],
  ])('refuses %s', (_name, over, message) => {
    expect(() => runExplore(counter(over), options)).toThrow(message);
  });

  it.each([
    ['a rule that answers with a string', { rules: { 'at most 3': (s) => (s.n <= 3 ? true : `${s.n}`) }, actions: () => ['add'] }, /true か false を返します/],
    ['a rule that forgets to answer', { rules: { 'at most 3': () => {} } }, /true か false を返します（返った値: undefined）/],
    ['an async rule', { rules: { 'at most 3': async () => true } }, /true か false を返します（返った値: Promise）/],
    ['a Set in the state', { step: (s) => ({ n: s.n + 1, seen: new Set() }) }, /使えない値があります: Set/],
    ['undefined in the state', { step: (s) => ({ n: s.n + 1, x: undefined }) }, /使えない値があります: undefined/],
    ['NaN in the state', { step: () => ({ n: Number('x') }) }, /使えない値があります: NaN/],
    ['a step that writes into the state it was given', { step: (s) => { s.n += 1; return s; } }, /例外が起きました/],
    ['a step that throws', { step: () => { throw new Error('boom'); } }, /step（add） の中で例外が起きました: boom/],
    ['actions that are no list', { actions: () => 'add' }, /配列を返します/],
    ['no state to start from', { initial: [] }, /initial/],
  ])('reports %s as a mistake in the model, not as a pass', (_name, over, message) => {
    const result = runExplore(counter(over), options);
    expect(result.problems.join()).toMatch(message);
    expect(result.rules.every((r) => ['unknown', 'violated'].includes(r.verdict))).toBe(true);
  });
});

describe('states', () => {
  it('are the same whatever order their keys were written in, and differ when a value does', () => {
    expect(canonical({ b: [1, { d: null, c: 'x' }], a: true })).toBe(canonical({ a: true, b: [1, { c: 'x', d: null }] }));
    expect(canonical({ a: '1' })).not.toBe(canonical({ a: 1 }));
    expect(canonical([[], [1]])).not.toBe(canonical([[1], []]));
  });

  it('refuse what JSON would drop or change', () => {
    const loop = {};
    loop.self = loop;
    // eslint-disable-next-line no-sparse-arrays
    for (const value of [new Map(), new Date(), () => {}, Infinity, 1n, Symbol('x'), [, 1], { [Symbol('x')]: 1 }, loop]) expect(() => canonical(value)).toThrow();
  });
});

describe('enumerate', () => {
  const may = (role, op) => role === 'admin' || op === 'read';
  const table = (allowed) => ['admin', 'staff'].flatMap((role) => ['read', 'delete'].map((op) => ({ role, op, ok: allowed(role, op) })));
  const access = (over = {}) => ({
    name: 'access', scope: '2 roles x 2 operations', notCovered: 'guests',
    cases: table(may),
    rules: { 'only an admin deletes': (c) => !(c.op === 'delete' && c.ok) || c.role === 'admin' },
    reach: { 'an admin can delete': (c) => c.op === 'delete' && c.ok },
    broken: [{ name: 'everyone', breaks: ['only an admin deletes'], cases: table(() => true) }],
    ...over,
  });

  it('checks every combination', () => {
    expect(runEnumerate(access(), options)).toMatchObject({ problems: [], covered: 4, rules: [{ verdict: 'bounded', teeth: ['everyone'] }] });
  });

  it('shows the combination that breaks a rule', () => {
    const [found] = runEnumerate(access({ cases: () => table(() => true) }), options).rules;
    expect(found).toMatchObject({ verdict: 'violated', example: '{"ok":true,"op":"delete","role":"staff"}' });
  });

  it('nothing to check, a combination that never appears and a cut-off are not a pass', () => {
    expect(runEnumerate(access({ cases: [] }), options).problems).toEqual(['組み合わせが 0 件です']);
    expect(runEnumerate(access({ reach: { guest: (c) => c.role === 'guest' } }), options).problems).toEqual(['現れるはずの組み合わせがありません: guest']);
    expect(runEnumerate(access(), { ...options, maxStates: 2 }).rules[0].verdict).toBe('unknown');
    const late = settle(runEnumerate(access(), { ...options, deadline: 0 }));
    expect(late).toMatchObject({ problems: [], rules: [{ verdict: 'unknown', detail: '時間の上限で打ち切り' }] });
    expect(runEnumerate(access({ cases: 5 }), options).problems.join()).toMatch(/cases/);
    expect(() => runEnumerate(access({ broken: [{ name: 'x', breaks: ['only an admin deletes'] }] }), options)).toThrow(/何も差し替えていません/);
  });

  // Break: a broken design that was cut off counted as one that breaks the rule, or the rule passed without it.
  it('a broken design that was cut off leaves its rule undecided, also beside one that breaks it', () => {
    const many = function* many() { for (let i = 0; i < 5; i += 1) yield { role: 'staff', op: 'read', ok: true }; };
    const cut = { name: 'too many', breaks: ['only an admin deletes'], cases: many };
    const undecided = { problems: [], rules: [{ verdict: 'unknown', detail: 'わざと壊した設計「too many」を調べ切れません（4 通りで打ち切り）' }] };
    const run = (broken) => settle(runEnumerate(access({ broken }), { ...options, maxStates: 4 }));
    expect(run([cut])).toMatchObject(undecided);
    expect(run([access().broken[0], cut])).toMatchObject(undecided);
  });
});
