// 3.11.1 (#279): the cases the design was checked with (verify-design), held against the real functions on real files.
// Git is a function that answers what a case needs, so that every combination can be tried.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { worktreeFiles, folderFiles } = require('./files');
const { isCopiedText } = require('./env');

const FOLDER = 'feat-login-12';
vi.setConfig({ testTimeout: 120000 });
let root;
let main;
let top;
const put = (dir, file, text = `${file}\n`) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'helm-leftover-files-')));
  main = path.join(root, 'main');
  top = path.join(main, '.worktrees', FOLDER);
  put(top, '.git', 'gitdir: nowhere\n');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const IGNORED = 'ignore 済み';
const PLACES = { [IGNORED]: '!!', 未追跡: '??', 未コミット: ' M' };
/** What the worktree holds of its own when git tells of one entry in this place. */
const uniqueOf = (place, entry) => worktreeFiles((cwd, [command]) => {
  if (command === 'status') return place === IGNORED ? '' : `${PLACES[place]} ${entry}\0`;
  return place === IGNORED ? `${entry}\0` : '';
}, top, main).unique;

// The line in the main checkout and the one in the worktree. hand: somebody's work, lost for good when removed.
const LINES = {
  本体と同じ行: { main: 'SAME=x', tree: 'SAME=x' },
  本体にある行が無い: { main: 'GONE=x' },
  ポートの値だけ違う: { main: 'WEB_PORT=3000', tree: 'WEB_PORT=3010' },
  接続先のポートだけ違う: { main: 'URL=postgres://u:p@localhost:5432/app', tree: 'URL=postgres://u:p@localhost:5433/app' },
  作業ツリーの名前が入った値: { main: 'PROJECT=app', tree: `PROJECT=app-${FOLDER}` },
  接続先のポートと名前が違う: { main: 'DB=postgres://u:p@localhost:5432/app', tree: 'DB=postgres://u:p@localhost:5433/app_feat_login_12' },
  ほかの値が違う: { main: 'MODE=alpha', tree: 'MODE=beta', hand: true },
  ポートでない数字が違う: { main: 'LIMIT=3000', tree: 'LIMIT=3010', hand: true },
  接続先のパスワードの数字が違う: { main: 'PASS=postgres://u:12345@localhost:5432/app', tree: 'PASS=postgres://u:12346@localhost:5432/app', hand: true },
  ポートもほかの値も違う: { main: 'BOTH=postgres://u:p@localhost:5432/app', tree: 'BOTH=postgres://u:p@localhost:5433/other', hand: true },
  イメージの版や時刻の数字が違う: { main: 'IMAGE=postgres:15', tree: 'IMAGE=postgres:16', hand: true },
  'URL でない所の合言葉の数字が違う': { main: 'BASIC_AUTH=admin:1111', tree: 'BASIC_AUTH=admin:2222', hand: true },
  '値が、作業フォルダの名前に置き換わった': { main: 'APP_ENV=development', tree: `APP_ENV=${FOLDER}`, hand: true },
  本体に無い鍵: { tree: 'NEW=x', hand: true },
  本体に無い注記: { tree: '# a note', hand: true },
};
const text = (lines) => `${lines.filter((line) => line !== undefined).join('\n')}\n`;

test('an `.env`: every two differences, in every place, with and without one in the main checkout', () => {
  const names = Object.keys(LINES);
  const wrong = [];
  let removable = 0;
  for (const a of names) {
    for (const b of names) {
      const [x, y] = [LINES[a], LINES[b]];
      put(top, 'app/.env.local', text([x.tree, y.tree]));
      for (const inMain of [true, false]) {
        if (inMain) put(main, 'app/.env.local', text([x.main, y.main]));
        else fs.rmSync(path.join(main, 'app/.env.local'));
        for (const place of Object.keys(PLACES)) {
          const made = place === IGNORED && inMain && !x.hand && !y.hand;
          removable += made;
          if ((uniqueOf(place, 'app/.env.local').length === 0) !== made) wrong.push([a, b, inMain, place]);
        }
      }
    }
  }
  expect(names).toHaveLength(15);
  expect(wrong).toEqual([]);
  expect(removable).toBe(36);
});

