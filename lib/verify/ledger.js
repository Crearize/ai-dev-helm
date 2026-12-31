'use strict';

// 3.11.0 (#270): how far the check of a product's existing features has come. Read from the ledger every time - a mark
// kept elsewhere would go on saying "done" after the ledger is gone. Anything not understood counts as not finished.

const fs = require('node:fs');
const path = require('node:path');

const LEDGER = 'documents/development/formal-verification-ledger.md';
const COLUMNS = ['対象', '守る決まりと出典', '判定', '範囲', '調べていないこと', '調べた日とコミット', 'Issue'];
const VERDICT = /^(?:証明|範囲内で違反なし|違反|未確認（[^）].*）|対象なし（[^）].*）)$/;
const LISTED = /^- 洗い出し完了:.*\d{4}-\d{2}-\d{2}.*\b[0-9a-f]{7,40}\b/;
const RULE = /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/;

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim());

/** { state: 'none' | 'partial' | 'done', rows, open } - `open`: rows without a verdict. */
function readLedger(text) {
  const lines = String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const rows = [];
  // Every table with these columns, and rows an empty line has cut off from theirs: a row left unread would say "done".
  let ours = false;
  lines.forEach((line, i) => {
    if (!line.trim().startsWith('|') || RULE.test(line)) return;
    if (RULE.test(lines[i + 1] || '')) ours = cells(line).join('|') === COLUMNS.join('|');
    else if (ours) rows.push(cells(line));
  });
  const open = rows.filter((row) => row.length !== COLUMNS.length || !row[0] || !VERDICT.test(row[2])).length;
  const listed = lines.some((line) => LISTED.test(line));
  return { state: rows.length && listed && !open ? 'done' : rows.length || listed ? 'partial' : 'none', rows: rows.length, open };
}

/** One line for `upgrade` while the check is not finished, or ''. */
function ledgerNotice(projectDir) {
  let found;
  try {
    found = readLedger(fs.readFileSync(path.join(projectDir, ...LEDGER.split('/')), 'utf8'));
  } catch {
    found = { state: 'none' };
  }
  if (found.state === 'done') return '';
  const how = found.state === 'none' ? 'not started' : found.open ? `${found.open} of ${found.rows} row(s) have no verdict` : 'the list of features is not marked complete, or is empty';
  return `The existing features are not checked yet (${how}): follow the formal-verification skill, references/existing-features.md, and record it in ${LEDGER}`;
}

module.exports = { LEDGER, COLUMNS, readLedger, ledgerNotice };
