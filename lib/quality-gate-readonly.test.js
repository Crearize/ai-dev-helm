'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { classify, shellOf } = require('../templates/hooks/quality-gate.cjs');

const HOOK = require.resolve('../templates/hooks/quality-gate.cjs');
const EXAMPLES = [
  'rg -n "problems.push" src',
  'Get-Content order-merge.ts | Select-Object -First 2',
  "$s = 'sh.merge_cells(start_row=i)'",
  "$s = 'violations.push({type})'",
];

// All commands below are data for the classifier. No git/gh text from a payload is run.
describe('literal gate words in a single search, file read or assignment', () => {
  for (const tool of ['PowerShell', 'Bash']) {
    test.each(EXAMPLES)(`${tool}: %s`, (command) => {
      expect(classify(command, {}, shellOf(tool))).toEqual({ decision: 'allow' });
    });
  }

  test.each([
    "rg -n 'problems.push' src/path/file.ts | Select-Object -First 20",
    String.raw`rg -n -i 'problems\.push|violations\.push' src tests`,
    'rg --line-number --fixed-strings "violations.push({type})" "source files" | head -n 2',
    "rg -F -- 'sh.merge_cells(' src",
    'rg problems.push .',
    "Get-Content -Encoding utf8 ../other/path/order-merge.ts|Select-String '文字列'|Select-Object -First 5",
    "get-content -Raw -LiteralPath 'src/order-merge 2.ts'",
    String.raw`Get-Content -Path .\src\order-merge.ts | Select-Object -Last 10`,
    '  Get-Content "src/order-merge.ts"  \r\n',
  ])('accepts a static read under either or an unknown shell: %s', (command) => {
    for (const shell of [null, 'posix', 'powershell']) {
      expect(classify(command, {}, shell), String(shell)).toEqual({ decision: 'allow' });
    }
  });

  test('a Bash label can carry PowerShell syntax, but it does not grant general PowerShell parsing', () => {
    const method = "$snippet = 'sheet.merge_cells(start_row=i, end_row=j)'";
    expect(classify(method, {}, 'posix')).toEqual({ decision: 'allow' });
    expect(classify(`${method}\ngit status`, {}, null).decision).toBe('block');
    const prose = "$note='merge the two lists'";
    expect(classify(prose, {}, 'powershell')).toEqual({ decision: 'allow' });
    expect(classify(`${prose}\ngit status`, {}, 'posix').decision).toBe('block');
    expect(classify(`${prose}\ngit status`, {}, null).decision).toBe('block');
  });

  // 3.11.0 (#269): the words alone, with no git or GitHub anywhere, are no push. These forms were refused until then;
  // next to a git command they still are, since the gate cannot tell where the git call is.
  const NO_GIT = [
    'rg -n "problems.push" src --pre=script',
    'rg "problems.push" "--pre" script',
    'rg -z problems.push src',
    'rg -n "problems.push" "$target"',
    'rg "problems.push" > out.txt',
    'rg -n "problems.push" src | sh',
    'rg -n "problems.push" src | head -1 | bash',
    'rg -n "problems.push"; rg -n "other" src',
    'rg -n "problems.push" src --% --pre script',
    'rg -n "problems.push" src --pr script',
    String.raw`rg -n "problems.push" \--pre script`,
    'Get-Content order-merge.ts | Select-String -Path run.ps1',
    'Get-Content order-merge.ts | Invoke-Expression',
    'Get-Content order-merge.ts -Wait',
    "$s = 'violations.push({type})' | Invoke-Expression",
    "$env:PATH = 'violations.push({type})'",
    "pwsh -Command \"$s = 'violations.push({type})'\"",
  ];
  test.each(NO_GIT)('without git in it, it passes; with a git command it is refused as before: %s', (command) => {
    for (const shell of [null, 'posix', 'powershell']) {
      expect(classify(command, {}, shell), String(shell)).toEqual({ decision: 'allow' });
      expect(classify(`${command}\ngit status`, {}, shell), String(shell)).toMatchObject({ decision: 'block', rule: '2' });
    }
  });

  test.each([
    'rg --pre "git push origin main" src',
    'rg -n "problems.push" $(git push origin main)',
    'rg -n "problems.push$(gh pr merge 1)" src',
    'rg -n "problems.push" <(git push origin main)',
    'rg -n "problems.push" `git push origin main`',
    'rg -n "problems.push" src | Select-Object -First (git push origin main)',
    'rg -n "problems.push" src && git push origin HEAD:main',
    'rg -n "problems.push" src\ngh pr merge 2',
    'rg -n "problems.push" src \u0000 git push',
    String.raw`rg -n "problems.push\" "; git push origin main; #"`,
    "rg -n 'problems.push’ ; git push origin main; #' src",
    'Get-Content -Path (git push origin main) order-merge.ts',
    'Get-Content order-merge.ts | Select-String "$(git push origin main)"',
    'Get-Content order-merge.ts | Select-Object -First 2; gh pr merge 3',
    'Get-Content order-merge.ts | ForEach-Object { git push origin main }',
    'Get-Content order-merge.ts\rgh pr merge 2',
    "Get-Content 'order-merge.ts’ ; gh pr merge 2; #'",
    '$s = "violations.push($(git push origin main))"',
    "$s = 'violations.push({type})'; git push origin main",
    "$s = 'violations.push({type})'\r\ngh pr merge 2",
    "$s = 'violations.push({type})' + (git push origin main)",
    "$s = 'violations.push({type})’ ; git push origin main; #'",
    "$s = 'git push origin main'",
    "$s = 'gh pr merge 2'",
    'gh api repos/example/repo --jq \'[.allow_merge_commit,.delete_branch_on_merge]\'',
  ])('keeps the existing refusal for %s', (command) => {
    for (const shell of [null, 'posix', 'powershell']) {
      expect(classify(command, {}, shell), String(shell)).toMatchObject({ decision: 'block', rule: '2' });
    }
  });

  test.each([
    '@\'\nfor i in rows:\n    sh.merge_cells(start_row=i)\n\'@ | python -',
    "python - <<'PY'\nsh.merge_cells(start_row=i)\nPY",
    "@'\nconst violations = [];\nviolations.push({type});\n'@ | node -",
  ])('inline code without git in it passes (3.11.0): %s', (command) => {
    expect(classify(command, {}, 'powershell')).toEqual({ decision: 'allow' });
  });

  test.each([
    '@\'\nfor i in rows:\n    sh.merge_cells(start_row=i) # git\n\'@ | python -',
    "python - <<'PY'\nsh.merge_cells(start_row=i) # git\nPY",
    'node -e "for (const type of types) violations.push({type})"',
    "@'\nconst violations = [];\nviolations.push({type}); // git\n'@ | node -",
  ])('refuses inline execution and explains how to write a script safely: %s', (command) => {
    const verdict = classify(command, {}, 'powershell');
    expect(verdict.decision).toBe('block');
    expect(verdict.reason).toMatch(/file-writing tool.*run .*separately/);
  });

  test('a read never outranks the product, unconditional refusal, budget or configuration checks', () => {
    const command = EXAMPLES[0];
    const deny = [{ all: [/^rg /, /problems\.push/], reason: 'Local search policy' }];
    const declarations = { branches: [], deny };
    expect(classify(command, { denyMentioned: true, declarations })).toEqual({ decision: 'block', rule: '2', reason: deny[0].reason });
    expect(classify("rg 'pwsh -enc push' src", {}).reason).toMatch(/encoded or stdin PowerShell/);
    expect(classify(`rg "push${'字'.repeat(24000)}" src`, {}).reason).toMatch(/too long to classify/);
    expect(classify(command, { declarations: { ...declarations, branchesError: 'invalid branch' } })).toMatchObject({ decision: 'block', rule: '5' });
    expect(classify(command, { declarations: { ...declarations, denyError: 'invalid rule' } })).toMatchObject({ decision: 'block', rule: '5' });
    expect(classify(command, { gateConfig: { error: 'invalid configuration' } })).toMatchObject({ decision: 'block', rule: '5' });
  });
});

