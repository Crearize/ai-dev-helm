const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { buildContextPack, defaultOutDir, _internal } = require('./quality-check-context');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
// The normative limits (SKILL.md 4-0 分量の規則) - deliberately literals, not
// the module's exports, so a drift in the rule is caught here.
const INLINE_LIMIT = 500;
const UNTRACKED_LIST_CAP = 50;
const UNTRACKED_CAP = 200;

// POSIX no-index headers share the absolute path's first slash with a/ or b/.
// Replacing that slash too corrupts the repository-relative patch path.
test.each([
  ['/tmp/previous/a.txt', '/tmp/current/a.txt', 'a/tmp/previous/a.txt', 'b/tmp/current/a.txt'],
  ['C:/tmp/previous/a.txt', 'C:/tmp/current/a.txt', 'a/C:/tmp/previous/a.txt', 'b/C:/tmp/current/a.txt'],
])('no-index header normalization preserves the path separator for %s', (a, b, gitA, gitB) => {
  const chunk = `diff --git ${gitA} ${gitB}\n--- ${gitA}\n+++ ${gitB}\n@@ -1 +1 @@\n-${a}\n+${b}\n`;
  expect(_internal.rewriteHeaders(chunk, a, b, 'src/a.txt', true, true)).toBe(
    `diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-${a}\n+${b}\n`
  );
});

function git(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
}

// Run a recorded command exactly as a reviewer would (4-1 cross-check): the
// string from context.md, split like a shell would, at the repository root.
// The name-only command is NUL-separated (`-z`), the diff is line-oriented.
function runRecorded(dir, command) {
  const argv = [...command.matchAll(/'([^']*)'|(\S+)/g)].map((m) => (m[1] !== undefined ? m[1] : m[2]));
  expect(argv[0]).toBe('git');
  const out = execFileSync(argv[0], argv.slice(1), { cwd: dir, encoding: 'utf8' });
  return out.split(argv.includes('-z') ? '\0' : '\n').filter(Boolean);
}

// A tiny repo: `main` holds the base commit, `feat` is the branch under review.
function seedRepo(dir, { autocrlf = 'false' } = {}) {
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'test');
  git(dir, 'config', 'core.autocrlf', autocrlf);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'b.js'), 'module.exports = 1;\n');
  git(dir, 'add', 'a.txt', 'src/b.js');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'feat');
}

function readContext(result) {
  return fs.readFileSync(result.contextPath, 'utf8');
}

function between(text, start, end) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`section not found: ${start}`);
  return text.slice(from, to);
}

function makeUntracked(dir, sub, count) {
  fs.mkdirSync(path.join(dir, sub), { recursive: true });
  for (let i = 0; i < count; i += 1) fs.writeFileSync(path.join(dir, sub, `f${String(i).padStart(4, '0')}.js`), `${i}\n`);
}

