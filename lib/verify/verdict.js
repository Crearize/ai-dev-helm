'use strict';

// 3.11.0 (#270): the verdicts and what they add up to. A violation, a rule that could not be judged and a check that
// proved nothing must never come out as a pass; every step here takes the worse side.

const LABELS = {
  proved: '証明',
  bounded: '範囲内で違反なし',
  violated: '違反',
  unknown: '未確認',
  error: '検査の誤り',
};
const PASS = new Set(['proved', 'bounded']);

/**
 * A call's verdicts after its own checks: when one of them failed (a broken design that breaks nothing, a state that
 * should be reachable and is not, nothing to check), no rule of the call may be quoted as holding.
 */
function settle(result) {
  const rules = (result.rules || []).map((rule) => {
    if (rule.verdict === 'violated') return rule;
    if ((result.problems || []).length) return { ...rule, verdict: 'error' };
    if (PASS.has(rule.verdict) && !(rule.teeth || []).length) return { ...rule, verdict: 'error', detail: 'わざと壊した設計で破れることを確かめていません' };
    return rule;
  });
  return { ...result, rules };
}

/** Why a rule is undecided when one of its broken designs was not searched to its end (time, number of states). */
const cutOff = (broken, reason) => `わざと壊した設計「${broken}」を調べ切れません（${reason}）`;

const worst = (codes) => (codes.includes(1) ? 1 : codes.length === 0 || codes.some((code) => code !== 0) ? 2 : 0);
const ruleCode = (rule) => (rule.verdict === 'violated' ? 1 : PASS.has(rule.verdict) && (rule.teeth || []).length ? 0 : 2);
function callCode(call) {
  const codes = (call.rules || []).map(ruleCode);
  if ((call.problems || []).length || call.covered === 0) codes.push(2);
  return worst(codes);
}
function fileCode(file) {
  const codes = (file.calls || []).map(callCode);
  if ((file.problems || []).length) codes.push(2);
  return worst(codes);
}

/** 1 = a violation, 0 = every rule holds and every check of the check passed, 2 = anything else. */
const exitCode = (files) => worst(files.map(fileCode));

module.exports = { LABELS, settle, cutOff, callCode, fileCode, exitCode };