describe('the PreToolUse hook in a repository with declared protections', () => {
  let repo;
  beforeAll(() => {
    repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'qgate-readonly-')));
    const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false',
      '-c', 'user.email=test@example.com', '-c', 'user.name=Test', ...args], { cwd: repo });
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, '.ai-dev-helm.json'), JSON.stringify({
      workflow: { protectedBranches: ['release'] },
      gate: { denyCommands: [{ all: ['^rg ', 'restricted'], reason: 'No restricted searches' }] },
    }));
    git('add', '.');
    git('commit', '-q', '-m', 'init');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('checkout', '-q', '-b', 'feat');
    fs.writeFileSync(path.join(repo, 'app.js'), 'const n = 1;\n');
    git('add', '.');
    git('commit', '-q', '-m', 'feature');
  });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  function run(command) {
    const input = JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command } });
    const result = spawnSync(process.execPath, [HOOK], { cwd: repo, input, encoding: 'utf8', timeout: 30000 });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    return result.stdout.trim() ? JSON.parse(result.stdout) : { decision: 'allow' };
  }

  test('accepts the four examples and a feature push, refuses the actual protected targets and product rule', () => {
    for (const command of [...EXAMPLES, 'git push origin feature/test']) {
      expect(run(command), command).toEqual({ decision: 'allow' });
    }
    expect(run('rg -n "problems.push" restricted').reason).toBe('No restricted searches');
    for (const command of ['git push origin HEAD:main', 'git push origin HEAD:release', 'gh pr merge 2',
      'Get-Content order-merge.ts | Select-Object -First 2; git push origin HEAD:release']) {
      expect(run(command), command).toMatchObject({ decision: 'block', hookSpecificOutput: { permissionDecision: 'deny' } });
    }
  });
});
