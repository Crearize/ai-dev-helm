'use strict';

/**
 * May this leftover be removed? The first rule that applies decides (3.11.0, #266). Pure: the facts are looked up
 * by collect.js, which may give them as getters so that a costly one is only looked up when a rule needs it.
 *
 * Facts:
 *   kind      'temp' | 'worktree' | 'branch' | 'folder' (under .worktrees/, not registered) | 'port'
 *             | 'container' | 'network' | 'volume' (a network or an image counts as 'network')
 *   owner     'ours' | 'other' | 'unknown'
 *   where     where the work was done: 'main' | 'managed' (.worktrees/) | 'elsewhere'
 *   merged    'yes' | 'no' | 'fresh' (in the trunk, but never had a commit of its own) | 'unknown'
 *   tree      its worktree now: 'none' | 'clean' | 'unique' (holds files that exist nowhere else) | 'unknown'
 *   use       'yes' | 'no' | 'unknown'
 *   recent    touched within 24 hours
 *   named     the user of the command named its branch as finished
 *   protected the trunk, a protected branch, the current worktree
 *   open      for a branch: 'no' | 'removing' (only in the worktree being removed) | 'elsewhere'
 *   midway    a rebase or the like is going on, or the worktree has no branch
 *   noBranch  a temporary directory only the CLI itself used
 *   branchHere  the branch of a temporary directory is still in this repository
 *   dedicated, disposable   for a volume
 */
const REMOVE = 'remove';
const KEEP = 'keep';
const ASK = 'ask';
const UNKNOWN = 'unknown';

function decide(f) {
  const isTree = f.kind === 'worktree';
  const isFolder = isTree || f.kind === 'folder';
  const as = (result, why) => ({ result, why });

  if (f.owner !== 'ours') return as(UNKNOWN, f.owner === 'other' ? 'ほかのリポジトリのもの' : '持ち主が分からない');
  if (f.protected) return as(KEEP, '消さない場所のもの');
  if (isTree && f.where !== 'managed') return as(KEEP, '.worktrees/ の外の作業ツリー（ほかの道具が作ったもの）');
  if (f.open === 'elsewhere') return as(KEEP, '作業ツリーで開いている枝');
  if (f.use === 'yes') return as(KEEP, '使用中');
  if (f.midway) return as(UNKNOWN, 'rebase などの途中か、枝の無い作業ツリー');
  if (isFolder && f.use === 'unknown') return as(UNKNOWN, '使用中かを調べられない');
  if (f.kind === 'volume' && !f.disposable && !(f.dedicated && f.merged === 'yes')) return as(UNKNOWN, 'データが入っているかもしれないボリューム');
  // Without its worktree a copy of the work or a container is of no use. A branch holds the work itself, and the
  // registration of a worktree leads to the folder, which may have been moved.
  // While the branch is there and not integrated, its review packs are not those of finished work either.
  const unfinished = f.kind === 'temp' && (f.merged === 'no' || f.merged === 'fresh' || (f.merged === 'unknown' && Boolean(f.branchHere)));
  const gone = f.tree === 'none' && f.kind !== 'branch' && !isTree && !unfinished;
  if (!(f.merged === 'yes' || gone || f.noBranch || f.kind === 'folder')) {
    if (isTree && f.tree === 'none') return as(UNKNOWN, '統合していない枝の作業ツリーのフォルダが、登録の場所に無い。動かしたなら、動かした先で git worktree repair を流す');
    if (f.merged === 'unknown') return as(UNKNOWN, '統合済みかを確かめられない');
    return as(KEEP, f.merged === 'fresh' ? 'まだコミットの無い枝' : '統合していない');
  }
  // Work done in the main checkout: its files are not what would be removed.
  if (!f.noBranch && f.where !== 'main') {
    if (f.tree === 'unique') return as(ASK, 'ほかに無いファイルがある');
    if (f.tree === 'unknown') return as(UNKNOWN, 'ほかに無いファイルがあるかを調べられない');
  }
  if (f.recent && !f.named) return as(KEEP, '24 時間以内に動いている');
  if (!f.named && (isTree || f.open === 'removing')) return as(KEEP, '終わった作業。枝を名指ししたときだけ消す');
  return as(REMOVE, f.merged === 'yes' ? '統合済み' : f.noBranch ? '使っていた処理が終わっている' : '作業ツリーの登録が無い');
}

module.exports = { decide, REMOVE, KEEP, ASK, UNKNOWN };
