'use strict';

// 3.11.0 (#270): `explore` - every order of actions a design allows, breadth first, so the steps shown for a violation
// are a shortest way to it.

const { ModelError, canonical, freeze, onlyKeys, text, fn, functions, call, judge, brokenDesigns } = require('./state');
const { cutOff } = require('./verdict');

const STUCK = '止まったままにならない';
const FINISH = '最後まで行ける';
const ENDLESS = '終わらない繰り返しが無い';
const KEYS = ['name', 'scope', 'notCovered', 'initial', 'actions', 'step', 'done', 'mustEnd', 'noEnd', 'rules', 'stepRules', 'reach', 'broken'];
const REPLACEABLE = ['initial', 'actions', 'step'];

function check(spec) {
  onlyKeys(spec, KEYS, 'explore');
  text(spec.name, 'name');
  text(spec.scope, 'scope（調べた範囲）');
  text(spec.notCovered, 'notCovered（調べていないこと）');
  const design = { initial: spec.initial, actions: fn(spec.actions, 'actions'), step: fn(spec.step, 'step') };
  if (spec.done === null) text(spec.noEnd, 'done が null のときの noEnd（終わりが無い理由）');
  else {
    fn(spec.done, 'done（終わった状態か。終わりが無ければ null と noEnd）');
    if (spec.noEnd !== undefined) throw new ModelError('noEnd は done が null のときだけ書きます');
    if (typeof spec.mustEnd !== 'boolean') throw new ModelError('mustEnd は true か false で書きます');
  }
  if (spec.done === null && spec.mustEnd) throw new ModelError('done が null のとき、mustEnd は使えません');
  const rules = functions(spec.rules, 'rules', 0);
  const stepRules = functions(spec.stepRules, 'stepRules', 0);
  if (rules.size + stepRules.size === 0) throw new ModelError('決まり（rules・stepRules）が 1 つもありません');
  const builtin = spec.done === null ? [] : [STUCK, FINISH, ...(spec.mustEnd ? [ENDLESS] : [])];
  const ruleNames = [...rules.keys(), ...stepRules.keys(), ...builtin];
  const repeated = ruleNames.filter((name, i) => ruleNames.indexOf(name) !== i);
  if (repeated.length) throw new ModelError(`決まりの名前が重なっています: ${repeated.join('、')}`);
  const reach = functions(spec.reach, 'reach（届くはずの状態）');
  brokenDesigns(spec.broken, { replaceable: REPLACEABLE, ruleNames });
  return { design, rules, stepRules, reach, builtin, ruleNames };
}

const show = (action) => (typeof action === 'string' ? action : canonical(action, '操作'));

/**
 * Explore one design. `targets` (broken designs) ends the search as soon as all of them are violated.
 * Returns { states, transitions, complete, limit, violations: Map rule -> { steps, state }, reached: Set, fault }.
 */
