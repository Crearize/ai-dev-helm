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
const START = Date.now() - 60000; // fixed: what beforeAll makes stays newer, however long the tests take
const conversation = (commands, said = 'テストを直してください', start = START) => {
  const line = (type, content, at) => JSON.stringify({ type, timestamp: new Date(at).toISOString(), sessionId: 's', message: { role: type, content } });
  fs.writeFileSync(transcript, `${[line('user', said, start), ...commands.map((command, i) => line('assistant', [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command } }], start + 1000))].join('\n')}\n`);
};

/** A call made now - after what it names was made - and refused, as the record has it. */
const refusedCall = (command) => {
  const line = (type, content) => `${JSON.stringify({ type, timestamp: new Date(Date.now() + 5000).toISOString(), message: { role: type, content } })}\n`;
  fs.appendFileSync(transcript, line('assistant', [{ type: 'tool_use', id: 'late', name: 'Bash', input: { command } }]) + line('user', [{ type: 'tool_result', tool_use_id: 'late', is_error: true, content: `PreToolUse:Bash hook error: ${command}` }]));
};

beforeAll(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'helm-guard-')));
  tmp = path.join(base, 'tmp');
  repo = path.join(base, 'repo');
  transcript = path.join(base, 'session.jsonl');
  fs.mkdirSync(tmp);
  // The shared temporary directory is a new one: the guard asks the system for it when it is loaded.
  for (const name of ['TMPDIR', 'TEMP', 'TMP', 'CURSOR_VERSION', 'CLAUDE_CONFIG_DIR', 'RIPGREP_CONFIG_PATH']) saved[name] = process.env[name];
  Object.assign(process.env, { TMPDIR: tmp, TEMP: tmp, TMP: tmp, CLAUDE_CONFIG_DIR: path.join(base, 'config') });
  delete process.env.CURSOR_VERSION;
  delete process.env.RIPGREP_CONFIG_PATH;
  guard = require(SCRIPT);
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  put(path.join(repo, '.gitignore'), 'node_modules/\ntest-results-*\n.env\nlocal/\n.worktrees/\n');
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
  put(path.join(repo, 'src/test-results-a11y/1/trace.zip'));
  put(path.join(repo, 'test-results-notes.md'));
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
beforeEach(() => conversation(['mkdir -p "$TMPDIR/mine-20261231"; echo 1 > "$TMPDIR/mine-20261231.txt"; echo 1 > made-by-me.txt; git branch feat/mine; docker run --name my-box img; docker run --name old-box img; docker compose -p up-now up -d']));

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
const found = (command, { tool = 'Bash', cwd = repo, id = 'toolu_01' } = {}) => {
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
    ['cmd /c "C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe"', 'docker'],
    ['cmd //c start "" "C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe"', 'docker'],
    ['docker system prune -af', 'prune'],
    ['docker volume prune', 'prune'],
    ['docker volume prune --filter "label=ai-dev-helm.worktree=/x"', 'prune'],
    ['bash -lc "docker builder prune -f"', 'prune'],
    ['printenv', 'reveal'],
    ['env', 'reveal'],
    ['cat .env', 'reveal'],
    ['cat tracked.env/.env.shared', 'reveal'], // in the repository, and no less a secret
    ['npm config list', 'reveal'],
    ['cat .env >&2', 'reveal'],
    ['echo "$(cat .env)"', 'reveal'],
    ['set', 'reveal'],
    ['docker --context default system prune -af', 'prune'],
  ])('%s', (command, stop) => expect(found(command)).toContain(`stop:${stop}`));

  test.each([
    ['"1" | Out-File $env:TEMP\\theirs-20261231.txt', 'temp'],
    ['Start-Process "C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe"', 'docker'],
    ['& "C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe"', 'docker'],
    ['Get-ChildItem env:', 'reveal'],
    ['Get-Content .env', 'reveal'],
    ['1..3 | % { docker system prune -f }', 'prune'],
    ['$out = docker system prune -af', 'prune'],
    ['powershell -NoProfile "docker system prune -f"', 'prune'],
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
    ['ls | xargs rm -f', /決まらない/],
    ['cat list | xargs -I{} rm -rf {}', /決まらない/],
    ['lsof -ti:3000 | xargs kill -9', /処理の停止/],
    ['ls | xargs --max-args 1 sudo rm -rf', /決まらない/],
    ['ls | xargs env X=1 rm', /決まらない/],
    ["ls | xargs --delimiter '\\n' rm -rf", /決まらない/],
    ['timeout "$T" rm -rf local', /作ったと確かめられないもの/],
    ['timeout --signal KILL 30 rm -rf local', /作ったと確かめられないもの/],
    ['env rm -rf local', /作ったと確かめられないもの/],
    ['env -u A X=1 sudo rm -rf local', /作ったと確かめられないもの/],
    ['npx --yes rimraf@5 local', /作ったと確かめられないもの/],
    ['pnpm dlx rimraf local', /作ったと確かめられないもの/],
    ['rm -rf no-such/{a,b} {no-such,local}', /作ったと確かめられないもの/],
    ['rm -rf {a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}', /決まらない/],
    ['cd local && find -name "*.txt" -delete', /作ったと確かめられないもの/],
    ["bash <<'E'\nrm -rf local\nE", /作ったと確かめられないもの/],
    ['cat <<< "a << b"\nrm -rf local', /作ったと確かめられないもの/],
    ["bash <<'E'\ncd /\nE\nrm -rf local", /作ったと確かめられないもの/],
    ["bash <<'E'\nrm -rf local", /作ったと確かめられないもの/], // the shell runs it to the end
    ["x=$(bash <<'E'\nrm -rf local\nE\n)", /作ったと確かめられないもの/],
    ["x=$(cat <<'E'\na\nE\nrm -rf local)", /作ったと確かめられないもの/],
    ["sudo /bin/bash -euo pipefail <<'E'\nrm -rf local\nE", /作ったと確かめられないもの/],
    ["cat <<'E' | bash\nrm -rf local\nE", /作ったと確かめられないもの/],
    ["cat <<'E' | sudo sh -s; echo\nrm -rf local\nE", /作ったと確かめられないもの/],
    ["cat <<'E' |& bash -s -- a\nrm -rf local\nE", /作ったと確かめられないもの/],
    ["cat <<'E' | bash -\nrm -rf local\nE", /作ったと確かめられないもの/],
    ["sudo -u x bash --noprofile -o errexit <<'E'\nrm -rf local\nE", /作ったと確かめられないもの/],
    ["nohup bash <<'E'\nrm -rf local\nE", /作ったと確かめられないもの/],
    ["env -i nohup timeout 5 bash <<'E'\nrm -rf local\nE", /作ったと確かめられないもの/],
    ["bash <<< $'rm -rf local'", /作ったと確かめられないもの/],
    ["FOO=1 bash 2>&1 <<'E'\nrm -rf local\nE", /作ったと確かめられないもの/],
    ["if true; then bash -s -- a b <<'E'\nrm -rf local\nE\nfi", /作ったと確かめられないもの/],
    ["{ bash <<'E'\nrm -rf local\nE\n}", /作ったと確かめられないもの/],
    ["bash <<< 'rm -rf local'", /作ったと確かめられないもの/],
    ['sh <<< "echo a; rm -rf local" && echo ok', /作ったと確かめられないもの/],
    ['rm -rf loca{l..m}', /決まらない/],
    ['/usr/bin/env rm -rf local', /作ったと確かめられないもの/],
    ['env -- rm -rf local', /作ったと確かめられないもの/],
    ['powershell -c git clean -f -d', /戻せない変更/],
    ['find -L no-such local -delete', /作ったと確かめられないもの/],
    ['echo a \\"\nrm -rf local\necho \\"', /作ったと確かめられないもの/],
    ["ls | xargs -I{} sh -c 'cd /'\nrm -rf local", /作ったと確かめられないもの/],
    ['find . -exec cd / \\;\nrm -rf local', /作ったと確かめられないもの/],
    ['cmd /c "cd /"\nrm -rf local', /作ったと確かめられないもの/],
    ['powershell -c "cd /"\nrm -rf local', /作ったと確かめられないもの/],
    ['lsof -ti:3000 | xargs sudo kill -9', /処理の停止/],
    ["find . -name 'x' -exec sudo docker rm -f {} +", /Docker のもの/],
    ['docker ps -q | xargs -r docker stop', /Docker のもの/],
    ['git branch --merged | grep -v main | xargs -n 1 git branch -D', /枝の削除/],
    ["ls | xargs -I % sh -c 'rm -rf %'", /決まらない/],
    ["find . -name 'x' -exec docker rm -f {} \\;", /Docker のもの/],
    ['rm src/changed.js', /作ったと確かめられないもの/], // changes that git does not have
    ['rm -rf src', /作ったと確かめられないもの/],
    ['rm -rf local', /作ったと確かめられないもの/], // ignored, and not on the list of what can be made again
    ['rm test-results-notes.md', /作ったと確かめられないもの/], // only a folder of that name is what tests wrote
    ['rm -rf .git', /作ったと確かめられないもの/],
    ['sudo rm -rf ../empty', /作ったと確かめられないもの/],
    ["bash -c 'cd .. && rm -rf empty'", /作ったと確かめられないもの/],
    // a place that is only for the moment
    ['(cd src && ls); rm -rf local', /作ったと確かめられないもの/],
    ['pushd src; ls; popd; rm -rf local', /作ったと確かめられないもの/],
    ['cd src && ls && cd - && rm -rf local', /作ったと確かめられないもの/],
    ['X=$(cd src && pwd); rm -rf local', /作ったと確かめられないもの/],
    ["bash -c 'cd src'; rm -rf local", /作ったと確かめられないもの/],
    ['popd; rm -rf local', /決まらない/],
    ['nice -n 5 sudo -u bob rm -rf local', /作ったと確かめられないもの/],
    ['npx -y rimraf local', /作ったと確かめられないもの/],
    ['echo `rm -rf local`', /作ったと確かめられないもの/],
    ['rm -rf "$PWD/local"', /作ったと確かめられないもの/],
    ['git commit -m "a << b"\nrm -rf local', /作ったと確かめられないもの/],
    ['echo $((1 << n))\nrm -rf local', /作ったと確かめられないもの/],
    ["grep -n '<<EOF' a.sh # it's\nrm -rf local", /作ったと確かめられないもの/],
    ["cat <<'E' > /dev/null\nx\nE\nrm -rf local", /作ったと確かめられないもの/],
    ['git rm -f src/changed.js', /戻せない変更の破棄/],
    ["node -e \"fs.rm('x', () => {})\"", /短いプログラム/],
    ['docker-compose down -v', /データを消し得る/],
    ['docker-compose down', /Docker のもの/],
    ['docker --context default rm -f their-box', /Docker のもの/],
    ['grep -C 2 KEY .env', /認証情報.*加工/],
    ['diff .env .env.example', /認証情報.*加工/],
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

  test.each([
    ['Get-ChildItem ../empty | ForEach-Object { Remove-Item $_.FullName -Recurse -Force }', /決まらない/],
    ['Get-NetTCPConnection -LocalPort 3000 | % {Stop-Process -Id $_.OwningProcess -Force}', /処理の停止/],
    ['docker ps -aq | ForEach-Object { docker rm -f $_ }', /Docker のもの/],
    ['try { Remove-Item ../empty -Recurse -Force } catch {}', /作ったと確かめられないもの/],
    ['if (Test-Path ../empty) {Remove-Item ../empty -Recurse -Force}', /作ったと確かめられないもの/],
    ['Remove-Item (Join-Path .. empty) -Recurse -Force', /決まらない/],
    ['Push-Location ..; Remove-Item empty -Recurse -Force; Pop-Location', /作ったと確かめられないもの/],
    ["[System.IO.Directory]::Delete('../empty', $true)", /決まらない/],
    ['$null = Remove-Item -Recurse -Force ../empty', /作ったと確かめられないもの/],
    ['[string]$r = git reset --hard origin/main 2>&1', /戻せない変更の破棄/],
    ...(WINDOWS ? [['cmd /c rmdir /s /q ..\\empty', /作ったと確かめられないもの/], ['Remove-Item ..\\empty -Recurse', /作ったと確かめられないもの/]] : []),
  ])('PowerShell: %s', (command, rule) => {
    const rules = found(command, PS);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatch(rule);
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
    'rm -f "$TMPDIR/no-such"', 'rm made-by-me.txt', 'rm src/kept.js', 'rm -rf node_modules', 'rm -rf node_modules/a', 'rm -rf src/test-results-a11y', 'rm -rf src/test-results-a11y/1',
    'T=$(mktemp -d); echo 1 > "$T/a"; rm -rf "$T"', 'T="$(mktemp -d)"; rm -rf "$T"',
    "docker exec my-box sh -c 'rm -rf /w/*'", 'docker run --rm img rm -rf /x', "grep -n 'rm -rf' a.sh; echo 'rm -rf /'", 'git commit -m "docker system prune を止める"',
    'git branch -D feat/mine', 'git push --force-with-lease origin feat/mine', 'git reset --soft HEAD~1', 'git restore --staged .', 'git clean -nd', 'git checkout main', 'git stash list',
    'docker rm -f my-box', 'docker rm no-such', 'docker desktop status', 'docker ps',
    'docker compose -p up-now down', 'cd src && docker compose stop', 'cd src && docker compose restart db', 'docker compose -f src/compose.yml down', 'docker stop up-now-1', 'docker compose logs -f db',
    'git checkout -- src/kept.js', 'git checkout -b src', 'git restore src/kept.js', 'git restore --staged src/changed.js',
    'node server.js & kill $!', 'kill -0 123',
    '(cd ../empty; ls) && rm src/kept.js', 'pushd ..; popd; rm made-by-me.txt', 'rm -rf "$PWD/node_modules"', 'ls | xargs -n 1 echo rm',
    'find -L no-such -delete', 'echo \\"a; cat <<E > /dev/null\nrm -rf local\nE', "bash <<'A'\ncat > new.txt <<'B'\ndocker system prune -af\nB\nA", "cat <<'E' | grep bash\nrm -rf local\nE", "cat <<'E' | sha256sum\nrm -rf local\nE", `bash ${'>>a '.repeat(40)}x.sh <<'E'\nrm -rf local\nE`, "cat <<'E' | bash x.sh\nrm -rf local\nE", "bash x.sh <<'E'\nrm -rf local\nE", "grep x <<< 'rm -rf local'", 'cmd /c echo "a && rd /s /q local"',
    'git commit -m "$(cat <<\'E\'\nit\'s rm -rf / (and\nE\n)"', 'cat <<\\E\nrm -rf /\nE', 'cat <<A <<B\nrm -rf /\nA\nrm -rf /\nB', "echo a # it's\ncat <<'E' > /dev/null\nrm -rf local\nE",
    "echo data | bash -c 'cat > new.txt'", 'echo hi | { cat > new.txt; }', 'echo hi | (cat > new.txt)', 'echo hi |\n  cat > new.txt', 'cat >> new.txt', 'open docs/Docker.md', 'docker system prune --help', 'env -i',
    'git status --short | grep .env', "grep .env .gitignore", 'docker compose exec app rm -rf dist', 'docker compose exec web supervisorctl restart all',
    'mkdir -p ../empty/app && cd ../empty/app && npm init -y && npm install express', 'git rm --cached src/changed.js',
    'env | cut -d= -f1', 'env | cut -d = -f 1 | sort', 'printenv HOME', 'env FOO=1 node a.js', "sed 's/=.*//' .env", 'cut -d= -f1 .env', 'grep -c KEY .env', 'grep -q KEY .env',
    'cat .env > copy.txt', 'cat .env.example', 'cat no-such/.env', 'npm config get registry', 'X=$(cat .env)',
  ])('%s', (command) => expect(found(command)).toEqual([]));

  test('PowerShell', () => {
    expect(found("$x = @'\nRemove-Item -Recurse C:/\n'@\nWrite-Output $x", PS)).toEqual([]);
    expect(found('Get-ChildItem env: | Select-Object Name', PS)).toEqual([]);
    expect(found('$d = Join-Path $env:TEMP "x"; Write-Output $d', PS)).toEqual([]);
    expect(found('$c = Get-Content .env; $n = 1; $s += "rm"', PS)).toEqual([]);
    expect(found('$x = @{ a = 1 }; ${env:PATH}; Remove-Item env:FOO; Get-ChildItem | Where-Object { $_.Name -eq "rm" }', PS)).toEqual([]);
  });
});

