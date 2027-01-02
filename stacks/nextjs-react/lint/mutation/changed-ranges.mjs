// changed-ranges.mjs - diff-scoped mutation ranges for Stryker (nextjs-react stack)
//
// Turns the hunks of a git diff against the base branch into Stryker `mutate`
// entries in Stryker's mutation-range syntax (`path:startLine-endLine`), so a
// diff-scoped run mutates only the LINES that changed instead of every file
// that changed. Consumed by stryker.diff.config.mjs.
//
// Why lines and not files: a one-line change in a large file would otherwise
// mutate the whole file, and the score would measure the legacy tests of that
// file rather than the change under review (quality-policy.md §2).
//
// Contracts this file keeps deliberately (all execution-verified against
// Stryker 9.6.1 / git 2.x):
// - The scope is derived from the WORKING TREE against the merge base of the
//   base ref (`git diff <merge-base>`), not from `base...HEAD`: Stryker
//   mutates the files on disk, so line numbers must match the disk state even
//   while the quality-check loop holds uncommitted edits. (A brand-new file
//   that was never staged is invisible to `git diff` and stays out of scope.)
// - File filtering reuses minimatch - the library Stryker resolves `mutate`
//   globs with. Stryker keeps its own copy, so the product's copy may be
//   another major version; the known difference is extglob combined with
//   dot files (keep `mutate` globs plain). minimatch is a direct dependency of
//   @stryker-mutator/core, but isolated installs (pnpm, Yarn PnP) do not
//   expose transitive dependencies, so the wiring adds it as an explicit
//   product devDependency (see the README). It is applied in order with
//   `dot: false` exactly like Stryker's project reader:
//   the LAST matching pattern wins, so a positive pattern can re-include what
//   an earlier negation excluded. With plain `mutate` globs the diff scope is
//   therefore a subset of the full run's scope, even for product-tuned mutate
//   arrays (with extglob combined with dot files the two copies may disagree,
//   so the two scopes can differ there).
// - The git invocation is pinned against user-level git config: --no-ext-diff
//   (diff.external would replace the unified format entirely and silently
//   empty the scope), fixed --src-prefix/--dst-prefix (git >= 2.45 lets
//   config change them, breaking the `b/` strip), --inter-hunk-context=0
//   (config could merge hunks and pull unchanged lines into scope),
//   --no-textconv, and core.quotePath=false (non-ASCII paths arrive raw).
// - Paths containing glob-magic characters (Next.js dynamic routes: [id],
//   [...slug]) cannot carry a mutation range - Stryker rejects glob+range
//   combos and minimatch-globs the file part of a range - so those files fall
//   back to whole-file scope via a character-class-escaped glob ("[" becomes
//   "[[]"). Plain parenthesis segments ((group) route groups) are not glob
//   magic and keep their line ranges.
// - A path whose FIRST character is "!" cannot be expressed at all: Stryker
//   reads a mutate entry starting with "!" as a negation pattern, so both the
//   range form and the literal-glob form would silently drop the file from
//   the scope (fail-open). Such a path fails the run loudly instead. A "!"
//   deeper in the path is literal and keeps its range.
// - Incremental is OFF by default and never shares the full run's cache.
//   MUTATION_INCREMENTAL=1 opts in for re-measurement with a diff-only cache
//   (DIFF_INCREMENTAL_FILE). Stryker keeps every mutant of a cache in the
//   report - even one whose line is no longer inside `mutate` - so the cache
//   is read only while the current scope still covers every line the cached
//   run scoped, against the same merge base (recorded in DIFF_SCOPE_FILE);
//   otherwise it is discarded first. The sidecar is developer-editable and
//   gitignored, so anything this file would not have written itself counts
//   as "no provenance" and discards the cache too.
// - Deletes and writes never leave the run directory (#159): no recursive
//   delete exists, a link or directory in a managed file's place is refused
//   (never followed or unlinked), and containment is judged on real paths
//   walked component by component from the real cwd (isContained), so a
//   junction or symlink on the way stops the clean-up while a cwd that itself
//   sits under a link (macOS /var) does not.
//
// API boundary: `withChangedLines` (the config wrapper - a PRE-RUN HOOK with
// side effects: it may delete the stale report and the diff cache, writes
// the scope sidecar, and exits the process on an empty scope),
// `deriveScope` / `changedLineRanges` (scope derivation without file-system
// side effects - beyond the result they only warn on stderr when the merge
// base is HEAD; use these to inspect the scope), `resolveBaseRef` and the exported
// constants are the supported surface. Every other export exists for the
// harness's own tests and may change without notice.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Minimatch } from 'minimatch';