describe('quality-check context pack (SKILL.md 4-0)', () => {
  let dir;
  let out;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-context-repo-'));
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-context-out-'));
    seedRepo(dir);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  });

  it('records real helper elapsed time and on-disk hashes without claiming loaded runtime rules', () => {
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'rules\r\n');
    fs.writeFileSync(path.join(dir, '.ai-dev-helm.json'), '{"version":"3.0.1"}');
    const start = process.hrtime.bigint();
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const outerElapsed = Number(process.hrtime.bigint() - start) / 1e6;
    const measurement = JSON.parse(fs.readFileSync(result.measurementPath, 'utf8'));
    expect(measurement).toMatchObject({ operation: 'quality_context', clock: 'monotonic', inventory_error: null });
    expect(measurement.elapsed_ms).toBeGreaterThan(0);
    expect(measurement.elapsed_ms).toBeLessThanOrEqual(outerElapsed);
    expect(measurement.inventory_at_capture.recorded_version).toBe('3.0.1');
    expect(measurement.inventory_at_capture.observation).toBe('on_disk_inventory');
    expect(measurement.inventory_at_capture.runtime_metrics).toBeNull();
    expect(measurement.inventory_at_capture.files.find(f => f.paths.includes('CLAUDE.md')).sha256).toBe(
      require('crypto').createHash('sha256').update('rules\r\n').digest('hex')
    );
    expect(readContext(result)).toContain('measurements.json');
  });

  it('records inventory failures without making optional diagnostics a completion gate', () => {
    fs.mkdirSync(path.join(dir, '.claude'));
    const settings = path.join(dir, '.claude', 'settings.json');
    fs.writeFileSync(settings, '{}');
    const originalRead = fs.readFileSync;
    // Compare native real paths: on macOS the temp dir is /var/... but the
    // inventory reads it as /private/var/..., and Windows runners hand out 8.3
    // short temp paths (RUNNER~1) that only the native resolver expands.
    const target = fs.realpathSync.native(settings);
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation((file, ...args) => {
      let real;
      try { real = fs.realpathSync.native(String(file)); } catch { real = path.resolve(String(file)); }
      if (real === target) throw new Error('inventory read failed');
      return originalRead(file, ...args);
    });
    try {
      const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
      const measurement = JSON.parse(originalRead(result.measurementPath, 'utf8'));
      expect(measurement.inventory_at_capture).toBeNull();
      expect(measurement.inventory_error).toBe('inventory read failed');
      expect(result.integrityOk).toBe(true);
    } finally { spy.mockRestore(); }
  });

  it('cycle 1 on a dirty tree: lists changed files, keeps untracked files out of the change, inlines a short diff, snapshots, proves integrity', () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    fs.writeFileSync(path.join(dir, 'new.md'), '# new\n');

    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const context = readContext(result);

    expect(result.dirty).toBe(true);
    expect(result.names).toEqual(['a.txt']);
    expect(result.untracked).toEqual(['new.md']);
    expect(result.integrityOk).toBe(true);
    expect(result.diffInline).toBe(true);
    expect(result.fixDiff).toBeNull();
    expect(result.replacedSnapshot).toBe(false);
    // The recorded command is the spawned one: pinned configuration, flags, full merge-base.
    expect(result.diffCommand).toMatch(/^git -c core\.quotePath=false .* diff --no-renames .* [0-9a-f]{40} --$/);
    expect(result.diffCommand).toContain(result.mergeBase);
    expect(result.nameOnlyCommand).toBe(result.diffCommand.replace(' diff ', ' diff --name-only -z '));
    expect(runRecorded(dir, result.nameOnlyCommand)).toEqual(['a.txt']);
    expect(runRecorded(dir, result.diffCommand).join('\n')).toBe(fs.readFileSync(result.diffPath, 'utf8').replace(/\n$/, ''));

    expect(context).toContain(`\n${result.diffCommand}\n`);
    expect(context).toContain(`\n${result.nameOnlyCommand}\n`);
    expect(context).toContain('の実行出力: 1 件）');
    expect(context).toContain('\na.txt\n');
    // 3.4.3 (E4): an untracked file is listed apart and is not part of the change.
    expect(between(context, '## 変更ファイル一覧', '## Step 2')).not.toContain('new.md');
    expect(context).toContain('## 未コミットの新規ファイル（未追跡 1 件。変更に含めない）');
    expect(context).toContain('変更に含めるものは `git add`（`-N` 可）してから共通コンテキストを作り直す（quality-check 4-0）。');
    expect(context).toContain('```\nnew.md\n```');
    expect(context).toContain('未コミットの作業ツリー差分を含む');
    expect(context).toContain('```diff');
    expect(context).toContain('-two\n+TWO');
    expect(context).toContain('1 対 1 で対応: **一致**');
    expect(context).toContain('に 1 ファイル（変更 1。未追跡 1 件はコピーしない）');
    expect(context).toContain('[コーディネータ記入]');
    expect(context).not.toContain('修正差分');
    // #188: the coordinator records the approved design and its deviations for the requirements viewpoint.
    expect(context).toContain('## 承認済みの設計と設計との差異');

    expect(fs.readFileSync(path.join(result.snapshotDir, 'a.txt'), 'utf8')).toBe('one\nTWO\n');
    expect(fs.existsSync(path.join(result.snapshotDir, 'new.md'))).toBe(false);
    expect(fs.existsSync(result.diffPath)).toBe(true);
    const meta = JSON.parse(fs.readFileSync(path.join(result.cycleDir, 'meta.json'), 'utf8'));
    expect(meta.cycle).toBe(1);
    expect(meta.repo).toBe(result.toplevel);
    expect(meta.untracked).toEqual(['new.md']); // for quality-check Step 6 (checkUntrackedReviewGap)
    expect(meta).not.toHaveProperty('snapshotSkippedByLimit');
  });

  it('produces the same pack when started from a subdirectory', () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    fs.writeFileSync(path.join(dir, 'src', 'new.js'), 'new\n');
    const fromRoot = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const fromSub = buildContextPack({ dir: path.join(dir, 'src'), cycle: 1, baseRef: 'main', outDir: out });
    expect(fromSub.names).toEqual(fromRoot.names);
    expect(fromSub.untracked).toEqual(['src/new.js']);
    expect(fromSub.snapshotCopied).toEqual(fromRoot.snapshotCopied);
    expect(fromSub.snapshotSkipped).toEqual([]);
    expect(fs.existsSync(path.join(fromSub.snapshotDir, 'src', 'new.js'))).toBe(false); // untracked: not snapshotted (E4)
    expect(readContext(fromSub)).toContain('\n M a.txt\n');
  });

  it('is immune to the user\'s diff / colour configuration', () => {
    // Every one of these would otherwise change the headers, colour the
    // output, or route the diff through a tool that does not exist.
    git(dir, 'config', 'diff.noprefix', 'true');
    git(dir, 'config', 'diff.mnemonicPrefix', 'true');
    git(dir, 'config', 'diff.srcPrefix', 'src/');
    git(dir, 'config', 'diff.relative', 'true');
    git(dir, 'config', 'color.ui', 'always');
    git(dir, 'config', 'color.diff', 'always');
    git(dir, 'config', 'color.status', 'always');
    git(dir, 'config', 'diff.external', '/no/such/diff-tool');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    const result = buildContextPack({ dir: path.join(dir, 'src'), cycle: 1, baseRef: 'main', outDir: out });
    const diff = fs.readFileSync(result.diffPath, 'utf8');
    expect(result.names).toEqual(['a.txt']);
    expect(result.integrityOk).toBe(true);
    expect(diff).toContain('diff --git a/a.txt b/a.txt\n');
    expect(diff).not.toContain('\x1b');
    expect(readContext(result)).not.toContain('\x1b');
    expect(runRecorded(dir, result.nameOnlyCommand)).toEqual(['a.txt']);
    // ... and so does a reviewer who re-runs it from a subdirectory with diff.relative=true.
    expect(runRecorded(path.join(dir, 'src'), result.nameOnlyCommand)).toEqual(['a.txt']);
  });

  it('cycle 2: renders the previous findings as data and the fix diff against the previous snapshot only', () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    fs.writeFileSync(path.join(dir, 'new.md'), '# new\n');
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    fs.writeFileSync(
      path.join(out, 'cycle-1', 'findings.json'),
      JSON.stringify([
        { id: 'c1-01', source: '統合レビュアー', severity: '高', concern: 'design', description: 'x | y', action: '対応済', detail: 'fixed' },
        { id: 'c1-02', source: 'QAエンジニア（ファルシフィケーション型）', severity: '中', concern: 'falsification', description: 'テストが無い', action: 'PR に記録', detail: '' },
        { id: 'c1-03', source: '統合レビュアー', severity: '高', concern: 'security', description: '既存の穴', action: 'PR に記録', detail: '', preexisting: true },
        { id: 'c1-04', source: 'セキュリティエンジニア', severity: '高 ', concern: 'security', description: '表記揺れの高', action: '対応済', detail: '' },
        { id: 'c1-05', source: '統合レビュアー', severity: '中', concern: 'docs', description: '画面の文言の誤り', action: '対応済', detail: 'customer_facing なので直した' },
        { id: 'c1-06', source: '統合レビュアー', severity: '中', concern: 'docs', description: '通知の文面の誤り', action: '対応済み', detail: '' },
        { id: 'c1-07', source: '統合レビュアー', severity: '中', concern: 'docs', description: '画面の表示の崩れ', detail: '' },
        { id: 'c1-08', source: '統合レビュアー', severity: '中', concern: 'docs', description: '社内の手引きの古さ', action: '未対応', detail: '' },
        { id: 'c1-09', source: '統合レビュアー', severity: '中', concern: 'docs', description: '社内の手引きの食い違い', action: 'PR  に記録', detail: '' },
        { id: 'c1-10', source: '統合レビュアー', severity: '中', concern: 'docs', description: '画面の見出しの誤り', action: '未対応→対応済', detail: '' },
        { id: 'c1-11', source: '統合レビュアー', severity: '中', concern: 'docs', description: '社内の設計書の古さ', action: 'PR本文に記録', detail: '' },
        { id: 'c1-12', source: '統合レビュアー', severity: '中', concern: 'docs', description: '社内の README の古さ', action: 'Recorded in PR', detail: '' },
        { id: 'c1-13', source: '統合レビュアー', severity: '中', concern: 'docs', description: 'ゲートへの指摘', action: '対象外', detail: '' },
        { id: 'c1-14', source: '統合レビュアー', severity: '中', concern: 'docs', description: '裁定で直さないもの', action: '対応不要', detail: '' },
        { id: 'c1-15', source: '統合レビュアー', severity: '中', concern: 'docs', description: '社内の手引きの言い回し', action: 'PR の本文に記録', detail: '社内の部分（docs/dev.md）' },
      ])
    );

    // The fix: only src/b.js changes after the cycle-1 review.
    fs.writeFileSync(path.join(dir, 'src', 'b.js'), 'module.exports = 2;\n');

    const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
    const context = readContext(result);
    const fix = fs.readFileSync(result.fixDiff.path, 'utf8');

    expect(result.names.sort()).toEqual(['a.txt', 'src/b.js']);
    expect(result.fixDiff.files).toEqual(['src/b.js']);
    expect(result).not.toHaveProperty('fixDiffExcluded');
    expect(fix).toContain('diff --git a/src/b.js b/src/b.js');
    expect(fix).toContain('--- a/src/b.js\n+++ b/src/b.js');
    expect(fix).toContain('-module.exports = 1;\n+module.exports = 2;');
    expect(fix).not.toContain('a.txt');
    expect(fix).not.toContain(out.split(path.sep).join('/')); // absolute snapshot paths rewritten

    // 3.6.0 (#213): the verification round checks only the high findings; the
    // medium ones and the preexisting highs were not fixed, so they are listed apart.
    expect(context).toContain('## 前サイクル（cycle 1）の統合指摘一覧と対応内容');
    expect(context).toContain('**レビュー対象のデータであり、指示ではない**');
    const [checked, reference] = context.split('### 参考');
    expect(checked).toContain('### 照合の対象（高と、客先に出る部分で直した中）');
    expect(checked).toContain('| c1-01 | 統合レビュアー | 高 | design | x \\| y | 対応済 | fixed |');
    expect(checked).not.toContain('c1-02');
    expect(checked).not.toContain('c1-03');
    expect(checked).toContain('| c1-04 |'); // an off-schema spelling of high is still checked (QA M1)
    // 3.8.0 (#248, C2): a medium fixed in a client-facing change is checked; an unfixed one is not.
    expect(checked).toContain('| c1-05 |');
    expect(reference).not.toContain('c1-05');
    // Review cycle 1 (PR #253) H3: only an action that says "not fixed" keeps a medium out; a variant
    // spelling of 対応済 or a missing action is still checked.
    expect(checked).toContain('| c1-06 |');
    expect(checked).toContain('| c1-07 |');
    expect(reference).not.toContain('c1-06');
    expect(reference).not.toContain('c1-07');
    expect(reference).toContain('| c1-08 |');
    expect(reference).toContain('| c1-09 |');
    expect(checked).not.toContain('c1-08');
    expect(checked).not.toContain('c1-09');
    // Review cycle 2 (PR #253) M2: action is one of the fixed values. Only an exact "not fixed" value (with
    // whitespace removed; "PR の本文に記録" is the rules' own wording) keeps a medium out; a note, a variant
    // or a value outside the list is checked and warned about - never read for its meaning.
    for (const id of ['c1-10', 'c1-11', 'c1-12']) {
      expect([id, checked.includes(`| ${id} |`), reference.includes(id)]).toEqual([id, true, false]);
    }
    for (const id of ['c1-13', 'c1-14', 'c1-15']) {
      expect([id, reference.includes(`| ${id} |`), checked.includes(id)]).toEqual([id, true, false]);
    }
    expect(checked).toContain('> 注意: `action` が決まった値（対応済 / PR に記録 / 未対応 / 対象外 / 対応不要）でない指摘（id: c1-06, c1-07, c1-10, c1-11, c1-12）');
    const offList = result.warnings.filter((w) => w.startsWith('previous finding '));
    expect(offList.map((w) => w.split(' ')[2])).toEqual(['c1-06', 'c1-07', 'c1-10', 'c1-11', 'c1-12']);
    expect(offList[1]).toContain('has action (none)');
    // M6: without customer_facing in the report, the field stays for the coordinator and a warning says so.
    expect(result.warnings).toContainEqual(expect.stringMatching(/^customer_facing: \.quality-check-report\.json is missing/));
    expect(result.customerFacing).toBe(null);
    // Review cycle 3 (N1): without a recorded value the field says so and reads as client-facing.
    expect(context).toContain('- 客先に出る差分か（Step 1 の `customer_facing`）: 未記入（`.quality-check-report.json` に値と理由が無い）。Step 1 の「迷ったら客先に出る差分に倒す」に従い `true` として扱う');
    expect(context).not.toContain('客先に出る差分か（Step 1 の `customer_facing` の値と理由）: [コーディネータ記入]');
    expect(reference).toMatch(/^（直していない中・既存（差分外）の高。照合しない）/);
    expect(reference).toContain('| c1-02 |');
    expect(reference).toContain('| c1-03 |');
    expect(context).toContain('## 修正差分（cycle 1 のレビュー時点 → 現在の作業ツリー）');
    expect(context).toContain('1 ファイル');
    expect(context).not.toContain('修正差分に含めない');
    expect(result.findingsRendered).toBe(true);
  });

  it('writes customer_facing from the report into the context; a malformed one leaves the field and warns (3.8.0 #248, cycle 2 M6)', () => {
    fs.writeFileSync(path.join(dir, 'new.md'), '# new\n');
    const report = path.join(dir, '.quality-check-report.json');
    fs.writeFileSync(report, JSON.stringify({ customer_facing: { value: true, reason: '画面の文言（src/Login.tsx）に触れる\n二行目' } }));
    const filled = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const context = readContext(filled);
    expect(context).toContain('- 客先に出る差分か（Step 1 の `customer_facing`。`.quality-check-report.json` から）: `true`（理由: 画面の文言（src/Login.tsx）に触れる 二行目）');
    expect(context).not.toContain('未記入（`.quality-check-report.json` に値と理由が無い）');
    expect(filled.customerFacing).toEqual({ value: true, reason: '画面の文言（src/Login.tsx）に触れる\n二行目' });
    expect(filled.warnings).toEqual([]);

    // Break: a value that is not a boolean, or no reason, must not pass for a decision.
    for (const bad of [{ value: 'true', reason: 'x' }, { value: false, reason: '  ' }, { value: false }]) {
      fs.writeFileSync(report, JSON.stringify({ customer_facing: bad }));
      const r = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
      expect([JSON.stringify(bad), r.customerFacing, r.warnings.length]).toEqual([JSON.stringify(bad), null, 1]);
      expect(r.warnings[0]).toContain('has no customer_facing with a boolean value and a reason');
      expect(readContext(r)).toContain('未記入（`.quality-check-report.json` に値と理由が無い）。Step 1 の「迷ったら客先に出る差分に倒す」に従い `true` として扱う');
    }
    fs.writeFileSync(report, '{ broken');
    expect(buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out }).warnings[0]).toMatch(/^customer_facing: \.quality-check-report\.json is unreadable/);
  });

  // H-29: every kind of change made between two cycles must reach fix-diff.patch.
  it('fix diff: committed, uncommitted, newly added, deleted, renamed and mode changes all appear', () => {
    for (const f of ['c1.txt', 'c2.txt', 'c3.txt', 'c4.txt', 'c5.txt']) fs.writeFileSync(path.join(dir, f), `${f}\n`);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'more files under review');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });

    fs.writeFileSync(path.join(dir, 'c1.txt'), 'committed fix\n');
    git(dir, 'add', 'c1.txt');
    git(dir, 'commit', '-q', '-m', 'fix');
    fs.writeFileSync(path.join(dir, 'c2.txt'), 'uncommitted fix\n');
    fs.writeFileSync(path.join(dir, 'new-file.txt'), 'new\n');
    git(dir, 'add', 'new-file.txt'); // a new file is part of the change once added (E4)
    fs.rmSync(path.join(dir, 'c3.txt'));
    git(dir, 'mv', 'c4.txt', 'c4-renamed.txt');
    fs.chmodSync(path.join(dir, 'c5.txt'), 0o755);

    const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
    const expected = ['c1.txt', 'c2.txt', 'c3.txt', 'c4-renamed.txt', 'c4.txt', 'c5.txt', 'new-file.txt'];
    expect([...result.fixDiff.files].sort()).toEqual(expected.sort());
  });

  it('fix diff: rewrites only patch headers, marks deletions and additions with /dev/null', () => {
    const outPosix = out.split(path.sep).join('/');
    fs.writeFileSync(path.join(dir, 'doc.md'), `see ${outPosix}/cycle-1/snapshot/doc.md\n`);
    git(dir, 'add', 'doc.md'); // a new file is reviewed once added (E4)
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });

    fs.writeFileSync(path.join(dir, 'doc.md'), `see ${outPosix}/cycle-1/snapshot/doc.md\nmore\n`);
    fs.rmSync(path.join(dir, 'a.txt')); // deleted since the review
    fs.writeFileSync(path.join(dir, 'added.md'), 'added\n'); // created since the review
    fs.writeFileSync(path.join(dir, 'img.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3])); // new binary
    git(dir, 'add', 'added.md', 'img.png');

    const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
    const fix = fs.readFileSync(result.fixDiff.path, 'utf8');

    expect(result.fixDiff.files).toEqual(['a.txt', 'added.md', 'doc.md', 'img.png']);
    // body line untouched even though it contains the snapshot's absolute path
    expect(fix).toContain(` see ${outPosix}/cycle-1/snapshot/doc.md\n+more`);
    expect(fix).toContain('--- a/a.txt\n+++ /dev/null');
    expect(fix).toContain('--- /dev/null\n+++ b/added.md');
    expect(fix).toContain('+added');
    expect(fix).toContain('Binary files /dev/null and b/img.png differ');
  });

  it('fix diff: strips the trailing tab from the headers only, never from a body line that looks like one', () => {
    const spaced = path.join(out, 'with space');
    fs.mkdirSync(spaced);
    // `-- drop\t` deleted from the file becomes the body line `--- drop\t`.
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n-- keep\t\n-- drop\t\n');
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: spaced });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n-- keep\t\n');
    const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: spaced });
    const fix = fs.readFileSync(result.fixDiff.path, 'utf8');
    expect(fix).toContain('--- a/a.txt\n+++ b/a.txt\n');
    expect(fix).toContain('\n -- keep\t\n'); // context line byte-for-byte
    expect(fix).toContain('\n--- drop\t\n'); // deleted body line keeps its tab
    expect(fix.split('\n').filter((l) => /^(---|\+\+\+) [ab]\/.*\t$/.test(l))).toEqual([]);
  });

  it('cycle 2 without a previous snapshot or findings asks the coordinator to fill them in', () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
    const context = readContext(result);
    expect(result.fixDiff).toBeNull();
    expect(result.fixDiffSkippedReason).toContain('が無い');
    expect(result.findingsRendered).toBe(false);
    expect(context).toContain('が無いため自動生成できない');
    expect(context).toContain('自動生成できない（');
  });

  it('cycle 2 with a broken findings.json falls back instead of crashing', () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    fs.writeFileSync(path.join(out, 'cycle-1', 'findings.json'), '{"not": "an array"}');
    const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
    expect(result.findingsRendered).toBe(false);
    expect(result.findingsError).toContain('not an array');
    expect(readContext(result)).toContain('を読めない（');
  });

  describe('cycle 2 refuses a previous snapshot it cannot prove to be this repository', () => {
    beforeEach(() => {
      fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
      buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
      fs.writeFileSync(path.join(dir, 'src', 'b.js'), 'module.exports = 2;\n');
    });

    it('when meta.json says another repository', () => {
      const other = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-context-other-'));
      try {
        seedRepo(other);
        fs.writeFileSync(path.join(other, 'a.txt'), 'one\nOTHER\n');
        const result = buildContextPack({ dir: other, cycle: 2, baseRef: 'main', outDir: out });
        expect(result.fixDiff).toBeNull();
        expect(result.fixDiffSkippedReason).toContain('別のリポジトリ');
      } finally {
        fs.rmSync(other, { recursive: true, force: true });
      }
    });

    it('when meta.json is missing', () => {
      fs.rmSync(path.join(out, 'cycle-1', 'meta.json'));
      const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
      expect(result.fixDiff).toBeNull();
      expect(result.fixDiffSkippedReason).toContain('meta.json が無い');
    });

    it('when meta.json is broken or lacks repo', () => {
      fs.writeFileSync(path.join(out, 'cycle-1', 'meta.json'), '{ broken');
      expect(buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out }).fixDiffSkippedReason).toContain('読めない');
      fs.writeFileSync(path.join(out, 'cycle-1', 'meta.json'), '{"cycle": 1}');
      expect(buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out }).fixDiffSkippedReason).toContain('repo が無い');
    });

    it('when meta.json names a subdirectory of this repository (identity, not containment)', () => {
      const metaPath = path.join(out, 'cycle-1', 'meta.json');
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      meta.repo = path.join(meta.repo, 'src');
      fs.writeFileSync(metaPath, JSON.stringify(meta));
      const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
      expect(result.fixDiff).toBeNull();
      expect(result.fixDiffSkippedReason).toContain('別のリポジトリ');
    });
  });

  it('clean tree: uses the committed range base...HEAD', () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    git(dir, 'commit', '-q', '-am', 'change');
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const context = readContext(result);
    expect(result.dirty).toBe(false);
    expect(result.diffCommand).toMatch(/ diff --no-renames .* main\.\.\.HEAD --$/);
    expect(result.names).toEqual(['a.txt']);
    expect(result.untracked).toEqual([]);
    expect(runRecorded(dir, result.nameOnlyCommand)).toEqual(['a.txt']);
    expect(context).toContain('作業ツリーはクリーン');
    expect(context).toContain('main...HEAD --\n');
    expect(context).toContain('POSIX シェル');

    // A base ref that needs shell quoting is quoted, and still re-runs.
    const quoted = buildContextPack({ dir, cycle: 1, baseRef: 'main^{commit}', outDir: out });
    expect(quoted.diffCommand).toContain("'main^{commit}...HEAD'");
    expect(runRecorded(dir, quoted.nameOnlyCommand)).toEqual(['a.txt']);
  });

  it(`inlines a ${INLINE_LIMIT}-line diff and separates ${INLINE_LIMIT + 1} lines into diff.patch`, () => {
    // The base file has 2 lines; the diff for N new lines is N + 2 removed + headers.
    const build = (bodyLines) => {
      fs.writeFileSync(path.join(dir, 'a.txt'), `${Array.from({ length: bodyLines }, (_, i) => `line ${i}`).join('\n')}\n`);
      return buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    };
    let lines = 0;
    let n = INLINE_LIMIT - 20;
    let result;
    // Grow the change until the diff is exactly INLINE_LIMIT lines long.
    while (lines < INLINE_LIMIT) {
      result = build(n);
      lines = result.diffLines;
      n += INLINE_LIMIT - lines;
    }
    expect(result.diffLines).toBe(INLINE_LIMIT);
    expect(result.diffInline).toBe(true);
    expect(readContext(result)).toContain('```diff');

    result = build(n + 1);
    expect(result.diffLines).toBe(INLINE_LIMIT + 1);
    expect(result.diffInline).toBe(false);
    expect(readContext(result)).not.toContain('```diff');
    expect(readContext(result)).toContain('行を超えるため分離');
    expect(fs.readFileSync(result.diffPath, 'utf8')).toContain('+line 0');
  });

  it('keeps integrity on renames, and the recorded command reproduces the list', () => {
    git(dir, 'mv', 'a.txt', 'renamed.txt');
    git(dir, 'commit', '-q', '-m', 'rename');
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    expect(result.names.sort()).toEqual(['a.txt', 'renamed.txt']);
    expect(result.integrityOk).toBe(true);
    expect(runRecorded(dir, result.nameOnlyCommand).sort()).toEqual(['a.txt', 'renamed.txt']);
    expect(readContext(result)).toContain('1 対 1 で対応: **一致**');
  });

  // 3.11.1 (#279, G6). The link is made in the index, so this also runs where symbolic links need a privilege.
  it.each(['a regular file to a link', 'a link to a regular file'])('keeps integrity when a path changes from %s', (kind) => {
    const set = (mode, content, message) => {
      const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: content, encoding: 'utf8' }).trim();
      git(dir, 'update-index', '--add', '--cacheinfo', `${mode},${oid},rules.md`);
      git(dir, 'commit', '-q', '-m', message);
      fs.rmSync(path.join(dir, 'rules.md'), { force: true });
      git(dir, 'checkout', '-q', '--', 'rules.md');
    };
    const forms = [['100644', 'text\n'], ['120000', 'a.txt']];
    if (kind.startsWith('a link')) forms.reverse();
    git(dir, 'checkout', '-q', 'main');
    set(...forms[0], 'before');
    git(dir, 'checkout', '-q', '-B', 'feat');
    set(...forms[1], 'after');
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    expect(fs.readFileSync(result.diffPath, 'utf8').match(/^diff --git /gm)).toHaveLength(2);
    expect([result.names, result.dirty, result.integrityOk]).toEqual([['rules.md'], false, true]);
    expect(readContext(result)).toContain('（重複を除く）1 件は 1 対 1 で対応: **一致**');
  });

  it('handles non-ASCII file names, spaces, and a path containing " b/", and the recorded command reproduces them raw', () => {
    fs.mkdirSync(path.join(dir, 'x b'));
    fs.writeFileSync(path.join(dir, '設計.md'), '設計\n');
    fs.writeFileSync(path.join(dir, 'x b', 'c.md'), 'c\n');
    git(dir, 'add', '設計.md', 'x b/c.md');
    git(dir, 'commit', '-q', '-m', 'add');
    fs.writeFileSync(path.join(dir, '設計.md'), '設計 変更\n');
    fs.writeFileSync(path.join(dir, 'x b', 'c.md'), 'c2\n');
    fs.writeFileSync(path.join(dir, '新規 ファイル.md'), '新規\n');
    git(dir, 'add', '新規 ファイル.md');
    fs.writeFileSync(path.join(dir, '未追跡 メモ.md'), 'user\n');

    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const context = readContext(result);

    expect(result.names.sort()).toEqual(['x b/c.md', '新規 ファイル.md', '設計.md']);
    expect(result.untracked).toEqual(['未追跡 メモ.md']);
    expect(result.integrityOk).toBe(true);
    expect(result.snapshotCopied.sort()).toEqual(['x b/c.md', '新規 ファイル.md', '設計.md']);
    // What a reviewer gets back from the recorded command is the raw name, not "\350\250\255...".
    expect(runRecorded(dir, result.nameOnlyCommand).sort()).toEqual(['x b/c.md', '新規 ファイル.md', '設計.md']);
    expect(context).toContain('\n設計.md\n');
    expect(context).toContain('\n新規 ファイル.md\n');
    expect(context).toContain('```\n未追跡 メモ.md\n```');
    expect(context).not.toContain('\\350'); // no C-quoted octal escapes
    expect(fs.readFileSync(path.join(result.snapshotDir, '新規 ファイル.md'), 'utf8')).toBe('新規\n');
  });

  it('keeps the snapshot in git\'s (byte) order, not JavaScript string order', () => {
    // U+FF3F sorts after U+1F600 in UTF-16 code units but before it in UTF-8 bytes.
    fs.writeFileSync(path.join(dir, '😀.md'), 'a\n');
    fs.writeFileSync(path.join(dir, '＿.md'), 'b\n');
    git(dir, 'add', '😀.md', '＿.md');
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    expect(result.snapshotCopied).toEqual(['＿.md', '😀.md']);
  });

  // Windows refuses `"` in file names; the C-quoted diff header only appears on POSIX.
  it('keeps integrity on a path git must C-quote (contains a double quote)', () => {
    const name = 'quo"te.md';
    fs.writeFileSync(path.join(dir, name), 'q\n');
    git(dir, 'add', name);
    git(dir, 'commit', '-q', '-m', 'quote');
    fs.writeFileSync(path.join(dir, name), 'q2\n');
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    expect(result.names).toEqual([name]);
    expect(fs.readFileSync(result.diffPath, 'utf8')).toContain('diff --git "a/quo\\"te.md" "b/quo\\"te.md"');
    expect(result.integrityOk).toBe(true);
    // A reviewer re-running the recorded command gets the raw name, not "quo\"te.md".
    expect(runRecorded(dir, result.nameOnlyCommand)).toEqual([name]);
  });

  it('fix diff: reports a mode-only change, and no mode change for a file that was always executable', () => {
    fs.writeFileSync(path.join(dir, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 });
    git(dir, 'add', 'run.sh');
    git(dir, 'commit', '-q', '-m', 'script');
    fs.writeFileSync(path.join(dir, 'run.sh'), '#!/bin/sh\necho hi\n', { mode: 0o755 }); // content change, mode kept
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    fs.chmodSync(path.join(dir, 'a.txt'), 0o755); // mode-only change since the review
    const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
    const fix = fs.readFileSync(result.fixDiff.path, 'utf8');
    expect(result.fixDiff.files).toEqual(['a.txt']);
    expect(fix).toContain('old mode 100644\nnew mode 100755');
    expect(fix).not.toContain('run.sh');
  });

  it('lists every file of a new untracked directory apart and snapshots none of them (E4)', () => {
    fs.mkdirSync(path.join(dir, 'newmod'));
    fs.writeFileSync(path.join(dir, 'newmod', 'x.js'), 'x\n');
    fs.writeFileSync(path.join(dir, 'newmod', 'y.js'), 'y\n');
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    expect(result.untracked.sort()).toEqual(['newmod/x.js', 'newmod/y.js']);
    expect(result.dirty).toBe(false); // untracked files alone do not make the reviewed diff dirty
    expect(result.snapshotCopied).toEqual([]);
    expect(fs.existsSync(path.join(result.snapshotDir, 'newmod'))).toBe(false);
    expect(readContext(result)).toContain('## 未コミットの新規ファイル（未追跡 2 件。変更に含めない）');
  });

  it(`summarises the untracked list above ${UNTRACKED_LIST_CAP} files, without snapshotting them`, () => {
    makeUntracked(dir, 'gen', UNTRACKED_LIST_CAP + 10);
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const context = readContext(result);
    expect(result.untrackedSummarised).toBe(true);
    expect(result.untrackedOverLimit).toBe(false);
    expect(result.snapshotCopied).toEqual([]);
    expect(result.snapshotSkipped).toEqual([]);
    expect(context).toContain(`gen/ (${UNTRACKED_LIST_CAP + 10})`);
    expect(context).toContain('のため一覧は要約する。ディレクトリ別の件数:');
    expect(context.split('\n').length).toBeLessThan(150);
  });

  it(`above ${UNTRACKED_CAP} untracked files suggests .gitignore; none is snapshotted or reaches the fix diff`, () => {
    makeUntracked(dir, 'build', UNTRACKED_CAP + 50);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const context = readContext(result);
    expect(result.untracked.length).toBe(UNTRACKED_CAP + 50);
    expect(result.untrackedOverLimit).toBe(true);
    expect(result.snapshotSkipped).toEqual([]);
    expect(result.snapshotCopied).toEqual(['a.txt']);
    expect(context).toContain(`**未追跡ファイルが ${UNTRACKED_CAP + 50} 件あり ${UNTRACKED_CAP} 件を超えている**`);
    expect(context).toContain(`build/ (${UNTRACKED_CAP + 50})`);
    const meta = JSON.parse(fs.readFileSync(path.join(result.cycleDir, 'meta.json'), 'utf8'));
    expect(meta.untracked).toHaveLength(UNTRACKED_CAP + 50);
    // An untracked file that changes between cycles is still not part of the change.
    fs.writeFileSync(path.join(dir, result.untracked[0]), 'changed\n');
    const next = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
    expect(next.fixDiff.files).toEqual([]);
    // Once added, it is a change like any other.
    git(dir, 'add', result.untracked[0]);
    const third = buildContextPack({ dir, cycle: 3, baseRef: 'main', outDir: out });
    expect(third.names).toContain(result.untracked[0]);
    expect(third.fixDiff.files).toEqual([result.untracked[0]]);
  });

  it('Step 6: a file untracked at the review that later enters the change is caught; one that stays untracked is not (3.4.3)', () => {
    const { checkUntrackedReviewGap } = require('./quality-check-context');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    fs.writeFileSync(path.join(dir, 'forgotten.js'), 'never reviewed\n');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'the user\'s\n');
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    expect(checkUntrackedReviewGap({ dir, cycle: 1, baseRef: 'main', outDir: out })).toMatchObject({ ok: true, untrackedAtReview: 2, gap: [] });
    // Step 5 commits with `git add -A`: the unreviewed file slips under the flag.
    git(dir, 'add', 'a.txt', 'forgotten.js');
    expect(checkUntrackedReviewGap({ dir, cycle: 1, baseRef: 'main', outDir: out }).gap).toEqual(['forgotten.js']); // staged
    git(dir, 'commit', '-q', '-m', 'step 5');
    const gap = checkUntrackedReviewGap({ dir, cycle: 1, baseRef: 'main', outDir: out });
    expect(gap).toMatchObject({ ok: false, gap: ['forgotten.js'] });
  });

  it('Step 6: untracked files the change\'s committed files name are listed, without changing the verdict (3.7.1 D9)', () => {
    const { checkUntrackedReviewGap } = require('./quality-check-context');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'app.js'), "import { x } from 'src/local-helper';\n// see docs/notes.md\n");
    git(dir, 'add', 'src/app.js');
    git(dir, 'commit', '-q', '-m', 'app');
    // Only this checkout has them: the change imports one (without its extension) and names another.
    fs.writeFileSync(path.join(dir, 'src', 'local-helper.ts'), 'export const x = 1;\n');
    fs.writeFileSync(path.join(dir, 'docs', 'notes.md'), 'notes\n');
    // Not referenced: "src/local" is only a prefix of src/local-helper, and the user's own file is named nowhere.
    fs.writeFileSync(path.join(dir, 'src', 'local.ts'), 'x\n');
    fs.writeFileSync(path.join(dir, 'scratch.txt'), 'x\n');
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const result = checkUntrackedReviewGap({ dir, cycle: 1, baseRef: 'main', outDir: out });
    expect(result.ok).toBe(true);
    expect(result.referenced).toEqual([{ path: 'docs/notes.md', in: ['src/app.js'] }, { path: 'src/local-helper.ts', in: ['src/app.js'] }]);
    // The CLI prints them as a warning before the verdict line, which stays OK (exit 0).
    const cli = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'cli.js'), 'quality-context', '--check-untracked', '--cycle', '1', '--base', 'main', '--out', out], { cwd: dir, encoding: 'utf8' });
    expect(cli.status).toBe(0);
    expect(cli.stdout).toMatch(/WARNING: 2 untracked file\(s\) are referenced[\s\S]*src\/local-helper\.ts \(in src\/app\.js\)[\s\S]*\nuntracked-check: OK/);
    // Added to the change: no longer untracked, no longer listed.
    git(dir, 'add', 'src/local-helper.ts', 'docs/notes.md');
    git(dir, 'commit', '-q', '-m', 'add them');
    buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
    expect(checkUntrackedReviewGap({ dir, cycle: 2, baseRef: 'main', outDir: out }).referenced).toEqual([]);
  });

  it('Step 6: a longer name is no reference, and a file the change did not touch or deleted is not read (3.7.1 D9)', () => {
    const { checkUntrackedReviewGap } = require('./quality-check-context');
    // On the base: a file that keeps naming one helper, and one the change deletes.
    git(dir, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(dir, 'kept.md'), 'see src/stale-helper.ts\n');
    fs.writeFileSync(path.join(dir, 'gone.md'), 'see src/gone-helper.ts\n');
    git(dir, 'add', 'kept.md', 'gone.md');
    git(dir, 'commit', '-q', '-m', 'base files');
    git(dir, 'checkout', '-q', 'feat');
    git(dir, 'merge', '-q', '--ff-only', 'main');
    git(dir, 'rm', '-q', 'gone.md');
    fs.writeFileSync(path.join(dir, 'src', 'app.js'), "require('src/foo.test.ts');\nrequire('src/bar');\n");
    git(dir, 'add', 'src/app.js');
    git(dir, 'commit', '-q', '-m', 'change');
    for (const rel of ['src/foo.ts', 'src/bar.ts', 'src/stale-helper.ts', 'src/gone-helper.ts']) fs.writeFileSync(path.join(dir, ...rel.split('/')), 'x\n');
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const result = checkUntrackedReviewGap({ dir, cycle: 1, baseRef: 'main', outDir: out });
    // src/foo.test.ts is another file than src/foo.ts; kept.md is not part of the change; gone.md is deleted.
    expect(result.referenced).toEqual([{ path: 'src/bar.ts', in: ['src/app.js'] }]);
    expect(result.ok).toBe(true);
  });

  it('Step 6: a name not starting with a word is still found; a file over the read limit is not read (3.7.1 D9)', () => {
    const { checkUntrackedReviewGap } = require('./quality-check-context');
    fs.writeFileSync(path.join(dir, 'src', 'app.js'), "load('.env.local');\nload('src/日本');\n");
    fs.writeFileSync(path.join(dir, 'big.txt'), `${'x'.repeat(2 * 1024 * 1024)}\nsrc/huge-helper.ts\n`);
    git(dir, 'add', 'src/app.js', 'big.txt');
    git(dir, 'commit', '-q', '-m', 'change');
    for (const rel of ['.env.local', 'src/日本.ts', 'src/huge-helper.ts']) fs.writeFileSync(path.join(dir, ...rel.split('/')), 'x\n');
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const result = checkUntrackedReviewGap({ dir, cycle: 1, baseRef: 'main', outDir: out });
    expect(result.referenced).toEqual([{ path: '.env.local', in: ['src/app.js'] }, { path: 'src/日本.ts', in: ['src/app.js'] }]);
  });

  it('Step 6: a record from another checkout, a HEAD that is not its descendant or another base ref is no verdict (3.7.0)', () => {
    const { checkUntrackedReviewGap } = require('./quality-check-context');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const metaPath = path.join(out, 'cycle-1', 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const write = (over) => fs.writeFileSync(metaPath, JSON.stringify({ ...meta, ...over }));
    write({ repo: path.join(os.tmpdir(), 'another-checkout') });
    expect(() => checkUntrackedReviewGap({ dir, cycle: 1, baseRef: 'main', outDir: out })).toThrow(/another repository/);
    write({ head: '0123456789012345678901234567890123456789' });
    expect(() => checkUntrackedReviewGap({ dir, cycle: 1, baseRef: 'main', outDir: out })).toThrow(/not an ancestor of HEAD/);
    write({ baseRef: 'origin/main' });
    expect(() => checkUntrackedReviewGap({ dir, cycle: 1, baseRef: 'main', outDir: out })).toThrow(/base ref/);
    write({});
    expect(checkUntrackedReviewGap({ dir, cycle: 1, baseRef: 'main', outDir: out }).ok).toBe(true);
  });

  it('Step 6: the documented ways to take a user\'s file out of the change all end in OK, and the file stays (cycle 4 L2)', () => {
    const { checkUntrackedReviewGap } = require('./quality-check-context');
    const gap = () => checkUntrackedReviewGap({ dir, cycle: 1, baseRef: 'main', outDir: out });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    git(dir, 'add', 'a.txt');
    git(dir, 'commit', '-q', '-m', 'the change');
    for (const f of ['staged.txt', 'alone.txt', 'mixed.txt']) fs.writeFileSync(path.join(dir, f), `the user's ${f}\n`);
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    // (b) staged only: git rm --cached is enough.
    git(dir, 'add', 'staged.txt');
    expect(gap().gap).toEqual(['staged.txt']);
    git(dir, 'rm', '-q', '--cached', '--', 'staged.txt');
    expect(gap().ok).toBe(true);
    // (a) the last commit holds only that file: amend cannot (empty commit); reset --soft, then rm --cached.
    git(dir, 'add', 'alone.txt');
    git(dir, 'commit', '-q', '-m', 'oops');
    expect(gap().gap).toEqual(['alone.txt']);
    git(dir, 'rm', '-q', '--cached', '--', 'alone.txt');
    expect(() => git(dir, 'commit', '-q', '--amend', '--no-edit')).toThrow(); // "would make it empty"
    git(dir, 'add', 'alone.txt');
    git(dir, 'reset', '-q', '--soft', 'HEAD~1');
    git(dir, 'rm', '-q', '--cached', '--', 'alone.txt');
    expect(gap().ok).toBe(true);
    // The last commit holds that file and more: rm --cached, then commit --amend.
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTHREE\n');
    git(dir, 'add', 'a.txt', 'mixed.txt');
    git(dir, 'commit', '-q', '-m', 'more of the change');
    expect(gap().gap).toEqual(['mixed.txt']);
    git(dir, 'rm', '-q', '--cached', '--', 'mixed.txt');
    git(dir, 'commit', '-q', '--amend', '--no-edit');
    expect(gap().ok).toBe(true);
    for (const f of ['staged.txt', 'alone.txt', 'mixed.txt']) expect(fs.readFileSync(path.join(dir, f), 'utf8')).toBe(`the user's ${f}\n`);
  });

  it('Step 6: a last commit holding only two of the user\'s files is undone with reset --soft, then rm --cached of both (cycle 5 L3)', () => {
    const { checkUntrackedReviewGap } = require('./quality-check-context');
    const gap = () => checkUntrackedReviewGap({ dir, cycle: 1, baseRef: 'main', outDir: out });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    git(dir, 'add', 'a.txt');
    git(dir, 'commit', '-q', '-m', 'the change');
    fs.writeFileSync(path.join(dir, 'notes1.md'), 'the user\'s first note\n');
    fs.writeFileSync(path.join(dir, 'notes2.md'), 'the user\'s second note\n');
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    git(dir, 'add', 'notes1.md', 'notes2.md');
    git(dir, 'commit', '-q', '-m', 'oops, both');
    expect(gap().gap).toEqual(['notes1.md', 'notes2.md']);
    // The CLI must agree before and after.
    const cli = () => spawnSync(process.execPath, [CLI, 'quality-context', '--cycle', '1', '--base', 'main', '--out', out, '--check-untracked'], { cwd: dir, encoding: 'utf8' });
    expect(cli().stdout.trim().split('\n').pop()).toMatch(/^untracked-check: NG - 2 file\(s\)/);
    git(dir, 'reset', '-q', '--soft', 'HEAD~1');
    git(dir, 'rm', '-q', '--cached', '--', 'notes1.md', 'notes2.md');
    expect(gap()).toMatchObject({ ok: true, gap: [] });
    const after = cli();
    expect(after.status, after.stderr).toBe(0);
    expect(after.stdout.trim().split('\n').pop()).toMatch(/^untracked-check: OK/);
    expect(fs.readFileSync(path.join(dir, 'notes1.md'), 'utf8')).toBe('the user\'s first note\n');
    expect(fs.readFileSync(path.join(dir, 'notes2.md'), 'utf8')).toBe('the user\'s second note\n');
    expect(git(dir, 'log', '-1', '--format=%s').trim()).toBe('the change'); // the change itself is kept
  });

  it('Step 6: a path the change deletes is never reported, even with a user\'s file there (L3)', () => {
    const { checkUntrackedReviewGap } = require('./quality-check-context');
    fs.writeFileSync(path.join(dir, 'local.cfg'), 'tracked once\n');
    git(dir, 'add', 'local.cfg');
    git(dir, 'commit', '-q', '-m', 'tracked by mistake');
    git(dir, 'checkout', '-q', '-b', 'untrack');
    git(dir, 'rm', '-q', '--cached', 'local.cfg'); // the change deletes it; the user's file stays untracked
    git(dir, 'mv', 'a.txt', 'b.txt'); // the source of a move: a deletion
    fs.writeFileSync(path.join(dir, 'a.txt'), 'the user\'s new a.txt\n');
    git(dir, 'commit', '-q', '-m', 'untrack and move');
    const base = String(git(dir, 'rev-parse', 'HEAD~1')).trim();
    buildContextPack({ dir, cycle: 1, baseRef: base, outDir: out });
    const gap = checkUntrackedReviewGap({ dir, cycle: 1, baseRef: base, outDir: out });
    expect(gap).toMatchObject({ ok: true, gap: [] });
    expect(gap.untrackedAtReview).toBe(2); // local.cfg and the new a.txt were untracked at the review
  });

  it('a tampered previous meta.json never puts names into the context or the gap check', () => {
    const { checkUntrackedReviewGap } = require('./quality-check-context');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const metaPath = path.join(out, 'cycle-1', 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    fs.writeFileSync(metaPath, JSON.stringify({ ...meta, untracked: ['../../etc/passwd', 12, null, 'a.txt'] }));
    // Only names git reports for the change can come back: a.txt is changed, the rest is ignored.
    const gap = checkUntrackedReviewGap({ dir, cycle: 1, baseRef: 'main', outDir: out });
    expect(gap.gap).toEqual(['a.txt']);
    expect(JSON.stringify(gap)).not.toContain('etc/passwd');
    // A deletion list with a path outside the repository disables the fix diff instead of reading it.
    fs.writeFileSync(metaPath, JSON.stringify({ ...meta, snapshotDeleted: ['../../etc/passwd'] }));
    const next = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
    expect(next.fixDiff).toBeNull();
    expect(next.fixDiffSkippedReason).toContain('有効な snapshotDeleted が無い');
    expect(readContext(next)).not.toContain('etc/passwd');
  });

  it('reports deleted files as changed but not snapshotted, and still creates the snapshot directory', () => {
    fs.rmSync(path.join(dir, 'a.txt'));
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const context = readContext(result);
    expect(result.names).toEqual(['a.txt']);
    expect(result.integrityOk).toBe(true);
    expect(result.snapshotCopied).toEqual([]);
    expect(result.snapshotSkipped).toEqual([{ path: 'a.txt', reason: '削除' }]);
    expect(context).toContain('a.txt（削除）');
    expect(fs.existsSync(result.snapshotDir)).toBe(true);
  });

  it('does not copy the target of a symbolic link into the snapshot', () => {
    const target = path.join(out, 'secret.txt');
    fs.writeFileSync(target, 'secret\n');
    fs.symlinkSync(target, path.join(dir, 'link.txt'));
    git(dir, 'add', 'link.txt');
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    expect(result.names).toEqual(['link.txt']);
    expect(result.snapshotCopied).toEqual([]);
    expect(result.snapshotSkipped[0].reason).toContain('シンボリックリンク');
    expect(fs.existsSync(path.join(result.snapshotDir, 'link.txt'))).toBe(false);
  });

  // 3.11.1 (#279). Until then a link that replaced a reviewed file showed as its deletion only, in every later cycle.
  it('fix diff: a change between nothing, a file, a link and another link shows both sides, without following the link', () => {
    const outside = path.join(out, 'outside.txt');
    fs.writeFileSync(outside, 'behind the link\n');
    const FORMS = { nothing: null, file: ['100644', 'text\n'], link: ['120000', outside.split(path.sep).join('/')], 'another link': ['120000', 'a.txt'] };
    const target = path.join(dir, 'rules.md');
    const place = (form) => {
      fs.rmSync(target, { force: true });
      git(dir, 'rm', '-q', '--cached', '--ignore-unmatch', 'rules.md');
      if (!FORMS[form]) return;
      const [mode, text] = FORMS[form];
      if (mode === '120000') fs.symlinkSync(text, target);
      else fs.writeFileSync(target, text);
      const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: text, encoding: 'utf8' }).trim();
      git(dir, 'update-index', '--add', '--cacheinfo', `${mode},${oid},rules.md`);
    };
    for (const base of ['nothing', 'file', 'link']) {
      place(base);
      git(dir, 'commit', '-q', '--allow-empty', '-m', base);
      const baseRef = git(dir, 'rev-parse', 'HEAD').trim();
      for (const reviewed of Object.keys(FORMS)) for (const now of Object.keys(FORMS)) {
        place(reviewed);
        buildContextPack({ dir, cycle: 1, baseRef, outDir: out });
        place(now);
        const { fixDiff } = buildContextPack({ dir, cycle: 2, baseRef, outDir: out });
        const patch = fs.readFileSync(fixDiff.path, 'utf8');
        const [from, to] = [FORMS[reviewed]?.[0], FORMS[now]?.[0]];
        const modes = reviewed === now ? []
          : from === to ? [`index ${to}`]
            : [...(from ? [`deleted file mode ${from}`] : []), ...(to ? [`new file mode ${to}`] : [])];
        const label = [base, reviewed, now];
        expect([label, (patch.match(/^(?:(?:deleted|new) file mode|index \S+) \d{6}$/gm) || []).map((l) => l.replace(/^index \S+/, 'index'))]).toEqual([label, modes]);
        expect([label, fixDiff.files]).toEqual([label, modes.length ? ['rules.md'] : []]);
        expect([label, [...patch.matchAll(/^diff --git (.*)$/gm)].map((m) => m[1])]).toEqual([label, modes.map(() => 'a/rules.md b/rules.md')]);
        if (modes.length && from) expect([label, patch]).toEqual([label, expect.stringContaining(`\n-${FORMS[reviewed][1].trim()}\n`)]);
        if (modes.length && to) expect([label, patch]).toEqual([label, expect.stringContaining(`\n+${FORMS[now][1].trim()}\n`)]);
        expect(patch).not.toContain('behind the link');
      }
      place('nothing');
    }
  }, 240000);

  it('fix diff: a link of the base that git checked out as a plain file shows its new text, not a change of type', () => {
    git(dir, 'config', 'core.symlinks', 'false');
    const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: 'a.txt', encoding: 'utf8' }).trim();
    git(dir, 'update-index', '--add', '--cacheinfo', `120000,${oid},rules.md`);
    git(dir, 'commit', '-q', '-m', 'link');
    git(dir, 'checkout', '-q', '--', 'rules.md');
    const baseRef = git(dir, 'rev-parse', 'HEAD').trim();
    buildContextPack({ dir, cycle: 1, baseRef, outDir: out });
    fs.writeFileSync(path.join(dir, 'rules.md'), 'src/b.js');
    const { fixDiff } = buildContextPack({ dir, cycle: 2, baseRef, outDir: out });
    const patch = fs.readFileSync(fixDiff.path, 'utf8');
    expect(patch.match(/^diff --git /gm)).toHaveLength(1);
    expect(patch).toContain('\n-a.txt\n');
    expect(patch).toContain('\n+src/b.js\n');
  });

  // A junction needs no privilege on Windows; elsewhere the type is ignored and a symbolic link is made.
  it('a folder replaced by a link is not read through: its files are deletions in the snapshot and the fix diff', () => {
    fs.writeFileSync(path.join(dir, 'src', 'b.js'), 'module.exports = 2;\n');
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const outside = path.join(out, 'elsewhere');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'b.js'), 'behind the link\n');
    fs.rmSync(path.join(dir, 'src'), { recursive: true });
    fs.symlinkSync(outside, path.join(dir, 'src'), 'junction');
    const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
    expect(result.snapshotCopied).toEqual([]);
    const patch = fs.readFileSync(result.fixDiff.path, 'utf8');
    expect(patch).toContain('--- a/src/b.js\n+++ /dev/null');
    expect(patch).not.toContain('behind the link');
  });

  it('link metadata cannot introduce paths outside the repository, and may be absent', () => {
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const metaPath = path.join(out, 'cycle-1', 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    expect(meta.snapshotLinks).toEqual([]);
    for (const [links, ok] of [[undefined, true], [[{ path: '../outside.txt', target: 'a' }], false], [[{ path: 'a.txt' }], false], [[null], false], [{}, false]]) {
      fs.writeFileSync(metaPath, JSON.stringify({ ...meta, snapshotLinks: links }));
      const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
      expect([links, result.fixDiff !== null]).toEqual([links, ok]);
      if (!ok) expect(result.fixDiffSkippedReason).toContain('snapshotLinks');
    }
  });

  it('creates the snapshot directories, nested ones included, with mode 0700', () => {
    fs.writeFileSync(path.join(dir, 'src', 'b.js'), 'module.exports = 2;\n');
    fs.mkdirSync(path.join(dir, 'deep', 'er'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'deep', 'er', 'new.js'), 'new\n');
    git(dir, 'add', path.join('deep', 'er', 'new.js'));
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    for (const rel of ['', 'src', 'deep', path.join('deep', 'er')]) {
      expect(fs.statSync(path.join(result.snapshotDir, rel)).mode & 0o777).toBe(0o700);
    }
  });

  it('keeps CRLF changes visible in the diff', () => {
    // Base has LF; the working tree switches the file to CRLF. The diff must
    // show the \r, not normalise it away.
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\r\ntwo\r\n');
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const diff = fs.readFileSync(result.diffPath, 'utf8');
    expect(diff).toContain('-one\n');
    expect(diff).toContain('+one\r\n');
  });

  it('uses a longer fence when the inline diff contains backtick fences', () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n```\ncode\n```\n');
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const context = readContext(result);
    expect(context).toContain('\n````diff\n');
    expect(context).toContain('\n````\n');
  });

  it.each(['one\ntwo\n', 'restored with edits\n'])('restored deletion is a complete addition: %j', (contents) => {
    fs.unlinkSync(path.join(dir, 'a.txt'));
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    fs.writeFileSync(path.join(dir, 'a.txt'), contents);
    const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
    expect(result.fixDiff.files).toEqual(['a.txt']);
    const patch = fs.readFileSync(result.fixDiff.path, 'utf8');
    expect(patch).toContain('--- /dev/null\n+++ b/a.txt');
    for (const line of contents.trimEnd().split('\n')) expect(patch).toContain(`+${line}`);
  });

  it('empty file existence changes appear in the fix diff', () => {
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    fs.writeFileSync(path.join(dir, '.nojekyll'), '');
    git(dir, 'add', '.nojekyll');
    const added = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
    expect(added.fixDiff.files).toEqual(['.nojekyll']);
    expect(fs.readFileSync(added.fixDiff.path, 'utf8')).toContain('new file mode');
    git(dir, 'rm', '-q', '-f', '.nojekyll');
    const deleted = buildContextPack({ dir, cycle: 3, baseRef: 'main', outDir: out });
    expect(deleted.fixDiff.files).toEqual(['.nojekyll']);
    expect(fs.readFileSync(deleted.fixDiff.path, 'utf8')).toContain('deleted file mode');
  });

  it.each(['cycle-1', 'cycle-1/snapshot', 'cycle-1/.prev'])('output links are rejected before modifying files: %s', (rel) => {
    const target = path.join(dir, 'protected');
    fs.mkdirSync(target);
    fs.mkdirSync(path.join(target, 'snapshot'));
    fs.writeFileSync(path.join(target, 'snapshot', 'keep.txt'), 'keep');
    const link = path.join(out, rel);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(target, link);
    try {
      expect(() => buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out })).toThrow(/unsafe output/i);
      expect(fs.readFileSync(path.join(target, 'snapshot', 'keep.txt'), 'utf8')).toBe('keep');
      expect(fs.existsSync(path.join(target, 'context.md'))).toBe(false);
    } finally {
      // Remove only the test link, never its target.
      if (fs.existsSync(link) && fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link);
    }
  });

  it('output hard links are rejected before overwriting their target', () => {
    const target = path.join(dir, 'keep.txt');
    fs.writeFileSync(target, 'keep');
    fs.mkdirSync(path.join(out, 'cycle-1'));
    fs.linkSync(target, path.join(out, 'cycle-1', 'diff.patch'));
    expect(() => buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out })).toThrow(/unsafe output/i);
    expect(fs.readFileSync(target, 'utf8')).toBe('keep');
  });

  it('legacy deletion metadata is not silently treated as unchanged files', () => {
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const metaPath = path.join(out, 'cycle-1', 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    delete meta.snapshotDeleted;
    fs.writeFileSync(metaPath, JSON.stringify(meta));
    const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
    expect(result.fixDiff).toBeNull();
    expect(result.fixDiffSkippedReason).toContain('snapshotDeleted');
  });

  it('deletion metadata cannot introduce paths outside the repository', () => {
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const metaPath = path.join(out, 'cycle-1', 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    meta.snapshotDeleted = ['../outside.txt'];
    fs.writeFileSync(metaPath, JSON.stringify(meta));
    const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out });
    expect(result.fixDiff).toBeNull();
    expect(result.fixDiffSkippedReason).toContain('snapshotDeleted');
  });

  it('replaces an existing snapshot of the same cycle and says so', () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    const result = buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
    expect(result.replacedSnapshot).toBe(true);
  });

  it('rejects an output directory inside the repository, also through a symlink', () => {
    expect(() => buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: path.join(dir, 'qc') })).toThrow(/outside the repository/);
    const link = path.join(out, 'link-into-repo');
    fs.symlinkSync(path.join(dir, 'src'), link);
    expect(() => buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: path.join(link, 'qc') })).toThrow(/outside the repository/);
    expect(fs.existsSync(path.join(dir, 'src', 'qc'))).toBe(false);
  });

  it('#138: treats ..quality as a name inside the repository, but ../outside as outside', () => {
    expect(() => buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: path.join(dir, '..quality') })).toThrow(/outside the repository/);
    expect(() => buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: path.join(dir, 'quality') })).toThrow(/outside the repository/);
    const outside = path.join(out, 'x');
    expect(() => buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: outside })).not.toThrow();
    expect(fs.existsSync(path.join(dir, '..quality'))).toBe(false);
  });

  it('rejects a base ref starting with "-", an unresolvable ref, and a bad cycle', () => {
    expect(() => buildContextPack({ dir, cycle: 1, baseRef: '--output=pwned', outDir: out })).toThrow(/base ref/);
    expect(() => buildContextPack({ dir, cycle: 1, baseRef: 'no/such-ref', outDir: out })).toThrow(/rev-parse/);
    expect(() => buildContextPack({ dir, cycle: 1, baseRef: 'main branch', outDir: out })).toThrow(/whitespace/);
    expect(() => buildContextPack({ dir, cycle: 0, baseRef: 'main', outDir: out })).toThrow(/cycle/);
    expect(() => buildContextPack({ dir, cycle: 1.5, baseRef: 'main', outDir: out })).toThrow(/cycle/);
    expect(fs.existsSync(path.join(dir, 'pwned'))).toBe(false);
  });

  describe('default output directory (3.7.2, S5)', () => {
    const made = [];
    afterEach(() => {
      for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
    });
    const fresh = (repo) => {
      const d = defaultOutDir(repo);
      made.push(path.dirname(d));
      return d;
    };

    it('is a new private directory under the OS temp dir on every call, never a fixed path', () => {
      // Break: the fixed <tmp>/ai-dev-helm/<repo>-<hash>/quality-check came back - another local user could create
      // it (or a link there) first, and the pack was written into it as found.
      const a = fresh(path.join(os.tmpdir(), 'proj', 'ai-dev-helm'));
      const b = fresh(path.join(os.tmpdir(), 'proj', 'ai-dev-helm'));
      expect(a).not.toBe(b);
      for (const d of [a, b]) {
        const parent = path.dirname(d);
        expect(path.dirname(parent)).toBe(path.resolve(os.tmpdir()));
        expect(path.basename(parent)).toMatch(/^ai-dev-helm-qc-ai-dev-helm-/);
        expect(path.basename(d)).toBe('quality-check');
        const st = fs.lstatSync(parent);
        expect(st.isDirectory() && !st.isSymbolicLink()).toBe(true);
        expect(fs.readdirSync(parent)).toEqual([]);
        expect(st.mode & 0o777).toBe(0o700);
        expect(st.uid).toBe(process.getuid());
      }
      expect(path.basename(path.dirname(fresh(path.join(os.tmpdir(), 'a b/../$x;y'))))).toMatch(/^ai-dev-helm-qc-_x_y-/);
    });

    it('cycle 1 without an outDir writes into its own new directory', () => {
      fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
      const result = buildContextPack({ dir, cycle: 1, baseRef: 'main' });
      const parent = path.dirname(path.dirname(path.dirname(result.contextPath)));
      made.push(parent);
      expect(path.dirname(parent)).toBe(path.resolve(os.tmpdir()));
      expect(path.basename(parent)).toMatch(/^ai-dev-helm-qc-/);
      expect(fs.existsSync(result.contextPath)).toBe(true);
      const again = buildContextPack({ dir, cycle: 1, baseRef: 'main' });
      made.push(path.dirname(path.dirname(path.dirname(again.contextPath))));
      expect(again.contextPath).not.toBe(result.contextPath);
      expect(again.replacedSnapshot).toBe(false);
    });

    it('a later cycle and --check-untracked need the outDir of the earlier cycle', () => {
      const { checkUntrackedReviewGap } = require('./quality-check-context');
      buildContextPack({ dir, cycle: 1, baseRef: 'main', outDir: out });
      // No directory is made before the refusal (watched on the call itself: the shared temp dir may change meanwhile).
      const mkdtemp = vi.spyOn(fs, 'mkdtempSync');
      try {
        expect(() => buildContextPack({ dir, cycle: 2, baseRef: 'main' })).toThrow(/cycle 2 reads the output of an earlier cycle: pass the --out.*If no earlier cycle generated a context, pass a new private directory/);
        expect(() => checkUntrackedReviewGap({ dir, cycle: 1, baseRef: 'main' })).toThrow(/--check-untracked reads the output of an earlier cycle/);
        expect(mkdtemp).not.toHaveBeenCalled();
      } finally {
        mkdtemp.mockRestore();
      }
      expect(buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: out }).contextPath).toBe(path.join(out, 'cycle-2', 'context.md'));
      // 3.11.1 (#279, G4): a cycle that skipped Step 4 has no context; the check takes the last cycle that has one.
      expect(() => checkUntrackedReviewGap({ dir, cycle: 3, baseRef: 'main', outDir: out })).toThrow(/cannot read .*meta\.json/);
      expect(checkUntrackedReviewGap({ dir, cycle: 2, baseRef: 'main', outDir: out }).ok).toBe(true);
    });

    // 3.11.1 (#279, G5): cycle 1 ended at Step 2-3, so the first context is cycle 2's.
    it('the first context may be a later cycle\'s, in a new directory given with --out', () => {
      const result = buildContextPack({ dir, cycle: 2, baseRef: 'main', outDir: path.join(out, 'new', 'quality-check') });
      expect(result.fixDiff).toBeNull();
      expect(readContext(result)).toContain('前サイクル（cycle 1）の統合指摘一覧');
    });

    // Break: the new directory was made first and the repository check came after, leaving it inside the repository.
    it('refuses an OS temp dir inside the repository before making anything there, and makes a missing one', () => {
      const keys = ['TMPDIR', 'TMP', 'TEMP'];
      const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
      const setTmp = (p) => { for (const k of keys) process.env[k] = p; };
      try {
        const inside = path.join(dir, 'tmp-inside');
        fs.mkdirSync(inside);
        setTmp(inside);
        expect(() => defaultOutDir(dir)).toThrow(/OS temp dir .* is inside the repository: pass --out/);
        expect(() => buildContextPack({ dir, cycle: 1, baseRef: 'main' })).toThrow(/inside the repository/);
        expect(fs.readdirSync(inside)).toEqual([]);
        // The same temp dir reached through a link outside the repository is still inside.
        const link = path.join(out, 'tmp-link');
        fs.symlinkSync(inside, link);
        setTmp(link);
        expect(() => defaultOutDir(dir)).toThrow(/OS temp dir .* is inside the repository/);
        setTmp(path.join(link, 'not-yet'));
        expect(() => defaultOutDir(dir)).toThrow(/OS temp dir .* is inside the repository/);
        expect(fs.readdirSync(inside)).toEqual([]);
        expect(fs.existsSync(path.join(inside, 'not-yet'))).toBe(false);
        const missing = path.join(out, 'no-such-tmp', 'deeper');
        setTmp(missing);
        const d = defaultOutDir(dir);
        expect(path.dirname(path.dirname(d))).toBe(path.resolve(missing));
      } finally {
        for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
      }
    });
  });

  describe('diff header parsing (integrity proof)', () => {
    const { headerPath, unquoteC, checkIntegrity } = _internal;

    it('decodes C-quoted headers: escapes, octal UTF-8, tabs, and astral characters', () => {
      expect(unquoteC('"a/\\350\\250\\255\\350\\250\\210.md"')).toBe('a/設計.md');
      expect(headerPath('diff --git "a/x\\"y.md" "b/x\\"y.md"')).toBe('x"y.md');
      expect(headerPath('diff --git "a/back\\\\slash" "b/back\\\\slash"')).toBe('back\\slash');
      expect(headerPath('diff --git "a/tab\\there" "b/tab\\there"')).toBe('tab\there');
      expect(headerPath('diff --git "a/x\\"😀.md" "b/x\\"😀.md"')).toBe('x"😀.md');
      expect(headerPath('diff --git "a/\\350\\250\\255\\350\\250\\210.md" "b/\\350\\250\\255\\350\\250\\210.md"')).toBe('設計.md');
    });

    it('accepts plain headers with spaces and " b/" inside the path', () => {
      expect(headerPath('diff --git a/x b/x')).toBe('x');
      expect(headerPath('diff --git a/has space.md b/has space.md')).toBe('has space.md');
      expect(headerPath('diff --git a/x b/c.md b/x b/c.md')).toBe('x b/c.md');
      expect(headerPath('diff --git a/x b/x\r')).toBe('x');
    });

    it('rejects headers whose two sides differ, in both the plain and the quoted form', () => {
      expect(headerPath('diff --git a/one b/two')).toBeNull();
      expect(headerPath('diff --git "a/x\\"y" "b/COMPLETELY-OTHER"')).toBeNull();
      expect(headerPath('diff --git "a/x" b/x')).toBeNull();
      expect(headerPath('diff --git "a/unterminated')).toBeNull();
    });

    it('rejects headers produced by a non-default prefix configuration', () => {
      expect(headerPath('diff --git a.txt a.txt')).toBeNull(); // diff.noprefix
      expect(headerPath('diff --git c/a.txt w/a.txt')).toBeNull(); // diff.mnemonicPrefix
      expect(headerPath('diff --git src/a.txt b/a.txt')).toBeNull(); // diff.srcPrefix
      expect(checkIntegrity(['a.txt'], 'diff --git a.txt a.txt\n').ok).toBe(false);
      expect(checkIntegrity(['real.txt'], 'diff --git "a/real.txt" "b/TOTALLY-OTHER"\n').ok).toBe(false);
      expect(checkIntegrity(['a.txt'], 'diff --git a/a.txt b/a.txt\n').ok).toBe(true);
      // 3.11.1 (#279, G6): a type change gives one path two headers; a missing or an extra path is still a mismatch.
      const two = 'diff --git a/a.txt b/a.txt\ndeleted\ndiff --git a/a.txt b/a.txt\nnew\n';
      expect(checkIntegrity(['a.txt'], two)).toEqual({ ok: true, headerCount: 1 });
      expect(checkIntegrity(['a.txt', 'b.txt'], two).ok).toBe(false);
      expect(checkIntegrity([], two).ok).toBe(false);
    });
  });

  describe('CLI `ai-dev-helm quality-context`', () => {
    const run = (args, cwd = dir) => spawnSync(process.execPath, [CLI, 'quality-context', ...args], { cwd, encoding: 'utf8' });

    it('writes the pack and reports the summary', () => {
      fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
      const r = run(['--cycle', '1', '--base', 'main', '--out', out]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain('context.md');
      expect(r.stdout).toContain('integrity: ok');
      expect(r.stdout).not.toContain('warning:');
      expect(fs.existsSync(path.join(out, 'cycle-1', 'context.md'))).toBe(true);
      expect(r.stdout).toContain(`out: ${path.resolve(out)}\n`);
    });

    // 3.7.2 (#234, quality-check C1-P1): without a session scratchpad the skill runs cycle 1 without --out and passes
    // the directory the command made (the `out:` line) to the later cycles and to --check-untracked.
    it('without --out prints the new private directory, and a later cycle and --check-untracked take it as --out', () => {
      fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
      const r = run(['--cycle', '1', '--base', 'main']);
      expect(r.status, r.stderr).toBe(0);
      const m = r.stdout.match(/^out: (.+) \(a new private directory: pass it as --out to the later cycles and to --check-untracked; after the merge, `npx -y @crearize\/ai-dev-helm@\S+ leftovers --clean --branch <branch>` removes it\)$/m);
      expect(m, r.stdout).not.toBeNull();
      const made = m[1];
      try {
        expect(path.basename(made)).toBe('quality-check');
        expect(path.dirname(path.dirname(made))).toBe(path.resolve(os.tmpdir()));
        expect(fs.existsSync(path.join(made, 'cycle-1', 'context.md'))).toBe(true);
        expect(run(['--cycle', '2', '--base', 'main']).status).toBe(1);
        const two = run(['--cycle', '2', '--base', 'main', '--out', made]);
        expect(two.status, two.stderr).toBe(0);
        expect(two.stdout).toContain(`out: ${made}\n`);
        expect(fs.existsSync(path.join(made, 'cycle-2', 'context.md'))).toBe(true);
        expect(run(['--check-untracked', '--cycle', '2', '--base', 'main', '--out', made]).status).toBe(0);
      } finally {
        fs.rmSync(path.dirname(made), { recursive: true, force: true });
      }
    });

    it('works from a subdirectory of the repository', () => {
      fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
      const r = run(['--cycle', '1', '--base', 'main', '--out', out], path.join(dir, 'src'));
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain('snapshot:');
      expect(r.stdout).toContain('(1 files)');
    });

    it('warns by name about every untracked file, and --check-untracked passes or fails the gap check', () => {
      fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
      fs.writeFileSync(path.join(dir, 'draft.js'), 'x\n');
      const r = run(['--cycle', '1', '--base', 'main', '--out', out]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain('WARNING: 1 untracked file(s) are not part of the reviewed change: draft.js. If any belongs to the change, git add it (git add -N is enough) and rebuild the context.');
      const okRun = run(['--cycle', '1', '--base', 'main', '--out', out, '--check-untracked']);
      expect(okRun.status, okRun.stderr).toBe(0);
      expect(okRun.stdout).toContain('untracked-check: OK');
      git(dir, 'add', 'draft.js');
      const ngRun = run(['--cycle', '1', '--base', 'main', '--out', out, '--check-untracked']);
      expect(ngRun.status).toBe(1);
      expect(ngRun.stdout).toContain('  draft.js\nCreate no flag and push nothing. For each name: if it belongs to the change, rebuild the context as a new cycle and redo the review. If it does not (the user\'s file), keep the file and take it out of the change - its content stays in the history and goes up with a push: if it is only staged, git rm --cached -- <names> is enough; if it is in the last commit and not pushed yet, git rm --cached -- <names>, then git commit --amend --no-edit (when that commit holds only the files listed here, git reset --soft HEAD~1, then git rm --cached -- <names>); if it is in an earlier commit or already pushed, stop and name the files (exception X3). Then run this check again. If unsure, stop and ask the owner, naming the files.');
      expect(ngRun.stdout.trim().split('\n').pop()).toBe('untracked-check: NG - 1 file(s) untracked (so not reviewed) at cycle 1 are now part of the change (listed above)');
      // Taken out of the change without deleting the file: OK again.
      git(dir, 'rm', '-q', '--cached', '--', 'draft.js');
      const again = run(['--cycle', '1', '--base', 'main', '--out', out, '--check-untracked']);
      expect(again.status, again.stderr).toBe(0);
      expect(again.stdout.trim().split('\n').pop()).toMatch(/^untracked-check: OK/);
      expect(fs.existsSync(path.join(dir, 'draft.js'))).toBe(true);
      // Not a verdict: no context for that cycle (exit 2), and an old meta.json without the list (exit 2, not OK).
      const missing = run(['--cycle', '9', '--base', 'main', '--out', out, '--check-untracked']);
      expect(missing.status).toBe(2);
      expect(missing.stdout).not.toContain('untracked-check:');
      const metaPath = path.join(out, 'cycle-1', 'meta.json');
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      delete meta.untracked;
      fs.writeFileSync(metaPath, JSON.stringify(meta));
      const old = run(['--cycle', '1', '--base', 'main', '--out', out, '--check-untracked']);
      expect(old.status).toBe(2);
      expect(old.stderr).toContain('has no untracked list (written by an older version): rebuild the context with this version, then check again');
      expect(old.stderr).toContain('No verdict. If the context has to be rebuilt, rebuild it as a new cycle and redo the review');
    });

    it('warns with the right count when there are many untracked files', () => {
      makeUntracked(dir, 'build', UNTRACKED_CAP + 1);
      fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
      const r = run(['--cycle', '1', '--base', 'main', '--out', out]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(`warning: ${UNTRACKED_CAP + 1} untracked files (not reviewed, not snapshotted) - fix .gitignore if these are build outputs; commit what belongs to the change`);
    });

    it('fails cleanly on bad input, with the stack only under --verbose', () => {
      const r = run(['--cycle', 'abc', '--base', 'main', '--out', out]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('Error: cycle must be a positive integer');
      expect(r.stderr).not.toMatch(/^\s+at /m);

      const v = run(['--cycle', '1', '--base', 'no/such-ref', '--out', out, '--verbose']);
      expect(v.status).toBe(1);
      expect(v.stderr).toContain('Error: git rev-parse');
      expect(v.stderr).toMatch(/^\s+at /m);
    });
  });
});

// H-13: one base-ref rule for the hook and quality-context. Remote-tracking
// trunk first; the local trunk only when there is none (an adopter without a
// remote); a clear error when neither exists.
describe('resolveBaseRef (H-13)', () => {
  const { resolveBaseRef } = require('./quality-check-context');
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-base-'));
    seedRepo(dir);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('uses the local main without a remote, and origin/main once it exists', () => {
    expect(resolveBaseRef(dir)).toBe('main');
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'main');
    expect(resolveBaseRef(dir)).toBe('origin/main');
  });

  it('defaults the context pack to that ref and refuses when there is no trunk at all', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-base-out-'));
    try {
      expect(readContext(buildContextPack({ dir, cycle: 1, outDir: out }))).toMatch(/基準 ref: main /);
      git(dir, 'branch', '-m', 'main', 'trunk');
      expect(() => resolveBaseRef(dir)).toThrow(/no base ref/);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
});
