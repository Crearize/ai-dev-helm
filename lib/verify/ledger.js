'use strict';

// 3.11.0 (#270): how far the check of a product's existing features has come. Read from the ledger every time - a mark
// kept elsewhere would go on saying "done" after the ledger is gone. Anything not understood counts as not finished.

const fs = require('node:fs');
const path = require('node:path');

const LEDGER = 'documents/development/formal-verification-ledger.md';
const COLUMNS = ['対象', '守る決まりと出典', '判定', '範囲', '調べていないこと', '調べた日とコミット', 'Issue'];
const VERDICT = /^(?:証明|範囲内で違反なし|違反|(?:未確認|対象なし)(?:（\s*[^）\s].*）|\(\s*[^)\s].*\)))$/;
// The date and the commit, and nothing else: "まだ（2026-12-31 abc1234 の時点で API まで）" is not finished.
const LISTED = /^[-*] 洗い出し完了[:：]\s*\d{4}-\d{2}-\d{2}[\s（(、,`]+[0-9a-f]{7,40}[`）)]*\s*$/;
const BAR = /(?<!\\)\|/;
const RULE = /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*(?::?-+:?\s*)?$/;

const cells = (line) => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(BAR).map((cell) => cell.trim());
const plain = (cell) => cell.replace(/^[*_`]+|[*_`]+$/g, '').trim();

function whyOpen(row, like) {
  if (like) return 'the columns are not those of the template';
  if (row.length !== COLUMNS.length) return `${row.length} columns, not ${COLUMNS.length} (a | inside a cell is written \\|)`;
  if (!row[0]) return 'the first column is empty';
  return VERDICT.test(plain(row[2])) ? '' : "the verdict is not one of the words in the ledger's comment";
}

/** { state: 'none' | 'partial' | 'done', rows, open } - `open`: { line, why } of each row that is not finished. */
function readLedger(text) {
  // A comment goes, its line breaks stay: the line numbers are those of the file.
  const lines = String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, '')).split('\n');
  const open = [];
  let rows = 0;
  // Every table with these columns, and rows an empty line has cut off from theirs: a row left unread would say "done".
  // So would a table that only looks like one (a column more, less or renamed): its rows count as not finished.
  let table = '';
  let inside = false; // the line before belongs to a table
  lines.forEach((line, i) => {
    if (RULE.test(line)) return;
    const row = cells(line);
    const head = !inside && RULE.test(lines[i + 1] || '');
    // Without a bar at its start, a line on its own is a sentence with a bar in it - unless it has a table's width.
    inside = BAR.test(line) && (inside || head || line.trim().startsWith('|') || row.length >= COLUMNS.length);
    if (!inside) return;
    if (head) {
      const like = row.length === COLUMNS.length || row.some((cell) => ['対象', '判定'].includes(plain(cell)));
      table = row.join('|') === COLUMNS.join('|') ? 'ours' : like ? 'like' : '';
    } else if (table) {
      rows += 1;
      const why = whyOpen(row, table === 'like');
      if (why) open.push({ line: i + 1, why });
    }
  });
  const listed = lines.some((line) => LISTED.test(line));
  return { state: rows && listed && !open.length ? 'done' : rows || listed ? 'partial' : 'none', rows, open };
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
  let how = 'not started';
  if (found.state === 'partial') {
    const [first] = found.open;
    if (first) how = `${found.open.length} of ${found.rows} row(s) cannot be read as finished: line ${first.line}, ${first.why}`;
    else how = found.rows ? '"洗い出し完了" has to hold a date and a commit, and nothing else' : 'no row yet';
  }
  return `The existing features are not checked yet (${how}): follow the formal-verification skill, references/existing-features.md, and record it in ${LEDGER}`;
}

module.exports = { LEDGER, COLUMNS, readLedger, ledgerNotice };