// Remote-tracking refs first (the two the quality-gate hook also probes for
// its harness-only exemption), then the local trunk for clones and worktrees
// that carry no remote-tracking ref at all. A stale local trunk only moves
// the merge base further back, which WIDENS the scope and never narrows it -
// with one exception: a local trunk that is the checked-out commit itself
// (or ahead of it) has HEAD as its merge base, and every committed change
// would silently drop out of the scope. resolveBaseRef skips such a candidate
// and fails loudly instead (scope_error, never a quiet empty scope).
export const REMOTE_BASE_REFS = ['origin/main', 'origin/master'];
export const LOCAL_BASE_REFS = ['main', 'master'];
export const DEFAULT_BASE_REFS = [...REMOTE_BASE_REFS, ...LOCAL_BASE_REFS];

// The diff run's own incremental cache and the sidecar recording the scope
// (base ref, merge base, mutate entries) that produced it. Both sit next to
// the full run's cache under reports/mutation/ (gitignored by `init`).
export const DIFF_INCREMENTAL_FILE = 'reports/mutation/stryker-incremental.diff.json';
export const DIFF_SCOPE_FILE = 'reports/mutation/stryker-incremental.diff.scope.json';

// MUTATION_INCREMENTAL: only "1" and "true" opt in. Anything else (unset,
// "", "0", "false") keeps incremental off - the safe default.
export function incrementalRequested(value) {
  return value === '1' || value === 'true';
}

// git emits every added line of every changed file before our glob filter
// runs; Node's default 1 MiB maxBuffer would crash on lockfile-sized diffs.
const MAX_DIFF_BUFFER = 64 * 1024 * 1024;

function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: MAX_DIFF_BUFFER,
  });
}

// A revision reaching git argv must never be able to smuggle an option:
// MUTATION_BASE_REF='--output=/tmp/x' would silently redirect the diff and
// empty the scope. Failing loudly beats a neutralized gate.
function assertSafeRef(ref) {
  if (typeof ref !== 'string' || ref.length === 0 || ref.startsWith('-')) {
    throw new Error(
      `[mutation:diff] invalid base ref ${JSON.stringify(ref)} - a revision must not be empty or start with "-"`
    );
  }
  return ref;
}

// The commit a ref resolves to, or null when it does not exist.
function revParse(ref, cwd) {
  try {
    return git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd).trim();
  } catch {
    return null;
  }
}

function mergeBaseOf(ref, cwd) {
  try {
    return git(['merge-base', ref, 'HEAD'], cwd).trim();
  } catch {
    return null;
  }
}

// The product's trunk when its default branch is not main / master: the branch
// origin/HEAD names, if .ai-dev-helm.json at HEAD declares it in
// workflow.protectedBranches. null otherwise. The same rule as quality-context
// (the definition is in quality-policy.md §2).
function productTrunk(cwd) {
  try {
    const branch = git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], cwd).trim().replace(/^refs\/remotes\/origin\//, '');
    if (/^(?:main|master)$/i.test(branch) || revParse(`refs/remotes/origin/${branch}`, cwd) === null) return null;
    const { workflow } = JSON.parse(git(['cat-file', '-p', 'HEAD:.ai-dev-helm.json'], cwd).replace(/^\uFEFF/, ''));
    return workflow.protectedBranches.some((b) => String(b).toLowerCase() === branch.toLowerCase()) ? branch : null;
  } catch {
    return null;
  }
}

// MUTATION_BASE_REF wins; then the declared default branch that is not main
// (but on that branch itself: what comes next there is main); otherwise probe
// REMOTE_BASE_REFS, then the local trunks whose merge base with HEAD is not
// HEAD itself (see the constants).
export function resolveBaseRef({ cwd = process.cwd(), baseRef = process.env.MUTATION_BASE_REF } = {}) {
  if (baseRef) return assertSafeRef(baseRef);
  const trunk = productTrunk(cwd);
  if (trunk && git(['branch', '--show-current'], cwd).trim() !== trunk) return `origin/${trunk}`;
  for (const candidate of REMOTE_BASE_REFS) {
    if (revParse(candidate, cwd) !== null) return candidate;
  }
  if (trunk) return `origin/${trunk}`;
  const head = revParse('HEAD', cwd);
  const rejected = [];
  for (const candidate of LOCAL_BASE_REFS) {
    if (revParse(candidate, cwd) === null) continue;
    if (head !== null && mergeBaseOf(candidate, cwd) === head) {
      rejected.push(candidate);
      continue;
    }
    return candidate;
  }
  const why =
    rejected.length > 0
      ? `is usable in this clone (local ${rejected.join(' / ')} is the checked-out commit or ahead of it - ` +
        'its merge base would be HEAD and every committed change would fall out of the scope). '
      : 'exists in this clone. ';
  throw new Error(
    `[mutation:diff] no base ref found: none of ${DEFAULT_BASE_REFS.join(', ')} ${why}` +
      'Fetch the base branch (e.g. `git fetch origin main`) or set MUTATION_BASE_REF to the trunk quality-check diffs against.'
  );
}