// [main, worktree, a copy?, the name of the worktree]
test.each([
  ['POSTGRES_IMAGE=postgres:15', 'POSTGRES_IMAGE=postgres:16', false],
  ['BASIC_AUTH=admin:1111', 'BASIC_AUTH=admin:2222', false],
  ['CRON_AT=09:00', 'CRON_AT=09:30', false],
  ['U=postgres://u:12345/ab@host/db', 'U=postgres://u:54321/ab@host/db', false],
  ['U=postgres://u:12345@h:5432/db', 'U=postgres://u:12346@h:5432/db', false],
  ['U=postgres://u:12345@h:5432/db', 'U=postgres://u:12345@h:5433/db', true],
  ['U=postgres://u:p@h:5432/db', 'U=postgres://u:p@h:5433/db?x=1', false],
  ['U=http://localhost:3000', 'U=http://localhost:3010', true],
  ['U=http://localhost:3000,http://localhost:3001', 'U=http://localhost:3010,http://localhost:3011', true],
  ['WEB_PORT=3000', 'WEB_PORT=3010', true],
  ['SUPPORT=3000', 'SUPPORT=3010', false],
  ['H=localhost:5432', 'H=localhost:5433', true],
  ['APP_ENV=development', 'APP_ENV=staging', false, 'staging'],
  ['APP_ENV=', 'APP_ENV=staging', false, 'staging'],
  ['COMPOSE_PROJECT_NAME=app', 'COMPOSE_PROJECT_NAME=app-feat-login-12', true],
  ['DB=app', 'DB=app_feat_login_12', true],
  ['PW=s3cret', 'PW=s3cret2', false],
  ['U=x://u:a@h/d', 'U=x://u:a-feat-login-12@h/d', false],
  ['A=1', 'A=1\n# note', false],
  ['A=1', 'A=1\nB=2', false],
  ['A=1\nB=2', 'A=1', true],
  // Each of the three places of a port, and what only looks like one.
  ['PORTS=1', 'PORTS=65535', true],
  ['WEB_PORT=3000', 'WEB_PORT=300000', false],
  ['PORT=3000', 'PORT=3010', true],
  ['PORT_TIMEOUT=3000', 'PORT_TIMEOUT=9000', false],
  ['ENABLE_PORT_FORWARDING=0', 'ENABLE_PORT_FORWARDING=1', false],
  ['MAX_PORT_RETRIES=5', 'MAX_PORT_RETRIES=50', false],
  ['IMAGE=docker://postgres:15', 'IMAGE=docker://postgres:16', false],
  ['CHART=oci://registry:5000/chart', 'CHART=oci://registry:5001/chart', false],
  ['U=http://a:3000x', 'U=http://a:3001x', false],
  ['U=http://a:3000,http://a:3001', 'U=http://a:3002,http://a:3001', false],
  ['H=p@w,localhost:1', 'H=p@w,localhost:2', false],
  ['WEB_PORT=3000', 'WEB_PORT=3010 # mine', false],
  ['WEB_PORT=', 'WEB_PORT=3010', false],
  ['WEB_PORT=<port>', 'WEB_PORT=3010', false],
  ['U="http://localhost:3000"', 'U="http://localhost:3010"', true],
  ['U=redis://cache:6379?db=1', 'U=redis://cache:6380?db=1', true],
  ['U=http://[::1]:3000/a#b', 'U=http://[::1]:3010/a#b', true],
  ['U=http://a:3000', 'U=http://b:3000', false],
  ['U=http://a:3000,http://a:3001', 'U=http://a:3000,http://a:3002', false],
  ['U=http://a:3000/x,http://b:1', 'U=http://a:3001/x,http://b:1', false],
  ['H=127.0.0.1:1,[::1]:2,0.0.0.0:3,host.docker.internal:4', 'H=127.0.0.1:5,[::1]:6,0.0.0.0:7,host.docker.internal:8', true],
  ['H=mylocalhost:1', 'H=mylocalhost:2', false],
  ['H=me@localhost:5432', 'H=me@localhost:5433', false],
  ['U=me@x://h:1', 'U=me@x://h:2', false],
  // The name of the worktree: added, not put in the place of something, and not a letter in a word.
  ['HOST=app.localhost', 'HOST=feat-login-12-app.localhost', true],
  ['U=http://localhost:3000/', 'U=http://localhost:3010/feat-login-12', true],
  ['BUCKET=me@app', 'BUCKET=me-feat-login-12@app', false],
  ['PW=secret', 'PW=seacret', false, 'a'],
  ['PW=secret', 'PW=secreta', false, 'a'],
  ['PW=secret', 'PW=asecret', false, 'a'],
  ['N=app-x', 'N=app-feat-login-12-x', true],
  ['N=appx', 'N=app-feat-login-12-x', false],
  ['APP_ENV=""', 'APP_ENV="staging"', false, 'staging'],
  ["APP_ENV=''", "APP_ENV='staging'", false, 'staging'],
  ['APP_ENV="-"', 'APP_ENV="-staging"', false, 'staging'],
  ['APP_ENV= # development|staging', 'APP_ENV=staging # development|staging', false, 'staging'],
  ['APP_ENV="" # development|staging', 'APP_ENV="staging" # development|staging', false, 'staging'],
  ['APP_ENV=#todo', 'APP_ENV=staging#todo', false, 'staging'],
  ['N=app # name', 'N=app-feat-login-12 # name', true],
  ['N="app"', 'N="app-feat-login-12"', true],
  ['PIN=1234', 'PIN=12134', false, '1'],
  // The rest of a file: what is written otherwise, and what reads alike but is not.
  ['\xef\xbb\xbfA=1  \r\nWEB_PORT=3000\r\n', 'A=1\nexport WEB_PORT=3010\n\n', true],
  ['A=1', 'A=2', false],
  ['A=\x83\x41', 'A=\x83\x42', false],
  ['#WEB_PORT=3000', '#WEB_PORT=3010', false],
])('%j and %j: a copy? %s', (mainText, treeText, copy, folder = FOLDER) => {
  expect(isCopiedText(treeText, mainText, folder)).toBe(copy);
});