test('what compose runs here is this conversation\'s only under a name it gave', () => {
  conversation(['docker compose up -d; cat up-now']); // a name nobody gave may be one that others started too
  expect(found('cd src && docker compose stop')).toEqual([expect.stringMatching(/Docker のもの/)]);
  conversation(['docker compose --project-name="up-now" up -d']);
  expect(found('cd src && docker compose stop')).toEqual([]);
});

test.each([
  'SECRET_KEY=VALUE', 'AWS_SECRET_ACCESS_KEY=VALUE', 'export DB_PASS="VALUE"', 'PRIVATE_KEY=VALUE', 'SECRET_KEY_BASE=VALUE', 'MYSQL_PWD=VALUE', '{"password": "VALUE"}',
  'mysql -u root -pVALUE db', 'curl -u me:VALUE https://example.com', 'curl -H "Authorization: Basic VALUE" x', 'x --password VALUE', 'x --token "VALUE"', 'docker login -u me -p VALUE', '//r/:_authToken=VALUE',
])('kept out of the records: %s', (text) => {
  const value = 'dmFsdWUtdmFsdWU5';
  expect(guard.redact(text.replace('VALUE', value))).toBe(text.replace('VALUE', '[REDACTED]'));
});
test('what is no secret stays, and long input is read in time', () => {
  for (const text of ['docker run -u 1000 img', 'mkdir -p a/b', 'x --password "$P"', 'TOKEN=$T', 'git log --author=me', 'npm run test:pass -- a']) expect(guard.redact(text)).toBe(text);
  const from = Date.now();
  guard.redact('secret_'.repeat(300000));
  guard.redact(`mysql ${'-a '.repeat(300000)}`);
  expect(Date.now() - from).toBeLessThan(2000);
});

