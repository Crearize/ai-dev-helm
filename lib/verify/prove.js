'use strict';

// 3.11.0 (#270): `prove` (a claim about every value) and `compatible` (rules that can all be kept at once). Both ask Z3
// for a counterexample: "none exists" is the proof.

const { ModelError, isObject, onlyKeys, text, fn, brokenDesigns } = require('./state');
const { cutOff } = require('./verdict');

/** Z3 gave no answer (time, or a kind of formula it does not decide). */
class Undecided extends Error {}

// A JavaScript boolean here is a comparison written with === or >, which is false for any two Z3 terms: taken as a
// formula it would prove everything.
function formula(z3, value, at) {
  if (!z3.isBool(value)) throw new ModelError(`${at} は Z3 の式で書きます（例: x.ge(0)。JavaScript の比較や真偽は使えません）`);
  return value;
}

function formulas(z3, value, at) {
  if (!isObject(value) || !Object.keys(value).length) throw new ModelError(`${at} を「名前: 式」で 1 つ以上書いてください`);
  return Object.entries(value).map(([name, f]) => [name, formula(z3, f, `${at}「${name}」`)]);
}

function assumptions(z3, value) {
  if (!Array.isArray(value)) throw new ModelError('assume（前提）を配列で書いてください。前提が無ければ [] と書きます');
  return value.map((f, i) => formula(z3, f, `assume[${i}]`));
}

/** The values that satisfy every formula, as text; null when there are none. */
async function find(z3, deadline, ...claims) {
  const left = deadline - Date.now();
  if (left <= 0) throw new Undecided('時間の上限で打ち切り');
  const solver = new z3.Solver();
  // Half of what is left, so one hard question does not take the time of those after it.
  solver.set('timeout', Math.ceil(left / 2));
  solver.add(...claims);
  const answer = await solver.check();
  if (answer === 'unsat') return null;
  if (answer !== 'sat') throw new Undecided(`Z3 が判定できません（${solver.reasonUnknown() || '理由は不明'}）`);
  const model = solver.model();
  // Names with "!" are Z3's own (made for quantifiers), not the model's.
  const values = model.decls().filter((d) => d.arity() === 0 && !String(d.name()).includes('!')).map((d) => `${d.name()} = ${model.get(d)}`);
  return values.sort().join(', ') || '（どの値でも）';
}

/**
 * The first violation the questions find. One that Z3 cannot decide does not hide a violation another one finds; with
 * no violation it leaves the whole undecided.
 */
async function firstViolation(questions) {
  let undecided = null;
  for (const question of questions) {
    try {
      const found = await question();
      if (found) return found;
    } catch (error) {
      if (!(error instanceof Undecided)) throw error;
      undecided ||= error;
    }
  }
  if (undecided) throw undecided;
  return null;
}

/** For what only adds a remark: not decided is the same as nothing to say. */
async function ifDecided(question) {
  try {
    return await question();
  } catch (error) {
    if (error instanceof Undecided) return undefined;
    throw error;
  }
}

// ----- prove -----

const PROVE = ['assume', 'cases', 'claim'];

function violationOfClaim(z3, deadline, { assume, cases, claim }) {
  const gap = async () => {
    const example = await find(z3, deadline, ...assume, z3.Not(z3.Or(...cases.map(([, f]) => f))));
    return example && `場合分けに当てはまらない値があります: ${example}`;
  };
  const failure = ([name, f]) => async () => {
    const example = await find(z3, deadline, ...assume, ...(f ? [f] : []), z3.Not(claim));
    return example && `${name ? `場合「${name}」で成り立ちません` : '成り立ちません'}: ${example}`;
  };
  return firstViolation([...(cases ? [gap] : []), ...(cases || [['', null]]).map(failure)]);
}

async function remarks(z3, deadline, { assume, cases }) {
  const notes = [];
  for (const [i, [name, f]] of (cases || []).entries()) {
    if (await ifDecided(() => find(z3, deadline, ...assume, f)) === null) notes.push(`場合「${name}」に当てはまる値はありません`);
    for (const [other, g] of cases.slice(i + 1)) {
      const both = await ifDecided(() => find(z3, deadline, ...assume, f, g));
      if (both) notes.push(`場合「${name}」と「${other}」は重なります: ${both}`);
    }
  }
  return notes;
}

async function evaluateProve(z3, given, deadline) {
  onlyKeys(given, [...PROVE, 'noCases', 'broken'], 'model の結果');
  if (given.cases === undefined) text(given.noCases, 'cases（場合分け）か noCases（場合分けが要らない理由）');
  else if (given.noCases !== undefined) throw new ModelError('noCases は cases が無いときだけ書きます');
  const read = (spec, at) => ({
    assume: assumptions(z3, spec.assume),
    cases: spec.cases === undefined ? null : formulas(z3, spec.cases, `${at}cases`),
    claim: formula(z3, spec.claim, `${at}claim`),
  });
  const main = read(given, '');
  brokenDesigns(given.broken, { replaceable: PROVE, ruleNames: [], needsBreaks: false });
  if (!await find(z3, deadline, ...main.assume)) throw new ModelError('assume（前提）どうしが矛盾していて、当てはまる値がありません');
  return { main, read: (item) => read({ ...given, ...item }, `broken「${item.name}」の `), broken: given.broken, violation: violationOfClaim, remarks, measure: main.cases ? `場合 ${main.cases.length} 通り` : `場合分けなし（${given.noCases}）` };
}

