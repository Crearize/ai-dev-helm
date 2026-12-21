'use strict';
const fs = require('node:fs');
const path = require('node:path');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('the local Linux runner and the CI matrix exercise the harness independently of the host OS', () => {
  const workflow = read('.github/workflows/test.yml');
  expect(workflow).not.toMatch(/windows-latest/i);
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