test('a file made in the shared temporary directory from within it is known by its short name', () => {
  put(path.join(tmp, 'out.txt'));
  expect(found('echo 2 > "$TMPDIR/out.txt"')).toEqual(['stop:temp']);
  conversation(['cd "$TMPDIR" && echo 1 > out.txt']);
  expect(found('echo 2 > "$TMPDIR/out.txt"')).toEqual([]);
});

/** A call that made something while it ran, with what it printed. */
const madeBy = (command, make, printed) => {
  const line = (type, content, at) => `${JSON.stringify({ type, timestamp: new Date(at).toISOString(), message: { role: type, content } })}\n`;
  const from = line('assistant', [{ type: 'tool_use', id: 'maker', name: 'Bash', input: { command } }], Date.now() - 50);
  make();
  fs.appendFileSync(transcript, from + line('user', [{ type: 'tool_result', tool_use_id: 'maker', content: printed }], Date.now() + 50));
};
test('a name that is known only once it is made (mktemp): the call that made it printed it', () => {
  conversation([]);
  const [mine, other] = ['tmp.a1', 'tmp.b2'].map((name) => path.join(tmp, name));
  madeBy('d=$(mktemp -d); echo "$d"', () => { put(path.join(mine, 'out.txt')); put(path.join(other, 'out.txt')); }, slash(mine));
  expect(found('rm -rf "$TMPDIR/tmp.a1"')).toEqual([]);
  expect(found('rm "$TMPDIR/tmp.a1/out.txt"')).toEqual([]);
  expect(found('rm "$TMPDIR/tmp.b2/out.txt"')).toHaveLength(1); // made at the same moment, and never printed
  const made = Date.now(); // the times are counted from here, however long the table takes
  const listing = (type, content, ago) => `${JSON.stringify({ type, timestamp: new Date(made - ago).toISOString(), message: { role: type, content } })}\n`;
  put(path.join(tmp, 'made-name-d4/out.txt'));
  for (const [command, asks, name = 'Bash', began = 900] of [
    ['ls "$TMPDIR"', 1], ['grep -rl mkdir "$TMPDIR"', 1], ['docker ps -a --filter name=up', 1], ['docker logs run', 1], ['tar -tf a.tar', 1], ['tar -czf a.tgz -X skip.txt x', 1], ['tar -tJf a.tar.xz', 1], ['unzip -l a.zip', 1],
    ['ls "$TMPDIR" | grep tempfile', 1], ['cat docs/quality-context.md; ls "$TMPDIR"', 1], ['pandoc a.docx --to=md; ls "$TMPDIR"', 1], ['rg --type=js mkdir "$TMPDIR"', 1], // seen while another made it
    ...['mktemp -d -p "$TMPDIR"', 'cd x && mkdir -pv y', 'FOO=1 /bin/mkdir -v y', "bash -lc 'mkdir -v y'", '$d = New-Item -ItemType Directory y', 'New-TemporaryFile', '[IO.Path]::GetTempFileName()', '[IO.Directory]::CreateDirectory($p)',
      'python -c "import tempfile; print(tempfile.mkstemp())"', 'node bin/cli.js quality-context --cycle 1', 'docker run -d img', 'docker compose -f a.yml up -d', 'docker volume create',
      'git clone https://example.com/a.git', 'git -C a worktree add ../b', 'npm pack', 'tar -xvf a.tar', 'unzip -o a.zip',
      'tar xzf a.tgz', 'tar --extract -f a.tar', 'tar -C out -xzf a.tgz', 'tar -f a.tar --get', 'tar -xJf a.tar.xz', 'tar xJf a.tar.xz', 'docker compose \\\n  -f a.yml \\\n  up -d', 'docker `\n  run -d img', 'Expand-Archive a.zip', 'gh repo clone o/r', 'gh run download 1', 'gh release download v1', 'podman run -d img', 'winpty docker.exe run -d img',
      'docker buildx create', 'cmd //c mkdir y', 'cmd /c "md y"', 'ni a.txt', '$d=New-Item y', "node -e \"require('fs').mkdirSync('y')\"", 'python -c "import os; os.mkdir(p); print(p)"'].map((command) => [command, 0]),
    ['mktemp -d; ls "$TMPDIR"', 1, 'Bash', -2000], // a call that began after it was made
    ['mkdir y', 1, 'Agent'], ['mkdir y', 1, 'Task'], ['mkdir y', 1, 'AskUserQuestion'], // the words of another
  ]) {
    conversation([]);
    fs.appendFileSync(transcript, listing('assistant', [{ type: 'tool_use', id: 'd4', name, input: name === 'Bash' ? { command, description: 'mkdir; docker run' } : { prompt: command } }], began) + listing('user', [{ type: 'tool_result', tool_use_id: 'd4', content: `a\n${slash(tmp)}/x\nmade-name-d4` }], -3000));
    expect(found('rm -rf "$TMPDIR/made-name-d4"')).toHaveLength(asks);
  }
  for (const [call, asks] of [ // as Codex records them
    [{ type: 'custom_tool_call', name: 'exec', input: 'text(await tools.exec_command({cmd:"mkdir -v y"}))' }, 0],
    [{ type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: 'mktemp -d', justification: 'x' }) }, 0],
    [{ type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: 'ls', justification: 'look; mktemp -d' }) }, 1],
    [{ type: 'local_shell_call', action: { command: ['bash', '-lc', 'mktemp -d'] } }, 0],
  ]) {
    conversation([]);
    const entry = (payload, ago) => `${JSON.stringify({ timestamp: new Date(made - ago).toISOString(), type: 'response_item', payload: { call_id: 'c1', ...payload } })}\n`;
    fs.appendFileSync(transcript, entry(call, 900) + entry({ type: `${call.type}_output`, output: 'made-name-d4' }, -3000));
    expect(found('rm -rf "$TMPDIR/made-name-d4"')).toHaveLength(asks);
  }
  conversation([]);
  fs.appendFileSync(transcript, listing('assistant', [{ type: 'tool_use', id: 'ls', name: 'Bash', input: { command: 'ls "$TMPDIR"' } }], 9000) + listing('user', [{ type: 'tool_result', tool_use_id: 'ls', content: `${slash(tmp)}/tmp.c3` }], 8000));
  put(path.join(tmp, 'tmp.c3/out.txt')); // made after the call that printed the name was over
  expect(found('rm -rf "$TMPDIR/tmp.c3"')).toHaveLength(1);
});
test('a call that was stopped made nothing, even when the thing is made later', () => {
  conversation([]);
  const file = path.join(repo, 'local/made-later.txt');
  const line = (type, content, at) => `${JSON.stringify({ type, timestamp: new Date(at).toISOString(), message: { role: type, content } })}\n`;
  const call = line('assistant', [{ type: 'tool_use', id: 'early', name: 'Bash', input: { command: 'rm local/made-later.txt' } }], Date.now() - 900);
  put(file);
  fs.appendFileSync(transcript, call);
  expect(found('rm local/made-later.txt')).toEqual([]);
  for (const says of ['PreToolUse:Bash hook error: no', "The user doesn't want to proceed with this tool use.", "The user doesn't want to take this action right now.", 'Permission to use Bash with command rm local/made-later.txt has been denied.', 'Permission for this action has been denied.']) {
    conversation([]);
    fs.appendFileSync(transcript, call + line('user', [{ type: 'tool_result', content: says, is_error: true, tool_use_id: 'early' }], Date.now() - 800));
    expect(found('rm local/made-later.txt')).toHaveLength(1);
  }
});
test('what the judge is shown is not the same once the thing is another one', () => {
  const rollout = path.join(base, 'rollout-x.jsonl');
  const look = (command, { boxes = docker, file = transcript } = {}) => {
    const ev = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: repo, transcript_path: file, session_id: 's' };
    return guard.detect(command, ev, { session: guard.readSession(ev), docker: boxes });
  };
  const later = (file, seconds) => fs.utimesSync(file, new Date(), new Date(Date.now() + seconds * 1000));
  const changed = (command, change, options) => {
    const before = look(command);
    expect(before).toHaveLength(1);
    expect(look(command)).toEqual(before);
    change();
    expect(look(command, options)).not.toEqual(before);
  };
  git(repo, 'branch', 'moved');
  changed('git branch -D moved', () => git(repo, 'branch', '-f', 'moved', git(repo, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'more').trim()));
  git(repo, 'branch', '-D', 'moved');
  changed('git worktree remove --force .worktrees/theirs', () => put(path.join(repo, '.worktrees/theirs/new.txt')));
  fs.rmSync(path.join(repo, '.worktrees/theirs/new.txt'));
  put(path.join(repo, '.worktrees/theirs/drafts/a.txt'));
  changed('git worktree remove --force .worktrees/theirs', () => later(path.join(repo, '.worktrees/theirs/drafts/a.txt'), 60));
  fs.rmSync(path.join(repo, '.worktrees/theirs/drafts'), { recursive: true });
  changed('git worktree remove --force .worktrees/theirs', () => put(path.join(repo, '.worktrees/theirs/.env')));
  fs.rmSync(path.join(repo, '.worktrees/theirs/.env'));
  git(repo, 'update-ref', 'refs/remotes/origin/feat/there', 'HEAD');
  changed('git push origin --delete feat/there', () => git(repo, 'update-ref', 'refs/remotes/origin/feat/there', git(repo, 'commit-tree', 'HEAD^{tree}', '-m', 'other').trim()));
  git(repo, 'update-ref', '-d', 'refs/remotes/origin/feat/there');
  const volume = (at) => () => ({ stdout: JSON.stringify([{ Name: 'their-data', CreatedAt: at, Labels: {} }]) }); // a volume has no number
  expect(look('docker volume rm their-data', { boxes: volume('2026-12-01T00:00:00Z') })).not.toEqual(look('docker volume rm their-data', { boxes: volume('2026-12-02T00:00:00Z') }));
  const another = (args) => ({ stdout: docker(args).stdout.replace('"Id":"3"', '"Id":"33"').replace('"Id":"7"', '"Id":"77"') });
  changed('docker rm -f their-box', () => {}, { boxes: another });
  changed('docker compose -p up-there down', () => {}, { boxes: another });
  const draft = path.join(repo, 'drafts/plan "1".md'.replace(/"/g, WINDOWS ? '' : '"')); // git quotes such a name, unless it is asked not to
  put(draft);
  ['git clean -fd', 'git clean -fdx', 'git clean -xfd'].forEach((command, i) => changed(command, () => later(draft, 60 * (i + 1))));
  fs.rmSync(path.dirname(draft), { recursive: true });
  changed('git clean -fX', () => put(path.join(repo, 'node_modules/b.js')) || later(path.join(repo, 'node_modules'), 60));
  fs.rmSync(path.join(repo, 'node_modules/b.js'));
  const count = () => look('git reset --hard')[0].fact.未コミットの変更;
  const had = count();
  git(repo, 'mv', 'src/kept.js', 'src/moved.js'); // one change with two names
  expect(count()).toBe(had + 1);
  git(repo, 'mv', 'src/moved.js', 'src/kept.js');
  fs.copyFileSync(transcript, rollout); // Codex does not say where the command runs
  expect(look('git reset --hard', { file: rollout })[0].fact.場所).toMatch(/会話の場所/);
  expect(look('git reset --hard')[0].fact.場所).not.toMatch(/会話の場所/);
});
test('a branch is dated by the second: the call that made it is still before it', () => {
  git(repo, 'branch', 'feat/second');
  const born = Number(/@\{(\d+)\}/.exec(git(repo, 'reflog', 'show', '--date=unix', '--format=%gd', 'refs/heads/feat/second'))[1]) * 1000;
  for (const [after, asks] of [[900, 0], [1100, 1]]) {
    conversation([]);
    fs.appendFileSync(transcript, `${JSON.stringify({ type: 'assistant', timestamp: new Date(born + after).toISOString(), message: { content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'git branch feat/second' } }] } })}\n`);
    expect(found('git branch -D feat/second')).toHaveLength(asks);
  }
});
test('a short name in a shared folder: named together with the folders it is in, or in the folder of this conversation', async () => {
  fs.mkdirSync(path.join(tmp, 'agent/one'), { recursive: true }); // there before: not what makes the file ours
  await new Promise((done) => { setTimeout(done, 1200); });
  conversation(['echo 1 > "$TMPDIR/agent/one/out.txt"'], 'x', Date.now() - 1000);
  put(path.join(tmp, 'agent/one/out.txt'));
  expect(found('rm "$TMPDIR/agent/one/out.txt"')).toEqual([]);
  put(path.join(tmp, 'other/one/out.txt'));
  expect(found('rm "$TMPDIR/other/one/out.txt"')).toHaveLength(1);
  put(path.join(tmp, 'theirs-20261231/0a1b2c3d-4e5f/out.txt'));
  conversation([]);
  const ev = (session) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm "$TMPDIR/theirs-20261231/0a1b2c3d-4e5f/out.txt"' }, cwd: repo, transcript_path: transcript, session_id: session });
  const hits = (session) => guard.detect(ev(session).tool_input.command, ev(session), { session: guard.readSession(ev(session)), docker });
  expect(hits('0a1b2c3d-4e5f')).toEqual([]);
  expect(hits('another-conversation')).toHaveLength(1);
});
test('a name that holds {a,b} itself is looked at as it is', () => {
  put(path.join(repo, 'local/a{1,2}.txt'));
  expect(found("rm 'local/a{1,2}.txt'")).toHaveLength(1);
});

test('a short name used elsewhere does not make a file in the folder of another work ours', () => {
  conversation(['echo 1 > a.txt']);
  expect(found('rm "$TMPDIR/theirs-20261231/sub/a.txt"')).toHaveLength(1);
  conversation(['mkdir -p "$TMPDIR/theirs-20261231/sub"']);
  expect(found('rm "$TMPDIR/theirs-20261231/sub/a.txt"')).toEqual([]);
});

test('PowerShell: what is in @( ), and what is run to add its output to a variable', () => {
  expect(found("Remove-Item -Recurse @('local','no-such')", { tool: 'PowerShell' })).toHaveLength(1);
  expect(found('$out += Remove-Item -Recurse local', { tool: 'PowerShell' })).toHaveLength(1);
  expect(found("$t = @('local','no-such'); Remove-Item $t -Recurse", { tool: 'PowerShell' })).toHaveLength(1);
  expect(found("$out += 'Remove-Item local'", { tool: 'PowerShell' })).toEqual([]);
});

test('the root has no name, so nothing says that this conversation made it', () => {
  conversation(['ls /'], 'x', 0);
  expect(found('rm -rf /')).toEqual([expect.stringMatching(/作ったと確かめられないもの/)]);
});

test('Codex does not tell the hook which directory a command runs in: a relative path says nothing', () => {
  const rollout = path.join(base, 'rollout-2026-12-31T00-00-00-y.jsonl');
  const seen = (command) => {
    const ev = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: repo, transcript_path: rollout, session_id: 's' };
    return guard.detect(command, ev, { session: guard.readSession(ev), docker }).map((hit) => hit.rule);
  };
  expect(seen(`${WINDOWS ? 'Remove-Item' : 'rm'} no-such`)).toEqual([expect.stringMatching(/作業場所が分からず/)]);
  expect(seen(`${WINDOWS ? 'Remove-Item' : 'rm'} src/kept.js`)).toEqual([expect.stringMatching(/作業場所が分からず/)]);
  expect(seen(`${WINDOWS ? 'Remove-Item -Recurse' : 'rm -rf'} web/dist`)).toHaveLength(1);
  expect(seen(`${WINDOWS ? 'Remove-Item -Recurse' : 'rm -rf'} node_modules`)).toEqual([]);
  put(path.join(base, 'empty/dist/x.js')); // a name that can be made again, in a place that is not ours
  expect(seen(`${WINDOWS ? 'Remove-Item -Recurse' : 'rm -rf'} ../empty/dist`)).toHaveLength(1);
  expect(seen(`cd "${slash(repo)}"; ${WINDOWS ? 'Remove-Item' : 'rm'} src/kept.js`)).toEqual([]);
  expect(seen('git checkout -- src/kept.js')).toHaveLength(1);
  expect(seen(`${WINDOWS ? 'Remove-Item' : 'rm'} "$PWD/src/kept.js"`)).toHaveLength(1);
  // what the session's directory has under compose is not told to be what is stopped, although this conversation made it
  const line = (payload) => JSON.stringify({ timestamp: new Date(START).toISOString(), type: 'response_item', payload });
  fs.writeFileSync(rollout, `${line({ type: 'custom_tool_call', name: 'exec', input: 'docker compose -p up-now up -d' })}\n`);
  expect(seen('docker compose -f src/compose.yml stop')).toHaveLength(1);
  expect(seen('docker compose -p up-now stop')).toEqual([]);
  const call = line({ type: 'custom_tool_call', name: 'exec', call_id: 'c1', input: 'docker compose -p up-now up -d' });
  for (const [output, asks] of [['Created', 0], ['Command blocked by PreToolUse hook: no', 1]]) {
    fs.writeFileSync(rollout, `${call}\n${line({ type: 'custom_tool_call_output', call_id: 'c1', output })}\n`);
    expect(seen('docker compose -p up-now stop')).toHaveLength(asks);
  }
});