test('an `.env` that cannot be judged stays: too large, binary, in the main checkout a folder', () => {
  const line = `A=${'x'.repeat(1021)}\n`;
  put(main, '.env', line.repeat(1024));
  put(top, '.env', `${line.repeat(1023)}${line.slice(0, -1)} `); // the same lines, 1 MiB
  expect(uniqueOf(IGNORED, '.env')).toEqual([]);
  put(top, '.env', `${line.repeat(1024)}\n`);
  expect(uniqueOf(IGNORED, '.env')).toEqual(['.env']);
  put(main, '.env', 'A=1\n\0');
  put(top, '.env', 'A=1\n');
  expect(uniqueOf(IGNORED, '.env')).toEqual(['.env']);
  fs.rmSync(path.join(main, '.env'));
  fs.mkdirSync(path.join(main, '.env'));
  expect(uniqueOf(IGNORED, '.env')).toEqual(['.env']);
});

describe('other files the steps of the harness make', () => {
  const HEAD = '# ai-dev-helm: local skill links\n/.gitignore\n';
  const LIST = '.claude/skills/.gitignore';
  const link = (target, name) => {
    fs.mkdirSync(target, { recursive: true });
    fs.mkdirSync(path.join(top, '.claude/skills'), { recursive: true });
    fs.symlinkSync(target, path.join(top, '.claude/skills', name), 'junction');
  };
  beforeEach(() => {
    link(path.join(top, 'skills/project/a'), 'a');
    link(path.join(top, 'skills/project/b [x]'), 'b [x]');
  });
  const FILES = {
    スキルのリンクの一覧: () => { put(top, LIST, `${HEAD}/a\n/b\\ \\[x\\]\n`); return LIST; },
    '同じ名前の、人が書いた一覧': () => { put(top, LIST, '/.gitignore\n/a\n'); return LIST; },
    '作られた一覧に、人が行を足したもの': () => { put(top, LIST, `${HEAD}/a\n/notes.txt\n`); return LIST; },
    準備が済んだ印: () => { put(top, 'web/.worktree-setup-done', 'x'.repeat(1024)); return 'web/.worktree-setup-done'; },
    '同じ名前の大きなファイル': () => { put(top, '.worktree-setup-done', 'x'.repeat(1025)); return '.worktree-setup-done'; },
    テストの出力のフォルダ: () => { put(top, 'web/test-results-a11y/1/trace.zip'); return 'web/test-results-a11y/'; },
    ほかのファイル: () => { put(top, 'local.db'); return 'local.db'; },
  };
  const MADE = ['スキルのリンクの一覧', '準備が済んだ印', 'テストの出力のフォルダ'];
  test.each(Object.keys(FILES).flatMap((name) => Object.keys(PLACES).map((place) => [name, place])))('%s, %s', (name, place) => {
    const entry = FILES[name]();
    expect(uniqueOf(place, entry).length === 0).toBe(MADE.includes(name) && place === IGNORED);
  });

  test('a file whose name begins as a folder of test results does stays', () => {
    put(top, 'test-results-notes.md');
    expect(uniqueOf(IGNORED, 'test-results-notes.md')).toEqual(['test-results-notes.md']);
  });

  test('a line of the list counts as made by link-skills only for a link to a skill, or when the main checkout has it', () => {
    const made = (line) => { put(top, LIST, `${HEAD}${line}\r\n`); return uniqueOf(IGNORED, LIST).length === 0; };
    fs.mkdirSync(path.join(top, '.claude/skills/real'));
    link(path.join(root, 'elsewhere'), 'outside');
    link(path.join(top, 'skills/project/dropped'), 'dropped');
    fs.rmdirSync(path.join(top, 'skills/project/dropped'));
    expect(['/a', '/dropped', '/real', '/outside', '/none', '!/a', 'a', '# a note'].map(made)).toEqual([true, true, false, false, false, false, false, false]);
    put(main, LIST, `${HEAD}/none\n`);
    expect(['/none', '/other'].map(made)).toEqual([true, false]);
  });
});

