'use strict';

// 3.11.0 (#270): the result of one model file, as text for the screen and as Markdown to copy into the design.

const { LABELS } = require('./verdict');

const VERDICT_OF_CODE = { 0: '合格', 1: '違反あり', 2: '合格ではない（未確認か、検査の誤り）' };

const where = (rule) => [
  ...(rule.detail ? [rule.detail] : []),
  ...(rule.example ? [`例: ${rule.example}`] : []),
  ...(rule.steps ? [`手順: ${rule.steps.length ? rule.steps.join(' → ') : '（始まりの状態）'}`, `そのときの状態: ${rule.state}`] : []),
];

function toText(file) {
  const lines = [`■ ${file.model}: ${VERDICT_OF_CODE[file.code]}（${(file.ms / 1000).toFixed(1)} 秒）`];
  for (const problem of file.problems) lines.push(`  ! ${problem}`);
  for (const call of file.calls) {
    lines.push(`  [${call.kind}] ${call.name}${call.measure ? `（${call.measure}）` : ''}`);
    for (const rule of call.rules) {
      lines.push(`    ${LABELS[rule.verdict]}: ${rule.name}`);
      for (const line of where(rule)) lines.push(`      ${line}`);
    }
    for (const problem of call.problems) lines.push(`    ! ${problem}`);
    for (const note of call.notes || []) lines.push(`    注: ${note}`);
  }
  return lines.join('\n');
}

const cell = (value) => String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

function toMarkdown(file) {
  const lines = [`# 設計の検査: ${file.model}`, '', `- 結果: **${VERDICT_OF_CODE[file.code]}**`, `- 模型の SHA-256: \`${file.sha256}\``, `- ai-dev-helm ${file.version}、${(file.ms / 1000).toFixed(1)} 秒`];
  for (const problem of file.problems) lines.push(`- 検査の誤り: ${problem}`);
  for (const call of file.calls) {
    lines.push('', `## ${call.name}`, '', `- 方法: \`${call.kind}\`${call.measure ? `（${call.measure}）` : ''}`);
    if (call.scope) lines.push(`- 調べた範囲: ${call.scope}`);
    if (call.notCovered) lines.push(`- 調べていないこと: ${call.notCovered}`);
    for (const problem of call.problems) lines.push(`- 検査の誤り: ${problem}`);
    for (const note of call.notes || []) lines.push(`- 注: ${note}`);
    if (!call.rules.length) continue;
    lines.push('', '| 守る決まり | 判定 | 違反の手順・値 | 破れることを確かめた、わざと壊した設計 |', '|---|---|---|---|');
    for (const rule of call.rules) lines.push(`| ${cell(rule.name)} | ${LABELS[rule.verdict]} | ${cell(where(rule).join('。')) || '-'} | ${cell((rule.teeth || []).join('、')) || '-'} |`);
  }
  return `${lines.join('\n')}\n`;
}

module.exports = { toText, toMarkdown, VERDICT_OF_CODE };