test('looking at many files ends in time to ask about the rest', () => {
  const now = Date.now();
  let calls = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + (calls += 1) * 4000);
  try {
    expect(found('rm src/kept.js package.json').length).toBeGreaterThan(0);
  } finally { clock.mockRestore(); }
  expect(found('rm src/kept.js package.json')).toEqual([]);
});

test('what the conversation made is told by a call before this one, and by when it was made', () => {
  const command = 'rm made-by-me.txt';
  conversation([command]); // the only mention is the command being judged
  expect(found(command, { id: 't0' })).toHaveLength(1);
  expect(found(command, { id: null })).toHaveLength(1); // a permission request has no id
  conversation([command, command]); // the same command, run before
  expect(found(command, { id: null })).toEqual([]);
  // a call that names it after it was made - a refused one, a listing - says nothing about who made it
  for (const [again, seen] of [
    [command, command], [command, 'ls made-by-me.txt'], ['git branch -D feat/mine', 'git branch -D feat/mine'], ['docker rm -f my-box', 'docker rm -f my-box'],
    ['docker compose -p up-now down', 'docker compose -p up-now down'], ['rm -rf "$TMPDIR/mine-20261231"', 'ls "$TMPDIR/mine-20261231"'], ['echo 2 > "$TMPDIR/mine-20261231.txt"', 'echo 2 > "$TMPDIR/mine-20261231.txt"'],
  ]) {
    conversation([]);
    refusedCall(seen);
    expect([again, found(again).length]).toEqual([again, 1]);
  }
  conversation(['echo 1 > made-by-me.txt'], 'x', Date.now() + 60000); // named, but older than the conversation
  expect(found(command)).toHaveLength(1);
  fs.writeFileSync(transcript, '');
  expect(found(command)).toHaveLength(1);
});

