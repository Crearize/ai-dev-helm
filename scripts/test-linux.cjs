'use strict';

// Transfer a Git tree, including file modes, without sharing the host checkout,
// credentials, dependencies or Docker socket with the test process.
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');
const cwd = path.resolve(__dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd, maxBuffer: 128 * 1024 * 1024 });
const unstaged = git('diff', '--name-only', '-z');
const untracked = git('ls-files', '--others', '--exclude-standard', '-z');
if (unstaged.length || untracked.length) {
  console.error('Unstaged or untracked files found. Review git status and stage the changes to test by path.');
  process.exit(1);
}

const tree = git('write-tree').toString().trim();
const archive = git('-c', 'core.autocrlf=false', 'archive', '--format=tar', tree);
const run = `
  mkdir /tmp/helm
  cd /tmp/helm
  tar xf -
  git init -q -b main
  git add --force -- .
  if [ "$(git write-tree)" != "$1" ]; then
    echo "Linux checkout differs from the staged tree" >&2
    exit 1
  fi
  echo "Linux test tree $1"
  shift
  git -c user.name=Fixture -c user.email=fixture@example.test commit -qm fixture
  npm ci --legacy-peer-deps --ignore-scripts --no-fund --no-audit
  exec node_modules/.bin/vitest run "$@"
`;
const result = spawnSync('docker', [
  'run', '--rm', '--init', '--user', 'node', '-i', 'node:26-trixie',
  'sh', '-ec', run, 'sh', tree, ...process.argv.slice(2),
], { cwd, input: archive, stdio: ['pipe', 'inherit', 'inherit'] });
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