// git C-quotes paths containing quotes or control bytes even with
// core.quotePath=false. Decode the full escape set (\" \\ \t \n \r and octal
// \NNN) at byte level, so such a file is filtered under its real name instead
// of silently dropping out of the mutation scope.
export function unquoteGitPath(raw) {
  if (!(raw.startsWith('"') && raw.endsWith('"'))) return raw;
  const inner = raw.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\') {
      for (const byte of Buffer.from(ch, 'utf8')) bytes.push(byte);
      continue;
    }
    const next = inner[++i];
    if (next === 't') bytes.push(0x09);
    else if (next === 'n') bytes.push(0x0a);
    else if (next === 'r') bytes.push(0x0d);
    else if (next >= '0' && next <= '7') {
      bytes.push(Number.parseInt(inner.slice(i, i + 3), 8));
      i += 2;
    } else {
      for (const byte of Buffer.from(next, 'utf8')) bytes.push(byte);
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

// Ordered minimatch over the mutate array, mirroring Stryker's project
// reader: start excluded, walk the patterns in order, a matching positive
// includes and a matching `!` negation excludes - the last matching pattern
// wins. `dot: false` like Stryker, so dot-directories never enter the scope.
export function compileMutateMatcher(mutate) {
  const patterns = mutate.map((raw) => {
    const negated = raw.startsWith('!');
    return { negated, matcher: new Minimatch(negated ? raw.slice(1) : raw, { dot: false }) };
  });
  return (file) => {
    let included = false;
    for (const { negated, matcher } of patterns) {
      if (matcher.match(file)) included = !negated;
    }
    return included;
  };
}

export function matchesMutateGlobs(file, mutate) {
  return compileMutateMatcher(mutate)(file);
}

// Characters that make Stryker treat a path as a glob pattern. `(` counts
// only when prefixed by an extglob marker (!@+*?) - a bare (group) segment is
// literal.
const GLOB_MAGIC_RE = /[*?{}[\]]|[!@+*?]\(/;

export function hasGlobMagic(file) {
  return GLOB_MAGIC_RE.test(file);
}

// Neutralize glob magic by wrapping each special character in a character
// class ("[" -> "[[]") - the one encoding minimatch matches literally.
export function toLiteralGlob(file) {
  return file.replace(/[*?{}[\]()]/g, (ch) => `[${ch}]`);
}

// Parses unified-diff text (as produced with -U0) into new-side line ranges:
// [{ file, start, end }]. Structure-aware on purpose: `diff --git ` can only
// open a section (inside hunks every line starts with '+', '-', ' ' or '\'),
// and the `+++ ` header is honored only inside that header zone - so an added
// content line beginning '++ ' (rendered '+++ x') can never hijack the
// current file. Deletion-only hunks and deleted files yield nothing - there
// is no new side to mutate.
export function parseUnifiedDiff(text) {
  const ranges = [];
  let file = null;
  let inHeader = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      inHeader = true;
      file = null;
      continue;
    }
    if (inHeader && line.startsWith('+++ ')) {
      const target = unquoteGitPath(line.slice(4).trim());
      file = target === '/dev/null' ? null : target.startsWith('b/') ? target.slice(2) : target;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      inHeader = false;
      if (file === null) continue;
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      if (count === 0) continue;
      ranges.push({ file, start, end: start + count - 1 });
    }
  }
  return ranges;
}

// Changed lines of the working tree against the merge base of `baseRef`, as
// Stryker mutate entries, restricted to files inside the `mutate` globs.
// Paths are relative to `cwd` (`--relative`), which must be the directory
// Stryker runs from. A failed derivation throws with a fetch hint - loud, so
// quality-check records `scope_error` - and is never a silent empty scope.
export function changedLineRanges(options) {
  return deriveScope(options).entries;
}