// 3.11.1 (#279). The tables are those of the design's formal check, run through the real functions.
test('where a $( ) ends: the parentheses in its quotes and notes are not counted', () => {
  for (const inside of ['echo ")" y', "echo ')' y", 'echo a # )\n y', 'echo "$(echo ")")" y', 'echo \\) y', '(echo a) y']) {
    expect(guard.words(`x "$(${inside})" z`)).toEqual(['x', `$(${inside})`, 'z']);
    expect(guard.words(`x $(${inside}) z`)).toEqual(['x', `$(${inside})`, 'z']);
  }
  expect(guard.words('$('.repeat(100000))).toHaveLength(1);
});

describe('a long conversation', () => {
  afterEach(() => vi.restoreAllMocks());
  const ev = (command) => ({ tool_name: 'Bash', tool_input: { command }, cwd: repo, transcript_path: transcript, session_id: 's', tool_use_id: 'toolu_01' });
  const judge = (command, options) => guard.detect(command, ev(command), { session: guard.readSession(ev(command), options), docker }).map((hit) => (hit.stop ? `stop:${hit.stop}` : 'ask'));

  test('is read piece by piece: lines across two pieces, a line too long to keep, a last line without an end', () => {
    const other = (size) => `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'あ'.repeat(size) } })}\n`;
    const call = fs.readFileSync(transcript, 'utf8').trimEnd();
    fs.writeFileSync(transcript, other(10));
    for (const size of [3e6, 2e6, 1e6]) fs.appendFileSync(transcript, other(size)); // 9 MB, 6 MB, 3 MB
    // 69 MB, over the limit: dropped, also where it names what is asked about.
    fs.appendFileSync(transcript, `${JSON.stringify({ type: 'assistant', timestamp: new Date(START + 1000).toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'long', name: 'Bash', input: { command: `mkdir "$TMPDIR/theirs-20261231" ${'あ'.repeat(23e6)}` } }] } })}\n`);
    fs.appendFileSync(transcript, call);
    expect(judge('rm made-by-me.txt')).toEqual([]);
    expect(judge('rm -rf "$TMPDIR/theirs-20261231"')).toEqual(['ask']);
  });

  test('a line that goes on in the next piece is kept as it was read', () => {
    const PIECE = 4 * 1024 * 1024;
    const call = fs.readFileSync(transcript, 'utf8');
    const starts = call.indexOf('{"type":"assistant"');
    fs.writeFileSync(transcript, `${' '.repeat(PIECE - starts - 60)}\n${call}${' '.repeat(3 * PIECE)}\n`);
    expect(judge('rm made-by-me.txt')).toEqual([]);
  });

  test('cut off after its first piece: what that piece says does not count either', () => {
    fs.appendFileSync(transcript, `${' '.repeat(9 * 1024 * 1024)}\n`);
    expect(judge('rm made-by-me.txt')).toEqual([]);
    const now = Date.now();
    const reads = vi.spyOn(fs, 'readSync');
    vi.spyOn(Date, 'now').mockImplementation(() => now + (reads.mock.calls.length > 1 ? 1e6 : 0)); // the second piece comes too late
    expect(judge('rm made-by-me.txt')).toEqual(['ask']);
    expect(reads.mock.calls.length).toBe(2);
  });

  test('not read to its end in time: nothing is taken for this conversation\'s own, and nothing goes by unasked', () => {
    for (const [command, whole, cut] of [
      ['rm made-by-me.txt', [], ['ask']],
      ['rm -rf "$TMPDIR/theirs-20261231"', ['ask'], ['ask']],
      ['echo 1 > "$TMPDIR/mine-20261231.txt"', [], ['stop:temp']],
      ['echo 1 > "$TMPDIR/theirs-20261231.txt"', ['stop:temp'], ['stop:temp']],
      ['npm test', [], []],
    ]) {
      expect([command, judge(command)]).toEqual([command, whole]);
      expect([command, judge(command, { readMs: -1 })]).toEqual([command, cut]);
    }
  });
});

