'use strict';

// #270: a pass (0) must be impossible once anything is wrong. The expected value is not the rule's formula written
// again: a good run gets one or more defects, and only "a violation gives 1, any other defect gives 2" is asked.

const { settle, exitCode } = require('./verdict');

const good = () => [
  { problems: [], calls: [{ problems: [], covered: 9, rules: [{ name: 'a', verdict: 'bounded', teeth: ['x'] }, { name: 'built in', verdict: 'bounded', teeth: ['x'] }] }] },
  { problems: [], calls: [{ problems: [], covered: 4, rules: [{ name: 'b', verdict: 'bounded', teeth: ['x'] }] }, { problems: [], covered: null, rules: [{ name: 'c', verdict: 'proved', teeth: ['x'] }] }] },
];
const DEFECTS = {
  violation: (r) => { r[0].calls[0].rules[0].verdict = 'violated'; },
  'violation of a built-in rule': (r) => { r[0].calls[0].rules[1].verdict = 'violated'; },
  undecided: (r) => { r[1].calls[1].rules[0].verdict = 'unknown'; },
  'mistake in the model': (r) => { r[1].calls[1].rules[0].verdict = 'error'; },
  'a verdict nobody knows': (r) => { r[1].calls[0].rules[0].verdict = 'fine'; },
  'no broken design for a rule': (r) => { r[0].calls[0].rules[0].teeth = []; },
  'no broken design for a built-in rule': (r) => { delete r[0].calls[0].rules[1].teeth; },
  'nothing enumerated': (r) => { r[1].calls[0].covered = 0; },
  'a failed check of the check': (r) => { r[1].calls[0].problems = ['reach']; },
  'a call without rules': (r) => { r[1].calls[1].rules = []; },
  'an empty model': (r) => { r.push({ problems: [], calls: [] }); },
  'a model that crashed': (r) => { r[1].problems = ['crash']; },
};
const VIOLATIONS = ['violation', 'violation of a built-in rule'];

describe('verdicts', () => {
  it('no combination of defects passes, and a violation is always reported as one', () => {
    const names = Object.keys(DEFECTS);
    const wrong = [];
    for (let bits = 0; bits < 2 ** names.length; bits += 1) {
      const set = names.filter((_, i) => bits & (1 << i));
      const run = good();
      for (const name of set) DEFECTS[name](run);
      const expected = !set.length ? 0 : set.some((name) => VIOLATIONS.includes(name)) ? 1 : 2;
      for (const files of [run, run.map((file) => ({ ...file, calls: file.calls.map(settle) }))]) if (exitCode(files) !== expected) wrong.push(`${set.join(' + ')}: ${exitCode(files)}`);
    }
    expect(wrong).toEqual([]);
  });

  it('no model at all is not a pass', () => {
    expect(exitCode([])).toBe(2);
  });

  it('a rule is not quoted as holding when a check of its call failed, but a violation stays one', () => {
    const { rules } = settle({ problems: ['reach'], rules: [{ name: 'a', verdict: 'bounded', teeth: ['x'] }, { name: 'b', verdict: 'violated', teeth: [] }, { name: 'c', verdict: 'unknown', teeth: [] }] });
    expect(rules.map((r) => r.verdict)).toEqual(['error', 'violated', 'error']);
  });
});
