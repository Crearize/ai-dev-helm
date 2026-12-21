// 3.9.0 (#256): the harness block is read in every session, so it holds only what must be known before anything else
// is read. These tests keep it one text in the three templates, and keep it from growing back (3.8.0: 17,807 characters).
const fs = require('node:fs');
const path = require('node:path');
const blocks = require('./managed-blocks');

const ROOT = path.resolve(__dirname, '..');
const FILES = { 'CLAUDE.md': '.claude', 'AGENTS.md': '.codex', cursorrules: '.cursor' };
const read = (name) => blocks.toLf(fs.readFileSync(path.join(ROOT, 'templates', `${name}.template`), 'utf8'));
const block = (name, which) => blocks.findBlocks(read(name)).blocks[which].body;

describe('the shared block (#256)', () => {
  test('is the same text in the three templates, apart from the Codex trust and the Claude Code compaction', () => {
    const common = (name) => block(name, 'harness').replace(/- \*\*Hook trust \(Codex\)\*\*:.*\n/, '').replace(/\n## Compact Instructions\n[\s\S]*$/, '');
    expect(common('AGENTS.md').trim()).toBe(common('CLAUDE.md').trim());
    expect(common('cursorrules').trim()).toBe(common('CLAUDE.md').trim());
    expect(block('CLAUDE.md', 'harness')).toContain('## Compact Instructions');
    expect(block('AGENTS.md', 'harness')).toContain('- **Hook trust (Codex)**');
  });

  test.each([['CLAUDE.md', 7500], ['AGENTS.md', 8000], ['cursorrules', 7500]])('%s stays within %i characters and 80 lines', (name, limit) => {
    const text = block(name, 'harness');
    const advice = 'Before raising the limit, move text to the document or skill read where it is needed (development-policy, a skill, linux-testing).';
    expect(text.length, advice).toBeLessThanOrEqual(limit);
    expect(text.split('\n').length, advice).toBeLessThanOrEqual(80);
  });

  test('the skills table is the same in the three templates and names every distributed skill once', () => {
    const rows = (name) => [...block(name, 'skills').matchAll(/^\| (.+?) \| `\.(?:claude|codex|cursor)\/skills\/(project|superpowers)\/([\w-]+)\/SKILL\.md` \|$/gm)].map((m) => `${m[1]} -> ${m[2]}/${m[3]}`);
    const shipped = ['project', 'superpowers'].flatMap((tree) => fs.readdirSync(path.join(ROOT, 'skills', tree), { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(ROOT, 'skills', tree, d.name, 'SKILL.md'))).map((d) => `${tree}/${d.name}`)).sort();
    for (const [name, dot] of Object.entries(FILES)) {
      expect(rows(name)).toEqual(rows('CLAUDE.md'));
      expect(block(name, 'skills').match(/`\.(claude|codex|cursor)\//g).every((p) => p === `\`${dot}/`)).toBe(true);
    }
    for (const name of Object.keys(FILES)) expect(block(name, 'skills')).toContain('Use these files even where an external plugin has a skill of the same name');
    // The table is the only way in: a skill without a row is never read (Claude Code lists only one-level skills).
    expect(rows('CLAUDE.md').map((r) => r.split(' -> ')[1]).sort()).toEqual(shipped);
  });

  test('every document the block names exists and is distributed', () => {
    for (const name of Object.keys(FILES)) {
      for (const m of block(name, 'harness').matchAll(/`documents\/development\/([\w./-]+\.md)`/g)) expect([m[1], fs.existsSync(path.join(ROOT, 'shared', 'documents', m[1]))]).toEqual([m[1], true]);
    }
  });
});