describe('what a secret file shows', () => {
  const ENV = [
    'COMPOSE_PROJECT_NAME=app', 'API_PORT=3001', '# WEB_PORT=3000', 'export MODE=dev', '',
    'API_KEY=abc', 'DATABASE_URL=postgres://u:hunter2@db/app', 'PGPASSWORD=x', 'OPENAI_APIKEY=x', 'LINE=aaaaaaaaaabbbbbbbbbb1', 'BUILD=secretive', 'STORE=Server=x;Pass=y', '# an API_PORT note', 'DB_PASS=xZ^Q',
  ].join('\n');
  beforeAll(() => {
    put(path.join(repo, 'conf/.env'), ENV);
    put(path.join(repo, 'conf/.env.local'), 'API_PORT=3002\n');
    put(path.join(repo, 'conf/.env.odd'), 'API_PORT=1\rDB_PASS=x\n');
    put(path.join(repo, 'conf/.npmrc'), 'min-release-age=7\nsave-exact=true\n');
    put(path.join(repo, 'auth/.npmrc'), 'registry=https://r.example.com\n//r.example.com/:_authToken=x\n');
    put(path.join(repo, 'basic/.npmrc'), '_auth=x\n');
    put(path.join(repo, 'password/.npmrc'), '_password=x\n');
    put(path.join(repo, 'url/.npmrc'), 'registry=https://u:p@r.example.com\n');
    put(path.join(repo, 'wide/.npmrc'), Buffer.from('_auth=x\n', 'utf16le'));
    put(path.join(repo, 'large/.npmrc'), `${'a=1\n'.repeat(20000)}`);
  });

  test.each([
    'grep COMPOSE_PROJECT_NAME conf/.env', 'grep -n "^COMPOSE_PROJECT_NAME=" conf/.env', "grep -E '^(WEB|COMPOSE)_P' conf/.env", "grep 'COMPOSE\\|MODE' conf/.env | sort",
    'rg -n --color=never COMPOSE conf/.env', 'egrep -hi "compose|mode" conf/.env conf/no-such/.env', 'grep WEB_PORT conf/.env conf/.env.local', 'cd conf && grep COMPOSE .env',
    "sed -i 's/^API_PORT=.*/API_PORT=3001/' conf/.env", "sed -E -i.bak 's/a/b/' conf/.env", "sed --in-place 's/a/b/' conf/.env",
    'cat conf/.npmrc', 'grep -n release conf/.npmrc', 'cat package.json conf/.npmrc', 'cd conf && cat .npmrc',
  ])('left alone: %s', (command) => expect(found(command)).toEqual([]));

  test.each([
    'grep API_ conf/.env', 'grep -i api_key conf/.env', 'grep api_port conf/.env', // the reading is wider than the tool's: a note, a key
    'grep DATABASE conf/.env', 'grep PGPASSWORD conf/.env', 'grep APIKEY conf/.env', 'grep LINE conf/.env', 'grep BUILD conf/.env', 'grep STORE conf/.env',
    'grep NO_SUCH conf/.env', "grep 'A.*' conf/.env", 'grep "$NAME" conf/.env', 'grep "" conf/.env', "grep 'MODE|' conf/.env",
    'grep -v COMPOSE conf/.env', 'grep -A1 COMPOSE conf/.env', 'grep -C 1 COMPOSE conf/.env', 'grep -z COMPOSE conf/.env', 'grep -e COMPOSE conf/.env', 'rg --passthru COMPOSE conf/.env', 'rg -E utf-8 COMPOSE conf/.env', 'rg -E COMPOSE conf/.env', "grep 'MODE\\|Z^Q' conf/.env",
    'grep COMPOSE conf/.env id_rsa', 'grep COMPOSE "$DIR/.env"', 'grep API_PORT conf/.env.odd',
    "sed 's/a/b/' conf/.env", "sed -n -i 's/a/b/w /dev/stdout' conf/.env", "sed -n -i 's/a/b/w /proc/self/fd/1' conf/.env", "sed -e 'i x' conf/.env", 'sed -fi.sed package.json conf/.env',
    'cd conf; grep COMPOSE .env', 'cd conf; cat .npmrc', // where the move failed, another file
    'grep release auth/.npmrc', 'cat auth/.npmrc', 'cat basic/.npmrc', 'cat password/.npmrc', 'cat url/.npmrc', 'cat wide/.npmrc', 'cat large/.npmrc', 'cat conf/.npmrc conf/.env',
  ])('asked about or stopped: %s', (command) => {
    put(path.join(repo, 'id_rsa'));
    expect(found(command)).toHaveLength(1);
  });

  test('a line is a setting by its name, or by a value of a few known forms; any other may be a secret', () => {
    const shows = (line) => { put(path.join(repo, 'line/.env'), `${line}\n`); return found('grep = line/.env').length; };
    const SETTINGS = ['APP_NAME=my-app', 'DB_PORT=5432/tcp', 'SHIPPING_MODE=air', 'DB_HOST=db.internal', 'NAME="a b"', 'NODE_ENV=production', 'LOG_LEVEL=debug', 'TZ=Asia/Tokyo', 'DEBUG=true', 'RETRIES=3', "LIMIT='10000'", 'ORIGIN=localhost:3000', 'EMPTY=', '# APP_PORTS=1'];
    const SECRETS = ['DB_PW=hunter2', 'DB_PW=1', 'SEED=1', 'RECOVERY_PHRASE=1', 'SMTP_PSWD=1', 'APP_PIN=4829', 'OTP_X=1', 'CVV=123', 'SMS_CODE=1234', 'OTP_SEED=1', 'ADMIN_LOGIN=1', 'LICENSE=1', 'PASSPHRASE=1', 'PINNUMBER=1234', 'DB_PWORD=1234', 'MFA=12345', 'CARD_CVC=123', 'CARD_CSC=123', 'DB_USER_NAME=admin', 'FLASKENV=me',
      ...['PASS', 'PWD', 'KEY', 'SECRET', 'TOKEN', 'AUTH', 'CRED', 'PRIVATE', 'SALT', 'DSN', 'SIGN', 'CERT', 'COOKIE', 'SESSION', 'WEBHOOK', 'CONNECTION'].map((word) => `A_${word}_NAME=1`),
      'ADMIN=hunter2', 'USER=app', 'LIMIT=123456', 'ORIGIN=localhost/x', 'FLAG=truely', ...['a@b', 'xpassx', 'xpwdx', 'xsecretx', 'xtokenx', 'xkeyx', 'a1'.repeat(10)].map((value) => `APP_NAME=${value}`), 'not a setting =1'];
    expect(SETTINGS.filter((line) => shows(line) !== 0)).toEqual([]);
    expect(SECRETS.filter((line) => shows(line) !== 1)).toEqual([]);
    put(path.join(repo, 'line/.env'), `${'A_NAME=x\n'.repeat(120000)}`); // more than 1 MiB
    expect(found('grep = line/.env')).toHaveLength(1);
  });

  test('what ripgrep is set to show beside', () => {
    expect(found('rg COMPOSE conf/.env')).toEqual([]);
    try {
      process.env.RIPGREP_CONFIG_PATH = path.join(repo, 'rg.conf');
      expect(found('rg COMPOSE conf/.env')).toHaveLength(1);
      expect(found('grep COMPOSE conf/.env')).toEqual([]);
    } finally { delete process.env.RIPGREP_CONFIG_PATH; }
  });

  test('PowerShell', () => {
    for (const command of ['Select-String -Path conf/.env -Pattern COMPOSE -Pattern API', 'Select-String -Pattern COMPOSE -Path conf/.env.local -LiteralPath conf/.env']) expect([command, found(command, PS).length]).toEqual([command, 1]);
    for (const command of ['Select-String -Path conf/.env -Pattern "^COMPOSE"', 'Select-String COMPOSE conf/.env', 'Select-String -SimpleMatch -Pattern MODE -LiteralPath conf/.env']) expect([command, found(command, PS)]).toEqual([command, []]);
    for (const command of ['Select-String -Path conf/.env -Pattern COMPOSE -Context 1', 'Select-String -Path conf/.env -Pattern COMPOSE -NotMatch', 'Select-String -Path conf/.env -Pattern API']) expect([command, found(command, PS).length]).toEqual([command, 1]);
  });

  test('Codex: the file of that name here may not be the one it reads', () => {
    const ev = (command) => ({ tool_name: 'Bash', tool_input: { command }, cwd: repo, transcript_path: path.join(base, 'rollout-2026-12-31T00-00-00-z.jsonl'), session_id: 's' });
    const seen = (command) => guard.detect(command, ev(command), { session: guard.readSession(ev(command)), docker });
    for (const command of ['grep COMPOSE conf/.env', 'cat conf/.npmrc']) expect(seen(command)).toHaveLength(1);
    expect(seen(`grep COMPOSE "${slash(repo)}/conf/.env"`)).toEqual([]);
  });
});

describe('an install in a place made by the same command', () => {
  const MAKES = ['git worktree add ../made feat/mine', 'git worktree add -b feat/x ../made', 'git -C src worktree add ../../made feat/mine', 'git clone https://example.com/x.git ../made', 'git clone --depth 1 https://example.com/x.git ../made', 'cp -r . ../made', 'cp -a ../repo ../made'];
  const INSTALL = /package\.json の無い場所での導入/;

  test.each(MAKES)('%s', (make) => {
    for (const command of [`${make} && cd ../made && npm ci`, `${make} 2>&1 && cd "../made" && pnpm install --frozen-lockfile`, `${make} && echo "$(date)" && cd ../made && npm ci`, ...(/^cp/.test(make) ? [] : [`${make} && cd ../made/app && npm ci`])]) expect([command, found(command)]).toEqual([command, []]);
    for (const command of [
      `cd ../made && npm ci && ${make}`, `${make} && cd ../empty && npm ci`, `${make} && cd ../made-not && npm ci`, // made later, or another place
      `${make}; cd ../made && npm ci`, `${make}\ncd ../made && npm ci`, `${make} && cd ../made; npm ci`, `${make} || cd ../made && npm ci`, // the move may have failed
    ]) expect([command, found(command)]).toEqual([command, [expect.stringMatching(INSTALL)]]);
  });

  test('a place that is there already, a copy of what has no package.json, and a place that cannot be told', () => {
    for (const command of [
      'git worktree add ../empty feat/mine && cd ../empty && npm ci', 'cp -r src ../made && cd ../made && npm ci', 'cp -r . ../made && cd ../made/src && npm ci',
      'git worktree add "../$NAME" feat/mine && cd ../made && npm ci', 'mkdir ../made && cd ../made && npm ci', 'tar xf a.tar -C ../made && cd ../made && npm ci',
    ]) expect([command, found(command)]).toEqual([command, [expect.stringMatching(INSTALL)]]);
  });
});