// ----- compatible -----

const COMPATIBLE = ['rules', 'situations'];

// A conflict: values a situation allows for which no choice of the outcomes keeps every rule.
function violationOfRules(z3, deadline, { assume, outcomes, rules, situations }) {
  const conflict = (situation, kept) => find(z3, deadline, ...assume, situation,
    z3.ForAll(outcomes, z3.Not(z3.And(...assume, situation, ...kept.map(([, f]) => f)))));
  return firstViolation(situations.map(([name, situation]) => async () => {
    let example = await conflict(situation, rules);
    if (!example) return null;
    let kept = rules;
    for (const rule of rules) {
      const fewer = kept.filter((r) => r !== rule);
      if (!fewer.length) continue;
      const still = await ifDecided(() => conflict(situation, fewer));
      if (still) { kept = fewer; example = still; }
    }
    return `場面「${name}」で、${kept.map(([r]) => `「${r}」`).join('と')}を同時に守れる結果がありません: ${example}`;
  }));
}

async function evaluateCompatible(z3, given, deadline) {
  onlyKeys(given, ['assume', 'outcomes', ...COMPATIBLE, 'broken'], 'model の結果');
  if (!Array.isArray(given.outcomes) || !given.outcomes.length || !given.outcomes.every((v) => z3.isConst(v))) {
    throw new ModelError('outcomes に、設計が決める結果の変数を配列で書いてください（例: [編集できる]）。ほかの変数は、起こり得る条件として全部の値を調べます');
  }
  const assume = assumptions(z3, given.assume);
  const read = (spec, at) => ({ assume, outcomes: given.outcomes, rules: formulas(z3, spec.rules, `${at}rules`), situations: formulas(z3, spec.situations, `${at}situations`) });
  const main = read(given, '');
  brokenDesigns(given.broken, { replaceable: COMPATIBLE, ruleNames: [], needsBreaks: false });
  for (const [name, f] of main.situations) if (!await find(z3, deadline, ...assume, f)) throw new ModelError(`場面「${name}」は、前提に合う値が無く、起こり得ません`);
  return { main, read: (item) => read({ ...given, ...item }, `broken「${item.name}」の `), broken: given.broken, violation: violationOfRules, remarks: async () => [], measure: `決まり ${main.rules.length}・場面 ${main.situations.length}` };
}

// ----- both -----

const KINDS = {
  prove: { evaluate: evaluateProve, rule: '成り立つ' },
  compatible: { evaluate: evaluateCompatible, rule: '同時に守れる' },
};

function check(kind, spec) {
  onlyKeys(spec, ['name', 'notCovered', 'model'], kind);
  text(spec.name, 'name');
  text(spec.notCovered, 'notCovered（調べていないこと）');
  fn(spec.model, 'model');
}

/** `loadZ3` resolves to a Z3 context, or rejects with the reason it could not be had. */
async function runWithZ3(kind, spec, { deadline, loadZ3 }) {
  check(kind, spec);
  const { evaluate, rule: name } = KINDS[kind];
  const only = (rule, rest = {}) => ({ rules: [{ name, teeth: [], ...rule }], problems: [], covered: null, measure: '', notes: [], ...rest });
  let z3;
  try {
    z3 = await loadZ3();
  } catch (error) {
    return only({ verdict: 'unknown', detail: `Z3 を使えません: ${error.message}` });
  }
  // The time Z3 took to be fetched the first time is not the model's.
  const until = typeof deadline === 'function' ? deadline() : deadline;
  let parts;
  let example;
  try {
    let given;
    try {
      given = await spec.model(z3);
    } catch (error) {
      throw new ModelError(`model の中で例外が起きました: ${error && error.message ? error.message : error}`);
    }
    parts = await evaluate(z3, given, until);
    example = await parts.violation(z3, until, parts.main);
  } catch (error) {
    if (error instanceof Undecided) return only({ verdict: 'unknown', detail: error.message }, parts ? { measure: parts.measure } : {});
    if (error instanceof ModelError) return only({ verdict: 'error' }, { problems: [error.message] });
    throw error;
  }
  const problems = [];
  const teeth = [];
  let undecided = '';
  for (const item of parts.broken) {
    try {
      if (await parts.violation(z3, until, parts.read(item))) teeth.push(item.name);
      else problems.push(`broken「${item.name}」で違反が出ません`);
    } catch (error) {
      if (error instanceof Undecided) undecided = cutOff(item.name, error.message);
      else if (error instanceof ModelError) problems.push(`broken「${item.name}」: ${error.message}`);
      else throw error;
    }
  }
  const notes = await parts.remarks(z3, until, parts.main);
  const verdict = example ? { verdict: 'violated', example } : undecided ? { verdict: 'unknown', detail: undecided } : { verdict: 'proved' };
  return only({ ...verdict, teeth }, { problems, measure: parts.measure, notes });
}

module.exports = { runWithZ3, KINDS };
