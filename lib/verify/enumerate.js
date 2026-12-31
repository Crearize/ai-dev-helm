'use strict';

// 3.11.0 (#270): `enumerate` - every combination (role x operation x state, shapes of linked data) checked one by one.

const { ModelError, canonical, freeze, onlyKeys, text, functions, call, judge, brokenDesigns } = require('./state');
const { cutOff } = require('./verdict');

const KEYS = ['name', 'scope', 'notCovered', 'cases', 'rules', 'reach', 'broken'];

function check(spec) {
  onlyKeys(spec, KEYS, 'enumerate');
  text(spec.name, 'name');
  text(spec.scope, 'scope（調べた範囲）');
  text(spec.notCovered, 'notCovered（調べていないこと）');
  const rules = functions(spec.rules, 'rules');
  const reach = functions(spec.reach, 'reach（現れるはずの組み合わせ）');
  brokenDesigns(spec.broken, { replaceable: ['cases'], ruleNames: [...rules.keys()] });
  return { rules, reach };
}

function* iterate(cases) {
  const source = typeof cases === 'function' ? call('cases', cases) : cases;
  if (source === null || typeof source !== 'object' || typeof source[Symbol.iterator] !== 'function') throw new ModelError('cases は、組み合わせの配列かジェネレーターで渡します');
  const iterator = source[Symbol.iterator]();
  for (;;) {
    const step = call('cases', () => iterator.next());
    if (step.done) return;
    yield step.value;
  }
}

function search({ rules, reach }, cases, { maxStates, deadline, targets }) {
  const violations = new Map();
  const reached = new Set();
  const result = { count: 0, limit: '', violations, reached, fault: '' };
  try {
    for (const given of iterate(cases)) {
      if (result.count >= maxStates) { result.limit = `${maxStates.toLocaleString('en-US')} 通りで打ち切り`; break; }
      if (Date.now() > deadline) { result.limit = '時間の上限で打ち切り'; break; }
      result.count += 1;
      const written = canonical(given, '組み合わせ');
      const item = freeze(JSON.parse(written));
      for (const [name, rule] of rules) if (!violations.has(name) && !judge(`決まり「${name}」`, rule, item)) violations.set(name, written);
      for (const [name, seen] of reach) if (!reached.has(name) && judge(`reach「${name}」`, seen, item)) reached.add(name);
      if (targets && targets.every((name) => violations.has(name))) break;
    }
  } catch (error) {
    if (!(error instanceof ModelError)) throw error;
    result.fault = error.message;
  }
  return result;
}

function runEnumerate(spec, options) {
  const parts = check(spec);
  const main = search(parts, spec.cases, options);
  const problems = main.fault ? [main.fault] : [];
  const complete = !main.fault && !main.limit;
  if (complete && main.count === 0) problems.push('組み合わせが 0 件です');
  if (complete && main.count) for (const name of parts.reach.keys()) if (!main.reached.has(name)) problems.push(`現れるはずの組み合わせがありません: ${name}`);
  const teeth = new Map([...parts.rules.keys()].map((name) => [name, []]));
  const undecided = new Map();
  if (complete) {
    for (const item of spec.broken) {
      const run = search(parts, item.cases, { ...options, targets: item.breaks });
      if (run.fault) problems.push(`broken「${item.name}」: ${run.fault}`);
      for (const rule of item.breaks) {
        if (run.violations.has(rule)) teeth.get(rule).push(item.name);
        else if (run.limit) undecided.set(rule, cutOff(item.name, run.limit));
        else if (!run.fault) problems.push(`broken「${item.name}」で「${rule}」が破れません`);
      }
    }
  }
  const rules = [...parts.rules.keys()].map((name) => {
    if (main.violations.has(name)) return { name, verdict: 'violated', example: main.violations.get(name), teeth: teeth.get(name) };
    if (!complete) return { name, verdict: 'unknown', detail: main.limit, teeth: teeth.get(name) };
    if (undecided.has(name)) return { name, verdict: 'unknown', detail: undecided.get(name), teeth: teeth.get(name) };
    return { name, verdict: 'bounded', teeth: teeth.get(name) };
  });
  return { rules, problems, covered: main.count, measure: `${main.count.toLocaleString('en-US')} 通り` };
}

module.exports = { runEnumerate };