// 3.12.0 (#286): `cd build; rm -rf src` where there is no build - the move fails, and the src that goes is the one here.
describe('a named deletion after a move that may fail', () => {
  test.each([
    'cd no-such-dir; rm -rf local', 'cd no-such-dir\nrm -rf local', 'cd no-such-dir || true; rm -rf local', 'cd no-such-dir && ls; rm -rf local', 'cd no-such-dir; rm -rf ./local', 'cd no-such-dir; find local -delete',
    'cd src; cd no-such-dir; rm -rf ../local', 'cd no-such-dir; cd src; rm -rf ../local', 'cd src && cd no-such-dir; rm -rf ../local', 'true || cd src; rm -rf local', 'cd no-such-dir; bash -c "rm -rf local"', '(cd no-such-dir; rm -rf local)',
    'mkdir -p fresh; cd other-dir; rm -rf local',
  ])('asked about: %s', (command) => expect(found(command)).toEqual([expect.stringMatching(/作ったと確かめられないもの/)]));

  test.each([
    'cd no-such-dir && rm -rf local', 'cd no-such-dir && ls && rm -rf local', 'cd no-such-dir || exit 1; rm -rf local', 'cd no-such-dir || exit; rm -rf local', 'cd no-such-dir || return 1\nrm -rf local',
    'cd src; rm -rf local', 'cd src; cd ../empty-not && rm -rf local', 'mkdir -p fresh; cd fresh; rm -rf local', 'mkdir -p fresh/in && cd fresh/in; rm -rf local', 'mkdir -p fresh/in; cd fresh; cd in; rm -rf local',
    '(cd no-such-dir; ls); cd src && rm -rf local', 'cd no-such-dir; rm -rf no-such-file',
  ])('left alone: %s', (command) => expect(found(command)).toEqual([]));
});

describe('a place that can be told', () => {
  test.each([
    'T="$(cygpath -m "$TEMP")/mine-20261231"; rm -rf "$T/sub"', 'cd "$TMPDIR/mine-20261231/sub" && rm -f *.txt', 'rm -f "$TMPDIR/mine-20261231/sub/"*.txt',
    'cd no-such-dir; cd "$TMPDIR/mine-20261231/sub" && rm -f *.txt', 'cd "$TMPDIR/mine-20261231" && cd sub && rm -f *.txt', 'cd "$TMPDIR/mine-20261231/sub" && bash -c "rm -f *.txt"', '(cd no-such-dir; ls); cd "$TMPDIR/mine-20261231/sub" && rm -f *.txt .*',
  ])('left alone: %s', (command) => expect(found(command)).toEqual([]));

  test.each([
    ['cd "$TMPDIR/theirs-20261231" && rm -f *.txt', /作ったと確かめられない/], ['cd "$TMPDIR" && rm -f *.txt', /まとめて削除/], ['rm -rf *', /作ったと確かめられない/],
    ['cd "$TMPDIR/mine-20261231" && rm -rf */../../theirs-20261231', /決まらない/],
    // The move fails, and what comes behind runs where it was.
    ['cd no-such-dir; rm -rf *', /決まらない/], ['cd no-such-dir\nrm -rf *', /決まらない/], ['cd no-such-dir || true; rm -rf *', /決まらない/],
    ...[
      'cd "$M"; rm -rf *', 'cd "$M/no-such"; cd ..; rm -rf *', 'cd "$M/no-such" && make; cd ..; rm -rf *', 'cd no-such-dir; cd "$M" && cd no-such; cd .. && rm -rf *', 'cd "$M" && cd sub; cd - && rm -rf *', 'cd "$M" && cd sub && cd - && rm -rf *', 'cd "$M" && pushd sub && popd && rm -rf *',
      'true || cd "$M" && rm -rf *', 'ls | cd "$M" && rm -rf *', 'cd "$M" | rm -rf *', 'cd "$M" & rm -rf *', 'cd "$M"; bash -c "rm -rf *"', 'cd no-such-dir; (cd "$M" && ls) && rm -rf *', 'cd "$M"; (ls) && rm -rf *', 'cd "$M/sub/a.txt" && rm -rf *',
      'cd "$M" && rm -rf .*/x', 'cd "$M" && rm -rf ..*/x', 'cd "$M" && rm -rf .?/x',
    ].map((command) => [`M="$TMPDIR/mine-20261231"; ${command}`, /決まらない/]),
    ['T="$(some-command "$TEMP")/mine-20261231"; rm -rf "$T"', /決まらない/],
  ])('asked about: %s', (command, rule) => expect(found(command)).toEqual([expect.stringMatching(rule)]));

  test('where the conversation is, when nothing moved it: a move inside ( ) or $( ) ends there', () => {
    const cwd = path.join(tmp, 'mine-20261231/sub');
    for (const command of ['rm -f *.txt', 'ls; rm -f *.txt', 'ls\nrm -f *.txt', '(cd no-such-dir && ls); rm -f *.txt', 'echo "$(cd no-such-dir && ls)"; rm -f *.txt']) expect([command, found(command, { cwd })]).toEqual([command, []]);
    expect(found('cd no-such-dir; cd ..; rm -rf *', { cwd })).toEqual([expect.stringMatching(/決まらない/)]);
  });

  test('a move that fails, in PowerShell, and a place Codex does not tell', () => {
    for (const command of ['cd no-such-dir; Remove-Item -Recurse -Force *', 'cd "$env:TEMP/mine-20261231/no-such"; cd ..; Remove-Item -Recurse -Force *', 'Set-Location no-such-dir; Remove-Item * -Recurse']) expect([command, found(command, PS)]).toEqual([command, [expect.stringMatching(/決まらない/)]]);
    const ev = { tool_name: 'Bash', tool_input: { command: 'rm -rf *' }, cwd: path.join(tmp, 'mine-20261231'), transcript_path: path.join(base, 'rollout-2026-12-31T00-00-00-y.jsonl'), session_id: 's' };
    expect(guard.detect('rm -rf *', ev, { session: guard.readSession(ev), docker }).map((hit) => hit.rule)).toEqual([expect.stringMatching(/決まらない/)]);
  });

  test('the folders of the system and of the conversation, where the environment names them', () => {
    for (const name of ['ORCA_CHAT_SCRATCH_DIR', 'LOCALAPPDATA', 'APPDATA']) {
      const was = process.env[name];
      try {
        process.env[name] = path.join(tmp, 'mine-20261231');
        expect(found(`rm -rf "$${name}/sub"`)).toEqual([]);
        process.env[name] = path.join(tmp, 'theirs-20261231');
        expect(found(`rm -rf "$${name}/sub"`)).toEqual([expect.stringMatching(/作ったと確かめられない/)]);
        delete process.env[name];
        expect(found(`rm -rf "$${name}/sub"`)).toEqual([expect.stringMatching(/決まらない/)]);
      } finally { if (was === undefined) delete process.env[name]; else process.env[name] = was; }
    }
  });
});