test('a worktree without its `.git` is not looked at: git would answer for the checkout around it', () => {
  fs.rmSync(path.join(top, '.git'));
  expect(() => uniqueOf(IGNORED, '.env')).toThrow('.git が無い');
});

describe('counting stops at 20, after the comparison with the main checkout and the commits', () => {
  // known: files that are not lost, found first. real: files that exist nowhere else; the largest is for "any number".
  const [KNOWN, REAL] = [[0, 19, 20, 500], [0, 1, 19, 20, 21, 600]];
  const files = (dir, name, n) => { for (let i = 0; i < n; i += 1) fs.writeFileSync(path.join(dir, 'local', `${name}${i}`), `${name} ${i}`); };
  beforeEach(() => { for (const dir of [top, main]) fs.mkdirSync(path.join(dir, 'local')); });
  test.each(KNOWN)('a worktree, after %i files that are also in the main checkout', (known) => {
    for (const dir of [top, main]) files(dir, 'a', known);
    for (const real of REAL) {
      files(top, 'b', real);
      const { unique, more } = worktreeFiles((cwd, [command]) => (command === 'status' ? '' : 'local/\0'), top, main);
      expect([real, unique.length, more]).toEqual([real, Math.min(real, 20), real >= 20]);
      expect(unique.every((rel) => rel.startsWith('local/b'))).toBe(true);
    }
  });

  test.each(KNOWN)('a folder that is not registered, after %i files that are in a commit', (known) => {
    const batches = [];
    const git = (cwd, [command], input) => {
      if (command !== 'hash-object') return command === 'rev-list' ? Array.from({ length: 500 }, (_, i) => `a${i} local/a${i}\n`).join('') : '';
      const names = input.trim().split('\n').map((at) => path.basename(at));
      batches.push(names.length);
      return `${names.join('\n')}\n`;
    };
    fs.rmSync(path.join(top, '.git'));
    files(top, 'a', known);
    for (const real of REAL) {
      files(top, 'b', real);
      const { unique, more } = folderFiles(git, top, main, path.join(main, '.git'));
      expect([real, unique.length, more]).toEqual([real, Math.min(real, 20), real >= 20]);
      expect(unique.every((rel) => rel.startsWith('local/b'))).toBe(true);
    }
    expect(Math.max(...batches)).toBeLessThanOrEqual(500);
  });
});
