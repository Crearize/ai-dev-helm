'use strict';

// #270: whether the existing features were all checked is read from the ledger. Saying "done" too early is the failure
// that matters: nothing would ask for the rest again.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { LEDGER, COLUMNS, readLedger, ledgerNotice } = require('./ledger');

const ROOT = path.resolve(__dirname, '..', '..');
const TEMPLATE = fs.readFileSync(path.join(ROOT, 'templates', 'formal-verification-ledger.md.template'), 'utf8').replaceAll('\r\n', '\n');
const row = (verdict, target = '返金') => `| ${target} | 支払額を超えない（要件 3.2） | ${verdict} | 全額 | 外貨 | 2026-12-31 abc1234 | #12 |`;
const ledger = (rows, listed = '2026-12-31 abc1234') => `${TEMPLATE.replace('洗い出し完了: まだ', `洗い出し完了: ${listed}`)}${rows.map((r) => `${r}\n`).join('')}`;

describe('the ledger of existing features', () => {
  it('is not started as it is shipped', () => {
    expect(TEMPLATE).toContain(`| ${COLUMNS.join(' | ')} |`);
    expect(readLedger(TEMPLATE)).toMatchObject({ state: 'none', rows: 0, open: [] });
  });

  it('is done when the list is marked complete and every row has a verdict', () => {
    const rows = ['証明', '範囲内で違反なし', '違反', '未確認（Z3 が判定できない）', '対象なし（画面・API・定期処理）'].map((v) => row(v));
    expect(readLedger(ledger(rows))).toEqual({ state: 'done', rows: 5, open: [] });
    // As a formatter or another keyboard writes the same thing.
    expect(readLedger(ledger([row('未確認(Z3 が判定できない)'), row('**証明**')])).state).toBe('done');
    expect(readLedger(ledger([row('証明')]).replace('- 洗い出し完了: ', '* 洗い出し完了：')).state).toBe('done');
    expect(readLedger(ledger([row('証明')], '2026-12-31（`abc1234`）')).state).toBe('done');
    expect(readLedger(`\uFEFF${ledger(rows).replaceAll('\n', '\r\n')}\r\n## あとがき\r\n\r\n| 別の表 |\r\n|---|\r\n| x |\r\n`).state).toBe('done');
    expect(readLedger(ledger([row('証明', '返金 \\| 取消')])).state).toBe('done');
  });

  it.each([
    ['no row', ledger([])],
    ['a list not marked complete', ledger([row('証明')], 'まだ')],
    ['a mark without the commit', ledger([row('証明')], '2026-12-31')],
    ['an empty verdict', ledger([row('証明'), row('')])],
    ['a verdict left open', ledger([row('未定')])],
    ['a word that is no verdict', ledger([row('問題なし')])],
    ['undecided without a reason', ledger([row('未確認')])],
    ['nothing to check, without saying where it looked', ledger([row('対象なし')])],
    ['an empty reason', ledger([row('未確認（）')])],
    ['a row that lost a column', ledger(['| 返金 | 支払額を超えない | 証明 |'])],
    ['a row without a target', ledger([row('証明', '')])],
    ['a mark that stands only in a comment', ledger([row('証明')], 'まだ').replace('<!--\n', '<!--\n- 洗い出し完了: 2026-12-31 abc1234\n')],
    ['a row after an empty line', ledger([row('証明'), '', row('未定')])],
    ['a second table, one per kind of feature', ledger([row('証明'), '', '## 権限', '', `| ${COLUMNS.join(' | ')} |`, '|---|---|---|---|---|---|---|', row('')])],
    ['a mark that still says not yet', ledger([row('証明')], 'まだ（2026-12-31 abc1234 の時点で API まで）')],
    ['a mark with a note that it goes on', ledger([row('証明')], '2026-12-31 abc1234 時点で API まで')],
    ['a mark without the date', ledger([row('証明')], 'abc1234')],
    ['a mark in the middle of a sentence', ledger([row('証明')], 'まだ').replace('\n<!--', '\n書き方の例 - 洗い出し完了: 2026-12-31 abc1234\n\n<!--')],
    ['a word that holds a verdict', ledger([row('証明できず')])],
    ['a word that ends with a verdict', ledger([row('未証明')])],
    ['a doubt', ledger([row('違反の疑い')])],
    ['nothing to check, with an empty reason', ledger([row('対象なし（）')])],
    ['an indented row', ledger([row('証明'), `  ${row('未定')}`])],
    ['a row without the first bar', ledger([row('証明'), row('未定').slice(2)])],
    ['a second table with a column more', ledger([row('証明'), '', `| ${COLUMNS.join(' | ')} | 備考 |`, '|---|---|---|---|---|---|---|---|', `${row('未定')} x |`])],
    ['a second table with bold headings', ledger([row('証明'), '', `| ${COLUMNS.map((c) => `**${c}**`).join(' | ')} |`, '|---|---|---|---|---|---|---|', row('未定')])],
    ['a second table without the last column', ledger([row('証明'), '', `| ${COLUMNS.slice(0, 6).join(' | ')} |`, '|---|---|---|---|---|---|', '| 返金 | 決まり | 未定 | | | |'])],
    ['a second rule inside the table', ledger([row('証明'), row('未定'), '|---|---|---|---|---|---|---|', row('未定')])],
    ['one row without the first bar after an empty line', ledger([row('証明'), '', row('未定').slice(2)])],
    ['a second table with both names changed', ledger([row('証明'), '', '| 機能 | 決まり | 結果 | 範囲 | 残り | 日付 | Issue |', '|---|---|---|---|---|---|---|', row('未定')])],
    ['a second table with only the feature renamed', ledger([row('証明'), '', '| 機能 | 判定 |', '|---|---|', '| 返金 | 未定 |'])],
    ['a second table with only the verdict renamed', ledger([row('証明'), '', '| 対象 | 結果 |', '|---|---|', '| 返金 | 未定 |'])],
    ['a second table with headings in backquotes', ledger([row('証明'), '', '| `対象` | `判定` |', '|---|---|', '| 返金 | 未定 |'])],
    ['a second table without outer bars', ledger([row('証明'), '', '対象 | 判定', '--- | ---', '返金 | 未定'])],
    ['a reason of blanks', ledger([row('未確認（ ）')])],
    ['an empty reason in narrow brackets', ledger([row('未確認()')])],
    ['nothing to check, with a reason of blanks', ledger([row('対象なし( )')])],
    ['a commit too short to be one', ledger([row('証明')], '2026-12-31 abc')],
    ['columns that were renamed', ledger([row('証明')]).replace('| 判定 |', '| 結果 |')],
  ])('is not done with %s', (_name, text) => {
    expect(readLedger(text).state).not.toBe('done');
  });
});