describe('a command substitution inside double quotes', () => {
  test.each([
    `echo "$(python -c "d={}; print(d.get('env'))")"`, 'x="$(echo "a|env|b")"', 'echo "$(echo ")"; echo "printenv")"', "echo \"$(echo a # it's )\n)\"", 'echo "$(echo "$(echo "x; env")")"',
  ])('what is quoted inside is no command: %s', (command) => expect(found(command)).toEqual([]));

  test.each([
    ['echo "$(echo ")"; env)"', 'stop:reveal'], ['echo "$(echo a # )\nenv)"', 'stop:reveal'], ['echo "$(echo "a"; cat .env)"', 'stop:reveal'], ['echo "$(echo "$(docker system prune -af)")"', 'stop:prune'], ['echo "$(echo "a")"; docker system prune -af', 'stop:prune'],
    ["echo $(echo ' ) ; docker system prune -af", 'stop:prune'], [`${'$('.repeat(20000)}; docker system prune -af`, null],
  ])('what runs is still seen: %s', (command, stop) => {
    if (stop) expect(found(command)).toContain(stop); else expect(() => found(command)).not.toThrow();
  });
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
  /** Every answer that was kept, made so many minutes older. */
  const older = (minutes) => {
    const answers = path.join(store, 'guard', 'answers');
    for (const name of fs.readdirSync(answers)) {
      const saved = JSON.parse(fs.readFileSync(path.join(answers, name), 'utf8'));
      put(path.join(answers, name), JSON.stringify({ ...saved, at: saved.at - minutes * 60 * 1000 }));
    }
  };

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

  test('a refused command run again is judged again only when the user has spoken', () => {
    expect(hook(RISKY, NO).denied).toBe(true);
    refusedCall(RISKY); // as in a real conversation, the refused call is in the record
    const again = hook(RISKY, YES, { extra: { tool_use_id: 'toolu_retry' } }); // nothing new to judge by
    expect([again.denied, asked().length]).toEqual([true, 1]);
    expect(again.text).toContain('5 分以内の判断');
    conversation([], '../empty は消してよいです');
    refusedCall(RISKY);
    expect(hook(RISKY, YES).silent).toBe(true);
    expect(asked()[1].input).toContain('消してよいです');
  });
  test('a refusal is used again for five minutes only', () => {
    expect(hook(RISKY, NO).denied).toBe(true);
    older(4);
    expect(hook(RISKY, YES).denied).toBe(true);
    older(2);
    expect(hook(RISKY, YES).silent).toBe(true);
  });

  test('an allowed command is not asked about again in the same conversation, as long as it would lose the same things', () => {
    const other = { extra: { session_id: 'another' } };
    expect(hook(RISKY, YES).silent).toBe(true);
    conversation([], '別の話です');
    older(6 * 60);
    expect(hook(RISKY, NO).silent).toBe(true);
    expect(hook(RISKY, NO, { extra: { agent_id: 'helper' } }).silent).toBe(true);
    expect(asked()).toHaveLength(1);
    expect(hook(RISKY, NO, other).denied).toBe(true); // another conversation
    put(path.join(base, 'empty/new.txt')); // something else to lose
    expect(hook(RISKY, NO).denied).toBe(true);
    fs.rmSync(path.join(base, 'empty/new.txt'));

    const stash = (name) => git(repo, 'stash', 'store', '-m', name, git(repo, 'stash', 'create', name).trim());
    stash('one');
    expect(hook('git stash drop', YES).silent).toBe(true);
    expect(hook('git stash drop', NO).silent).toBe(true);
    stash('two'); // the same words would drop another one
    expect(hook('git stash drop', NO).denied).toBe(true);
    git(repo, 'stash', 'clear');
    stash('three'); // as many as when it was allowed, and not the same
    expect(hook('git stash drop', NO).denied).toBe(true);
    git(repo, 'stash', 'clear');
    const nameless = { extra: { session_id: undefined } };
    expect(hook('taskkill //PID 1 //F', YES, nameless).silent).toBe(true);
    expect(hook('taskkill //PID 1 //F', NO, nameless).denied).toBe(true); // which conversation it was cannot be told
    const elsewhere = { extra: { cwd: path.join(repo, 'src') } };
    expect(hook('taskkill //IM node.exe //F', YES).silent).toBe(true);
    expect(hook('taskkill //IM node.exe //F', NO, elsewhere).denied).toBe(true); // the same words in another place

    expect(hook('git reset --hard', YES).silent).toBe(true);
    expect(hook('git reset --hard', NO).silent).toBe(true);
    fs.utimesSync(path.join(repo, 'src/changed.js'), new Date(), new Date(Date.now() + 60000)); // the same file, changed since
    expect(hook('git reset --hard', NO).denied).toBe(true);
    put(path.join(repo, 'src/設計 1.md')); // a name git would quote
    expect(hook('git clean -f src', YES).silent).toBe(true);
    fs.utimesSync(path.join(repo, 'src/設計 1.md'), new Date(), new Date(Date.now() + 120000));
    expect(hook('git clean -f src', NO).denied).toBe(true);
    fs.rmSync(path.join(repo, 'src/設計 1.md'));
    for (let i = 1000; i < 1250; i += 1) put(path.join(repo, `src/many/${i}.md`));
    expect(hook('git clean -fd src', YES).silent).toBe(true);
    fs.utimesSync(path.join(repo, 'src/many/1240.md'), new Date(), new Date(Date.now() + 1000)); // far down a long list
    expect(hook('git clean -fd src', NO).denied).toBe(true);
    fs.rmSync(path.join(repo, 'src/many'), { recursive: true });
    fs.rmSync(path.join(repo, 'local/more.md'), { force: true });
    expect(hook('git clean -fdx', YES).silent).toBe(true);
    expect(hook('git clean -fdx', NO).silent).toBe(true);
    put(path.join(repo, 'local/more.md')); // ignored, and cleaned all the same
    expect(hook('git clean -fdx', NO).denied).toBe(true);
    fs.rmSync(path.join(repo, 'local/more.md'));
  });

  test('a judge that never answers: stopped when the time is up', () => {
    const stuck = path.join(store, 'stuck.cjs');
    put(stuck, 'setTimeout(() => {}, 60000);');
    const from = Date.now();
    const env = { AI_DEV_HELM_GUARD_JUDGE_COMMAND: stuck, AI_DEV_HELM_GUARD_BUDGET_MS: '4000' };
    expect(hook(RISKY, YES, { env }).denied).toBe(true);
    expect(Date.now() - from).toBeLessThan(15000);
    expect(log()).toMatchObject([{ verdict: 'no answer', reason: '時間切れ' }]);
  });

  test('no judge to be found: the reason and the way out are told', () => {
    const env = { AI_DEV_HELM_GUARD_JUDGE_COMMAND: '', CLAUDE_CODE_EXECPATH: '', PATH: path.dirname(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim()), HOME: store, USERPROFILE: store };
    delete env.Path;
    const r = hook(RISKY, YES, { env });
    expect(r.denied).toBe(true);
    expect(r.text).toMatch(/claude のコマンドが見つからない.*AI_DEV_HELM_COMMAND_GUARD=off/s);
  });

  test('when the guard itself breaks down, the AI is asked', () => {
    const breaker = path.join(store, 'breaker.cjs');
    put(breaker, "const fs = require('fs'); const had = fs.existsSync; fs.existsSync = (p) => { if (/empty.package\\.json$/.test(p)) throw new Error('broken'); return had(p); };");
    const env = { NODE_OPTIONS: `--require "${slash(breaker)}"` };
    expect(hook('cd ../empty && npm install', null, { env }).denied).toBe(true);
    expect(log()[0].rules).toEqual([expect.stringMatching(/途中で落ち/)]);
  });

  test('without the hook beside it that hides secrets, what is stopped is still stopped', () => {
    const alone = path.join(store, 'alone/command-guard.cjs');
    put(alone, fs.readFileSync(SCRIPT, 'utf8'));
    const r = hook('docker system prune -af', YES, { script: alone });
    expect(r.denied).toBe(true);
    expect(r.text).not.toContain('prune -af');
    expect(hook(RISKY, YES, { script: alone }).denied).toBe(true);
  });

  test('one answer serves both moments of a call, and only while nothing has changed', () => {
    const at = path.join(base, 'again');
    put(path.join(at, 'a.txt'));
    const command = 'rm -rf ../again';
    hook(command, YES);
    expect(hook(command, NO, { event: 'PermissionRequest' }).allowed).toBe(true);
    expect(asked()).toHaveLength(1);
    const permission = (extra = {}) => hook(command, NO, { event: 'PermissionRequest', extra });
    expect(permission({ session_id: 'other' }).denied).toBe(true);
    expect(permission().allowed).toBe(true);
    fs.rmSync(at, { recursive: true });
    put(path.join(at, 'other.txt'));
    expect(permission().denied).toBe(true);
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
    expect(args.join(' ')).toMatch(/^exec .*--ephemeral --ignore-user-config --ignore-rules --disable hooks --disable shell_tool .*-s read-only/);
    expect(input).toContain('空のフォルダを消してください');
    expect(hook(RISKY, 'no', { extra: { transcript_path: rollout, session_id: '2' } }).denied).toBe(true);
    // a version that does not know the name of a tool: asked again without naming them, still read-only
    const picky = path.join(store, 'picky.cjs');
    put(picky, `if (process.argv.includes('shell_tool')) { console.error('Error: Unknown feature flag: shell_tool'); process.exit(1); }
      if (process.argv.join(' ').includes('--disable hooks -s read-only')) console.log(${JSON.stringify(JSON.stringify(YES))});`);
    expect(hook(RISKY, YES, { env: { AI_DEV_HELM_GUARD_JUDGE_COMMAND: picky }, extra: { transcript_path: rollout, session_id: '3' } }).silent).toBe(true);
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
