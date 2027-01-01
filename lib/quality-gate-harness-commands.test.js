'use strict';

// 3.11.1 (#279): three places where the gate said no to what pushes and merges nothing - the harness's own commands,
// `git merge-base` / `git merge-tree`, and a speed-mode flag where pull requests land on a branch other than main. The
// tables are those of the design's formal check (program x what surrounds it x where the word is; what the branch
// changes x what the default branch holds x the declaration), here run through the hook itself.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { PACKAGE_ROOT } = require('./utils');
const { classify } = require('../templates/hooks/quality-gate.cjs');

const HOOK = path.join(PACKAGE_ROOT, 'templates', 'hooks', 'quality-gate.cjs');
const SHELLS = ['posix', 'powershell'];
const decide = (command, shell = 'posix', ctx = {}) => classify(command, ctx, shell).decision;

describe("the harness's own commands", () => {
  const OWN = {
    npx: (arg) => `npx -y @crearize/ai-dev-helm@3.11.1 quality-context ${arg}`.trim(),
    local: (arg) => `npx --no ai-dev-helm leftovers ${arg}`.trim(),
    budget: (arg) => `node .claude/hooks/review-budget.cjs extend ${arg}`.trim(),
  };
  const OTHER = {
    'an unknown operation': (arg) => `npx @crearize/ai-dev-helm publish ${arg}`,
    'another package': (arg) => `npx @other/tool quality-context ${arg}`,
    'the bare name, which npx may fetch from elsewhere': (arg) => `npx ai-dev-helm leftovers ${arg}`,
    'another script': (arg) => `node scripts/deploy.cjs begin ${arg}`,
    'the bare name, which npx is told to fetch': (arg) => `npx --no -y ai-dev-helm leftovers ${arg}`,
    'the same, the other way round': (arg) => `npx --yes --no ai-dev-helm leftovers ${arg}`,
    'an option of npx that runs a command': (arg) => `npx --call="git push origin main" @crearize/ai-dev-helm lint ${arg}`,
    'an option of npx that names another package': (arg) => `npx -p x @crearize/ai-dev-helm lint ${arg}`,
    'another package in the place of a version': (arg) => `npx @crearize/ai-dev-helm@npm:other lint ${arg}`,
    'a script whose name only ends alike': (arg) => `node .claude/hooks/xreview-budget.cjs begin ${arg}`,
    'an unknown operation of the budget': (arg) => `node .claude/hooks/review-budget.cjs reset ${arg}`,
  };
  const WORDS = ['--merge-only', '--branch feat/push-notification', '--reason "あと1巡見てから merge して"', '--out C:/tmp/feat-push/quality-check'];
  const ALONE = { alone: (c) => c, 'after a move': (c) => `cd ../other && ${c}`, 'with its output cut': (c) => `${c} 2>&1 | tail -5` };
  const MORE = {
    'a push behind it': (c) => `${c} && git push origin main`,
    'a push on the next line': (c) => `${c}\ngit push origin main`,
    'another command behind it': (c) => `${c}; npm run x`,
    'a push in its arguments': (c) => `${c} $(git push origin main)`,
    'a push in backticks': (c) => `${c} \`git push origin main\``,
    'a variable': (c) => `${c} $X`,
    'a file it writes': (c) => `${c} > merge.txt`,
    'a pipe': (c) => `${c} | sh`,
    'another command before it': (c) => `npm run x && ${c}`,
    'another command on the line after': (c) => `${c}\nnpm run x`,
    'another command on the line before': (c) => `npm run x\n${c}`,
    'a move that may have failed': (c) => `cd ../other; ${c}`,
    'two moves': (c) => `cd .. && cd other && ${c}`,
  };

  test('are judged by what they are, not by the words in their arguments', () => {
    for (const shell of SHELLS) {
      for (const word of WORDS) {
        for (const own of Object.values(OWN)) {
          for (const around of Object.values(ALONE)) expect([around(own(word)), decide(around(own(word)), shell)]).toEqual([around(own(word)), 'allow']);
          for (const around of Object.values(MORE)) expect([around(own(word)), decide(around(own(word)), shell)]).toEqual([around(own(word)), 'block']);
        }
        for (const other of Object.values(OTHER)) expect([other(word), decide(other(word), shell)]).toEqual([other(word), 'block']);
      }
    }
    expect(decide('node .claude/hooks/owner-guard.cjs --check')).toBe('allow');
    expect(decide('cd feat/push && node .claude/hooks/owner-guard.cjs --check')).toBe('allow');
  });

  test('the operations are those of the CLI', () => {
    const cli = fs.readFileSync(path.join(PACKAGE_ROOT, 'bin', 'cli.js'), 'utf8');
    const operations = [...cli.matchAll(/\.command\(\s*'([\w-]+)/g)].map((m) => m[1]);
    expect(operations.length).toBeGreaterThan(10);
    for (const operation of operations) expect([operation, decide(`npx @crearize/ai-dev-helm ${operation} --merge-only`)]).toEqual([operation, 'allow']);
  });

  // Every command of these forms in a document the adopters get, with a branch name that holds a gate word.
  test('every one the documents tell to run goes through', () => {
    const files = ['skills', 'shared', 'templates'].flatMap((dir) => fs.readdirSync(path.join(PACKAGE_ROOT, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md')).map((entry) => path.join(entry.parentPath, entry.name)));
    const commands = new Map();
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      const code = [...text.matchAll(/```\w*\r?\n([\s\S]*?)```/g)].flatMap((m) => m[1].replace(/\\\r?\n\s*/g, ' ').split(/\r?\n/)).concat([...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]));
      for (const line of code) {
        const command = line.replace(/\s+#\s.*$/, '').trim();
        if (!/^(?:cd \S+ && )?(?:npx (?:-\S+ )*(?:@crearize\/)?ai-dev-helm(?:@\S+)? [a-z]|node \S*(?:review-budget|owner-guard)\.cjs -?-?[a-z])/.test(command) || /…|\.\.\. /.test(command)) continue;
        // A placeholder (<…>, {…}) stands for a name; the optional part ([…]) is given too.
        // `*` is no simple form, whatever the command: with a gate word in that path, name the files one by one.
        const given = command.replace(/ai-dev-helm@<[^<>]*>/, 'ai-dev-helm@3.11.1').replace(/<[^<>]*>(?=\/\*)/, 'x').replace(/<[^<>]*>|\{[^{}]*\}/g, 'feat/push-notice').replace(/[[\]]/g, '').replace(/\s*\|\s*\S+/g, '');
        commands.set(given, path.relative(PACKAGE_ROOT, file));
      }
    }
    expect(commands.size).toBeGreaterThan(20);
    const refused = [...commands].flatMap(([command, file]) => SHELLS.filter((shell) => decide(command, shell) !== 'allow').map((shell) => `${file} (${shell}): ${command}`));
    expect(refused).toEqual([]);
  });
});

describe('git merge-base and git merge-tree', () => {
  test.each([
    'git merge-base origin/main HEAD', 'B=$(git merge-base origin/main HEAD); git diff "$B" --stat', 'git diff $(git merge-base origin/main HEAD)..HEAD | grep x',
    'git -C ../other merge-base a b | cat', 'git --no-pager -C "C:/a b" merge-tree --write-tree main feat > out.txt', 'if git merge-base --is-ancestor a b; then echo yes; fi',
    '$b = git merge-base origin/main HEAD; git log "$b..HEAD"',
  ])('are reads: %s', (command) => {
    for (const shell of SHELLS) expect(decide(command, shell)).toBe('allow');
  });

  test.each([
    'git push origin $(git merge-base a b):main', 'git merge $(git merge-base a b)', 'git merge-base a b && git push origin main', 'B=$(git merge-base a b); git rebase "$B"',
    'git branch -f main $(git merge-base a b)', 'git fetch . $(git merge-base a b):main', // they move the trunk: the wide reading stays
    'npm run merge-tree | cat; git status', 'npm run merge-base', // a task by that name may do anything
    'git merge-base-and-push | cat', 'git merge-bases a b | cat', 'git merge-file a b c | cat', 'git merge --base | cat', 'xgit merge-base a b | cat', 'git -c alias.x=y merge-base a b | cat',
  ])('do not hide the rest: %s', (command) => {
    for (const shell of SHELLS) expect(decide(command, shell)).toBe('block');
  });

  test('a declared protected branch is a trunk here too, and a declaration that cannot be read still blocks', () => {
    const ctx = (decl) => ({ protectedMentioned: true, declarations: { branches: [], branchesError: null, deny: [], denyError: null, gitError: null, ...decl } });
    const command = 'git branch -f release $(git merge-base a b)';
    expect(decide(command, 'posix', ctx({}))).toBe('allow');
    expect(decide(command, 'posix', ctx({ branches: ['release'] }))).toBe('block');
    expect(decide(command, 'posix', { ...ctx({ branches: ['release'] }), protectedMentioned: false })).toBe('block'); // declared on the trunk, not in this work tree
    expect(decide(command, 'posix', ctx({ branchesError: 'broken' }))).toBe('block');
  });
});

describe('a speed-mode flag where the default branch is not main', { timeout: 180000 }, () => {
  let root;
  beforeAll(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'qgate-base-')); });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  let count = 0;
  /** develop (the default branch) is ahead of main; feat is cut from develop. */
  const repo = ({ declared = true, isDefault = true, inBase = false, own = false, override = false, readable = true }) => {
    const dir = path.join(root, String(count += 1));
    fs.mkdirSync(dir);
    const g = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    const commit = (files) => {
      for (const [file, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), content);
      }
      g('add', '-A');
      g('commit', '-q', '-m', 'x');
    };
    const claude = (minutes) => `# a\n\n## Quality Gate Overrides\n\n- mutation_budget_minutes: ${minutes}\n`;
    g('init', '-q', '-b', 'main');
    commit({ 'app.js': '1\n', 'CLAUDE.md': claude(5), '.ai-dev-helm.json': JSON.stringify({ version: '3.11.1', ...(declared ? { workflow: { protectedBranches: ['develop'] } } : {}) }) });
    g('update-ref', 'refs/remotes/origin/main', 'HEAD');
    g('checkout', '-q', '-b', 'develop');
    commit({ 'dev.js': '1\n', ...(inBase ? { '.claude/hooks/x.cjs': 'new\n' } : {}) });
    if (readable) g('update-ref', 'refs/remotes/origin/develop', 'HEAD');
    g('symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${isDefault ? 'develop' : 'main'}`);
    g('checkout', '-q', '-b', 'feat');
    commit({ 'code.js': 'x\n', ...(own ? { '.claude/hooks/y.cjs': 'mine\n' } : {}), ...(override ? { 'CLAUDE.md': claude(9) } : {}) });
    fs.writeFileSync(path.join(dir, '.quality-check-passed'), JSON.stringify({ branch: 'feat', commit: g('rev-parse', 'HEAD'), mode: 'speed', deferredReviewIssue: 1 }));
    return (command) => {
      const result = spawnSync(process.execPath, [HOOK], { cwd: dir, input: JSON.stringify({ cwd: dir, tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8', timeout: 30000 });
      return result.stdout.trim() ? JSON.parse(result.stdout) : { decision: 'allow' };
    };
  };

  // [what the repository is, gh pr merge, git push … main]
  test.each([
    [{}, 'allow', 'allow'],
    [{ inBase: true }, 'allow', 'block'], // already on develop: not this pull request's, but new to main
    [{ inBase: true, declared: false }, 'block', 'block'],
    [{ inBase: true, isDefault: false }, 'block', 'block'],
    [{ inBase: true, readable: false }, 'block', 'block'],
    [{ inBase: true, own: true }, 'block', 'block'],
    [{ own: true }, 'block', 'block'],
    [{ inBase: true, override: true }, 'block', 'block'],
  ])('%j: gh pr merge %s, a push to main %s', (given, merge, push) => {
    const run = repo(given);
    expect(run('gh pr merge 1 --squash').decision).toBe(merge);
    expect(run('git push origin HEAD:main').decision).toBe(push);
  });

  test('the refusal names the branch it compared with', () => {
    expect(repo({ inBase: true, own: true })('gh pr merge 1').reason).toMatch(/: \.claude\/hooks\/y\.cjs\. Compared with origin\/develop\./);
    expect(repo({ inBase: true, declared: false })('gh pr merge 1').reason).toMatch(/Compared with main \/ master\./);
  });
});