function search(spec, parts, design, { maxStates, deadline, targets }) {
  const { rules, stepRules, reach, builtin } = parts;
  const states = [];
  const parent = [];
  const via = [];
  const ended = [];
  const from = [];
  const to = [];
  const by = [];
  const index = new Map();
  const violations = new Map();
  const reached = new Set();
  const result = { states: 0, transitions: 0, complete: false, limit: '', violations, reached, fault: '' };
  const stepsTo = (i) => {
    const steps = [];
    for (let at = i; parent[at] !== -1; at = parent[at]) steps.push(via[at]);
    return steps.reverse();
  };
  const violate = (rule, i, last, after) => {
    if (violations.has(rule)) return;
    violations.set(rule, { steps: last === undefined ? stepsTo(i) : [...stepsTo(i), last], state: canonical(after === undefined ? states[i] : after) });
  };
  const visit = (value, at, parentIndex, action) => {
    const written = canonical(value, at);
    // The model gets its own frozen copy: a step that writes into the state it was given fails instead of changing a
    // state that was already checked.
    const state = freeze(JSON.parse(written));
    const known = index.get(written);
    if (known !== undefined) return { i: known, state };
    const i = states.push(state) - 1;
    index.set(written, i);
    parent.push(parentIndex);
    via.push(action);
    ended.push(spec.done === null ? false : judge('done', spec.done, state));
    for (const [name, rule] of rules) if (!violations.has(name) && !judge(`決まり「${name}」`, rule, state)) violate(name, i);
    for (const [name, seen] of reach) if (!reached.has(name) && judge(`reach「${name}」`, seen, state)) reached.add(name);
    return { i, state };
  };
  const finished = () => targets && targets.every((name) => violations.has(name));
  try {
    if (!Array.isArray(design.initial) || !design.initial.length) throw new ModelError('initial（始まりの状態）は、1 つ以上の配列で渡します');
    design.initial.forEach((state, i) => visit(state, `initial[${i}]`, -1, undefined));
    let at = 0;
    for (; at < states.length && !finished(); at += 1) {
      if (states.length > maxStates) { result.limit = `${maxStates.toLocaleString('en-US')} 状態で打ち切り`; break; }
      if (Date.now() > deadline) { result.limit = '時間の上限で打ち切り'; break; }
      const state = states[at];
      const actions = call('actions', design.actions, state);
      if (!Array.isArray(actions)) throw new ModelError('actions は、できる操作の配列を返します');
      if (!actions.length && !ended[at] && builtin.includes(STUCK)) violate(STUCK, at);
      for (const given of actions) {
        const label = show(given);
        const action = typeof given === 'string' ? given : freeze(JSON.parse(label));
        const next = visit(call(`step（${label}）`, design.step, state, action), `step（${label}）の結果`, at, label);
        result.transitions += 1;
        from.push(at);
        to.push(next.i);
        by.push(label);
        for (const [name, rule] of stepRules) {
          if (!violations.has(name) && !judge(`決まり「${name}」`, rule, state, action, next.state)) violate(name, at, label, next.state);
        }
      }
    }
    result.complete = !result.limit && at === states.length;
  } catch (error) {
    if (!(error instanceof ModelError)) throw error;
    result.fault = error.message;
  }
  result.states = states.length;
  if (result.fault || !builtin.length) return result;

  // Every state, grouped by where its steps start.
  const first = new Int32Array(states.length + 1);
  for (const i of from) first[i + 1] += 1;
  for (let i = 0; i < states.length; i += 1) first[i + 1] += first[i];
  // (from is in ascending order already: states are expanded in the order they were found.)

  if (result.complete) {
    const into = Array.from({ length: states.length }, () => []);
    for (let e = 0; e < from.length; e += 1) into[to[e]].push(from[e]);
    const can = new Uint8Array(states.length);
    const work = [];
    ended.forEach((yes, i) => { if (yes) { can[i] = 1; work.push(i); } });
    while (work.length) for (const p of into[work.pop()]) if (!can[p]) { can[p] = 1; work.push(p); }
    const lost = can.indexOf(0);
    if (lost !== -1) violate(FINISH, lost);
  }

  if (builtin.includes(ENDLESS)) {
    // Drop every state whose steps all lead to the end or to dropped states; what is left can go on for ever. A state
    // that was not expanded (the search was cut off) has no steps here and is dropped too: a loop found is a real one.
    const left = new Int32Array(states.length);
    const into = Array.from({ length: states.length }, () => []);
    for (let e = 0; e < from.length; e += 1) {
      if (ended[from[e]] || ended[to[e]]) continue;
      left[from[e]] += 1;
      into[to[e]].push(from[e]);
    }
    const dropped = new Uint8Array(states.length);
    const work = [];
    for (let i = 0; i < states.length; i += 1) if (!left[i]) { dropped[i] = 1; work.push(i); }
    while (work.length) for (const p of into[work.pop()]) { left[p] -= 1; if (!left[p]) { dropped[p] = 1; work.push(p); } }
    const start = dropped.indexOf(0);
    if (start !== -1) {
      const steps = stepsTo(start);
      const seen = new Set([start]);
      for (let at = start; ;) {
        let next = -1;
        for (let e = first[at]; e < first[at + 1]; e += 1) if (!dropped[to[e]] && !ended[to[e]]) { next = to[e]; steps.push(by[e]); break; }
        at = next;
        if (seen.has(at)) { violations.set(ENDLESS, { steps: [...steps, '（同じ状態に戻る）'], state: canonical(states[at]) }); break; }
        seen.add(at);
      }
    }
  }
  return result;
}

function runExplore(spec, options) {
  const parts = check(spec);
  const main = search(spec, parts, parts.design, options);
  const problems = main.fault ? [main.fault] : [];
  if (main.complete) for (const name of parts.reach.keys()) if (!main.reached.has(name)) problems.push(`届くはずの状態に届きません: ${name}`);
  const teeth = new Map(parts.ruleNames.map((name) => [name, []]));
  const undecided = new Map();
  // After a fault the broken designs would only repeat it (they share the functions); after a cut-off no rule can pass.
  if (main.complete) {
    for (const item of spec.broken) {
      const design = { ...parts.design };
      for (const key of REPLACEABLE) if (item[key] !== undefined) design[key] = key === 'initial' ? item[key] : fn(item[key], `broken「${item.name}」の ${key}`);
      const run = search(spec, parts, design, { ...options, targets: item.breaks });
      if (run.fault) problems.push(`broken「${item.name}」: ${run.fault}`);
      for (const rule of item.breaks) {
        if (run.violations.has(rule)) teeth.get(rule).push(item.name);
        else if (run.limit) undecided.set(rule, cutOff(item.name, run.limit));
        else if (!run.fault) problems.push(`broken「${item.name}」で「${rule}」が破れません`);
      }
    }
  }
  const rules = parts.ruleNames.map((name) => {
    const found = main.violations.get(name);
    if (found) return { name, verdict: 'violated', steps: found.steps, state: found.state, teeth: teeth.get(name) };
    // Cut off: what was not violated so far says nothing about the rest.
    if (!main.complete) return { name, verdict: 'unknown', detail: main.limit, teeth: teeth.get(name) };
    if (undecided.has(name)) return { name, verdict: 'unknown', detail: undecided.get(name), teeth: teeth.get(name) };
    return { name, verdict: 'bounded', teeth: teeth.get(name) };
  });
  const notes = spec.done === null ? [`終わりが無い設計として、止まったままになるか・最後まで行けるかは調べていません（理由: ${spec.noEnd}）`] : [];
  return { rules, problems, notes, covered: main.states, measure: `${main.states.toLocaleString('en-US')} 状態・${main.transitions.toLocaleString('en-US')} 手` };
}

module.exports = { runExplore, STUCK, FINISH, ENDLESS };