// The scope with its provenance: `{ baseRef, mergeBase, entries }`. The merge
// base is what the incremental sidecar pins - a rebased branch or a moved
// base ref changes the lines under every entry.
export function deriveScope({ cwd = process.cwd(), baseRef, mutate = [] } = {}) {
  const ref = assertSafeRef(baseRef ?? resolveBaseRef({ cwd }));
  let mergeBase;
  try {
    mergeBase = git(['merge-base', ref, 'HEAD'], cwd).trim();
  } catch (err) {
    throw new Error(
      `[mutation:diff] cannot resolve the merge base of ${ref} and HEAD - is the base ref fetched? ` +
        `(git fetch origin main, or set MUTATION_BASE_REF)\n${err.message}`
    );
  }
  // Merge base == HEAD (MUTATION_BASE_REF=HEAD, or a ref at/ahead of HEAD)
  // scopes the uncommitted lines only. Fine for an ad-hoc look, never a gate
  // measurement (quality-check's Step 1 diffs against the trunk), and said so
  // whichever way the ref was chosen.
  if (mergeBase === revParse('HEAD', cwd)) {
    fs.writeSync(
      2,
      `[mutation:diff] warning: base ${ref} resolves to HEAD itself - only the uncommitted working-tree changes are in scope. ` +
        'This is not a gate measurement: quality-check needs the trunk it diffs against (mutation.base_ref).\n'
    );
  }
  const diff = git(
    [
      '-c',
      'core.quotePath=false',
      'diff',
      '-U0',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      '--inter-hunk-context=0',
      '--relative',
      '--diff-filter=ACMRT',
      mergeBase,
    ],
    cwd
  );
  const inScope = compileMutateMatcher(mutate);
  const entries = [];
  const fileScoped = new Set();
  for (const range of parseUnifiedDiff(diff)) {
    if (!inScope(range.file)) continue;
    if (range.file.startsWith('!')) {
      throw new Error(
        `[mutation:diff] cannot scope ${JSON.stringify(range.file)}: a mutate entry starting with "!" is a ` +
          'negation pattern to Stryker and would silently drop the file from the scope (fail-open). ' +
          'Rename the file or exclude it from the mutate globs.'
      );
    }
    if (hasGlobMagic(range.file)) {
      // Range syntax is unavailable for glob-magic paths (see header):
      // degrade this one file to whole-file scope, once.
      if (!fileScoped.has(range.file)) {
        fileScoped.add(range.file);
        entries.push(toLiteralGlob(range.file));
      }
      continue;
    }
    entries.push(`${range.file}:${range.start}-${range.end}`);
  }
  return { baseRef: ref, mergeBase, entries };
}

const RANGE_ENTRY_RE = /^(.+):(\d+)-(\d+)$/;

// Mutate entries -> Map<file, [start, end][] | null>, null meaning the whole
// file (a glob-magic path). The range is split off at the LAST ":" and must
// be `start-end`; anything else is a whole-file entry. A whole-file entry
// absorbs any range entries of the same file. Ranges stay intervals - never
// expanded line by line, a sidecar is developer-editable input.
function parseScope(entries) {
  const files = new Map();
  for (const entry of entries) {
    const match = RANGE_ENTRY_RE.exec(entry);
    if (!match) {
      files.set(entry, null);
      continue;
    }
    const [, file, start, end] = match;
    const ranges = files.get(file);
    if (ranges === null) continue;
    const list = ranges ?? [];
    list.push([Number(start), Number(end)]);
    files.set(file, list);
  }
  // Sorted by start once here, so mergeRanges can merge without re-sorting.
  for (const ranges of files.values()) {
    if (ranges !== null) ranges.sort((a, b) => a[0] - b[0]);
  }
  return files;
}

