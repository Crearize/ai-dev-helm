'use strict';
const fs = require('node:fs');
const path = require('node:path');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('the local Linux runner and the CI matrix exercise the harness independently of the host OS', () => {
  const workflow = read('.github/workflows/test.yml');
  // 3.11.0 (#270): Windows runs only the suites of verify-design, of command-guard (#269) and of leftovers (#266: long paths, junctions,
  // folders in use); the harness itself stays on Linux and macOS.
  const jobs = workflow.replace(/\r\n/g, '\n').split(/\n(?= {2}[\w-]+:\n)/);
  const windows = jobs.filter((job) => /windows/i.test(job.replace(/^\s*#.*$/gm, '')));
  expect(windows.map((job) => job.trim().split(':')[0])).toEqual(['verify-design-windows']);
  expect(windows[0].match(/run: npx .*/g)).toEqual(['run: npx vitest run lib/verify lib/leftovers lib/command-guard.test.js']);
  expect(workflow).toContain('ubuntu-latest');
  expect(workflow).toContain('mutationDiffCleanReport execution');
  expect(JSON.parse(read('package.json')).scripts['test:linux']).toBe('node scripts/test-linux.cjs');
});

test('all installed entry points lead to Linux testing instructions', () => {
  for (const file of ['AGENTS.md', 'CLAUDE.md', 'cursorrules']) {
    const body = read('templates/' + file + '.template');
    expect(body).toContain('documents/development/linux-testing.md');
    expect(body).not.toContain('windows-shell.md');
  }
  const guide = read('shared/documents/linux-testing.md');
  expect(guide).toContain('node_modules');
  expect(guide).toContain('Linux');
});