describe('what stands next to the table', () => {
  it.each([
    ['sentences with a bar', ['', '調べ方: `a | b` を流した', '`c | d` も流した', '']],
    ['a table about something else', ['', '| 用語 | 意味 |', '|---|---|', '| 返金 | 支払いを戻す |']],
  ])('%s do not undo a finished ledger', (_name, after) => {
    expect(readLedger(ledger([row('証明'), ...after])).state).toBe('done');
  });

  it('a row ended by an escaped bar keeps it', () => {
    expect(readLedger(ledger([row('証明').replace(/ \|$/, ' \\|')])).open).toEqual([]);
  });
});

describe('upgrade tells while it is not finished', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-ledger-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  const cli = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'cli.js'), ...args], { cwd: dir, encoding: 'utf8' });

  it('says so without a ledger, and nothing once it is done', () => {
    expect(ledgerNotice(dir)).toMatch(/not started/);
    fs.mkdirSync(path.join(dir, path.dirname(LEDGER)), { recursive: true });
    fs.writeFileSync(path.join(dir, LEDGER), ledger([row('証明'), row('未定')]));
    // The line to look at, counted in the file as it is.
    const line = ledger([row('証明'), row('未定')]).split('\n').findIndex((l) => l.includes('未定 |')) + 1;
    expect(ledgerNotice(dir)).toContain(`1 of 2 row(s) cannot be read as finished: line ${line}`);
    // The first row to look at, and why it does not count.
    for (const [rows, listed, why] of [
      [[row('問題なし'), '| 返金 | 証明 |'], undefined, /2 of 2 .*the verdict is not one of the words/],
      [['| 返金 | 証明 |', row('未定')], undefined, /2 of 2 .*2 columns, not 7/],
      [[row('証明', '')], undefined, /the first column is empty/],
      [[row('証明'), '', '| 対象 | 判定 |', '|---|---|', '| 返金 | 証明 |'], undefined, /1 of 2 .*the columns are not those of the template/],
      [[row('証明')], 'まだ', /"洗い出し完了" has to hold a date and a commit/],
      [[], undefined, /no row yet/],
    ]) {
      fs.writeFileSync(path.join(dir, LEDGER), ledger(rows, listed));
      expect(ledgerNotice(dir)).toMatch(why);
    }
    fs.writeFileSync(path.join(dir, LEDGER), ledger([row('証明')]));
    expect(ledgerNotice(dir)).toBe('');
  });

  it('init puts the ledger in place and keeps one that is there; the notice does not change the exit code of --verify', () => {
    const init = cli('init', '--yes', '--project-name', 'p', '--tools', 'cursor', '--skills', 'all', '--stacks', 'nextjs-react');
    expect(init.status, init.stderr).toBe(0);
    expect(init.stdout).toContain('references/existing-features.md');
    expect(fs.readFileSync(path.join(dir, LEDGER), 'utf8').replaceAll('\r\n', '\n')).toBe(TEMPLATE);
    const verify = () => cli('upgrade', '--verify');
    const before = verify();
    expect(before.stdout).toMatch(/Design checks\n {2}The existing features are not checked yet \(not started\)/);
    fs.writeFileSync(path.join(dir, LEDGER), ledger([row('証明')]));
    const after = verify();
    expect(after.stdout).not.toContain('Design checks');
    expect(after.status).toBe(before.status);
    // The product's record is a seed: an upgrade never reports or replaces what was written into it.
    expect(after.stdout).not.toMatch(/NOT INSTALLED: documents\/development\/formal-verification-ledger/);
    expect(cli('init', '--yes', '--force', '--project-name', 'p', '--tools', 'cursor', '--skills', 'all', '--stacks', 'nextjs-react').status).toBe(0);
    expect(fs.readFileSync(path.join(dir, LEDGER), 'utf8')).toBe(ledger([row('証明')]));
    // The run that writes: it leaves a ledger with entries as it is, and says nothing about it...
    const written = cli('upgrade');
    expect(written.stdout).not.toContain('Design checks');
    expect(written.stdout).not.toContain('formal-verification-ledger');
    expect(fs.readFileSync(path.join(dir, LEDGER), 'utf8')).toBe(ledger([row('証明')]));
    // ...and puts one in place where there is none, which is when the check has not been done.
    fs.rmSync(path.join(dir, LEDGER));
    const seeded = cli('upgrade');
    expect(seeded.status, seeded.stderr).toBe(0);
    expect(seeded.stdout).toContain(`seed (created): ${LEDGER}`);
    expect(seeded.stdout).toMatch(/Design checks\n {2}The existing features are not checked yet \(not started\)/);
    expect(fs.readFileSync(path.join(dir, LEDGER), 'utf8').replaceAll('\r\n', '\n')).toBe(TEMPLATE);
  }, 240000);
});
