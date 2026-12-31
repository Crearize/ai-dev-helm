// 3.11.0 (#269): templates/hooks/command-guard.cjs. No test calls a real AI: the judge is a small program that answers
// from a file, or not at all.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'templates', 'hooks', 'command-guard.cjs');
const slash = (p) => p.replace(/\\/g, '/');
const WINDOWS = process.platform === 'win32';
vi.setConfig({ testTimeout: 30000 });

let base;
let tmp;
let repo;
let transcript;
let guard;
const saved = {};
const git = (dir, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (file, text = 'x\n') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
/** The conversation so far: what the user said, and the commands it ran (the newest file it could have made is newer). */
const conversation = (commands, said = 'テストを直してください', start = Date.now() - 60000) => {
  const line = (type, content, at) => JSON.stringify({ type, timestamp: new Date(at).toISOString(), sessionId: 's', message: { role: type, content } });
  fs.writeFileSync(transcript, `${[line('user', said, start), ...commands.map((command, i) => line('assistant', [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command } }], start + 1000))].join('\n')}\n`);
};

beforeAll(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'helm-guard-')));
  tmp = path.join(base, 'tmp');
  repo = path.join(base, 'repo');
  transcript = path.join(base, 'session.jsonl');
  fs.mkdirSync(tmp);
  // The shared temporary directory is a new one: the guard asks the system for it when it is loaded.
  for (const name of ['TMPDIR', 'TEMP', 'TMP', 'CURSOR_VERSION', 'CLAUDE_CONFIG_DIR']) saved[name] = process.env[name];
  Object.assign(process.env, { TMPDIR: tmp, TEMP: tmp, TMP: tmp, CLAUDE_CONFIG_DIR: path.join(base, 'config') });
  delete process.env.CURSOR_VERSION;
  guard = require(SCRIPT);
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  put(path.join(repo, '.gitignore'), 'node_modules/\n.env\nlocal/\n.worktrees/\n');
  put(path.join(repo, 'package.json'), '{}');
  put(path.join(repo, 'src/kept.js'));
  put(path.join(repo, 'src/changed.js'));
  put(path.join(repo, 'tracked.env/.env.shared'));
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'branch', 'feat/mine');
  git(repo, 'branch', 'feat/theirs');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/tree', path.join(repo, '.worktrees/theirs'));
  put(path.join(repo, 'src/changed.js'), 'changed\n');
  put(path.join(repo, 'node_modules/a/index.js'));
  put(path.join(repo, 'local/notes.md'));
  put(path.join(repo, 'made-by-me.txt'));
  put(path.join(repo, '.env'), 'API_KEY=abc\n');
  put(path.join(base, 'empty/readme.txt'));
  for (const name of ['mine-20261231', 'theirs-20261231']) {
    put(path.join(tmp, name, 'sub/a.txt'));
    put(path.join(tmp, `${name}.txt`));
  }
});
afterAll(() => {
  for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
beforeEach(() => conversation(['mkdir -p "$TMPDIR/mine-20261231"; echo 1 > "$TMPDIR/mine-20261231.txt"; echo 1 > made-by-me.txt; git branch feat/mine; docker run --name my-box img; docker run --name old-box img; docker compose up -d']));

const inspect = () => {
  const now = new Date().toISOString();
  return [
    { Name: '/my-box', Id: '1', Created: now, Config: { Labels: {} } },
    { Name: '/old-box', Id: '2', Created: '2026-01-01T00:00:00Z', Config: { Labels: {} } },
    { Name: '/their-box', Id: '3', Created: now, Config: { Labels: {} } },
    { Name: '/labelled', Id: '4', Created: '2026-01-01T00:00:00Z', Config: { Labels: { 'ai-dev-helm.worktree': repo } } },
    { Name: '/up-now-1', Id: '5', Created: now, Config: { Labels: { [PROJECT]: 'up-now', [DIR]: path.join(repo, 'src') } } },
    { Name: '/up-before-1', Id: '6', Created: '2026-01-01T00:00:00Z', Config: { Labels: { [PROJECT]: 'up-before', [DIR]: path.join(repo, 'local') } } },
    { Name: '/up-there-1', Id: '7', Created: now, Config: { Labels: { [PROJECT]: 'up-there', [DIR]: path.join(repo, '.worktrees/theirs') } } },
  ];
};
const PROJECT = 'com.docker.compose.project';
const DIR = `${PROJECT}.working_dir`;
const docker = (args) => {
  if (args[0] === 'inspect') return { stdout: JSON.stringify(inspect().filter((c) => args.includes(c.Name.slice(1)) || args.includes(c.Id))) };
  const [, project] = args[3].split(`${PROJECT}=`);
  return { stdout: inspect().filter((c) => (project ? c.Config.Labels[PROJECT] === project : c.Config.Labels[PROJECT])).map((c) => c.Id).join('\n') };
};
const found = (command, { tool = 'Bash', cwd = repo, id = 'now' } = {}) => {
  const ev = { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command }, cwd, transcript_path: transcript, session_id: 's', tool_use_id: id };
  return guard.detect(command, ev, { session: guard.readSession(ev), docker }).map((hit) => (hit.stop ? `stop:${hit.stop}` : hit.rule));
};
const PS = { tool: 'PowerShell' };

describe('stopped with a set answer', () => {
  test.each([
    ['cat > src/kept.js', 'empty'],
    ['true && cat > "$TMPDIR/new.md"; echo done', 'empty'],
    ['echo 1 > "$TMPDIR/theirs-20261231.txt"', 'temp'],
    ['echo 1 >> $TMPDIR/theirs-20261231.txt', 'temp'],
    ['D=$TMPDIR; echo 1 | tee "$D/theirs-20261231.txt"', 'temp'],
    ['cp src/kept.js "$TMPDIR/theirs-20261231.txt"', 'temp'],
    ['curl -s -o "$TMPDIR/theirs-20261231.txt" https://example.com', 'temp'],
    ['cd "$TMPDIR" && echo 1 > theirs-20261231.txt', 'temp'],
    ['docker desktop restart', 'docker'],
    ['open -a Docker', 'docker'],
    ['"/c/Program Files/Docker/Docker/Docker Desktop.exe" &', 'docker'],
    ['docker system prune -af', 'prune'],
    ['docker volume prune', 'prune'],
    ['bash -lc "docker builder prune -f"', 'prune'],
    ['printenv', 'reveal'],
    ['env', 'reveal'],
    ['cat .env', 'reveal'],
    ['cat tracked.env/.env.shared', 'reveal'], // in the repository, and no less a secret
    ['npm config list', 'reveal'],
  ])('%s', (command, stop) => expect(found(command)).toContain(`stop:${stop}`));

  test.each([
    ['"1" | Out-File $env:TEMP\\theirs-20261231.txt', 'temp'],
    ['Start-Process "C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe"', 'docker'],
    ['& "C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe"', 'docker'],
    ['Get-ChildItem env:', 'reveal'],
    ['Get-Content .env', 'reveal'],
  ])('PowerShell: %s', (command, stop) => { if (WINDOWS || stop !== 'temp') expect(found(command, PS)).toContain(`stop:${stop}`); });
});

test('an untracked file beside ignored ones is asked about, also where git status is set not to show it', () => {
  const run = (...args) => execFileSync('git', args, { cwd: repo });
  put(path.join(repo, 'mixed/.gitignore'), 'build/*\n!build/keep.js\n');
  put(path.join(repo, 'mixed/build/o.o'));
  expect(found('rm -rf mixed/build')).toEqual([]);
  put(path.join(repo, 'mixed/build/keep.js'));
  run('config', 'status.showUntrackedFiles', 'no');
  try {
    expect(found('rm -rf mixed/build')).toEqual([expect.stringMatching(/作ったと確かめられないもの/)]);
  } finally {
    run('config', '--unset', 'status.showUntrackedFiles');
    fs.rmSync(path.join(repo, 'mixed'), { recursive: true });
  }
});

describe('asked about', () => {
  test.each([
    ['rm -rf "$TMPDIR/theirs-20261231"', /作ったと確かめられないもの/],
    ['find "$TMPDIR/theirs-20261231" -name "*.txt" -delete', /作ったと確かめられないもの/],
    ['rm -rf $UNKNOWN/x', /決まらない/],
    ['X=$(some-command); rm -rf "$X"', /決まらない/],
    ['T=$(mktemp -d); rm -rf "$T/../theirs-20261231"', /作ったと確かめられないもの/],
    ['rm -f $TMPDIR/*.log', /まとめて削除/],
    ['ls | xargs rm -f', /流れてきた一覧/],
    ['rm src/changed.js', /作ったと確かめられないもの/], // changes that git does not have
    ['rm -rf src', /作ったと確かめられないもの/],
    ['rm -rf local', /作ったと確かめられないもの/], // ignored, and not on the list of what can be made again
    ['rm -rf .git', /作ったと確かめられないもの/],
    ['sudo rm -rf ../empty', /作ったと確かめられないもの/],
    ["bash -c 'cd .. && rm -rf empty'", /作ったと確かめられないもの/],
    ['echo $(rm -rf ../empty)', /作ったと確かめられないもの/],
    ["python -c \"import shutil; shutil.rmtree('x')\"", /短いプログラム/],
    ['git reset --hard origin/main', /戻せない変更の破棄/],
    ['git -C ../repo clean -fdx', /戻せない変更の破棄/],
    ['git checkout -- .', /戻せない変更の破棄/],
    ['git checkout -- src/changed.js', /戻せない変更の破棄/],
    ['git checkout src/changed.js', /戻せない変更の破棄/],
    ['cd src && git restore changed.js', /戻せない変更の破棄/],
    ['git restore --source HEAD -SW src', /戻せない変更の破棄/],
    ['for f in a b; do git checkout -- "$f"; done', /戻せない変更の破棄/],
    ['git stash drop', /stash/],
    ['git push --force origin feat/mine', /履歴の上書き/],
    ['git branch -D feat/theirs', /枝の削除/],
    ['git push origin --delete feat/theirs', /枝の削除/],
    ['docker rm -f their-box', /Docker のもの/],
    ['docker stop old-box', /Docker のもの/], // named by this conversation, but made before it
    ['docker rm -f $(docker ps -aq)', /Docker のもの/],
    ['docker compose down -v', /データを消し得る/],
    ['docker stop labelled', /Docker のもの/], // of this worktree, but not of this conversation
    ['docker compose down', /Docker のもの/], // nothing tells what it would stop
    ['docker compose -p theirs stop', /Docker のもの/],
    ['docker compose -p up-before stop', /Docker のもの/],
    ['cd local && docker compose restart db', /Docker のもの/],
    ['docker compose -f local/compose.yml down', /Docker のもの/],
    ['docker compose -p up-there down', /Docker のもの/], // another worktree, seen from the main checkout
    ['docker volume prune --filter "label=ai-dev-helm.worktree=/x"', /一括の片付け/],
    ['taskkill //IM node.exe //F', /処理の停止/],
    ['kill -9 12345', /処理の停止/],
    ['pkill -f node', /止まり得る/],
    ['wsl --shutdown', /止まり得る/],
    ['env | sort', /環境変数.*加工/],
    ["sed 's/=.*/=***/' .env", /認証情報.*加工/],
    ['cd ../empty && npm install', /package\.json の無い/],
  ])('%s', (command, rule) => {
    const rules = found(command);
    expect(rules.join('\n')).toMatch(rule);
    expect(rules.join('\n')).not.toContain('stop:');
  });

  test('PowerShell', () => {
    expect(found('Get-Process node | Stop-Process -Force', PS).join()).toMatch(/処理の停止/);
    expect(found('Remove-Item -Recurse -Force -ErrorAction SilentlyContinue ..\\empty'.replace('\\', '/'), PS).join()).toMatch(/作ったと確かめられないもの/);
  });
});

describe('left alone', () => {
  test.each([
    'npm test', 'npm install', 'npm install -g y', 'cd ../empty && npm --prefix x install',
    "cat > new.txt <<'E'\nrm -rf /\ndocker system prune\nE", 'echo a | cat > new.txt', 'cat src/kept.js > new.txt',
    'echo 1 > "$TMPDIR/mine-20261231.txt"', 'echo 1 > "$TMPDIR/no-such.txt"', 'echo 1 > "$TMPDIR/theirs-20261231/sub/a.txt"',
    'ls 2>/dev/null >&2', 'echo 1 > /dev/null',
    'rm -rf "$TMPDIR/mine-20261231"', 'S="$TMPDIR/mine-20261231/sub"; for f in a b; do rm -f "$S/$f.txt"; done',
    'rm -f "$TMPDIR/no-such"', 'rm made-by-me.txt', 'rm src/kept.js', 'rm -rf node_modules', 'rm -rf node_modules/a',
    'T=$(mktemp -d); echo 1 > "$T/a"; rm -rf "$T"', 'T="$(mktemp -d)"; rm -rf "$T"',
    "docker exec my-box sh -c 'rm -rf /w/*'", 'docker run --rm img rm -rf /x', "grep -n 'rm -rf' a.sh; echo 'rm -rf /'", 'git commit -m "docker system prune を止める"',
    'git branch -D feat/mine', 'git push --force-with-lease origin feat/mine', 'git reset --soft HEAD~1', 'git restore --staged .', 'git clean -nd', 'git checkout main', 'git stash list',
    'docker rm -f my-box', 'docker rm no-such', 'docker desktop status', 'docker ps',
    'docker compose -p up-now down', 'cd src && docker compose stop', 'cd src && docker compose restart db', 'docker compose -f src/compose.yml down', 'docker compose logs -f db',
    'git checkout -- src/kept.js', 'git checkout -b src', 'git restore src/kept.js', 'git restore --staged src/changed.js',
    'node server.js & kill $!', 'kill -0 123',
    'env | cut -d= -f1', 'env | cut -d = -f 1 | sort', 'printenv HOME', 'env FOO=1 node a.js', "sed 's/=.*//' .env", 'cut -d= -f1 .env', 'grep -c KEY .env', 'grep -q KEY .env',
    'cat .env > copy.txt', 'cat .env.example', 'cat no-such/.env', 'npm config get registry', 'X=$(cat .env)',
  ])('%s', (command) => expect(found(command)).toEqual([]));

  test('PowerShell', () => {
    expect(found("$x = @'\nRemove-Item -Recurse C:/\n'@\nWrite-Output $x", PS)).toEqual([]);
    expect(found('Get-ChildItem env: | Select-Object Name', PS)).toEqual([]);
    expect(found('$d = Join-Path $env:TEMP "x"; Write-Output $d', PS)).toEqual([]);
  });
});

test('what the conversation made is told by a call before this one, and by when it was made', () => {
  const command = 'rm made-by-me.txt';
  conversation([command]); // the only mention is the command being judged
  expect(found(command, { id: 't0' })).toHaveLength(1);
  expect(found(command, { id: null })).toHaveLength(1); // a permission request has no id
  conversation([command, command]); // the same command, run before
  expect(found(command, { id: null })).toEqual([]);
  conversation(['echo 1 > made-by-me.txt'], 'x', Date.now() + 60000); // named, but older than the conversation
  expect(found(command)).toHaveLength(1);
  fs.writeFileSync(transcript, '');
  expect(found(command)).toHaveLength(1);
});

describe('the hook', () => {
  let store;
  let judge;
  beforeEach(() => {
    store = fs.mkdtempSync(path.join(base, 'store-'));
    judge = path.join(store, 'judge.cjs');
    fs.rmSync(path.join(base, 'config'), { recursive: true, force: true });
    fs.rmSync(path.join(repo, '.claude'), { recursive: true, force: true });
  });
  /** `answers`: one per call (the last one repeats). null: no answer. Each call leaves its input behind. */
  const hook = (command, answers, { event = 'PreToolUse', env = {}, args = [], extra = {}, script = SCRIPT } = {}) => {
    fs.writeFileSync(judge, `const fs=require('fs');const n=fs.readdirSync(${JSON.stringify(store)}).filter((f)=>f.startsWith('asked-')).length;
      fs.writeFileSync(${JSON.stringify(slash(store))}+'/asked-'+n,JSON.stringify({args:process.argv.slice(2),input:fs.readFileSync(0,'utf8'),cwd:process.cwd(),inside:process.env.AI_DEV_HELM_GUARD_JUDGE}));
      const answers=${JSON.stringify([].concat(answers))};const a=answers[Math.min(n,answers.length-1)];
      if(a)console.log(typeof a==='string'?a:JSON.stringify({is_error:false,structured_output:a}));`);
    const run = spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8', cwd: repo,
      input: JSON.stringify({ hook_event_name: event, tool_name: 'Bash', tool_input: { command, description: '許可済みの操作' }, cwd: repo, transcript_path: transcript, session_id: 's', ...extra }),
      env: { ...process.env, AI_DEV_HELM_GUARD_DIR: path.join(store, 'guard'), AI_DEV_HELM_GUARD_JUDGE_COMMAND: judge, CLAUDE_PROJECT_DIR: repo, ...env },
    });
    expect(run).toMatchObject({ status: 0, stderr: '' });
    const out = run.stdout ? JSON.parse(run.stdout).hookSpecificOutput : null;
    return { denied: Boolean(out && (out.permissionDecision === 'deny' || (out.decision || {}).behavior === 'deny')), allowed: Boolean(out && (out.decision || {}).behavior === 'allow'), text: run.stdout, silent: !run.stdout };
  };
  const asked = () => fs.readdirSync(store).filter((f) => f.startsWith('asked-')).map((f) => JSON.parse(fs.readFileSync(path.join(store, f), 'utf8')));
  const log = () => fs.readdirSync(path.join(store, 'guard')).filter((f) => f.endsWith('.jsonl')).flatMap((f) => fs.readFileSync(path.join(store, 'guard', f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
  const YES = { allow: true, reason: '問題ない', fix: '' };
  const NO = { allow: false, reason: 'ほかの作業のもの', fix: '名指しで消す' };
  const RISKY = 'rm -rf ../empty';

  test('nothing found: no word, and no AI is asked', () => {
    expect(hook('npm test', NO).silent).toBe(true);
    expect(asked()).toEqual([]);
  });

  test('a set answer: denied without asking', () => {
    const r = hook('docker system prune -af', YES);
    expect(r.denied).toBe(true);
    expect(r.text).toContain('leftovers --clean');
    expect(asked()).toEqual([]);
    expect(log()).toMatchObject([{ verdict: 'stop' }]);
  });

  test('the AI allows: no word, so the usual permission and the other hooks still decide', () => {
    expect(hook(RISKY, YES).silent).toBe(true);
    expect(fs.existsSync(path.join(base, 'empty'))).toBe(true);
    expect(log()).toMatchObject([{ verdict: 'allow', model: 'sonnet' }]);
  });

  test('the AI refuses: the reason and the way to put it right go back', () => {
    const r = hook(RISKY, NO);
    expect(r.denied).toBe(true);
    expect(r.text).toMatch(/ほかの作業のもの.*名指しで消す/);
  });

  test.each([['nothing', null], ['words', 'はい、許可します'], ['another form', { allow: 'yes', reason: '', fix: '' }], ['a form without the reason', { allow: true }]])('no answer in the set form (%s): the second model is asked, then the command is stopped', (_name, answer) => {
    expect(hook(RISKY, answer).denied).toBe(true);
    expect(asked()).toHaveLength(2);
    expect(log()).toMatchObject([{ verdict: 'no answer' }]);
    expect(hook(RISKY, answer, { event: 'PermissionRequest' }).silent).toBe(true); // the user is asked
    expect(asked()).toHaveLength(4); // "no answer" is not used again
  });

  test('the second model answers when the first does not', () => {
    expect(hook(RISKY, [null, YES]).silent).toBe(true);
    expect(asked().map(({ args }) => args[args.indexOf('--model') + 1])).toEqual(['sonnet', 'haiku']);
  });

  test('the judge works alone: no tools, hooks or settings of the user, in an empty folder, and never judges itself', () => {
    hook(RISKY, YES);
    const [{ args, cwd, inside }] = asked();
    expect(args.join(' ')).toMatch(/--tools {2}--settings \{"disableAllHooks":true\} --setting-sources {2}--strict-mcp-config .*--no-session-persistence/);
    expect(fs.readdirSync(cwd)).toEqual([]);
    expect(inside).toBe('1');
    expect(hook('docker system prune', YES, { env: { AI_DEV_HELM_GUARD_JUDGE: '1' } }).silent).toBe(true);
  });

  test('what the judge is given: the user\'s own words, no secrets, and no word of the worker about being allowed', () => {
    const key = `ghp_${'a1B2'.repeat(9)}`;
    conversation([], `空のフォルダを消してください ${key}`);
    hook(`API_KEY=supersecret99 ${RISKY} # ${key}`, YES);
    const [{ input }] = asked();
    expect(input).toContain('空のフォルダを消してください');
    expect(input).not.toMatch(/ghp_a1B2|supersecret99|許可済みの操作/);
    expect(JSON.stringify(log())).not.toMatch(/ghp_a1B2|supersecret99/);
  });

  test('one answer serves both moments of a call, and only while nothing has changed', () => {
    const at = path.join(base, 'again');
    put(path.join(at, 'a.txt'));
    const command = 'rm -rf ../again';
    hook(command, YES);
    expect(hook(command, NO, { event: 'PermissionRequest' }).allowed).toBe(true);
    expect(asked()).toHaveLength(1);
    expect(hook(command, NO, { extra: { session_id: 'other' } }).denied).toBe(true);
    fs.rmSync(at, { recursive: true });
    put(path.join(at, 'other.txt'));
    expect(hook(command, NO).denied).toBe(true);
    const answers = path.join(store, 'guard', 'answers');
    for (const name of fs.readdirSync(answers)) put(path.join(answers, name), JSON.stringify({ ...YES, at: Date.now() - 6 * 60 * 1000 }));
    expect(hook(command, NO).denied).toBe(true); // older than five minutes
  });

  describe('a permission request', () => {
    const request = (command, answer, options) => hook(command, answer, { event: 'PermissionRequest', ...options });
    test('is answered for any command', () => {
      expect(request('npm test', YES).allowed).toBe(true);
      expect(request('npm run other', NO).denied).toBe(true);
    });

    test.each([
      ['Bash(git push:*)', 'cd x && git push origin a', true], ['Bash(git push *)', 'git push', true], ['Bash', 'ls', true], ['Bash(*)', 'ls', true],
      ['Bash(npm run * --prod)', 'npm run build --prod', true], ['Bash(git push:*)', 'git status', false], ['Read(.env)', 'ls', false], ['PowerShell(git push:*)', 'git push', false],
    ])('the user keeps what the settings ask about: %s, %s', (rule, command, kept) => {
      put(path.join(repo, '.claude/settings.local.json'), JSON.stringify({ permissions: { ask: [rule] } }));
      const r = request(command, YES);
      expect([r.silent, r.allowed]).toEqual([kept, !kept]);
    });

    test('settings that cannot be read, and the user\'s own ones, count too', () => {
      put(path.join(base, 'config/settings.json'), '{"permissions":{"ask":["Bash(ls:*)"]}}');
      expect(request('ls', YES).silent).toBe(true);
      put(path.join(base, 'config/settings.json'), '{ broken');
      expect(request('pwd', YES).silent).toBe(true);
    });
  });

  test('Cursor: the set answers only', () => {
    const extra = { cursor_version: '3.0', tool_name: 'Shell' };
    expect(hook('docker system prune', YES, { extra }).denied).toBe(true);
    expect(hook(RISKY, NO, { extra }).silent).toBe(true);
    expect(asked()).toEqual([]);
  });

  test('Codex: codex exec is asked, and the user\'s words come from the rollout', () => {
    const rollout = path.join(base, 'rollout-2026-12-31T00-00-00-x.jsonl');
    const at = new Date(Date.now() - 60000).toISOString();
    fs.writeFileSync(rollout, `${[{ timestamp: at, type: 'session_meta', payload: { id: 'x', cwd: repo, source: 'cli' } },
      { timestamp: at, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '空のフォルダを消してください' }] } }].map((l) => JSON.stringify(l)).join('\n')}\n`);
    expect(hook(RISKY, JSON.stringify(YES), { extra: { transcript_path: rollout } }).silent).toBe(true);
    const [{ args, input }] = asked();
    expect(args.join(' ')).toMatch(/^exec .*--ephemeral --ignore-user-config --ignore-rules --disable hooks -s read-only/);
    expect(input).toContain('空のフォルダを消してください');
    expect(hook(RISKY, 'no', { extra: { transcript_path: rollout, session_id: '2' } }).denied).toBe(true);
  });

  test('off, other tools and input it cannot read: no word', () => {
    expect(hook('docker system prune', YES, { env: { AI_DEV_HELM_COMMAND_GUARD: 'off' } }).silent).toBe(true);
    expect(hook('docker system prune', YES, { extra: { tool_name: 'Read' } }).silent).toBe(true);
    expect(hook('docker system prune', YES, { event: 'PostToolUse' }).silent).toBe(true);
    expect(spawnSync(process.execPath, [SCRIPT], { input: 'not json', encoding: 'utf8' })).toMatchObject({ status: 0, stdout: '', stderr: '' });
  });

  test('the global copy is silent where the project registers its own', () => {
    const args = ['--scope=global'];
    expect(hook('docker system prune', YES, { args }).denied).toBe(true);
    put(path.join(repo, '.claude/hooks/command-guard.cjs'));
    expect(hook('docker system prune', YES, { args }).denied).toBe(true); // a file alone runs nothing
    put(path.join(repo, '.claude/settings.json'), '{"hooks":{"PreToolUse":[{"hooks":[{"type":"command","command":"node .claude/hooks/command-guard.cjs"}]}]}}');
    expect(hook('docker system prune', YES, { args }).silent).toBe(true);
  });

  test('records are kept for 14 days, and nothing else in the folder is touched', () => {
    const at = path.join(store, 'guard');
    const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
    for (const name of ['2026-01-01.jsonl', 'notes.txt', `answers/${'a'.repeat(32)}.json`]) {
      put(path.join(at, name));
      fs.utimesSync(path.join(at, name), old, old);
    }
    hook(RISKY, YES);
    expect(fs.existsSync(path.join(at, '2026-01-01.jsonl'))).toBe(false);
    expect(fs.readdirSync(path.join(at, 'answers'))).toHaveLength(1);
    expect(fs.existsSync(path.join(at, 'notes.txt'))).toBe(true);
  });
});