// Ranges already sorted by start -> disjoint, non-adjacent intervals sorted
// by start. Reversed ranges (start > end) cover nothing and are dropped;
// overlapping or adjacent ranges ([1,3] + [4,6]) merge, because coverage is
// a line set. Built once per file so each lookup below is a binary search.
function mergeRanges(ranges) {
  const merged = [];
  for (const [start, end] of ranges) {
    if (start > end) continue;
    const last = merged[merged.length - 1];
    if (last !== undefined && start <= last[1] + 1) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

// Every line of [start, end] lies inside the union of `merged` (the output
// of mergeRanges). Because merged intervals are disjoint and non-adjacent,
// the span is covered exactly when the one interval with the greatest start
// <= `start` also reaches `end` - found by binary search, O(log C).
function mergedCover(merged, [start, end]) {
  let lo = 0;
  let hi = merged.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (merged[mid][0] <= start) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found !== -1 && merged[found][1] >= end;
}

// True when every line the `previous` scope covered is still inside
// `current`: per file, a whole-file entry covers everything, a set of ranges
// covers only its lines and never a whole-file entry; a reversed range
// (start > end) is malformed and is never covered. This is the reuse guard
// for the diff cache. It compares line NUMBERS; Stryker itself relocates
// cached mutants by matching source content, so a heavily edited file can in
// theory carry a cached mutant to a line outside the numeric scope - a
// residual, documented limitation, not a proof of containment.
//
// Cost (#160): the current ranges are merged once per file and each previous
// range is answered by binary search - O((P + C) log C) for P previous and C
// current ranges, never a rescan of the current ranges per previous range.
export function scopeCovers(current, previous) {
  const cur = parseScope(current);
  const mergedByFile = new Map();
  for (const [file, ranges] of parseScope(previous)) {
    if (!cur.has(file)) return false;
    const curRanges = cur.get(file);
    if (curRanges === null) continue; // current is whole-file: covers everything
    if (ranges === null) return false; // previous is whole-file, current is ranges only
    let merged = mergedByFile.get(file);
    if (merged === undefined) {
      merged = mergeRanges(curRanges);
      mergedByFile.set(file, merged);
    }
    for (const range of ranges) {
      if (range[0] > range[1]) return false;
      if (!mergedCover(merged, range)) return false;
    }
  }
  return true;
}

// --- containment (#159) -------------------------------------------------------
//
// Every delete and every write this file performs must land inside the
// directory the run started from, judged on REAL paths: a junction (Windows)
// or symlink anywhere on the way would otherwise carry a delete or the
// sidecar write outside. The check never compares a whole real path with a
// whole lexical one - a cwd that itself sits under a link (macOS /var ->
// /private/var) would then look "outside" in a perfectly normal layout.
// Instead it starts from realpath(root) and walks the path RELATIVE to root
// one component at a time: each existing component must be a plain file or
// directory (a link or junction - Node's lstat reports both as links - or
// any other special entry is outside), and the parent of its real path must
// BE the verified real parent: the same directory by identity (device and
// inode), never by a case-insensitive name comparison, which a
// case-sensitive directory on Windows or macOS would defeat. The first
// absent component ends the walk: nothing below it exists yet, so nothing
// below it can redirect.

// Same directory: identical real paths, or the same device and inode (a
// zero inode - a filesystem without stable ids - never counts as a match).
function sameDirectory(a, b) {
  if (a === b) return true;
  const sa = fs.statSync(a, { bigint: true });
  const sb = fs.statSync(b, { bigint: true });
  return sa.ino !== 0n && sa.dev === sb.dev && sa.ino === sb.ino;
}

// realpath with the OS resolver (follows junctions on Windows), falling back
// to Node's own walk where the native call is unsupported. Throws ENOENT for
// a missing (or dangling) path.
function realpathOf(abs) {
  try {
    return fs.realpathSync.native(abs);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') throw err;
    return fs.realpathSync(abs);
  }
}

function lstatOrNull(abs) {
  try {
    return fs.lstatSync(abs);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
}

// True when `target` (absolute, or relative to `root`) is `root` itself or
// lies below it on real paths, per the walk described above. Any error while
// resolving counts as outside (fail-closed).
export function isContained(root, target) {
  try {
    const lexicalRoot = path.resolve(root);
    const relative = path.relative(lexicalRoot, path.resolve(lexicalRoot, target));
    if (relative === '') return true;
    if (path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') return false;
    let real = realpathOf(lexicalRoot);
    let lexical = lexicalRoot;
    for (const name of relative.split(path.sep)) {
      lexical = path.join(lexical, name);
      const stat = lstatOrNull(lexical);
      if (stat === null) return true;
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) return false;
      const next = realpathOf(lexical);
      if (!sameDirectory(path.dirname(next), real)) return false;
      real = next;
    }
    return true;
  } catch {
    return false;
  }
}

// Removes ONE regular file this file manages, and nothing else. No recursive
// delete exists in this file any more: a directory in the file's place (a
// mis-set path, or one squatting on the cache) is left alone, and so is a
// link - neither followed nor unlinked. Returns 'removed', 'absent' or
// 'refused' (with the reason on stderr); a file that cannot be unlinked (a
// lock) is 'refused' too, since it is still there. A path outside cwd that
// does not exist is 'absent' (a read-only lstat; there is nothing to
// delete), so a linked reports/ without a stale report is not an error -
// 'absent' never means "safe to write here": a writer checks containment
// itself (prepareDiffIncremental).
//
// Residual window, outside the threat model: between the checks and the
// unlink, another local process with write access to the tree could swap a
// component for a link. Such a process can already delete those files
// itself; this file only ever unlinks the fixed names it manages (one file
// at a time, never a tree), so the window cannot widen into a recursive
// delete elsewhere.
export function removeManagedFile(cwd, rel) {
  const root = path.resolve(cwd);
  const abs = path.resolve(root, rel);
  const refuse = (why) => {
    fs.writeSync(2, `[mutation:diff] warning: not removing ${abs}: ${why}\n`);
    return 'refused';
  };
  if (abs === root || !isContained(root, path.dirname(abs))) {
    try {
      if (abs !== root && lstatOrNull(abs) === null) return 'absent';
    } catch {
      // unreadable: treated as present
    }
    return refuse(`it is outside ${root} (link or junction)`);
  }
  let stat;
  try {
    stat = lstatOrNull(abs);
  } catch (err) {
    return refuse(err.message);
  }
  if (stat === null) return 'absent';
  if (stat.isSymbolicLink()) return refuse('it is a link or junction - not following or removing it');
  if (!stat.isFile()) return refuse('it is not a regular file');
  try {
    fs.unlinkSync(abs);
    return 'removed';
  } catch (err) {
    if (err.code === 'ENOENT') return 'absent';
    return refuse(err.message);
  }
}

// A stale json report from a previous run must not survive an empty-scope
// exit - quality-check would read yesterday's mutants as today's. The path
// is PRODUCT-owned config (jsonReporter.fileName): it is never removed when
// it is a directory (a mis-set 'reports' must not take the tree with it -
// the same hazard pitest.gradle refuses for reportDir) or a link, and never
// outside the directory the run started from - lexically, and on real paths
// (a junction on the way). Each refusal returns false so the empty-scope
// path exits 1 instead of claiming an empty scope.
function removeStaleReport(baseConfig, cwd) {
  const fileName = baseConfig.jsonReporter?.fileName;
  if (!fileName) return true;
  const root = path.resolve(cwd);
  const abs = path.resolve(root, fileName);
  const relative = path.relative(root, abs);
  if (relative === '' || relative.split(path.sep)[0] === '..' || path.isAbsolute(relative)) {
    fs.writeSync(
      2,
      `[mutation:diff] jsonReporter.fileName (${fileName}) resolves outside the run directory ${root} - not removing it\n`
    );
    return false;
  }
  let isDirectory;
  try {
    isDirectory = lstatOrNull(abs)?.isDirectory() === true;
  } catch (err) {
    fs.writeSync(
      2,
      `[mutation:diff] jsonReporter.fileName (${fileName}) cannot be inspected - not removing it: ${err.message}\n`
    );
    return false;
  }
  if (isDirectory) {
    fs.writeSync(
      2,
      `[mutation:diff] jsonReporter.fileName (${fileName}) is a directory, not a report file - not removing it. ` +
        'Point it at the json report (default reports/mutation/mutation.json).\n'
    );
    return false;
  }
  return removeManagedFile(root, relative) !== 'refused';
}

// Both files, so neither is left behind by an early return. True when both
// are gone.
function resetDiffCache(cwd) {
  const results = [DIFF_INCREMENTAL_FILE, DIFF_SCOPE_FILE].map((rel) => removeManagedFile(cwd, rel));
  return results.every((result) => result !== 'refused');
}

// Sidecar format. Bump the version whenever the meaning of a field changes:
// a sidecar of another version has no usable provenance and discards the
// cache (fail-closed), instead of being trusted by accident.
const SIDECAR_VERSION = 1;
const MERGE_BASE_RE = /^[0-9a-f]{7,64}$/;
// Detects a hand-edited sidecar; ranges are intervals, so this is not a
// memory bound. A genuine hunk this long (a generated file added whole)
// merely disables reuse for that change - fail-closed, visible as
// "starting the diff cache" on every run.
const MAX_RANGE_LINES = 1_000_000;

function isScopeEntry(entry) {
  if (typeof entry !== 'string' || entry.length === 0) return false;
  const match = RANGE_ENTRY_RE.exec(entry);
  if (!match) return true;
  const start = Number(match[2]);
  const end = Number(match[3]);
  return start >= 1 && end >= start && end - start < MAX_RANGE_LINES;
}

// The sidecar is gitignored and developer-editable, so it is validated like
// untrusted input: version, a hex merge base, and a NON-EMPTY list of
// well-formed entries. An empty `mutate` can never come from this file (an
// empty scope exits before the sidecar is written) and would make
// scopeCovers vacuously true - the one shape that lets any stale cache
// through - so it discards the cache like any other corruption.
function readScopeSidecar(absPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(absPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (parsed.version !== SIDECAR_VERSION) return null;
    if (typeof parsed.mergeBase !== 'string' || !MERGE_BASE_RE.test(parsed.mergeBase)) return null;
    if (!Array.isArray(parsed.mutate) || parsed.mutate.length === 0) return null;
    if (!parsed.mutate.every(isScopeEntry)) return null;
    return parsed;
  } catch {
    // missing or unreadable sidecar: the cache has no known provenance
    return null;
  }
}

// Stryker rethrows anything but ENOENT when it reads the cache, so a cache
// left truncated by an interrupted run would wedge every later run on the
// same SyntaxError if it were reported as reusable - and valid JSON that is
// not a report (no `files` object) fails inside Stryker just the same.
// Unreadable = absent.
function cacheIsReadable(absPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(absPath, 'utf8'));
    return Boolean(parsed) && typeof parsed === 'object' && Boolean(parsed.files) && typeof parsed.files === 'object';
  } catch {
    return false;
  }
}

// Decides whether this run may READ the diff cache, and records the current
// scope for the next run. Reuse needs a readable cache plus a valid sidecar
// naming the same merge base whose scope the current one still covers (see
// scopeCovers); anything else - no or invalid sidecar, another merge base, a
// shrunk or moved scope, an unreadable cache - discards the cache first,
// because Stryker would keep the stale mutants in the report quality-check
// triages. The decision is reported on stderr with the same synchronous
// write as the scope line.
//
// Ordering invariant (why the sidecar is written BEFORE Stryker runs): on
// disk, cache contents ⊆ the scope the sidecar records. A discard empties
// the cache before the sidecar is written, and a reuse only advances the
// sidecar to a scope that covers the recorded one. An interrupted run can
// therefore leave the sidecar AHEAD of the cache but never behind it, and
// the next decision errs on the discarding side. Keep it that way.
// Returns whether Stryker may use the diff cache on this run. A cache that
// has to be discarded but could not be removed stays on disk, and Stryker
// would read it as this run's - so that case returns false (a cache-less
// run, said so on stderr) rather than "starting the diff cache".
//
// Containment comes FIRST (#159), before the reuse decision: the reuse
// branch deletes nothing, so a refusal inside the delete helper alone would
// never fire there, and Stryker would read and write a cache through a
// junction. The cache and sidecar directory must lie inside cwd on real
// paths (an absent part is checked up to its nearest existing ancestor), and
// the two files themselves must be regular files or absent - never a link
// or a directory. Otherwise the run is cache-less: no mkdir, no sidecar, and
// withChangedLines hands Stryker no cache path at all.
function prepareDiffIncremental(cwd, scope) {
  const root = path.resolve(cwd);
  const cachePath = path.resolve(root, DIFF_INCREMENTAL_FILE);
  const sidecarPath = path.resolve(root, DIFF_SCOPE_FILE);
  const disable = (why) => {
    fs.writeSync(2, `[mutation:diff] incremental: disabled for this run - ${why}\n`);
    return false;
  };
  for (const dir of new Set([path.dirname(cachePath), path.dirname(sidecarPath)])) {
    if (!isContained(root, dir)) return disable(`${dir} is outside ${root} (link or junction)`);
  }
  for (const file of [cachePath, sidecarPath]) {
    let stat;
    try {
      stat = lstatOrNull(file);
    } catch (err) {
      return disable(`${file} cannot be inspected: ${err.message}`);
    }
    if (stat !== null && (stat.isSymbolicLink() || !stat.isFile())) {
      return disable(
        `${file} is ${stat.isSymbolicLink() ? 'a link or junction' : 'not a regular file'} - ` +
          'it is left alone; remove it and re-run with MUTATION_INCREMENTAL=1 to start a new cache'
      );
    }
  }
  const previous = cacheIsReadable(cachePath) ? readScopeSidecar(sidecarPath) : null;
  const reusable =
    previous !== null &&
    previous.mergeBase === scope.mergeBase &&
    scopeCovers(scope.entries, previous.mutate);
  if (reusable) {
    fs.writeSync(
      2,
      `[mutation:diff] incremental: reusing the diff cache (${DIFF_INCREMENTAL_FILE}) - the scope still covers the previous run\n`
    );
  } else if (!resetDiffCache(cwd)) {
    fs.writeSync(
      2,
      '[mutation:diff] incremental: disabled for this run - the previous diff cache or its scope sidecar could not be removed ' +
        `(${DIFF_INCREMENTAL_FILE}); remove it and re-run with MUTATION_INCREMENTAL=1 to start a new cache\n`
    );
    return false;
  } else {
    fs.writeSync(2, `[mutation:diff] incremental: starting the diff cache (${DIFF_INCREMENTAL_FILE})\n`);
  }
  try {
    fs.mkdirSync(path.dirname(sidecarPath), { recursive: true });
  } catch (err) {
    return disable(`the scope sidecar's directory could not be created: ${err.message}`);
  }
  // 'absent' below is safe to write over only because containment of this
  // directory was checked first, above.
  // Replace, never write through: the old sidecar is unlinked, and the new
  // one is created exclusively ('wx' fails on anything - a link included -
  // that appeared in its place meanwhile).
  if (removeManagedFile(root, DIFF_SCOPE_FILE) === 'refused') {
    return disable(`the scope sidecar (${DIFF_SCOPE_FILE}) could not be replaced`);
  }
  try {
    fs.writeFileSync(
      sidecarPath,
      `${JSON.stringify(
        // baseRef is informational (diagnostics); only mergeBase and mutate
        // take part in the reuse decision.
        { version: SIDECAR_VERSION, baseRef: scope.baseRef, mergeBase: scope.mergeBase, mutate: scope.entries },
        null,
        2
      )}\n`,
      { flag: 'wx' }
    );
  } catch (err) {
    // EEXIST (something appeared in its place), or a Windows delete still
    // pending on the old sidecar: no sidecar, so no cache this run.
    return disable(`the scope sidecar (${DIFF_SCOPE_FILE}) could not be written: ${err.message}`);
  }
  return true;
}

// Returns `baseConfig` with `mutate` narrowed to the changed lines. On an
// empty scope the run must not reach Stryker (it would abort with "No tests
// were executed"): the stale report and the diff cache are removed, the
// empty scope is reported on stderr via fs.writeSync (synchronous -
// console.warn through a pipe could be truncated by process.exit) and the
// process exits 0; quality-check records `mutation.reason: "empty_scope"`
// for that case. If the stale REPORT could not be removed the run exits 1
// instead - a leftover report would be read as this run's result, and
// quality-check records that as `scope_error`. A cache or sidecar that
// could not be removed only warns: the next run's own guard discards them.
//
// `incremental` (default: MUTATION_INCREMENTAL, see incrementalRequested;
// only the boolean `true` opts in when passed explicitly) enables the
// diff-only cache; `incrementalFile` names that cache so the full run's
// cache is never read or written from here - a product's own
// `incrementalFile` is deliberately ignored for the diff run. When the cache
// was requested but refused (#159: its directory resolves outside cwd, a
// link or directory sits in its place, or a stale cache would not go), the
// result carries `incremental: false` and no `incrementalFile` at all.
//
// `cwd` must be the directory Stryker runs from: the ranges are relative to
// it and the cache paths are resolved against it here, but against Stryker's
// own cwd by Stryker.
export function withChangedLines(
  baseConfig,
  { cwd = process.cwd(), baseRef, incremental = incrementalRequested(process.env.MUTATION_INCREMENTAL) } = {}
) {
  if (!Array.isArray(baseConfig.mutate) || baseConfig.mutate.length === 0) {
    throw new Error(
      '[mutation:diff] the base config must define explicit `mutate` globs - ' +
        'a config relying on Stryker default mutate patterns cannot be diff-scoped'
    );
  }
  const ref = assertSafeRef(baseRef ?? resolveBaseRef({ cwd }));
  const scope = deriveScope({ cwd, baseRef: ref, mutate: baseConfig.mutate });
  if (scope.entries.length === 0) {
    const reportGone = removeStaleReport(baseConfig, cwd);
    // The html report is for humans (quality-check reads json), but a stale
    // one would show yesterday's mutants as today's. Best effort: a refusal
    // only warns (removeManagedFile prints it).
    removeManagedFile(cwd, baseConfig.htmlReporter?.fileName ?? 'reports/mutation/mutation.html');
    resetDiffCache(cwd);
    if (!reportGone) {
      fs.writeSync(
        2,
        `[mutation:diff] empty scope since ${ref}, but the previous report could not be removed - ` +
          'refusing to finish as an empty scope (the leftover would be read as this run\'s result). ' +
          'Fix or remove it and re-run.\n'
      );
      process.exit(1);
    }
    fs.writeSync(
      2,
      `[mutation:diff] empty scope: no changed lines inside the mutate set since ${ref} - nothing to mutate\n`
    );
    process.exit(0);
  }
  fs.writeSync(2, `[mutation:diff] base ${ref}: ${scope.entries.length} changed range(s) in scope\n`);
  if (incremental === true && !prepareDiffIncremental(cwd, scope)) {
    // Refused (outside cwd, a link, a stale cache that would not go): no
    // cache path at all, so Stryker cannot read or write one through the
    // refused location - the product's own incrementalFile included.
    const { incrementalFile: _productCache, ...rest } = baseConfig;
    return { ...rest, mutate: scope.entries, incremental: false };
  }
  return {
    ...baseConfig,
    mutate: scope.entries,
    incremental: incremental === true,
    incrementalFile: DIFF_INCREMENTAL_FILE,
  };
}
