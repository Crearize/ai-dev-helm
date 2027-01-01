// 3.11.0 (#266): the rules the design was checked with (verify-design), held against decide() for every combination.
const { decide } = require('./decide');

const pick = (fields) => Object.entries(fields).reduce((rows, [key, values]) => rows.flatMap((row) => values.map((v) => ({ ...row, [key]: v }))), [{}]);
const base = {
  owner: ['ours', 'other', 'unknown'], where: ['main', 'managed', 'elsewhere'], merged: ['yes', 'no', 'fresh', 'unknown'],
  tree: ['none', 'clean', 'unique', 'unknown'], use: ['yes', 'no', 'unknown'], recent: [true, false], named: [true, false],
  protected: [false], open: ['no'], midway: [false], noBranch: [false], dedicated: [false], disposable: [false],
};
const KINDS = {
  temp: { noBranch: [true, false], branchHere: [true, false] },
  worktree: { protected: [true, false], midway: [true, false] },
  branch: { protected: [true, false], open: ['no', 'removing', 'elsewhere'] },
  container: {},
  network: {},
  volume: { dedicated: [true, false], disposable: [true, false] },
  folder: { where: ['managed'], tree: ['clean', 'unique', 'unknown'], merged: ['unknown'] },
  port: { where: ['managed'] },
};
const facts = Object.entries(KINDS).flatMap(([kind, own]) => pick({ kind: [kind], ...base, ...own }));
const removed = facts.filter((f) => decide(f).result === 'remove');
const isFolder = (f) => f.kind === 'worktree' || f.kind === 'folder';

describe('decide', () => {
  test.each([
    ['another repository\'s or nobody\'s', (f) => f.owner !== 'ours'],
    ['the trunk, a protected branch, the current worktree', (f) => f.protected],
    ['a worktree outside .worktrees/', (f) => f.kind === 'worktree' && f.where !== 'managed'],
    ['a branch open in a worktree that stays', (f) => f.open === 'elsewhere'],
    ['a branch that is not integrated', (f) => f.kind === 'branch' && f.merged !== 'yes'],
    ['a worktree that is not integrated, its folder being there or not', (f) => f.kind === 'worktree' && f.merged !== 'yes'],
    ['a temporary directory of a branch that is not integrated', (f) => f.kind === 'temp' && !f.noBranch && (['no', 'fresh'].includes(f.merged) || (f.merged === 'unknown' && f.branchHere))],
    ['what belongs to a worktree with files that exist nowhere else', (f) => !f.noBranch && f.where !== 'main' && ['unique', 'unknown'].includes(f.tree)],
    ['something in use, or a folder that may be', (f) => (isFolder(f) ? f.use !== 'no' : f.use === 'yes')],
    ['a worktree in the middle of a rebase or without a branch', (f) => f.midway],
    ['a volume that may hold data', (f) => f.kind === 'volume' && !f.disposable && !(f.dedicated && f.merged === 'yes')],
    ['anything touched within 24 hours and not named', (f) => f.recent && !f.named],
    ['a worktree, or the branch open in it, that is not named', (f) => !f.named && (f.kind === 'worktree' || f.open === 'removing')],
  ])('never removes %s', (name, forbidden) => {
    expect(facts.some(forbidden)).toBe(true);
    expect(removed.filter(forbidden)).toEqual([]);
  });

  test('removes what finished work left, work done in the main checkout included', () => {
    const finished = facts.filter((f) => f.owner === 'ours' && !f.protected && !f.midway && f.merged === 'yes' && f.named && f.use === 'no'
      && (f.where === 'main' ? f.kind !== 'worktree' : ['none', 'clean'].includes(f.tree)) && !(f.kind === 'worktree' && f.where !== 'managed')
      && f.open !== 'elsewhere' && (f.kind !== 'volume' || f.disposable || f.dedicated));
    expect(finished.length).toBeGreaterThan(10);
    expect(finished.filter((f) => decide(f).result !== 'remove')).toEqual([]);
  });

  test('asks about files that exist nowhere else', () => {
    expect(decide({ kind: 'worktree', owner: 'ours', where: 'managed', merged: 'yes', tree: 'unique', use: 'no', named: true }).result).toBe('ask');
  });
});
