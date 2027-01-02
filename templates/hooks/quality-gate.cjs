#!/usr/bin/env node
'use strict';

// PreToolUse hook: forbid direct push / merge into main (or master) unless a
// quality check passed. That single sentence is the whole requirement.
//
// THREAT MODEL: the gate stops an AI agent's ORDINARY mistakes - a push or
// merge into main without the quality check, a push run in the wrong
// repository, the local main pushed from a feature branch. Work always starts
// from an issue and a branch, and a push that does get through is recoverable
// with a revert, so the gate is insurance, not a boundary. A command built on
// purpose so that the gate cannot read it is OUT OF SCOPE, and nothing here
// defends against one. Out of scope, among others:
//   - spelling: a gate word or `powershell` written with expansions, escapes,
//     brace expansion, encodings or Unicode lookalikes;
//   - indirection: a script or `-File`, `eval` / `Invoke-Expression`, another
//     language's inline code, a variable, `xargs`, a function;
//   - git without the words: `git send-pack`, a mistyped command that
//     `help.autocorrect` runs, an existing git or shell alias;
//   - other GitHub APIs: `gh api` calls other than `pulls/<n>/merge` (ref
//     updates, `graphql`), `gh repo sync`, another repository's PR named by
//     a URL or `GH_REPO` (`-R` / `--repo` is read - H-19(a));
//   - build steps: a push inside an npm script, a Gradle task and the like;
//   - configuration: `remote.<name>.push`, `push.default = matching` (a
//     refspec-less push's `@{push}` is read - H-19(d)); a trunk ref moved by
//     anything but the two rewrite forms of rule 1 (`git update-ref`, `git branch -M`, `.git/refs` written
//     directly, an `origin` re-pointed with `git remote set-url`);
//   - timing: a directory or link that changes after this check.
//
// HOW A COMMAND IS READ (#158). The same text may run under a POSIX shell (Git
// Bash on Windows) or under PowerShell. The payload's `tool_name` says which
// (`shellOf`: `PowerShell` -> PowerShell, `Bash` -> POSIX); then the text is
// read the way that shell runs it, and when the hook cannot tell, only forms
// both shells read the same way are accepted. Either way it reads an
// ALLOWLISTED form:
//   1. A command with no gate word - `push`, `pull`, `merge` or `rebase` as a
//      whole word, looked for in the raw text and again with `"` `'` `\`
//      backtick `^` `$` removed and line continuations folded (`gateWordIn`) -
//      is allowed at once. No git runs, nothing is parsed. So is one whose gate
//      words are all inside a literal message value (`maskMessages`), or are
//      the `merge` of `git merge-base` / `git merge-tree` (`hideReads`). The
//      exception is a trunk rewrite (`trunkWriteIn`: `branch`
//      or `fetch` with `main` / `master` in the text): it is parsed too, and
//      allowed when it is not simple. A command that has the words but neither
//      git nor GitHub in it, nor a line that hands them to a program running
//      a task by name, is allowed too (`nothingToPush`), after the product's
//      denied commands, alwaysDeny and the command budget - unless the
//      declarations or the gate configuration cannot be read.
//   2. A whole literal search, file read or assignment (literalRead /
//      literalAssignment) is allowed after the product, alwaysDeny, budget
//      and configuration checks. These forms cannot be combined with any
//      other command. Every other command WITH a gate word must be SIMPLE
//      (`parseSimple` / `checkSegment`). Anything else is refused with
//      guidance: run the push/merge as its own simple command.
//   3. A simple command is judged on its merits: candidates (rule 1), rule 2,
//      the directory each candidate runs in, then that repository's flag.
//
// SIMPLE means all of:
//   - Characters. Outside quotes only ASCII letters and digits, space, tab,
//     newline and `. _ / - : @ = + ~ %`, with `;` and `&&` as separators. A
//     single- or double-quoted string is a whole word (or follows `name=`), is
//     not empty (Windows PowerShell drops an empty argument), and holds only
//     those characters, `, ; &`, and non-ASCII letters, digits and CJK
//     punctuation. So no `$`, backtick, `|`, `<`, `>`, parentheses, braces,
//     brackets, `#`, `*`, `?`, `!`, `^`, nested quotes, a lone CR or NUL, and
//     no unquoted `,` (an array in PowerShell). A backslash only where the
//     known shell reads it as itself: inside quotes when the shell is known
//     (not `\\` or a line-end `\` inside POSIX double quotes), and outside
//     quotes in PowerShell. A CRLF line end is read as LF. Output plumbing at
//     the very end of the whole command (`stripTrailingOutput`) is dropped
//     first. In PowerShell, `A; if ($?) { B }` - B one command with no braces,
//     `;`, `&`, `|`, `$`, backtick or line break, no `else` after it - is read
//     as `A && B` (`readPsIfOk`).
//   - Segments are split on newline, `;` and `&&` only (`||`, `|` and a single
//     `&` are not simple). `&&` at the end of a line continues on the next.
//   - Each segment starts with an unquoted command word from a closed list:
//     `git`, `gh`, a build/test runner (RUNNERS), case-insensitive, or a
//     location change - `cd`, `pushd`, `popd` in lower case, and in
//     PowerShell also `Set-Location` / `sl` / `chdir` / `Push-Location` /
//     `Pop-Location` in any case (elsewhere they are refused, naming the
//     equivalent). No `NAME=value` prefix.
//   - `git`: global options are `-C <path>` (also attached, `-C<path>`) and
//     `--no-pager` only - no `-c`, `--git-dir`, `--work-tree`, `--exec-path`,
//     `--namespace`, `--super-prefix`, `--config-env` or anything else. The
//     subcommand is from GIT_SUBCOMMANDS (so no `config`, no alias) and carries
//     no option that makes git run a command string (`runsCommand`).
//     `gh`: the subcommand is from GH_SUBCOMMANDS (no `alias`, no extension).
//     A runner: no gate word in its arguments (`npx -c "git push"`). Not so the harness's own commands
//     (`ownCommand`, 3.11.1), which may hold one, and a word starting with `@`.
//     A location change: exactly one path (in PowerShell optionally after
//     `-Path` / `-LiteralPath`); `popd` none.
//   - In `git` / `gh` words: no unquoted single-dash option carrying anything
//     but letters, digits, `_` and `-` (PowerShell splits `-o:main` into `-o:`
//     and `main`), no word starting with `@` (splatting), no `--%`.
//   - A path (`checkPath`) is relative, or absolute with `/` (`C:/…` or, where
//     the backslash is read as itself, `C:\…` on Windows; Git Bash's `/c/…` is
//     read as `C:/…` in the POSIX reading and refused with that guidance
//     elsewhere); never a network path (`//host`, `\\host`), drive-relative (`C:x`),
//     drive-less absolute on Windows, `~…`, `-…`, `+…`, or holding `%`. With
//     CDPATH set in the hook's environment a `cd` / `pushd` target must
//     start with `/`, `./` or `../`.
//
// Rule 1 (gated candidates): `gh pr merge` (any args); `gh api` with a
//   `pulls/<n>/merge` word, case insensitive; `git merge` / `git pull` /
//   `git rebase` (any args, except --abort/--continue/--quit/--skip) - gated
//   only once ctx says the current branch is main/master; `git push` whose
//   refspec DESTINATION is exactly `main`/`master` (after stripping `+` and
//   `refs/heads/`, case insensitive; `--delete <ref>` counts as a
//   destination), or a push with no refspec at all - or a bare `HEAD`/`@`,
//   which is the same thing written out - (gated only on main/master, or off
//   them when the refspec is omitted and the branch's `@{push}` is
//   `<remote>/main|master` - H-19(d)); a push that writes every matching
//   branch (`--all`, `--branches`, `--mirror`, a refspec with no destination
//   such as `:`) on any branch. Trunk rewrites, on any branch (H-13, H-19(c)):
//   `git branch -f|--force <trunk> [<start>]`,
//   `git fetch <remote> [+]<src>:<trunk>` - each alone
//   in its command, with no other gated call.
//   Substring matches never count: `feature/main-nav` and `main:feature-x` are
//   not candidates. A refspec carrying `%` or a leading `~` is a candidate
//   because its destination cannot be read. A push with `--dry-run` / `-n`
//   (exactly these spellings, before `--`, and no `--no-dry-run` in it)
//   publishes nothing and is no candidate (3.7.0); the command must still be
//   simple, and another push in it is judged on its own.
// Rule 2 (blocked with no exemption): an unreadable PowerShell script (see
//   ALWAYS REFUSED - gate word or not); a command with a gate word that is not
//   simple; force/delete/`+refspec`/`--mirror`/`--all`/`--branches` pushes
//   (short bundles such as `-fu` and long abbreviations such as `--forc`
//   included) - except a push whose only such flag is `--force-with-lease`
//   written out, to the branch's own upstream (no refspec or HEAD): that is
//   judged with the branch, allowed off the trunk and always refused on it;
//   a git command from the mover set (commit, reset, checkout,
//   switch, cherry-pick, rebase, revert, am, bisect, update-ref, stash
//   pop|apply, fetch, and on the same line branch -f|-d|-D|--force) other than
//   the gated call itself - the set is CLOSED, so status, add, log, diff, tag,
//   remote, restore, ... may share the command; `%` or a leading `~` in a word
//   of a line that holds a candidate, except the value of gh's free-text
//   options (`-t`/`--subject`, `-b`/`--body`, `-F`/`--body-file` and their `=`
//   spellings); a directory the location walk cannot place, one outside any
//   git work tree, or candidates in two repositories (see "Where each gated
//   call runs"); more than one gated operation on a line; a push that writes
//   every matching branch; a trunk-bound refspec whose source is neither
//   HEAD/`@` nor the current branch (`<x>:main`, and `main` / `refs/heads/main`
//   alone, which push the LOCAL main, off main).
//   The movers that move HEAD or make a commit, and `fetch` (it rewrites the
//   ref a later merge reads), are judged over the WHOLE command;
//   `branch -f|-d|-D|--force` per line. A gated merge / pull / rebase on
//   ANOTHER line counts as a mover too (3.7.0, `gatedSyncMoverOutsideLine`):
//   for a line whose gated call reaches the trunk on any branch (a push to
//   main, `gh pr merge`, a trunk rewrite), and for a refspec-less push once it
//   is gated (on the trunk, or with `@{push}` on it) - so `git pull` and then
//   `git push` on a feature branch stay allowed. The one fetch let through is the
//   daily trunk sync - plain `git fetch [origin] [<trunk>]` and then
//   `git merge [--ff-only] origin/<trunk>` on that trunk - as the WHOLE command
//   with nothing else in it (`isPlainTrunkSync`), and only while
//   `origin/<trunk>` resolves to the remote-tracking ref; the same shape with
//   `git rebase origin/<trunk>` lets the rebase be judged as usual. The one
//   commit let through is on a feature branch: `git add` / `git commit` and
//   then a push to the branch's own upstream (`git push [options] [remote]
//   [HEAD]`) as the last command, and nothing else (`isPlainCommitPush`).
//   With no location change or git global option in the command, these
//   movers are judged with the branch instead (`deferralPlan`): plain fetches
//   next to `git merge|rebase origin/<trunk>` and refspec-less pushes, off the
//   trunk, with any other command around them; `git checkout -b <x>` /
//   `git switch -c <x>` chained by `&&` to pushes of HEAD (they land on <x>);
//   and the trunk sync below with `git checkout|switch <trunk> &&` before it
//   and `&& git branch -d <x>` after it. Several gated calls may share a line
//   when all of them are refspec-less pushes and sync merges / rebases (off
//   the trunk none of them is gated).
// Rule 3 (pass): `.quality-check-passed` at the repo root with `commit` an
//   abbreviated prefix of (or equal to) HEAD (`branch` is diagnostic only), or
//   `commit` an ancestor of HEAD whose `commit..HEAD` diff is harness files
//   only. On the trunk, `git merge|rebase <src>` (one source, no `--onto`) and
//   the trunk rewrites are judged against the commit the trunk RECEIVES, not
//   HEAD (H-11, `judgeTrunkMove`): allowed when it is origin's trunk, already
//   in the trunk, or a fast-forward whose new commits are harness files only
//   or are covered by the flag (the flag names it, or an ancestor with a
//   harness-only diff); a trunk with commits the source lacks is refused. A
//   flag with `mode: "speed"` (3.6.0: the checks ran, the review is deferred
//   to an issue) covers nothing that brings gate control-plane files, harness
//   config files or a gate-parameter change into the trunk - the gained range
//   of a trunk move, otherwise the base diff (no base ref: nothing at all) -
//   not even on HEAD itself. A
//   `git pull` on the trunk from anything but its upstream / `origin <trunk>`
//   is refused (fetch, then merge). A fetch into the trunk from a remote is
//   allowed only as `origin <trunk>:<trunk>`; a delete or `+` force never.
//   `gh` with `-R` / `--repo` naming another repository than origin's (or
//   with no origin) is refused: run it from that repository. Plus the closed set of sync forms on the CURRENT trunk (or the trunk
//   the command checks out first): `git pull`, `git pull origin <trunk>`,
//   `git merge origin/<trunk>`, each also with one `--ff-only`, and
//   `git pull --rebase` while the local trunk has no commit origin's lacks -
//   exact word sequences, as the WHOLE command apart from the checkout and
//   `git branch -d` above (another line could create the ref the form reads);
//   the merge form only while `origin/<trunk>` resolves to the remote-tracking
//   ref (a local tag or branch of that name is what git would merge instead).
// Rule 4 (exemption): a non-empty `<base>...HEAD` diff made up entirely of
//   harness files - the three config files and the `.md` / `.mdc` documents
//   under the harness directories (H-47). `<base>` is the first of
//   origin/main, origin/master, main, master that exists (H-13: the local
//   trunk only without a remote-tracking one; quality-context uses the same). Gate control-plane paths and `Quality Gate Overrides` /
//   `mutation_budget_minutes` string changes are carved out of both rule 3
//   and rule 4 (no validity analysis of the declaration - over-detection is
//   fine). The control plane is the quality-check / test-recommendation skills
//   and their schemas, the brainstorming / writing-plans skills (Design
//   Gate), the review guides, and - under `.claude`, `.codex` or `.cursor` -
//   `hooks/`, the `skills` node itself, `agents/`, `commands/`, `prompts/`,
//   `rules/`, plus the hook's registration files and `.ai-dev-helm.json` (see
//   GATE_CONTROL_PATTERNS, which is the authority). A product adds to the
//   control plane, the exempt documents and the speed-mode harness set in
//   `.ai-dev-helm.json` (`gate.controlPlane` / `gate.exemptDocs` /
//   `gate.harness`, 3.7.0 C3h - see parseGateConfig), read from the repository
//   the call is judged in; a manifest that cannot be read that way blocks
//   every gated call.
// Rule 4b (exemption, 3.7.0 #217): a release-please release - only
//   CHANGELOG.md, package.json, package-lock.json and
//   .release-please-manifest.json, with nothing changed in the JSON files but
//   the top-level version (and packages[""].version), compared as parsed JSON
//   (isReleaseOnly). It applies to a non-empty `<base>...HEAD` diff (merging
//   or pushing the release branch) and to what a merge / fast-forward of the
//   trunk takes in (judgeTrunkMove's gained range). It does not apply to the
//   diff since a flag: commits added after a quality check still need a new
//   one. On the trunk checkout the base diff is empty, so only the trunk-move
//   path can take a release in there.
// Rule 5 (fail-open, exactly twice): a payload whose `tool_input.command` is
//   not a string (malformed JSON, a missing field) - unless `tool_name` is a
//   shell tool (`Bash`, `PowerShell`, `Monitor` - 3.7.1; a Monitor with only
//   `ws` runs no shell and is not judged) or the hook runs for Cursor: a shell
//   call whose command cannot be read is refused (H-52(5)) - and a PAYLOAD cwd that is
//   not inside a git work tree - decided by rev-parse's EXIT STATUS, never by
//   its (localized) message. The second one is about the payload cwd only: a
//   block decided where a `cd` / `-C` moved the call stands even when the cwd
//   is not a repository, and a refusal of a command that is not simple never
//   reads git at all, so it stands too. Any other git failure or timeout on a
//   command with a candidate blocks. Both fail-opens write their reason to
//   stderr, so a hook that has stopped gating is visible rather than silent.
// Rule 6 (output): a block prints both the legacy `decision: "block"` with its
//   `reason` and `hookSpecificOutput.permissionDecision: "deny"` with the same
//   reason (`emitBlock`); an allow prints nothing. Every reason says what to
//   run next.
//
// The budget: a command line over 64 KB is not parsed - it blocks when a gate
// word is found (`gateWordIn`) or when the text with quotes removed carries an
// expansion character, and is allowed otherwise; a classifier exception is
// judged the same way. A hook PAYLOAD over 1 MB is not parsed at all and
// blocks. Parsing a simple command is linear: every segment has exactly one
// command word, so there is no per-invocation scan to bound.
//
// Deliberate over-detection, all in the fail-closed direction: any command
// that mentions a gate word and is not simple is refused, even when it would
// not push (`grep -rn push .github`, a commit message with parentheses),
// unless there is no git in it at all (`nothingToPush`); rule 2
// outside the plans above is evaluated before the branch is known, so it also
// blocks on a feature branch; a detached HEAD is an UNRESOLVED branch;
// `git push --force` with no refspec blocks anywhere. A block decided in
// another repository names that repository and its branch (`judgedThere`).
//
// NESTED SHELLS (H-52). `powershell` / `pwsh` / `cmd` / `bash` are not in the
// closed list of command words, so a shell nested in the command string
// (`powershell -Command "..."`, `pwsh -c '...'`, `cmd /c "..."`,
// `bash -lc "..."`) is never simple: when a gate word is visible anywhere in
// it, it is refused with the same guidance (unless `nothingToPush`: no git
// and no task runner beside the word), whatever the branch and the flag
// (`powershell -Command "git push origin main"` with a flag on HEAD is
// refused; run `git push origin main` itself).
//
// ALWAYS REFUSED (`alwaysDeny`, checked before the gate words, so with or
// without one): a PowerShell script the gate cannot read. The text is read
// once - in lower case, with quote characters and line continuations removed,
// cut into words at blanks and at `; & | ( )` - and refused when a
// `powershell` / `pwsh` word (any path, optional `.exe`) is followed in the
// same command by an encoded-command parameter (`-e`, `-ec`, `-en` ...
// `-encodedcommand`, also after `--` or `/`) or by `-command -` / `-c -` (a
// script read from standard input). A message or a search term that mentions
// such a parameter after the name is refused too; rerun it without them.
//
// Trunk names are fixed to `main` / `master`; a product using another trunk
// name is not gated here and relies on the `permissions.deny` layer and
// convention. Every git call here goes through execFileSync with an argv
// array - no shell is ever involved.
//
// DECLARED PROTECTED BRANCHES (3.7.1, D2). `workflow.protectedBranches` in
// `.ai-dev-helm.json` adds branches (P, e.g. `release`) that are judged
// like main / master: before a command with a gate word is judged, the set of
// branches it must not reach unchecked - T = main / master + P - is read, and
// every rule above that names "the trunk" as the branch being protected uses
// T (`isMainBranch`, the trunk-write screen, the sync forms). The comparison
// base (`BASE_REFS`, `origin/<trunk>` of the pull request hints) stays main /
// master, but in a product whose trunk is another branch (next paragraph). P is read from the payload cwd's repository, as the union of the
// manifest committed at HEAD and at the trunk (`<trunk>` is the first of
// BASE_REFS that exists) - never the working tree, which `upgrade` rewrites -
// for a command with a gate word (`declarations`; a trunk rewrite with none is
// read when the work tree's manifest mentions `protectedBranches`). With no
// P, T is main / master and every decision is the 3.7.0 one. On P the
// harness-only and release exemptions (rules 4 / 4b, their trunk-move forms
// and rule 3's harness-only diff since the flag) do not apply: P reaches
// production, so only main's route has them. One route needs no flag: a push
// to P whose source tip adds nothing to `origin/<trunk>` (`git diff --quiet
// origin/<trunk>...<src>` exits 0), and on P a `git merge <rev>` of a commit
// `origin/<trunk>` holds while P adds nothing to it (`mainPassed` /
// `mergePassed`) - main to release, after main's own check.
// The product's trunk (3.12.0, #286): when the branch origin/HEAD names is not main / master and is in P, it is judged
// as main is - a push to it, `gh pr merge` off it and a trunk move on it are compared with `origin/<it>`, have the
// exemptions, and what it already holds goes to the other branches of P without a flag. main and the other branches
// of P are judged as before (`productTrunk`, `landsOnProductTrunk`). Each version's
// reading of each kind (protected branches / denied commands) is one of three:
// none (no manifest, no such key - or a broken text that never names the
// kind), read, or unreadable (a value that fails the check, a broken text that
// names the kind, a manifest that is not a regular file - a symbolic link
// included -, a git failure other than "not a repository", a blob a partial
// clone lacks and cannot fetch, a trunk ref whose object is not there - 3.7.2). An unreadable kind blocks every command with a gate
// word - except a value broken at the trunk while HEAD's manifest reads that
// kind: then HEAD's is used and the trunk's is reported on stderr, so the
// change that fixes the trunk can still be pushed and merged
// (`combineDeclarations`). A manifest that names neither kind leaves every
// decision the 3.7.0 one, broken or not. A `cd` / `-C` into another
// repository is judged with the cwd repository's T.
//
// DECLARED DENIED COMMANDS (3.7.1, D3). `gate.denyCommands` - `[{ all:
// [<regex>, ...], reason }]` - refuses, before anything else and with or
// without a gate word or a flag, a command whose text every pattern of one
// entry matches (case-insensitive; also tried on the text with line
// continuations folded). Read from the same committed manifests as P, and only
// when the work tree's manifest mentions `denyCommands` (no git runs
// otherwise). A broken declaration blocks the commands with a gate word and
// lets the others through with the reason on stderr. A command over the
// command budget is refused while a declaration is there (it cannot be checked).
//
// CURSOR (3.7.1, D4). Run as `quality-gate.cjs cursor`, the hook reads
// Cursor's beforeShellExecution payload (top-level `command` and `cwd`, no
// tool name - so the shell is unknown) and prints `{"permission":"deny",
// "user_message", "agent_message"}` or `{"permission":"allow"}` (Cursor does
// not read silence as an allow). Monitor (Claude Code) runs its `command` in
// the Bash tool's shell; a Monitor call with only `ws` (a WebSocket, no shell)
// is not judged.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const FLAG_FILE = '.quality-check-passed';
const MAX_FLAG_BYTES = 4096;
const MAX_BUFFER = 32 * 1024 * 1024;
// Global deadline: Claude Code kills the hook at its configured timeout, and a
// hook killed before it prints is read as "allowed". Every git call clamps to
// what is left, so a pathological repo degrades into a block, not a bypass.
// 3.7.2 (C1-M7 of the quality check): the registration's wrapper stops the hook 25 s after its own start, and passes
// that deadline less the time to answer as AI_DEV_HELM_HOOK_DEADLINE (ms since the epoch). The gate keeps to the
// earlier of the two, so its own verdict always comes before the wrapper ends it. The value only shortens the 20 s,
// never lengthens it (an unreadable or later one is ignored). A stray or forged early one makes every git read time out
// sooner: a command that needs a read blocks as it does on any timeout - and, as on any timeout, a command without a
// gate word goes through even where denyCommands are declared (their read failing, as with a broken declaration above).
const OWN_DEADLINE_MS = 20000;
// The gate's deadline (ms since the epoch) from its start `now` and the wrapper's AI_DEV_HELM_HOOK_DEADLINE `value`.
function hookDeadline(now, value) {
  const wrapper = Number(value);
  return Math.min(now + OWN_DEADLINE_MS, Number.isFinite(wrapper) && wrapper > 0 ? wrapper : Infinity);
}
const DEADLINE = hookDeadline(Date.now(), process.env.AI_DEV_HELM_HOOK_DEADLINE);
const IS_WIN = process.platform === 'win32';

// --------------------------------------------------------------------------
// Gate words: the cheap screen in front of everything
// --------------------------------------------------------------------------
// A whole word, bounded by anything but a letter: `git-push`, `--rebase` and
// `merge-base` count (over-detection costs a parse), `pushd` and `merged` do
// not. `pr` is not a gate word: every gated gh call also says `merge`.
// 3.11.1 (#279): the `merge` of `git merge-base` / `git merge-tree` - reads,
// written right after git and its `-C <path>` / `--no-pager` - does not count
// (hideReads), unless the command may also rewrite the trunk (trunkWriteIn:
// `git branch -f main $(git merge-base ...)`).
const GATE_WORD_RE = /(?<![A-Za-z])(?:merge|pull|push|rebase)(?![A-Za-z])/i;
// A line continuation (`\` in a POSIX shell, a backtick in PowerShell) is
// folded away before a word is read, so it is folded before the escape
// characters themselves come out - removing the `\` alone would leave a line
// break in the middle of `pu\<LF>sh`. `^` is cmd's escape character, and `$`
// goes too: `pu$''sh` is `push` to a POSIX shell (an empty `$'...'` string).
const LINE_CONTINUATION_RE = /[\\`]\r?\n/g;
const ESCAPE_CHARS_RE = /["'\\`^$]/g;
const READ_ONLY_MERGE_RE = /(?<![\w.-])(git(?:\.exe)?(?:[ \t]+(?:--no-pager|-C[ \t]+(?:"[^"\n]*"|'[^'\n]*'|[^\s"'`;&|<>()]+)))*[ \t]+)merge(?=-(?:base|tree)(?![\w-]))/g;
const hideReads = (text) => (text.includes('merge-') && !trunkWriteIn(text) ? text.replace(READ_ONLY_MERGE_RE, '$1read') : text);
const anyGateWordIn = (text) => GATE_WORD_RE.test(text) || GATE_WORD_RE.test(text.replace(LINE_CONTINUATION_RE, '').replace(ESCAPE_CHARS_RE, ''));
const gateWordIn = (text) => anyGateWordIn(hideReads(text));
// 3.11.0 (#269): text about something else - a script, an API client, a list's `push` - holds the words too. It can push
// or merge only when git or GitHub is in the text, or when a line hands one of the words to a program that runs a task
// by name (`make push`, `npm run merge`). Without both there is nothing to judge. `git` counts anywhere
// (`github.com`: a merge through the API), and so does the path of that API on a host with another name; the runners are
// matched wide - anywhere in the line, in an argument too - since a match only keeps the old reading.
const GIT_ANYWHERE_RE = /git|(?<![A-Za-z])gh(?![A-Za-z])|\/pulls\/[^/\s]+\/merge/i;
const TASK_RUNNER_RE = /(?<![A-Za-z])(?:npm|npx|pnpm|pnpx|yarn|node|nodejs|gradlew?|mvnw?|bunx?|deno|g?make|just|task|rake|composer|poetry|pipenv|uv|cargo|turbo|nx|mise|hub|glab|jj)(?![A-Za-z]|_modules)/i;
// Every way a continued line may read: folded away, and folded to a blank, each with the escape characters and without.
// A line that ends in a backslash (a path in PowerShell) or a backtick (the end of a command substitution in a POSIX
// shell) goes on nowhere, and folding it away would glue the next line's first word to its last one.
const readings = (text) => ['', ' '].map((gap) => text.replace(LINE_CONTINUATION_RE, gap)).flatMap((form) => [form, form.replace(ESCAPE_CHARS_RE, '')]);
const LINE_END_RE = /(?<![\\`]\r?)\n/;
function nothingToPush(text) {
  if (readings(text).some((form) => GIT_ANYWHERE_RE.test(form))) return false;
  return !text.split(LINE_END_RE).map(readings).some((forms) => forms.some((form) => TASK_RUNNER_RE.test(form)) && forms.some((form) => GATE_WORD_RE.test(form)));
}
// The second screen (H-13, H-19(c)): `git branch -f` and `git fetch` move the trunk without a gate word. A command
// holding one of those words and a trunk name is parsed too; when it is not simple it is
// allowed (only an ordinary, simple trunk rewrite is judged).
const TRUNK_WRITE_RE = /(?<![A-Za-z-])(?:branch|fetch)(?![A-Za-z-])/i;
const trunkWriteIn = (text) => TRUNK_WRITE_RE.test(text) && guarded().nameRe.test(text);

// 3.7.1 (D2): T, the branches a command must not reach unchecked - main /
// master plus the declared protected branches (P). Set by `classify` for the
// duration of one synchronous call, like `reading`; outside one it is main /
// master. `names` keeps the spelling of the declaration (the sync forms and
// plain fetches compare words exactly, as they did for main / master), the
// other checks compare in lower case. P names may hold `.` and `/`, so they
// are escaped wherever they enter a regular expression.
const BASE_TRUNKS = Object.freeze(['main', 'master']);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function guardSet(extra) {
  const names = [...BASE_TRUNKS, ...extra.filter((b) => !BASE_TRUNKS.includes(b.toLowerCase()))];
  const alt = names.map(escapeRe).join('|');
  return Object.freeze({
    names,
    lower: new Set(names.map((b) => b.toLowerCase())),
    extra: names.slice(BASE_TRUNKS.length),
    nameRe: new RegExp(`(?<![A-Za-z0-9_-])(?:${alt})(?![A-Za-z0-9_-])`, 'i'),
    syncSourceRe: new RegExp(`^(?:refs\\/remotes\\/)?origin\\/(${alt})$`),
    pushTargetRe: new RegExp(`^[^/]+\\/(${alt})$`, 'i'),
  });
}
const DEFAULT_GUARD = guardSet([]);
let guard = DEFAULT_GUARD;
const guarded = () => guard;
// A name of P (in T, and not main / master): the exemptions of main's route do not apply there.
function isExtraProtected(name) {
  const b = String(name || '').toLowerCase();
  return guard.lower.has(b) && !BASE_TRUNKS.includes(b);
}

// --------------------------------------------------------------------------
// The simple form
// --------------------------------------------------------------------------
// Outside quotes a word is made of these; space, tab, newline, `;` and `&&`
// separate words.
const PLAIN_CHAR_RE = /[A-Za-z0-9._/:@=+~%-]/;
// Inside quotes: the same, whitespace, `, ; &`, and non-ASCII letters, marks,
// digits and CJK punctuation (a commit message in Japanese). Nothing either
// shell treats specially inside quotes - no `$`, backtick, `\`, `!`, or the
// typographic quotes PowerShell closes a string at.
const QUOTED_CHAR_RE = /^[A-Za-z0-9._/:@=+~%\- \t\n,;&\p{L}\p{M}\p{N}\u3001-\u303f]$/u;

const RUNNERS = new Set(['npm', 'npx', 'pnpm', 'yarn', 'node', 'gradle', 'gradlew', './gradlew', 'mvn', './mvnw']);
// A location change, in the exact lower-case spelling both shells run. Bash
// builtins are case-sensitive, so every other spelling (`Set-Location`, `sl`,
// `chdir`, `CD`, ...) moves in PowerShell only, and where the push would run
// would depend on the shell: not simple.
const MOVE_WORDS = new Map([['cd', 'cd'], ['pushd', 'push'], ['popd', 'pop']]);
const PS_MOVE_RE = /^(cd|chdir|sl|set-location|pushd|push-location|popd|pop-location)$/i;
// ...which, read as PowerShell (the shell is known), are moves like these.
const PS_MOVE_OPS = new Map([
  ['cd', 'cd'], ['chdir', 'cd'], ['sl', 'cd'], ['set-location', 'cd'],
  ['pushd', 'push'], ['push-location', 'push'], ['popd', 'pop'], ['pop-location', 'pop'],
]);
// The git subcommands a gated command may hold. None of them runs a command
// string given on the command line once `runsCommand` has had its say; an
// alias or `config` (which can define one) is not here.
const GIT_SUBCOMMANDS = new Set([
  'push', 'pull', 'merge', 'rebase', 'fetch', 'status', 'log', 'show', 'diff', 'add', 'commit',
  'stash', 'tag', 'branch', 'checkout', 'switch', 'restore', 'reset', 'rm', 'mv', 'rev-parse',
  'merge-base', 'ls-files', 'ls-remote', 'remote', 'describe', 'cherry-pick', 'revert', 'am',
  'bisect', 'update-ref', 'reflog', 'shortlog', 'blame', 'grep', 'show-ref', 'worktree',
]);
const GH_SUBCOMMANDS = new Set([
  'pr', 'api', 'issue', 'run', 'repo', 'release', 'search', 'status', 'browse', 'label', 'workflow', 'auth',
]);
// Long options that run a command string. git accepts any unambiguous prefix
// of a long option, so `--ex` is `--exec` - every prefix counts here.
const EXEC_LONG_OPTS = ['exec', 'receive-pack', 'upload-pack', 'open-files-in-pager'];
const PS_SPLIT_RE = /^-[A-Za-z]/; // A word PowerShell reads as a parameter.
const PS_WHOLE_PARAM_RE = /^-[A-Za-z0-9_-]*$/; // ...that it passes on in one piece.
const CDPATH_SAFE_RE = /^(\/|\.\.?(\/|$))/;

// The shell the command runs in, from the payload's `tool_name` (`shellOf`):
// 'powershell' for the PowerShell tool, 'posix' for Bash (Claude Code's Git
// Bash, Codex's Bash), null when the hook cannot tell - then every form must
// mean the same thing to both shells. Set by `classify` / `parseSimple` for
// the duration of one synchronous call.
let reading = null;
function shellOf(toolName) {
  const tool = String(toolName || '').replace(/^.*\./, '');
  if (tool === 'PowerShell') return 'powershell';
  // 3.7.1 (D1): Monitor runs its command in the Bash tool's shell.
  if (tool === 'Bash' || tool === 'Monitor') return 'posix';
  return null;
}

// Why a command is not simple, phrased for the reason text.
class NotSimple extends Error {}
const notSimple = (why) => {
  throw new NotSimple(why);
};

// `--name` is a prefix of one of `names` (git expands abbreviated options).
function longPrefixOf(word, names) {
  if (!word.startsWith('--')) return false;
  const name = word.slice(2).split('=')[0].toLowerCase();
  return name !== '' && names.some((n) => n.startsWith(name));
}

// Lexing: words (with their quoting) and the separators between them.
function lex(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t') {
      i++;
    } else if (ch === '\n' || ch === ';') {
      tokens.push({ sep: ch });
      i++;
    } else if (ch === '&') {
      if (text[i + 1] !== '&') notSimple('a single `&`');
      tokens.push({ sep: '&&' });
      i += 2;
    } else {
      // PowerShell reads `\` outside quotes as an ordinary character
      // (`cd C:\work`); a POSIX shell drops it, so there it is not simple.
      const plain = (c) => PLAIN_CHAR_RE.test(c) || (c === '\\' && reading === 'powershell');
      let word = '';
      while (i < text.length && plain(text[i])) word += text[i++];
      const bare = word; // The unquoted part.
      let quoted = false;
      if (text[i] === '"' || text[i] === "'") {
        if (word !== '' && !word.endsWith('=')) notSimple('a quote inside a word');
        const close = text.indexOf(text[i], i + 1);
        if (close === -1) notSimple('an unterminated quote');
        const body = text.slice(i + 1, close);
        if (body === '') notSimple('an empty quoted argument');
        for (const c of body) {
          // A quoted `"C:\work"` reads the same in both shells once the shell
          // is known; only a POSIX double-quoted `\\` (one `\`) and `\` at a
          // line end (a continuation) read differently, so they are refused.
          if (c === '\\' && reading !== null) continue;
          if (!QUOTED_CHAR_RE.test(c)) notSimple(`\`${describe(c)}\` inside quotes`);
        }
        if (reading === 'posix' && text[i] === '"' && /\\(\\|\n)/.test(body)) notSimple('`\\\\` or a line continuation inside double quotes');
        word += body;
        quoted = true;
        i = close + 1;
      }
      if (text[i] === '\\') notSimple(reading === 'posix'
        ? 'an unquoted backslash - quote a Windows path ("C:\\work") or write it with `/` (C:/work)'
        : 'a backslash outside quotes - write a path with `/` (C:/work)');
      if (word === '' || (i < text.length && !' \t\n;&'.includes(text[i]))) notSimple(`\`${describe(text[i])}\``);
      // `%` (cmd's variables) and a tilde the shell may expand mark a word
      // whose text is not what runs - rule 2's expansion item.
      tokens.push({ word, quoted, expand: word.includes('%') || /(^|[=:])~/.test(bare) });
    }
  }
  return tokens;
}
function describe(c) {
  if (c === undefined) return 'end of command';
  const code = c.codePointAt(0);
  if (code < 0x20 || code === 0x7f) return `U+${code.toString(16).padStart(4, '0').toUpperCase()}`;
  return code > 0x7e ? 'a non-ASCII character outside quotes' : c;
}

// Split into lines of segments. A segment records the separator before it
// (`''` at the start of a line, `;`, `&&`) and after it. `shell`: read the
// text as that shell runs it (see `reading`); omitted, the current reading.
function parseSimple(text, shell) {
  if (shell === undefined) return parseLines(text);
  const saved = reading;
  reading = shell;
  try {
    return parseLines(text);
  } finally {
    reading = saved;
  }
}
function parseLines(text) {
  const lines = [];
  let line = { segments: [] };
  let seg = null;
  let pending = '';
  const close = (sep) => {
    seg.after = sep;
    line.segments.push(seg);
    seg = null;
  };
  for (const tok of lex(text)) {
    if (tok.word !== undefined) {
      if (!seg) seg = { words: [], expand: [], quoted: [], before: pending, after: '' };
      seg.words.push(tok.word);
      seg.expand.push(tok.expand);
      seg.quoted.push(tok.quoted);
    } else if (tok.sep === '\n') {
      if (!seg && pending === '&&') continue; // `a &&` + newline: the chain goes on.
      if (seg) close('');
      if (line.segments.length > 0) lines.push(line);
      line = { segments: [] };
      pending = '';
    } else {
      if (!seg) notSimple(`an empty command before \`${tok.sep}\``);
      close(tok.sep);
      pending = tok.sep;
    }
  }
  if (seg) close('');
  else if (pending === '&&') notSimple('`&&` at the end');
  if (line.segments.length > 0) lines.push(line);
  const own = ownCommand(lines);
  for (const l of lines) for (const s of l.segments) checkSegment(s, s === own);
  return lines;
}

// 3.11.1 (#279): the harness's own commands, as its documents write them. Their arguments hold a gate word
// (`--merge-only`, a branch name, the owner's words in `--reason`) and the package name starts with `@`; they push and
// merge nothing. Only when the whole command is that one call, or `cd <path> &&` and that call. The operations are
// those of bin/cli.js; a test keeps the two lists the same.
const CLI_OPERATIONS = new Set(['init', 'personal', 'lint', 'quality-context', 'harness-inventory', 'link-skills', 'integrate-check', 'leftovers', 'start-docker', 'upgrade', 'render', 'verify-design', 'hook-selftest', 'question-check', 'runtime-check', 'codex-trust', 'quality-report', 'review-budget']);
const BUDGET_OPERATIONS = new Set(['begin', 'status', 'extend', 'retake', 'recheck']);
const CLI_PACKAGE_RE = /^@crearize\/ai-dev-helm(?:@[\w.-]+)?$/;
function isOwnCommand(words) {
  if (words[0] === 'node') {
    const script = /(?:^|[\\/])(review-budget|owner-guard)\.cjs$/.exec(words[1] || '');
    if (!script) return false;
    return script[1] === 'owner-guard' ? words[2] === '--check' : BUDGET_OPERATIONS.has(words[2]);
  }
  if (words[0] !== 'npx') return false;
  let i = 1;
  while (/^(?:-y|--yes|--no)$/.test(words[i] || '')) i++;
  return (CLI_PACKAGE_RE.test(words[i] || '') || (words[i] === 'ai-dev-helm' && words.slice(1, i).every((word) => word === '--no') && i > 1)) && CLI_OPERATIONS.has(words[i + 1]);
}
function ownCommand(lines) {
  if (lines.length !== 1) return null;
  const { segments } = lines[0];
  const last = segments[segments.length - 1];
  const alone = segments.length === 1 || (segments.length === 2 && segments[0].words[0] === 'cd' && last.before === '&&');
  return alone && isOwnCommand(last.words) ? last : null;
}

// A path a location change (`move`) or `-C` may name. Returns it, or refuses.
// On Windows a path is relative or starts with a drive (`C:/…`, `C:\…`); Git
// Bash's `/c/…` is read as `C:/…` when the shell is known to be Git Bash.
const GIT_BASH_DRIVE_RE = /^\/([A-Za-z])(?=\/|$)/;
function checkPath(p, move) {
  if (/^[~+-]/.test(p) || p.includes('%')) notSimple(`the path \`${p}\``);
  if (/^[\\/]{2}/.test(p)) notSimple('a network path');
  if (IS_WIN) {
    const drive = GIT_BASH_DRIVE_RE.exec(p);
    if (drive && reading === 'posix') {
      p = `${drive[1].toUpperCase()}:/${p.slice(3)}`;
    } else if (drive) {
      notSimple(`the Git Bash path \`${p}\` - write it as \`${drive[1].toUpperCase()}:/${p.slice(3)}\``);
    } else if (/^[\\/]/.test(p)) {
      notSimple('an absolute path without a drive letter');
    }
    if (p.includes(':') && !/^[A-Za-z]:[\\/][^:]*$/.test(p)) notSimple(`the path \`${p}\``);
  } else if (p.includes(':')) {
    notSimple(`the path \`${p}\``);
  }
  // bash looks a bare name up in CDPATH before the current directory.
  if (move && reading !== 'powershell' && process.env.CDPATH && !CDPATH_SAFE_RE.test(p)) notSimple(`a bare \`cd\` name while CDPATH is set - write \`cd ./${p}\``);
  return p;
}

// Does this git call run a command string from its own arguments?
function runsCommand(sub, words, start) {
  if (sub === 'bisect' && (words[start] || '').toLowerCase() === 'run') return true;
  for (let i = start; i < words.length; i++) {
    const w = words[i];
    if (longPrefixOf(w, EXEC_LONG_OPTS)) return true;
    if (w.startsWith('--') || !w.startsWith('-')) continue;
    if (sub === 'rebase' && w.includes('x')) return true; // `-x <cmd>`, also bundled.
    if (sub === 'grep' && w.includes('O')) return true; // `-O<pager>`
  }
  return false;
}

// Classify and check one segment: `kind`, and `git` / `move` details. `own`: the harness's own command (ownCommand).
function checkSegment(seg, own = false) {
  const { words } = seg;
  const first = words[0].toLowerCase();
  if (seg.quoted[0]) notSimple('a quoted command word');
  if (words[0].includes('=')) notSimple('an environment assignment');
  for (let i = 0; i < words.length; i++) {
    // PowerShell's stop-parsing token. Unquoted, it passes the rest of the
    // line on verbatim (quotes left in, `%VAR%` expanded); quoted, Windows
    // PowerShell still honours it but parses the rest as usual and passes the
    // arguments unquoted. Either way the words git gets are not these.
    if (words[i] === '--%') notSimple('`--%`');
    if (seg.quoted[i]) continue;
    if (!own && words[i].length > 1 && words[i].startsWith('@')) notSimple(`\`${words[i]}\``);
  }
  const op = MOVE_WORDS.get(words[0]) || (reading === 'powershell' && PS_MOVE_OPS.get(first));
  if (op) {
    seg.kind = 'move';
    const equivalent = op === 'pop' ? '`popd` alone' : `\`${op === 'push' ? 'pushd' : 'cd'} <path>\``;
    if (op === 'pop') {
      if (words.length !== 1) notSimple(`arguments to \`${words[0]}\` - write ${equivalent}`);
      seg.move = { op };
      return;
    }
    // PowerShell's `Set-Location -Path <path>` (or `-LiteralPath`) is the
    // same move as `Set-Location <path>`.
    const args = words.slice(1);
    if (reading === 'powershell' && args.length === 2 && !seg.quoted[1] && /^-(path|literalpath)$/i.test(args[0])) args.shift();
    if (args.length !== 1 || (args[0].startsWith('-') && !seg.quoted[words.length - 1])) {
      notSimple(`\`${words[0]}\` without exactly one path - write ${equivalent}`);
    }
    seg.move = { op, path: checkPath(args[0], true) };
    return;
  }
  if (PS_MOVE_RE.test(first)) {
    const ps = PS_MOVE_OPS.get(first);
    const equivalent = ps === 'push' ? '`pushd <path>` (and `popd`)' : ps === 'pop' ? '`popd`' : '`cd <path>`';
    notSimple(`\`${words[0]}\`, which moves in PowerShell only - write ${equivalent}`);
  }
  if (RUNNERS.has(first)) {
    seg.kind = 'run';
    if (!own && words.slice(1).some((w) => GATE_WORD_RE.test(w))) notSimple(`a gate word in the arguments of \`${words[0]}\``);
    return;
  }
  if (first !== 'git' && first !== 'gh') notSimple(`the command \`${words[0]}\``);
  for (let i = 1; i < words.length; i++) {
    if (seg.quoted[i] || !PS_SPLIT_RE.test(words[i]) || PS_WHOLE_PARAM_RE.test(words[i])) continue;
    // `-C<path>` among git's global options is checked with the path rules below.
    if (first === 'git' && words[i].startsWith('-C') && precedesSubcommand(words, i)) continue;
    notSimple(`the option \`${words[i]}\``);
  }
  if (first === 'gh') {
    seg.kind = 'gh';
    let j = 1;
    while (j < words.length && words[j].startsWith('-')) {
      if (words[j] === '-R' || words[j] === '--repo') j += 2;
      else if (words[j].startsWith('--repo=')) j += 1;
      else notSimple(`the gh option \`${words[j]}\``);
    }
    if (!GH_SUBCOMMANDS.has((words[j] || '').toLowerCase())) notSimple(`\`gh ${words[j] || ''}\``);
    return;
  }
  seg.kind = 'git';
  const chdirs = [];
  const globals = [];
  let j = 1;
  while (j < words.length && words[j].startsWith('-')) {
    const w = words[j];
    globals.push(w);
    if (w === '--no-pager') {
      j++;
    } else if (w === '-C') {
      if (j + 1 >= words.length) notSimple('`git -C` without a path');
      chdirs.push(checkPath(words[j + 1], false));
      j += 2;
    } else if (w.startsWith('-C') && !seg.quoted[j]) {
      // Attached: PowerShell may pass `-C../x` as `-C` `../x`, the same path,
      // or cut it where the rest becomes git's next argument and fails.
      chdirs.push(checkPath(w.slice(2), false));
      j++;
    } else {
      notSimple(`the git option \`${w}\``);
    }
  }
  const sub = (words[j] || '').toLowerCase();
  if (!GIT_SUBCOMMANDS.has(sub)) notSimple(`\`git ${words[j] || ''}\``);
  if (runsCommand(sub, words, j + 1)) notSimple(`an option that makes \`git ${sub}\` run a command`);
  seg.git = { sub, start: j + 1, globals, chdirs };
}
// Index `i` is still among git's global options (before the subcommand).
function precedesSubcommand(words, i) {
  for (let j = 1; j < i; j++) if (!words[j].startsWith('-') && words[j - 1] !== '-C') return false;
  return true;
}

// --------------------------------------------------------------------------
// Candidates (rule 1) and the facts rule 2 reads
// --------------------------------------------------------------------------

// push options that consume the following word.
const PUSH_VALUE_OPTS = new Set(['--repo', '--receive-pack', '--exec', '-o', '--push-option']);
// Never exempt, on any branch, once a push candidate exists. An abbreviation
// of one of the long ones (`--forc`, `--del`) is the same option to git.
const PUSH_HARD_FLAGS = new Set([
  '--force', '-f', '--force-with-lease', '--delete', '-d', '--mirror', '--all', '--branches',
]);
const PUSH_HARD_LONG = ['force', 'force-with-lease', 'delete', 'mirror', 'all', 'branches'];
// Pushes that write every matching branch - the trunk among them - whatever
// refspecs follow. A candidate on every branch, refused by rule 2.
const PUSH_WIDE_LONG = ['mirror', 'all', 'branches'];
// gh options whose values are free text, not refs (rule 2 carve-out).
const GH_TEXT_OPTS = new Set(['-t', '--subject', '-b', '--body', '-F', '--body-file']);
const GH_VALUE_OPTS = new Set(['-R', '--repo', ...GH_TEXT_OPTS]);

const MERGE_CONTROL_FLAGS = new Set(['--abort', '--continue', '--quit', '--skip']);
const SYNC_SUBS = new Set(['merge', 'pull', 'rebase']);
// A bare `HEAD` / `@` source is the refspec-less push written out: it lands on
// whatever the current branch tracks.
const UPSTREAM_REFS = new Set(['head', '@']);
// The endpoint word. Case-insensitive: the API answers `PULLS/1/MERGE` exactly
// as it answers the lower-case spelling. The segment between `pulls/` and
// `/merge` need not be digits.
const PULLS_MERGE_RE = /(^|\/)pulls\/[^/]+\/merge(?![A-Za-z0-9_-])/i;
const MAX_COMMAND_BYTES = 64 * 1024;
// The whole hook payload, which carries the command line plus its JSON wrapper.
// Past this there is no command line to judge at all, so it is a block.
const MAX_PAYLOAD_BYTES = 1024 * 1024;

// A branch of T (main / master, and the declared protected branches - 3.7.1 D2).
function isMainBranch(name) {
  return guard.lower.has(String(name || '').toLowerCase());
}
function isMainRef(ref) {
  return isMainBranch(
    ref.replace(/^\+/, '').replace(/^refs\/heads\//i, '').replace(/^heads\//i, '').toLowerCase()
  );
}
function splitSpec(spec) {
  const s = spec.replace(/^\+/, '');
  const i = s.indexOf(':');
  return i === -1 ? { src: null, dst: s } : { src: s.slice(0, i), dst: s.slice(i + 1) };
}

// What each rule needs to know about each word of a segment, computed once.
// The `*From` arrays are suffix flags ("is there such a word at or after i?").
const BRANCH_FORCE_FLAGS = new Set(['-f', '-D', '-d', '--force']);
function segmentFacts(seg) {
  const n = seg.words.length;
  const words = new Array(n);
  const ctlFrom = new Array(n + 1);      // --abort/--continue/--quit/--skip
  const forceFrom = new Array(n + 1);    // `git branch -f`
  const mergeApiFrom = new Array(n + 1); // a `pulls/<n>/merge` endpoint word
  ctlFrom[n] = false;
  forceFrom[n] = false;
  mergeApiFrom[n] = false;
  for (let i = n - 1; i >= 0; i--) {
    const w = seg.words[i];
    ctlFrom[i] = ctlFrom[i + 1] || MERGE_CONTROL_FLAGS.has(w);
    forceFrom[i] = forceFrom[i + 1] || BRANCH_FORCE_FLAGS.has(w);
    mergeApiFrom[i] = mergeApiFrom[i + 1] || PULLS_MERGE_RE.test(w);
    // Every word carries its refspec reading: after `--` a word starting
    // with `-` is a refspec too (pushCandidate decides which reading holds).
    const { src, dst } = splitSpec(w);
    const spec = {
      src,
      dst,
      plus: w.startsWith('+'),
      main: isMainRef(dst),
      upstream: src === null && UPSTREAM_REFS.has(dst.toLowerCase()),
    };
    if (w.startsWith('-')) {
      // `--repo`, or an abbreviation git expands to it (`--rep`).
      const name = w.startsWith('--') ? w.slice(2).split('=')[0].toLowerCase() : '';
      const repo = name.length >= 3 && 'repo'.startsWith(name);
      words[i] = {
        ...spec,
        flag: true,
        hard: isHardPushFlag(w),
        // `--force-with-lease` written out: a rewrite that refuses to drop
        // commits it has not seen - the everyday update after a rebase.
        lease: w === '--force-with-lease' || w.startsWith('--force-with-lease='),
        wide: longPrefixOf(w, PUSH_WIDE_LONG),
        value: PUSH_VALUE_OPTS.has(w) || (repo && !w.includes('=')),
        repo,
        // `-:main`: a single-dash word with a `:` may be a refspec as well.
        colon: !w.startsWith('--') && w.includes(':'),
      };
    } else {
      words[i] = { ...spec, flag: false };
    }
  }
  return { words, ctlFrom, forceFrom, mergeApiFrom };
}

// A single-dash bundle carries every letter in it: `-fu` IS `-f -u`.
const BUNDLE_RE = /^-[A-Za-z0-9]+$/;
function isHardPushFlag(f) {
  if (PUSH_HARD_FLAGS.has(f) || f.startsWith('--force-with-lease=')) return true;
  if (longPrefixOf(f, PUSH_HARD_LONG)) return true;
  return BUNDLE_RE.test(f) && (f.includes('f') || f.includes('d'));
}

// The git call a `git` segment makes. `start` is the index of its first
// argument word; `chdirs` lists every `-C` path in order.
function gitInvocation(seg, facts) {
  return { sub: seg.git.sub, seg, facts, start: seg.git.start, globals: seg.git.globals, chdirs: seg.git.chdirs, gated: false };
}

// Indices of gh free-text option values, which rule 2 does not inspect.
function freeTextIndices(seg) {
  const skip = new Set();
  if (seg.kind !== 'gh') return skip;
  seg.words.forEach((w, i) => {
    if (GH_TEXT_OPTS.has(w)) skip.add(i + 1);
    else if (/^(--subject|--body|--body-file)=/.test(w)) skip.add(i);
  });
  return skip;
}

// `gh pr merge` / `gh api .../pulls/<n>/merge`.
function ghCandidate(seg, facts) {
  let j = 1;
  while (j < seg.words.length && seg.words[j].startsWith('-')) {
    j += GH_VALUE_OPTS.has(seg.words[j]) ? 2 : 1;
  }
  const sub = (seg.words[j] || '').toLowerCase();
  const cand = { kind: 'gh', mainOnly: false, seg, repo: ghRepoOf(seg.words) };
  if (sub === 'api') return facts.mergeApiFrom[j + 1] ? cand : null;
  if (sub !== 'pr') return null;
  let k = j + 1;
  while (k < seg.words.length && seg.words[k].startsWith('-')) {
    k += GH_VALUE_OPTS.has(seg.words[k]) ? 2 : 1;
  }
  return (seg.words[k] || '').toLowerCase() === 'merge' ? cand : null;
}
// The `-R` / `--repo` value of a gh call, or null (H-19(a)).
function ghRepoOf(words) {
  for (let i = 1; i < words.length; i++) {
    if (words[i] === '-R' || words[i] === '--repo') return words[i + 1] || '';
    if (words[i].startsWith('--repo=')) return words[i].slice(7);
  }
  return null;
}
// `OWNER/REPO`, `HOST/OWNER/REPO` or a URL, as lower-case `owner/repo`, or null.
function repoName(text) {
  const parts = String(text || '').replace(/^[a-z]+:\/\/[^/]+\//i, '').replace(/^git@[^:]+:/i, '')
    .replace(/\.git\/?$/i, '').split('/').filter((p) => p !== '');
  return parts.length >= 2 ? parts.slice(-2).join('/').toLowerCase() : null;
}

// H-13 / H-19(c): git calls that move the trunk ref without checking it out.
// Each returns `{ trunk, ref }` - the trunk as written and the commit it moves
// to - with `never` for a delete or a forced fetch, or null when the call is
// not one of these forms.
//   git branch -f|--force <trunk> [<start>]
//   git fetch <remote> [+]<src>:[refs/heads/]<trunk>
const positionalsOf = (inv, valueOpts) => {
  const out = [];
  const opts = [];
  const { words } = inv.seg;
  for (let i = inv.start; i < words.length; i++) {
    if (words[i].startsWith('-') && words[i] !== '-') {
      opts.push(words[i]);
      if (valueOpts.has(words[i])) i++;
    } else {
      out.push(words[i] === '-' ? '@{-1}' : words[i]); // a lone `-` is the previous branch
    }
  }
  return { pos: out, opts };
};
function trunkWrite(inv) {
  if (inv.sub === 'branch') {
    const { pos, opts } = positionalsOf(inv, new Set());
    if (!opts.some((o) => o === '-f' || o === '--force') || opts.some((o) => /^(-[mMcC]|--move|--copy)$/.test(o))) return null;
    if (pos.length < 1 || pos.length > 2 || !isMainBranch(pos[0])) return null;
    return { trunk: pos[0], ref: pos[1] || 'HEAD' };
  }
  if (inv.sub === 'fetch') {
    const { pos } = positionalsOf(inv, new Set(['--depth', '--deepen', '-j', '--jobs', '-o', '--server-option']));
    for (const spec of pos.slice(1)) {
      const { src, dst } = splitSpec(spec);
      if (src === null || !isMainRef(dst)) continue;
      const trunk = dst.replace(/^refs\/heads\//i, '');
      if (spec.startsWith('+')) return { trunk, never: true };
      // From this repository (`.`) the source is a local ref the gate can
      // read; from a remote only the same-name sync (`origin main:main`,
      // fast-forward only - git refuses anything else) is readable.
      if (pos[0] === '.') return { trunk, ref: src };
      return { trunk, sameName: pos[0] === 'origin' && src.replace(/^refs\/heads\//i, '').toLowerCase() === trunk.toLowerCase() };
    }
  }
  return null;
}

// Rule 1 for one push invocation, in a single pass: main-bound refspecs are
// recorded as WORD INDICES (rule 2 item 6 reads `src`/`dst` back out of the
// segment facts), deduplicated by source. The first positional is the remote
// unless --repo named it, and --repo may come after it, so that word is held
// back and folded in at the end; the indices are re-sorted in that case so
// the reason still names the first offending refspec in ARGUMENT order.
// Returns the rule-1 candidate, or null when there is none.
// 3.7.0 (from an adopter's local gate patch 3): `--dry-run` / `-n` publishes nothing, so such a push is no candidate -
// exact spellings only (a bundle such as `-nv` is not read as a dry run), before `--` only, and a `--no-dry-run`
// anywhere in the options cancels it - abbreviated as git reads it too (`--no-dry`, `--no-dr`; 3.7.0 cycle 1): any
// option starting `--no-d` counts, so a word git would reject as ambiguous also keeps the push a candidate.
// Decided per push invocation: a dry run never exempts another push.
const PUSH_DRY_RUN_FLAGS = new Set(['--dry-run', '-n']);
const isNoDryRun = (word) => word.startsWith('--no-d');
function pushCandidate(inv) {
  const facts = inv.facts.words;
  const { words, expand } = inv.seg;
  const mainSpecs = []; // Word indices, argument order.
  const seenSrc = new Set();
  let dryRun = false;
  let noDryRun = false;
  let mainCount = 0;
  let toBase = false; // 3.7.1: a T destination that is main / master ...
  let toExtra = false; // ... or a declared protected branch (counted before the dedupe by source)
  const extras = []; // ... and their names, in lower case (3.12.0)
  let hard = false;
  let forced = false; // A hard flag other than --force-with-lease.
  let repoOpt = false;
  let remote = -1; // The first positional, until --repo says otherwise.
  let specs = 0;
  let upstream = false;
  let unreadable = false;
  let neverExempt = false;
  let matching = false; // Every matching branch: `:`, --all, --branches, --mirror.

  const refspec = (i) => {
    const f = facts[i];
    specs++;
    if (f.plus) neverExempt = true;
    if (f.src !== null && f.dst === '') {
      // `:` / `+:` (every matching branch, the trunk included) or `<x>:`:
      // the destination is not written down, so assume the trunk.
      matching = true;
    } else if (f.upstream) {
      // No refspec, or a bare `HEAD` / `@`: whatever the branch tracks, so
      // this is a candidate exactly on main/master (`mainOnly`).
      upstream = true;
    } else if (f.main) {
      mainCount++;
      const name = f.dst.replace(/^refs\/heads\//i, '').replace(/^heads\//i, '').toLowerCase();
      if (isExtraProtected(name)) {
        toExtra = true;
        extras.push(name);
      } else toBase = true;
      if (f.src === '') neverExempt = true; // `:main` is the delete form.
      // `main` alone pushes the local `main`: its source is the same word.
      const src = f.src === null ? f.dst : f.src;
      if (!seenSrc.has(src)) {
        seenSrc.add(src);
        mainSpecs.push(i);
      }
    } else if (expand[i]) {
      unreadable = true; // Unreadable destination: assume the worst.
    }
  };

  let endOfOptions = false; // After `--`, every word is a positional.
  for (let i = inv.start; i < words.length; i++) {
    const f = facts[i];
    if (f.flag && !endOfOptions) {
      if (words[i] === '--') {
        endOfOptions = true;
        continue;
      }
      if (PUSH_DRY_RUN_FLAGS.has(words[i])) dryRun = true;
      if (isNoDryRun(words[i])) noDryRun = true;
      if (f.colon) {
        // Read both ways: a refspec, and an option that leaves the push
        // refspec-less (which lands on whatever the branch tracks).
        refspec(i);
        upstream = true;
      }
      if (f.hard) hard = true;
      if (f.hard && !f.lease) forced = true;
      if (f.wide) matching = true;
      if (f.repo) repoOpt = true;
      if (f.value) i++;
      continue;
    }
    if (remote === -1) remote = i;
    else refspec(i);
  }
  if (repoOpt && remote !== -1) {
    refspec(remote);
    mainSpecs.sort((a, b) => a - b); // The held-back word is the FIRST argument.
  }
  if (specs === 0) upstream = true;
  // A dry run publishes nothing; the negation wins whenever it appears (fail closed).
  if (dryRun && !noDryRun) return null;

  if (mainCount === 0 && !upstream && !unreadable && !matching) return null;
  return {
    kind: 'push',
    mainOnly: mainCount === 0 && !unreadable && !matching,
    matching,
    omittedRefspec: specs === 0,
    inv,
    hard,
    // Only --force-with-lease, on the branch's own upstream: judged with the
    // branch (allowed off the trunk, always refused on it).
    lease: hard && !forced && !neverExempt && mainCount === 0 && !unreadable && !matching,
    toTrunk: mainCount > 0,
    toBase,
    toExtra,
    extras,
    written: !unreadable && !matching, // Every destination is written down.
    mainSpecs,
    neverExempt,
    upstream, // Some part of it lands on the branch's own push target (mainPassedPush).
  };
}

// Rule 1 candidate detection plus the raw material rule 2 needs, for one line.
function analyzeLine(line) {
  const cands = [];
  const invocations = [];
  let expansion = false;
  for (const seg of line.segments) {
    if (seg.kind !== 'git' && seg.kind !== 'gh') continue;
    const facts = segmentFacts(seg);
    const freeText = freeTextIndices(seg);
    seg.expand.forEach((e, i) => {
      if (e && !freeText.has(i)) expansion = true;
    });
    if (seg.kind === 'gh') {
      const c = ghCandidate(seg, facts);
      if (c) cands.push(c);
      continue;
    }
    const inv = gitInvocation(seg, facts);
    inv.line = line; // gatedSyncMoverOutsideLine
    invocations.push(inv);
    if (SYNC_SUBS.has(inv.sub)) {
      if (facts.ctlFrom[inv.start]) continue;
      inv.gated = true;
      cands.push({ kind: 'git', sub: inv.sub, mainOnly: true, inv });
    } else if (inv.sub === 'push') {
      const cand = pushCandidate(inv);
      if (!cand) continue;
      inv.gated = true;
      cands.push(cand);
    } else {
      const write = trunkWrite(inv);
      if (!write) continue;
      inv.gated = true;
      cands.push({ kind: 'write', mainOnly: false, inv, ...write });
    }
  }
  return { line, cands, invocations, expansion };
}

// git subcommands that move HEAD or make a commit. They must be split out
// from a gated operation ("run them as separate commands"), and a newline is
// not a barrier - the whole multi-line command still runs as one tool call.
// The gated call itself never counts: `git pull --rebase` is not a rebase
// mover. This list plus `stash pop|apply`, `fetch` and
// `branch -f|-d|-D|--force` is the CLOSED set.
const HEAD_MOVERS = [
  'checkout', 'switch', 'commit', 'reset', 'update-ref', 'cherry-pick', 'rebase',
  'revert', 'am', 'bisect',
];

// `fetch` does not move HEAD but rewrites the remote-tracking ref a later
// `git merge origin/<x>` reads, so it is judged over the whole command too.
// `branch -f` only matters next to a gated operation on the SAME line.
function moverName(inv, scope) {
  if (inv.gated) return null;
  const s = inv.sub;
  if (HEAD_MOVERS.includes(s)) return s;
  // `git merge --continue` is no gated candidate (it resumes a merge), but it commits the merge and so moves HEAD
  // before a later push or merge (3.7.0 cycle 1; `rebase --continue` already counts as `rebase`).
  if (s === 'merge' && inv.seg.words.slice(inv.start).includes('--continue')) return 'merge --continue';
  if (s === 'stash') {
    const first = inv.seg.words[inv.start];
    if (first === 'pop' || first === 'apply') return `stash ${first}`;
  }
  if (s === 'fetch') return 'fetch';
  if (scope !== 'line') return null;
  if (s === 'branch' && inv.facts.forceFrom[inv.start]) return 'branch';
  return null;
}
function moverOf(invocations, scope) {
  for (const inv of invocations) {
    const name = moverName(inv, scope);
    if (name) return name;
  }
  return null;
}
// 3.7.0 (from an adopter's local gate patch 11, design decision 4): a merge / pull / rebase is itself a gated candidate,
// so moverName() leaves it out - but on ANOTHER line of the same command it moves HEAD before this line's push or
// merge runs, so it counts as a mover there. Applied (outside a deferral plan) to a line whose gated call reaches the
// trunk on any branch (a push to main, `gh pr merge`, a trunk rewrite) in staticRules, and to a trunk-only candidate
// (a refspec-less push) once contextRules knows it is gated - so the everyday feature-branch sync followed by a push
// to the branch's own upstream (`git pull` / `git push` on two lines) stays allowed.
function gatedSyncMoverOutsideLine(invocations, line) {
  for (const inv of invocations) {
    if (inv.line !== line && inv.gated && SYNC_SUBS.has(inv.sub)) return inv.sub;
  }
  return null;
}

// The daily trunk sync - `git fetch` and then `git merge origin/<trunk>` on
// that trunk - is the one fetch the whole-command rule lets through, and only
// in this exact shape: every mover is a plain fetch (`git fetch [origin]
// [<trunk>]`, optionally `--prune` / `--quiet`; no refspec with `:` or `+`, no
// `--refmap`, no global option, no expansion), every candidate is
// `git merge origin/<trunk>` (or `refs/remotes/origin/<trunk>`) alone in its
// segment, and - checked with ctx - the current branch is that trunk and any
// trunk a fetch names is the same one.
const FETCH_SYNC_FLAGS = new Set(['--prune', '-p', '--quiet', '-q']);
// `origin/<a branch of T>` (3.7.1: P too, read against `origin/P`).
const syncSource = (ref) => guard.syncSourceRe.exec(ref);
function plainFetch(inv) {
  if (inv.sub !== 'fetch' || inv.globals.length > 0) return null;
  const { words, expand } = inv.seg;
  const positional = [];
  for (let i = inv.start; i < words.length; i++) {
    if (expand[i]) return null;
    if (words[i].startsWith('-')) {
      if (!FETCH_SYNC_FLAGS.has(words[i])) return null;
    } else {
      positional.push(words[i]);
    }
  }
  if (positional.length > 2) return null;
  if (positional.length >= 1 && positional[0] !== 'origin') return null;
  if (positional.length === 2 && !guard.names.includes(positional[1])) return null;
  return { trunk: positional[1] || null };
}
function fetchOnlyMovers(invocations) {
  const trunks = [];
  let fetches = 0;
  for (const inv of invocations) {
    if (!moverName(inv, 'line')) continue;
    const f = plainFetch(inv);
    if (!f) return null;
    fetches++;
    if (f.trunk) trunks.push(f.trunk);
  }
  return fetches > 0 ? { trunks } : null;
}
// The call after the fetch: `git merge [--ff-only] origin/<trunk>` or
// `git rebase origin/<trunk>`, alone in its segment. Returns
// `{ sub, trunk, source }`, or null.
function syncTarget(cand) {
  if (cand.kind !== 'git' || (cand.inv.sub !== 'merge' && cand.inv.sub !== 'rebase')) return null;
  const { inv } = cand;
  const { words, expand } = inv.seg;
  if (inv.globals.length > 0 || inv.start !== 2 || words[1] !== inv.sub || expand.some(Boolean)) return null;
  const rest = words.slice(2);
  if (inv.sub === 'merge' && rest.length === 2 && rest[0] === '--ff-only') rest.shift();
  if (rest.length !== 1) return null;
  const m = syncSource(rest[0]);
  return m ? { sub: inv.sub, trunk: m[1], source: rest[0] } : null;
}
// The whole command has to be the sync and nothing else: exactly one plain
// fetch segment followed by exactly one sync-merge segment, joined by a
// newline, `;` or `&&`, in plain characters (no quotes). Any other command
// next to them - one that rewrites where `origin` points, for one - can change
// what the merge reads.
const TRUNK_SYNC_TEXT_RE = /^[A-Za-z0-9_./ \t\n;&-]*$/;
function isPlainTrunkSync(text, lines) {
  if (!TRUNK_SYNC_TEXT_RE.test(text)) return false;
  const segs = lines.flatMap((line) => line.segments);
  if (segs.length !== 2 || segs.some((seg) => seg.kind !== 'git')) return false;
  const [fetchSeg, mergeSeg] = segs;
  if (fetchSeg.before !== '' || mergeSeg.after !== '') return false;
  if (fetchSeg.words[0] !== 'git' || mergeSeg.words[0] !== 'git') return false;
  return plainFetch(gitInvocation(fetchSeg, segmentFacts(fetchSeg))) !== null
    && syncTarget({ kind: 'git', inv: gitInvocation(mergeSeg, segmentFacts(mergeSeg)) }) !== null;
}

// The everyday commit and push on a feature branch: `git add` / `git commit`
// segments, then ONE push that lands on the branch's own upstream (no
// refspec, or a bare `HEAD`) as the last segment - joined by newlines, `;` or
// `&&`, with no global option, location change or other command, so nothing
// before the push can switch the branch or the repository. contextRules lets
// it through only once ctx says the branch is not the trunk.
const COMMIT_PUSH_SUBS = new Set(['add', 'commit']);
function isPlainCommitPush(lines, analyzed) {
  const segs = lines.flatMap((line) => line.segments);
  const cands = analyzed.flatMap((a) => a.cands);
  if (cands.length !== 1 || cands[0].kind !== 'push' || !cands[0].mainOnly) return false;
  const push = cands[0].inv.seg;
  return segs[segs.length - 1] === push && segs.every((seg) => seg.kind === 'git'
    && seg.git.globals.length === 0 && (seg === push || COMMIT_PUSH_SUBS.has(seg.git.sub)));
}

// The words after a git call's subcommand, or null when the call has a global
// option or an expanded word (then it is never one of the shapes below).
function plainArgs(inv) {
  if (inv.globals.length > 0 || inv.seg.expand.some(Boolean)) return null;
  return inv.seg.words.slice(inv.start);
}
// `git checkout -b|-B <x> [<start>]` / `git switch -c|-C <x> [<start>]`, x not
// a trunk: the new branch's name, or null.
function newBranchOf(inv) {
  const rest = plainArgs(inv);
  const opts = { checkout: ['-b', '-B'], switch: ['-c', '-C'] }[inv.sub];
  if (!rest || !opts || !opts.includes(rest[0]) || rest.length < 2 || rest.length > 3) return null;
  if (rest.slice(1).some((w) => w.startsWith('-')) || isMainBranch(rest[1])) return null;
  return rest[1];
}
// `git checkout <trunk>` / `git switch <trunk>`: the trunk as written, or null.
function trunkSwitchOf(inv) {
  const rest = plainArgs(inv);
  if (!rest || (inv.sub !== 'checkout' && inv.sub !== 'switch') || rest.length !== 1) return null;
  return isMainBranch(rest[0]) ? rest[0] : null;
}
// `git branch -d <x>`, x not a trunk.
function isBranchDelete(inv) {
  const rest = plainArgs(inv);
  return Boolean(rest) && inv.sub === 'branch' && rest.length === 2 && rest[0] === '-d'
    && !rest[1].startsWith('-') && !isMainBranch(rest[1]);
}
// A sync form of either trunk, as written (see `syncForms`).
const sameWords = (form, words) => form.length === words.length && form.every((x, i) => x === words[i]);
function syncFormShape(inv) {
  const rest = plainArgs(inv);
  return Boolean(rest) && guard.names.some((t) => syncForms(t).some((f) => sameWords(f, [inv.sub, ...rest])));
}

// Which movers a command may hold next to its gated calls (`deferralPlan`).
// Every plan needs a command with no location change and no git global option,
// so each call runs in the payload cwd's repository. The movers of a plan are
// not split off by rule 2; `contextRules` judges them with the branch:
//   sync      - the trunk sync, as the whole command:
//               [`git checkout|switch <trunk>` &&] <sync form>
//               [&& `git branch -d <x>`]...; judged on the trunk named (or the
//               current branch) by the sync forms. `branch` is that trunk.
//   newBranch - `git checkout -b <x>` (or `switch -c`), then - every segment
//               joined by `&&` - pushes of HEAD only, with `git add` / `git
//               commit` and other commands between: the pushes land on <x>,
//               which is not a trunk. `branch` is <x>.
//   fetch     - plain fetches (`plainFetch`) next to `git merge|rebase
//               origin/<trunk>` and refspec-less pushes: allowed off the
//               trunk; on it only the exact `isPlainTrunkSync` command.
//   commit    - `isPlainCommitPush`: allowed off the trunk, refused on it.
// A plan with no kind holds no mover; `multiOk` lets several gated calls
// stand on one line (all refspec-less pushes and sync merges / rebases, so
// off the trunk none of them is gated).
function deferralPlan(text, lines, analyzed, commandMover) {
  const segs = lines.flatMap((line) => line.segments);
  const invs = analyzed.flatMap((a) => a.invocations);
  const cands = analyzed.flatMap((a) => a.cands);
  if (cands.length === 0) return null;
  if (segs.some((seg) => seg.kind === 'move' || (seg.kind === 'git' && seg.git.globals.length > 0))) return null;
  const movers = invs.filter((inv) => moverName(inv, 'line'));

  // sync
  if (cands.length === 1 && cands[0].kind === 'git' && syncFormShape(cands[0].inv)) {
    const at = segs.indexOf(cands[0].inv.seg);
    const before = segs.slice(0, at);
    const after = segs.slice(at + 1);
    const inv = (seg) => seg.kind === 'git' && invs.find((i) => i.seg === seg);
    const trunk = before.length === 1 && inv(before[0]) ? trunkSwitchOf(inv(before[0])) : null;
    if ((before.length === 0 || (trunk && segs[at].before === '&&'))
      && after.every((seg) => seg.before === '&&' && inv(seg) && isBranchDelete(inv(seg)))) {
      const mover = movers.length > 0 ? moverName(movers[0], 'line') : null;
      return { kind: 'sync', branch: trunk, seg: cands[0].inv.seg, mover };
    }
  }

  if (!cands.every((c) => c.mainOnly)) return null;
  const syncCands = cands.filter((c) => c.kind === 'git');
  const multiOk = syncCands.every((c) => syncTarget(c) !== null);
  if (movers.length === 0) return { kind: null, multiOk };

  // newBranch
  const created = movers.filter((m) => newBranchOf(m) !== null);
  if (created.length === 1 && syncCands.length === 0
    && movers.every((m) => m === created[0] || m.sub === 'commit')) {
    const from = segs.indexOf(created[0].seg);
    const last = Math.max(...cands.map((c) => segs.indexOf(c.inv.seg)));
    const chained = segs.slice(from + 1, last + 1).every((seg) => seg.before === '&&');
    const pushesAfter = cands.every((c) => segs.indexOf(c.inv.seg) > from && !c.inv.chdirs.length);
    if (chained && pushesAfter) return { kind: 'newBranch', branch: newBranchOf(created[0]), multiOk: true };
  }

  // fetch
  if (multiOk && movers.every((m) => plainFetch(m) !== null)) {
    const target = cands.length === 1 ? syncTarget(cands[0]) : null;
    const trunkSync = target && isPlainTrunkSync(text, lines) ? { ...fetchOnlyMovers(invs), sub: target.sub } : null;
    return { kind: 'fetch', trunkSync, multiOk };
  }

  // commit
  if (commandMover === 'commit' && isPlainCommitPush(lines, analyzed)) return { kind: 'commit', multiOk: false };
  return null;
}

// --------------------------------------------------------------------------
// Path sets
// --------------------------------------------------------------------------

// Harness config files that may carry a `### Quality Gate Overrides` block.
const GATE_CONFIG_PATTERNS = [/(^|\/)CLAUDE\.md$/, /(^|\/)AGENTS\.md$/, /^\.cursorrules$/];

// The gate's own control plane: the quality-check skill and its schemas, the
// Design Gate skills (brainstorming, writing-plans, formal-verification), the review guides, the
// hooks and their registration. A diff touching any of them is never exempt -
// an unreviewed edit here disables the gate as effectively as weakening a
// threshold. Case-INSENSITIVE: on Windows/macOS `.claude/Hooks/quality-gate.cjs`
// is the same real file. The skills under `.claude/skills` (a link, or a real copy
// in some adopters - H-48) are control plane only where the patterns above name
// them; the `.claude/skills` node itself is, so re-pointing the link is caught.
const GATE_CONTROL_PATTERNS = [
  /(^|\/)skills\/(project\/)?(quality-check|test-recommendation|formal-verification|_schemas)\//i,
  /(^|\/)skills\/(superpowers\/)?(brainstorming|writing-plans)\//i,
  /^\.github\/review-[^/]*\.md$/i,
  /^\.(claude|codex|cursor)\/hooks(\/|$)/i,
  /^\.(claude|codex|cursor)\/skills$/i,
  // Subagent definitions carry system prompts and model choices; `commands/`
  // and `prompts/` files are prompts loaded straight into a session; and
  // `rules/` files (`.cursor/rules/*.mdc`, written by init) are read into
  // EVERY session automatically. Editing any of them rewrites how a review
  // runs, so all four are control plane.
  /^\.(claude|codex|cursor)\/(agents|commands|prompts|rules)(\/|$)/i,
  // Registration is control plane too: unregistering the hook disables the
  // gate. Over-gating registration is safe, so the whole file is gated.
  /^\.(claude|codex|cursor)\/hooks\.json$/i,
  /^\.claude\/settings(\.local)?\.json$/i,
  /^\.codex\/config\.toml$/i,
  /^\.(claude|codex|cursor)\/mcp\.json$/i,
  /^\.mcp\.json$/i, // 3.7.0: the repository-root MCP registration (Claude Code)
  // 3.7.0 (C3h): the manifest holds the gate's own configuration (gate.*, the declared gate and review-budget), so
  // the whole file is control plane: a change to it is never exempt and needs a review.
  /^\.ai-dev-helm\.json$/i,
];

// Diffs made up entirely of these skip the gate (rule 4): the three config
// files, and the DOCUMENTS (`.md` / `.mdc`, H-47) under the harness
// directories - a script or config file there is code and needs the check.
const HARNESS_DOC_DIRS = [
  /^\.claude\//,
  /^\.codex\//,
  /^\.cursor\//,
  /^skills\/(project|superpowers)\//,
  /^\.github\/review-[^/]*\.md$/,
  /^documents\/development\/coding-rules\//,
];
const HARNESS_DOC_RE = /\.(md|mdc)$/i;

// Gate-parameter carve-out (quality-policy §2). Only the STRINGS are looked
// for, in added/removed diff lines: whether a declaration is live or
// commented out is not analysed - over-detection is fine here.
const OVERRIDE_STRINGS = [/quality[-_\s]*gate[-_\s]*overrides/i, /mutation[-_\s]*budget[-_\s]*minutes/i];

// 3.7.0 (C3h): a product's additions to these sets, from `.ai-dev-helm.json` at the root of the repository the call
// is judged in (where a `cd` / `-C` moved it, if one did) - its working-tree file, which must match the commit (an
// untracked, modified or deleted manifest blocks the gated calls - makeCtx `gateConfig`):
//   gate.controlPlane  more gate control-plane paths. The files `gate.script` and `reviewBudgetScript` name (the
//                      product's own gate and review-budget) are in it without being listed.
//   gate.exemptDocs    more documents for the harness-only exemption - `.md` / `.mdc` only, as under
//                      HARNESS_DOC_DIRS (a script is code). A control-plane path is still never exempt.
//   gate.harness       more paths a speed-mode flag never takes in (speedRange).
// Each is an array of glob patterns relative to the root: `**` any depth, `*` and `?` within a segment, a trailing
// `/` a whole directory; controlPlane and harness match case-insensitively (as GATE_CONTROL_PATTERNS), exemptDocs
// exactly. No manifest is no addition. A manifest that cannot be read as this configuration - not JSON, a root or a
// `gate` that is not an object, a list that is not an array of plain patterns, a declared script that is not a
// plain relative path - blocks every gated call (fail closed; `configBroken`). The manifest is control plane.
const MANIFEST_FILE = '.ai-dev-helm.json';
const MAX_MANIFEST_BYTES = 1024 * 1024;
const NO_GATE_CONFIG = Object.freeze({ controlPlane: [], exemptDocs: [], harness: [] });
const GATE_LISTS = { controlPlane: 'i', exemptDocs: '', harness: 'i' };
const PATTERN_RE = /^[^\\\0/][^\\\0]{0,1023}$/;
// A leading `./` is allowed (as lib/runtime-hooks.js declaredPathError); a `.` or `..` segment after it is not, so
// the path is the one the diff lists and the control-plane match cannot miss it (3.7.0 cycle 1).
const SCRIPT_PATH_RE = /^(?:\.\/)?(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(?:cjs|mjs|js)$/;
const scriptPathOk = (value) => SCRIPT_PATH_RE.test(value) && value.replace(/^\.\//, '').split('/').every((s) => s !== '.' && s !== '..');
function globRe(pattern, flags) {
  let re = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') {
      i += 1;
      // `**/` is zero or more whole directories (3.7.0 cycle 1: it was any text, so `**/README.md` took in
      // `src/NOT_README.md`); a `**` elsewhere is anything.
      if (pattern[i + 1] === '/') { i += 1; re += '(?:.*/)?'; } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}${pattern.endsWith('/') ? '.*' : ''}$`, flags);
}
const literalRe = (rel) => new RegExp(`^${rel.replace(/^\.\//, '').replace(/[.+^${}()|[\]\\*?]/g, '\\$&')}$`, 'i');
// The configuration of a manifest's text: { controlPlane, exemptDocs, harness } (RegExp lists), or { error }.
function parseGateConfig(text) {
  let doc;
  try {
    doc = JSON.parse(String(text).replace(/^﻿/, ''));
  } catch {
    return { error: `${MANIFEST_FILE} is not valid JSON` };
  }
  if (!isPlainJson(doc)) return { error: `the root of ${MANIFEST_FILE} is not an object` };
  if (doc.gate !== undefined && !isPlainJson(doc.gate)) return { error: 'gate is not an object' };
  const gate = doc.gate || {};
  const config = { controlPlane: [], exemptDocs: [], harness: [] };
  for (const [key, flags] of Object.entries(GATE_LISTS)) {
    const list = gate[key];
    if (list === undefined) continue;
    if (!Array.isArray(list)) return { error: `gate.${key} is not an array` };
    for (const pattern of list) {
      if (typeof pattern !== 'string' || !PATTERN_RE.test(pattern)) {
        return { error: `gate.${key} holds ${JSON.stringify(pattern)}, which is not a path pattern relative to the repository root (no leading /, no backslash)` };
      }
      config[key].push(globRe(pattern, flags));
    }
  }
  for (const [label, value] of [['gate.script', gate.script], ['reviewBudgetScript', doc.reviewBudgetScript]]) {
    if (value === undefined) continue;
    if (typeof value !== 'string' || !scriptPathOk(value)) {
      return { error: `${label} ${JSON.stringify(value)} is not a relative path to a .cjs, .mjs or .js file` };
    }
    config.controlPlane.push(literalRe(value));
  }
  return config;
}
// The configuration of the work tree rooted at `top`.
function readGateConfig(top) {
  const file = path.join(top, MANIFEST_FILE);
  let text;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return { error: `${MANIFEST_FILE} is not a regular file` };
    if (st.size > MAX_MANIFEST_BYTES) return { error: `${MANIFEST_FILE} is over 1 MB` };
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return NO_GATE_CONFIG;
    return { error: `${MANIFEST_FILE} could not be read (${(e && e.code) || 'error'})` };
  }
  return parseGateConfig(text);
}
// A ctx without `gateConfig` (a test stub), or with none, adds nothing; a broken one never reaches here
// (contextRules blocks first).
const configOf = (ctx) => (ctx && ctx.gateConfig && !ctx.gateConfig.error ? ctx.gateConfig : NO_GATE_CONFIG);
const configBroken = (why) => `The gate configuration in ${MANIFEST_FILE} cannot be read (${why}), so this push/merge cannot be judged. Fix ${MANIFEST_FILE} - gate.controlPlane, gate.exemptDocs and gate.harness are arrays of path patterns relative to the repository root; gate.script and reviewBudgetScript are relative paths of a .cjs / .mjs / .js file - then run the command again.`;

// 3.7.1 (D2 / D3): the declarations the gate reads from the COMMITTED manifests (HEAD and the trunk - makeCtx
// `declarations`), never from the working tree:
//   workflow.protectedBranches  more branches judged like main / master (P). Checked exactly as lib/workflow.js
//                               extrasErrors checks it (a test keeps the two in step): an array of names of
//                               `[A-Za-z0-9._/-]` not starting with `-`; `workflow` itself an object.
//   gate.denyCommands           [{ all: [<regex>, ...], reason }]: refused when every pattern of one entry matches
//                               the command (case-insensitive). At most 32 entries; 1-8 patterns of 1-512 characters
//                               that compile; a reason of 1-500 characters.
// Nothing is dropped in silence: a value that does not pass is an error, and an error blocks the commands with a gate
// word (classifyText).
const DECL_BRANCH_RE = /^[A-Za-z0-9._/-]+$/; // lib/workflow.js BRANCH_RE
const DENY_LIMITS = Object.freeze({ rules: 32, patterns: 8, pattern: 512, reason: 500 });
const NO_DECLARATIONS = Object.freeze({ branches: [], branchesError: null, deny: [], denyError: null });
// The word that names each kind. A text broken around a kind's word may declare it; one without the word does not.
const DECL_WORDS = Object.freeze({ branches: 'protectedBranches', deny: 'denyCommands' });
const namedIn = (text) => ({ branches: String(text).includes(DECL_WORDS.branches), deny: String(text).includes(DECL_WORDS.deny) });
// `declared`: the kind's key is there (only a parsed object has one). `named`: the key is there, or the text holds the
// kind's word - an error of a kind not named is no reading of that kind (`declarationState`).
function parseDeclarations(text) {
  const whole = (why) => ({ ...NO_DECLARATIONS, branchesError: why, denyError: why, declared: { branches: false, deny: false }, named: namedIn(text) });
  let doc;
  try {
    doc = JSON.parse(String(text).replace(/^﻿/, ''));
  } catch {
    return whole(`${MANIFEST_FILE} is not valid JSON`);
  }
  if (!isPlainJson(doc)) return whole(`the root of ${MANIFEST_FILE} is not an object`);
  const out = { branches: [], branchesError: null, deny: [], denyError: null, declared: { branches: false, deny: false } };
  const wf = doc.workflow;
  out.declared.branches = isPlainJson(wf) && wf.protectedBranches !== undefined;
  out.declared.deny = isPlainJson(doc.gate) && doc.gate.denyCommands !== undefined;
  const words = namedIn(text);
  out.named = { branches: out.declared.branches || words.branches, deny: out.declared.deny || words.deny };
  if (wf !== undefined && !isPlainJson(wf)) out.branchesError = 'workflow must be an object';
  else if (wf && wf.protectedBranches !== undefined) {
    const list = wf.protectedBranches;
    if (!Array.isArray(list)) out.branchesError = 'workflow.protectedBranches must be an array of branch names';
    else {
      const bad = list.findIndex((b) => typeof b !== 'string' || !DECL_BRANCH_RE.test(b) || b.startsWith('-'));
      if (bad !== -1) out.branchesError = `workflow.protectedBranches[${bad}] is not a branch name`;
      else out.branches = [...new Set(list)];
    }
  }
  const gate = doc.gate;
  if (gate !== undefined && !isPlainJson(gate)) out.denyError = 'gate is not an object';
  else if (gate && gate.denyCommands !== undefined) {
    const list = gate.denyCommands;
    const L = DENY_LIMITS;
    if (!Array.isArray(list) || list.length > L.rules) out.denyError = `gate.denyCommands must be an array of at most ${L.rules} entries`;
    else {
      for (let i = 0; i < list.length && !out.denyError; i += 1) {
        const entry = list[i];
        const at = `gate.denyCommands[${i}]`;
        if (!isPlainJson(entry)) { out.denyError = `${at} is not an object`; break; }
        const { all, reason } = entry;
        if (!Array.isArray(all) || all.length < 1 || all.length > L.patterns) { out.denyError = `${at}.all must be an array of 1-${L.patterns} patterns`; break; }
        if (typeof reason !== 'string' || reason.trim() === '' || reason.length > L.reason) { out.denyError = `${at}.reason must be a text of 1-${L.reason} characters`; break; }
        const res = [];
        for (const [k, pattern] of all.entries()) {
          if (typeof pattern !== 'string' || pattern === '' || pattern.length > L.pattern) { out.denyError = `${at}.all[${k}] must be a regular expression of 1-${L.pattern} characters`; break; }
          try { res.push(new RegExp(pattern, 'i')); } catch (e) { out.denyError = `${at}.all[${k}] is not a valid regular expression (${e.message})`; break; }
        }
        if (!out.denyError) out.deny.push({ all: res, reason, key: JSON.stringify([all, reason]) });
      }
      if (out.denyError) out.deny = [];
    }
  }
  return out;
}
// One version's reading of one kind: none (no manifest, no key, or an error of a kind the text never names), read
// (the key, its value checked - an empty array included), broken (a value that fails the check, or a broken text that
// names the kind) or unreadable (git could not give that version: `{ unreadable: why }`).
function declarationState(side, kind) {
  if (side === null) return { state: 'none' };
  if (side.unreadable) return { state: 'unreadable', why: side.unreadable };
  const error = side[`${kind}Error`];
  if (error) return side.named && side.named[kind] ? { state: 'broken', why: error } : { state: 'none' };
  return side.declared && side.declared[kind] ? { state: 'read', values: side[kind] } : { state: 'none' };
}
// The declarations the gate uses, from HEAD's and the trunk's versions (each `parseDeclarations`, `{ unreadable }`,
// or null when that version has no manifest), kind by kind (protected branches / denied commands):
//   - unreadable at either version, or broken at HEAD: an error (`gitError` keeps the first git failure, worded apart
//     from a broken value);
//   - broken at the trunk: an error, unless HEAD READS that kind - then HEAD's stands for it and the trunk's is reported
//     in `skipped` (stderr), so the change that fixes the trunk is not locked out, while a branch that does not declare
//     the kind (cut before the declaration, one that removed it, no manifest at HEAD) keeps the trunk's protection;
//   - otherwise the union of what was read (the same deny entry on both sides is one entry).
function combineDeclarations(head, trunk) {
  const decl = { branches: [], branchesError: null, deny: [], denyError: null, gitError: null };
  const skipped = [];
  for (const kind of ['branches', 'deny']) {
    const h = declarationState(head, kind);
    const t = declarationState(trunk, kind);
    const failed = [h, t].find((s) => s.state === 'unreadable');
    if (failed) decl.gitError = decl.gitError || failed.why;
    let error = failed ? failed.why : h.state === 'broken' ? h.why : null;
    if (!error && t.state === 'broken') {
      if (h.state !== 'read') error = t.why;
      else if (!skipped.includes(t.why)) skipped.push(t.why);
    }
    if (error) {
      decl[`${kind}Error`] = error;
      continue;
    }
    const keys = new Set();
    for (const s of [h, t]) {
      if (s.state !== 'read') continue;
      for (const v of s.values) {
        const key = kind === 'deny' ? v.key : v;
        if (!keys.has(key)) { keys.add(key); decl[kind].push(v); }
      }
    }
  }
  return { decl, skipped };
}
const trunkDeclarationSkipped = (why) => `quality-gate: the declarations in the trunk's ${MANIFEST_FILE} cannot be read (${why}); judging with the ones committed at HEAD. Bring the fix of ${MANIFEST_FILE} into the trunk.`;
const DENY_TOO_LONG = `This command is over ${MAX_COMMAND_BYTES / 1024} KB, too long to check against the denied commands of ${MANIFEST_FILE} (gate.denyCommands). Make it shorter - pass a large body from a file (for example curl -d @file) - and run it again.`;
const declarationsBroken = (why) => `The declarations in the committed ${MANIFEST_FILE} cannot be read (${why}), so the protected branches or the denied commands are unknown and this command cannot be judged. Fix ${MANIFEST_FILE} - workflow.protectedBranches is an array of branch names; gate.denyCommands is an array (at most ${DENY_LIMITS.rules}) of { "all": [1-${DENY_LIMITS.patterns} regular expressions], "reason": "<text>" } - commit it (and bring it into the trunk), then run the command again. While the trunk's is broken, a branch that fixes it must keep the key: to drop a declaration, set it to an empty array ([]) first, and remove the key after that is in the trunk.`;
const declarationsUnreadable = (why) => `git could not read the committed ${MANIFEST_FILE} (${why}), so the protected branches or the denied commands are unknown and this command cannot be judged. Run the command again; if it keeps failing, check the repository (git status, git fsck).`;
// The reason a command with a gate word is blocked for, from the declarations: null when they were read.
function declarationsReason(decl) {
  if (!decl) return null;
  if (decl.gitError) return declarationsUnreadable(decl.gitError);
  const why = decl.branchesError || decl.denyError;
  return why ? declarationsBroken(why) : null;
}

const isGateConfig = (f) => GATE_CONFIG_PATTERNS.some((re) => re.test(f));
const hasOverride = (value) => OVERRIDE_STRINGS.some((re) => re.test(String(value)));
const isHarness = (f, config = NO_GATE_CONFIG) => isGateConfig(f)
  || (HARNESS_DOC_RE.test(f) && (HARNESS_DOC_DIRS.some((re) => re.test(f)) || config.exemptDocs.some((re) => re.test(f))));
const controlHits = (files, config = NO_GATE_CONFIG) => files.filter((f) => GATE_CONTROL_PATTERNS.some((re) => re.test(f))
  || config.controlPlane.some((re) => re.test(f)));

// 3.7.0 (#217): a release-please release diff - the four release files only,
// and in package.json / package-lock.json nothing but the top-level version
// (and the lockfile's packages[""].version): no dependency, script, range,
// resolved or integrity change, under any key name. The files are compared as
// parsed JSON, not as diff lines (a nested "version" key - a dependency named
// version, a "version" script, node_modules/<pkg>.version - looks like a
// version line). extra-files of release-please-config.json are never exempt:
// a pom.xml carries dependencies.
const RELEASE_FILES = ['CHANGELOG.md', 'package.json', 'package-lock.json', '.release-please-manifest.json'];
const RELEASE_VERSION = /^[0-9A-Za-z.+-]+$/;
const isPlainJson = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// `contents`: { file: { before, after } } of the JSON release files (null when absent on a side).
function isReleaseOnly(files, contents) {
  if (files.length === 0 || !files.every((f) => RELEASE_FILES.includes(f))) return false;
  for (const file of files.filter((f) => f !== 'CHANGELOG.md')) {
    const pair = contents && contents[file];
    if (!pair || typeof pair.before !== 'string' || typeof pair.after !== 'string') return false;
    let before; let after;
    try { before = JSON.parse(pair.before); after = JSON.parse(pair.after); } catch { return false; }
    if (!isPlainJson(before) || !isPlainJson(after)) return false;
    if (file === '.release-please-manifest.json') {
      // Only version values change: the same keys, each a version string on both sides.
      const keys = Object.keys(before);
      if (keys.length !== Object.keys(after).length || !keys.every((k) => Object.prototype.hasOwnProperty.call(after, k))) return false;
      if (![...Object.values(before), ...Object.values(after)].every((v) => typeof v === 'string' && RELEASE_VERSION.test(v))) return false;
      continue;
    }
    const strip = (doc) => {
      if (typeof doc.version !== 'string' || !RELEASE_VERSION.test(doc.version)) return null;
      const copy = JSON.parse(JSON.stringify(doc));
      delete copy.version;
      if (file === 'package-lock.json' && isPlainJson(copy.packages) && isPlainJson(copy.packages[''])) {
        if (copy.packages[''].version !== undefined && copy.packages[''].version !== doc.version) return null;
        delete copy.packages[''].version;
      }
      return JSON.stringify(copy);
    };
    const [a, b] = [strip(before), strip(after)];
    if (a === null || b === null || a !== b) return false;
  }
  return true;
}
const gateConfigFiles = (files) => files.filter((f) => GATE_CONFIG_PATTERNS.some((re) => re.test(f)));

// --------------------------------------------------------------------------
// Decisions
// --------------------------------------------------------------------------

const allow = () => ({ decision: 'allow' });
const deny = (rule, reason) => ({ decision: 'block', rule, reason });

const MAX_LISTED_FILES = 20;
function controlReason(files) {
  const shown = files.slice(0, MAX_LISTED_FILES).join(', ');
  const more = files.length > MAX_LISTED_FILES ? ` (+${files.length - MAX_LISTED_FILES} more)` : '';
  return `Gate control-plane changed: ${shown}${more}. Run the quality-check skill before merging into main.`;
}
// 3.6.0 (#213): a speed-mode flag stands for the checks without the review,
// so it never takes in a change to the harness itself: the gate control plane,
// the harness config files or the gate parameters - nor anything when there is
// no base ref to tell what the range holds.
const SPEED_PREFIX = 'Speed-mode flag ';
const speedRange = (files, overrideChanged, noBase = false, config = NO_GATE_CONFIG) => ({
  files: [...controlHits(files, config), ...gateConfigFiles(files), ...files.filter((f) => config.harness.some((re) => re.test(f)))],
  override: Boolean(overrideChanged), noBase: Boolean(noBase),
});
const speedHit = (range) => range.noBase || range.override || range.files.length > 0;
function speedReason(range) {
  if (range.noBase) {
    return `${SPEED_PREFIX}cannot be checked without a base ref (origin/main, origin/master, main or master). Run the quality-check skill in the normal mode.`;
  }
  const items = [...new Set(range.files), ...(range.override ? ['Quality Gate Overrides / mutation_budget_minutes'] : [])];
  const shown = items.slice(0, MAX_LISTED_FILES).join(', ');
  const more = items.length > MAX_LISTED_FILES ? ` (+${items.length - MAX_LISTED_FILES} more)` : '';
  const against = range.base ? ` Compared with ${range.base}.` : '';
  return `${SPEED_PREFIX}cannot take in harness changes (gate control plane, harness config, gate parameters): ${shown}${more}.${against} Run the quality-check skill in the normal mode.`;
}

const NEED_FLAG = 'Quality check not passed. Run the quality-check skill before merging into main.';
const STALE = 'Code changed after the last quality check. Re-run the quality-check skill before merging into main.';
const splitReason = (mover) => `Split this into separate commands: in one call with git ${mover}, the gate cannot tell which branch or commit the push/merge acts on. Run the git ${mover} command first, then the push/merge on its own.`;
const COMMIT_PUSH = 'Split this into separate commands: git commit and a push to main/master in one call are refused, because the push to the trunk needs a passing quality check on the new commit, and that commit does not exist until git commit has run. Run git commit on its own, run the quality-check skill, then push.';
const FORCE = 'Force, delete, --all, --branches and --mirror pushes are never allowed here. Push a plain refspec after a quality check; to update your own feature branch after a rebase, use `git push --force-with-lease` from that branch.';
const FORCE_TRUNK = 'Force, delete, --all, --branches and --mirror pushes to main/master are always refused, with or without a quality check: they rewrite or delete trunk history that others have already pulled. Push a branch and merge it through a pull request instead.';
const ONE_OPERATION = 'Run one gated operation per command: split the merge, pull and push apart.';
// H-11 / H-13 / H-19.
const ONE_SOURCE = 'Merge or rebase one branch at a time on main/master (no --onto): run `git merge <branch>` with a single source.';
const pullSource = (trunk) => `On ${trunk}, a \`git pull\` from another branch brings in commits the gate cannot check. Run \`git fetch\`, then \`git merge <remote>/<branch>\` once the quality-check skill has passed on that branch - or use one of the sync forms (\`git pull\`, \`git pull origin ${trunk}\`).`;
const diverged = (trunk, ref) => `${trunk} has commits that ${ref} does not have, so the result would not be the commit the quality check ran on. Merge ${trunk} into the branch (or rebase it onto ${trunk}), re-run the quality-check skill there, then integrate.`;
// D9 (3.4.3): the remote-less hint follows whether origin - the remote the
// pull request hints name - has a remote-tracking ref of the trunk
// (`refs/remotes/origin/<trunk>`), not whether any remote exists: another
// remote's `<remote>/<trunk>` (a publishing, deploy or backup remote) does not
// count. Reason text only; no verdict reads it. A ctx without `trunkTracked`
// (a test stub) falls back to `hasRemote`.
const untrackedTrunk = (ctx, trunk) => (typeof ctx.trunkTracked === 'function'
  ? ctx.trunkTracked(String(trunk)) === false
  : ctx.hasRemote === false);
const integrateReason = (trunk, ref, noRemote) => `The quality-check flag here does not cover ${ref}: the flag must name the commit that ${trunk} receives. Run the quality-check skill on ${ref} in this checkout, then integrate it.${noRemote ? ` From a separate worktree of the branch, run \`git push . HEAD:${trunk}\` there instead (if git push cannot be used, merge in the worktree that has the flag; see the branch-workflow skill).` : ''}`;
const TRUNK_NEVER = 'Deleting main/master or force-fetching into it is never allowed here. Integrate a branch with `git merge`, a pull request, or - without a remote - `git push . HEAD:main` from the checked branch.';
const FETCH_INTO_TRUNK = 'A fetch into main/master from another remote branch cannot be checked here. Fetch the branch, run the quality-check skill on it, then integrate it (`git merge`, a pull request, or `git push . HEAD:main`).';
const otherRepo = (repo, origin) => `This gh call names another repository (${repo}) than this checkout's origin (${origin || 'none'}), so this checkout's quality-check flag says nothing about it. Run it from that repository's own directory, without -R / --repo, after its quality check.`;
const PR_HINT = ' - or push the feature branch (`git push -u origin HEAD`) and open a pull request (`gh pr create`) instead of merging here (if origin takes no pull requests - a bare backup, for example - use the remote-less integration of the branch-workflow skill instead).';
// #199-6: a flag made on a main checkout names main, not the pull request. The
// verdict is unchanged; only the reason says where the flag belongs.
const PR_MERGE_HINT = " Make the flag in the worktree of the pull request's branch: run the quality-check skill there and run gh pr merge from it. Do not make the flag on a main checkout.";
const PUSH_TARGET = 'This push has no refspec, and its push target (@{push}) is main/master. ';
// 3.4.3: when origin has no remote-tracking trunk there is no pull request
// route the hint could name, so it names the local integration instead.
const noPrRoute = (trunk) => ` - origin has no remote-tracking ${trunk} (another remote's <remote>/${trunk} does not count), so integrate locally: re-run the quality-check skill in this worktree, then run \`git push . HEAD:${trunk}\` (if git push cannot be used, the merge in this worktree from the branch-workflow skill).`;
// No pull request route at all: origin has neither `origin/main` nor
// `origin/master` (a repository whose trunk is master still has one when
// origin/master exists, whatever the push names). Reason text only.
const noPrRouteHere = (ctx) => Boolean(ctx) && untrackedTrunk(ctx, 'main') && untrackedTrunk(ctx, 'master');
// L4: the trunk-push refusals that recommend a pull request say instead how to
// integrate locally when there is no pull request route.
const FORCE_TRUNK_LOCAL = (trunk) => `Force, delete, --all, --branches and --mirror pushes to main/master are always refused, with or without a quality check: they rewrite or delete trunk history. origin has no remote-tracking ${trunk} (another remote's <remote>/${trunk} does not count), so integrate locally: integrate a branch with \`git push . HEAD:${trunk}\` from its own worktree after the quality-check skill (see the branch-workflow skill).`;
function localizeForceTrunk(verdict, cands, ctx) {
  if (!verdict || verdict.reason !== FORCE_TRUNK || !noPrRouteHere(ctx)) return verdict;
  const cand = cands.find((c) => c.kind === 'push' && c.toTrunk) || cands.find((c) => c.kind === 'push');
  return { ...verdict, reason: FORCE_TRUNK_LOCAL(cand ? pushTrunk(cand, ctx) : 'main') };
}
// The trunk a push candidate writes: the first main/master refspec, else the
// @{push} target, else main.
function pushTrunk(cand, ctx) {
  for (const i of cand.mainSpecs || []) {
    const dst = cand.inv.facts.words[i].dst;
    if (dst) return dst.replace(/^\+/, '').replace(/^(refs\/)?heads\//, '').toLowerCase();
  }
  const target = guard.pushTargetRe.exec(ctx.pushTarget || '');
  return target ? target[1].toLowerCase() : 'main';
}
// H-49: a harness-only diff that is not exempt only because of the override
// strings says so, instead of reading like an ordinary code change.
const overrideReason = (files) => `Quality Gate Overrides / mutation_budget_minutes changed in ${gateConfigFiles(files).join(', ')}: such a change is not harness-exempt. Run the quality-check skill before merging into main.`;
const overrideOnly = (diff, config = NO_GATE_CONFIG) => diff.overrideChanged && diff.files.every((f) => isHarness(f, config));
// H-49: a pull or merge on the trunk that is close to a sync form names the
// exact forms that need no flag.
function needFlagReason(a, branch) {
  const c = a.cands[0];
  if (c.kind !== 'git' || (c.sub !== 'pull' && c.sub !== 'merge') || !isMainBranch(branch)) return NEED_FLAG;
  const trunk = String(branch).toLowerCase();
  return `${NEED_FLAG} To sync ${trunk} without a flag, run exactly \`git pull\`, \`git pull origin ${trunk}\` or \`git merge origin/${trunk}\` (optionally with --ff-only), or \`git pull --rebase\` with no local commits ahead of origin/${trunk}, as the whole command (optionally after \`git checkout ${trunk} &&\` and before \`&& git branch -d <branch>\`).`;
}

// Rule 3's closed set of sync forms, parameterized by the trunk the session is
// actually on: on `master`, `git pull origin master` and
// `git merge origin/master` are the sync forms and `git pull origin main` is
// an ordinary gated operation. Exact word sequences only: a global option, an
// extra flag or a different remote needs a flag. The merge form also needs
// `origin/<trunk>` to BE the remote-tracking ref: a local tag or branch of
// that name is what git would merge instead, and a ctx that cannot say is no
// exemption. `git pull --rebase` is a sync form only while the local trunk has
// no commit origin's lacks (then the rebase is a fast-forward).
const syncForms = (trunk) => [
  ['pull'], ['pull', 'origin', trunk], ['merge', `origin/${trunk}`],
  ['pull', '--ff-only'], ['pull', '--ff-only', 'origin', trunk], ['merge', '--ff-only', `origin/${trunk}`],
  ['pull', '--rebase'],
];
// Only inside a `sync` plan (see `deferralPlan`): nothing else in the command
// can create a ref named `origin/<trunk>` or re-point `origin` after this
// check has read them.
function isSyncForm(seg, branch, ctx) {
  const w = seg.words;
  if (w.length < 2 || w[0].toLowerCase() !== 'git') return false;
  const trunk = String(branch).toLowerCase();
  const rest = [w[1].toLowerCase(), ...w.slice(2)];
  const form = syncForms(trunk).find((f) => sameWords(f, rest));
  if (!form) return false;
  if (form[1] === '--rebase') return typeof ctx.localAhead === 'function' && ctx.localAhead(trunk) === 0;
  if (form[0] !== 'merge') return true;
  const source = form[form.length - 1];
  return typeof ctx.fullRef === 'function' && ctx.fullRef(source) === `refs/remotes/origin/${trunk}`;
}

// Rule 2, items 1-5: no ctx is touched. `commandMover` is the whole command's
// HEAD mover, computed once by the caller; the movers of a `plan` (see
// `deferralPlan`) are judged with the branch in `contextRules` instead.
function staticRules(a, commandMover, plan, commandInvocations = []) {
  if (a.cands.length === 0) return null;
  for (const c of a.cands) {
    if (c.kind === 'write' && c.never) return deny('2', TRUNK_NEVER);
    if (c.kind !== 'push') continue;
    if ((c.neverExempt || c.hard) && !c.lease) return deny('2', c.toTrunk ? FORCE_TRUNK : FORCE);
    if (c.matching) {
      return deny('2', 'A push that writes every matching branch (a `:` refspec or one with no destination) is never allowed here. Push one branch with an explicit refspec, from that branch.');
    }
  }
  const mover = moverOf(a.invocations, 'line') || commandMover
    || (a.cands.some((c) => !c.mainOnly) ? gatedSyncMoverOutsideLine(commandInvocations, a.line) : null);
  if (mover && !(plan && plan.kind)) {
    return deny('2', mover === 'commit' && a.cands.some((c) => c.kind === 'push') ? COMMIT_PUSH : splitReason(mover));
  }
  if (a.expansion) {
    return deny('2', 'Write refs without shell expansion (no %VAR% word and no word starting with ~).');
  }
  if (a.cands.length > 1 && !(plan && plan.multiOk)) return deny('2', ONE_OPERATION);
  return null;
}

// Rule 2 item 6: `<x>:main` from something that is not this branch. The
// candidate carries word indices, so the words themselves are read back from
// the segment facts here.
function reverseRefspec(gated, branch, ctx) {
  for (const c of gated) {
    if (!c.mainSpecs) continue;
    const facts = c.inv.facts.words;
    for (const i of c.mainSpecs) {
      const { src: written, dst } = facts[i];
      // `main` alone is `main:main`: it pushes the LOCAL main, which the flag
      // on this branch does not cover unless this branch is main.
      const src = written === null ? dst : written;
      // `HEAD` and `@` both name the current branch, in any case spelling.
      if (UPSTREAM_REFS.has(src.toLowerCase())) continue;
      if (src.replace(/^\+/, '').replace(/^(refs\/)?heads\//, '') === branch) continue;
      const trunk = dst.replace(/^\+/, '').replace(/^(refs\/)?heads\//, '').toLowerCase();
      const route = noPrRouteHere(ctx)
        ? `Check out that branch and integrate it from its own worktree with \`git push . HEAD:${trunk}\` after the quality-check skill (origin has no remote-tracking ${trunk}, so integrate locally).`
        : 'Check out that branch and push from it, or push this branch with `git push -u origin HEAD`.';
      return deny('2', `Push from the branch itself: ${src}:${dst} pushes a branch other than the current one; only HEAD or the current branch can be pushed to the trunk here. ${route}`);
    }
  }
  return null;
}

// Rule 4: a non-empty `origin/main...HEAD` diff made up entirely of harness
// files, with no control-plane file and no override string in it.
function rule4Exempt(base, baseControl, config = NO_GATE_CONFIG) {
  return base.files.length > 0 && base.files.every((f) => isHarness(f, config))
    && !base.overrideChanged && baseControl.length === 0;
}

// Rule 3: the flag. `noFlag` is the reason to give when there is none. The
// flag is checked against HEAD, or - with `tip` (a sha) - against the commit
// a merge, rebase or trunk rewrite brings into the trunk (H-11); `stale` is
// then the reason for a flag that does not cover it. `range`: the harness
// changes in the range the trunk takes in (the gained range of a trunk move,
// or the base diff - `speedRange`); a speed-mode flag never covers them,
// even on HEAD itself (3.6.0, #213).
// `strict` (3.7.1, D2): the call reaches a declared protected branch (P), where a harness-only diff since the flag
// is not let through - anything committed after the check needs a new one there.
function rule3Flag(ctx, noFlag, tip = null, stale = STALE, range = speedRange([], false), strict = false) {
  const flag = ctx.flag;
  if (!flag) return deny('3', noFlag);
  if (flag.mode === 'speed' && speedHit(range)) return deny('3', speedReason(range));
  const head = tip || ctx.head;
  if (!head) {
    return deny('5', 'Cannot verify HEAD. Re-run the quality-check skill.');
  }
  // `flag.commit` is lower-cased once, where the flag is read.
  if (head.startsWith(flag.commit)) return allow();

  const ancestor = tip ? ctx.ancestor(flag.commit, tip) : ctx.isAncestor;
  if (ancestor === null) {
    return deny('5', 'Cannot verify the commit the quality check ran on. Re-run the quality-check skill.');
  }
  if (!ancestor) return deny('3', stale);

  const since = tip ? ctx.diffRange(`${flag.commit}..${tip}`) : ctx.diffSinceFlag;
  if (since === null) {
    return deny('5', 'Cannot verify what changed since the last quality check. Re-run the quality-check skill.');
  }
  if (since.files.length === 0) return allow();
  const config = configOf(ctx);
  const hits = controlHits(since.files, config);
  if (hits.length > 0) return deny('3', controlReason(hits));
  if (!strict && since.files.every((f) => isHarness(f, config)) && !since.overrideChanged) return allow();
  return deny('3', overrideOnly(since, config) ? overrideReason(since.files) : stale);
}

// H-11 / H-13: the trunk `trunk` moves to `ref` (a merge or rebase on it, or a
// rewrite of its ref). Allowed when that is a sync with origin's trunk, a
// no-op or a rewind, or a fast-forward whose new commits are harness files
// only or are covered by the flag - the flag is bound to `ref`, not to HEAD,
// so a flag left from an earlier run does not let another branch in.
// `reasons`: `{ noFlag, stale }`.
function judgeTrunkMove(ctx, trunk, ref, reasons) {
  const cannot = (what) => deny('5', `Cannot verify ${what}. Re-run the command after checking the repository state.`);
  const target = ctx.resolveCommit(ref);
  if (!target) return cannot(`the commit \`${ref}\` names`);
  const t = String(trunk);
  if (target === ctx.resolveCommit(`refs/remotes/origin/${t.toLowerCase()}`)) return allow();
  const tip = ctx.resolveCommit(`refs/heads/${t}`);
  if (!tip) return cannot(`the current ${t}`);
  const contained = tip === target || ctx.ancestor(target, tip);
  if (contained === null) return cannot(`whether ${t} already holds \`${ref}\``);
  if (contained) return allow();
  const ff = ctx.ancestor(tip, target);
  if (ff === null) return cannot(`whether ${t} can fast-forward to \`${ref}\``);
  if (!ff) return deny('3', diverged(t, ref));
  const gained = ctx.diffRange(`${tip}..${target}`);
  if (gained === null) return cannot(`what \`${ref}\` adds to ${t}`);
  const config = configOf(ctx);
  const hits = controlHits(gained.files, config);
  // 3.7.1 (D2): on a declared protected branch neither exemption applies - but on the product's own trunk (3.12.0).
  const strict = isExtraProtected(t) && !isProductTrunk(t, ctx);
  if (!strict && hits.length === 0 && !gained.overrideChanged && gained.files.every((f) => isHarness(f, config))) return allow(); // Rule 4.
  if (!strict && gained.releaseOnly === true) return allow(); // 3.7.0 (#217): a release-please release diff
  let noFlag = reasons.noFlag;
  if (hits.length > 0) noFlag = controlReason(hits);
  else if (overrideOnly(gained, config)) noFlag = overrideReason(gained.files);
  return rule3Flag(ctx, noFlag, target, reasons.stale, speedRange(gained.files, gained.overrideChanged, false, config), strict);
}

// The source a `git merge` / `git rebase` / `git pull` on the trunk brings in
// (H-11): `{ ref }`, `{ head: true }` when none is written or it is origin's
// trunk (judged against HEAD), or `{ deny }`.
const SOURCE_VALUE_OPTS = new Set([
  '-m', '-F', '-s', '-X', '--message', '--file', '--strategy', '--strategy-option', '--into-name', '--cleanup',
]);
function integrationSource(cand, trunk) {
  const { pos, opts } = positionalsOf(cand.inv, SOURCE_VALUE_OPTS);
  if (cand.sub === 'pull') {
    const t = String(trunk).toLowerCase();
    if (pos.length === 0 || (pos[0] === 'origin' && (pos.length === 1 || (pos.length === 2 && pos[1].toLowerCase() === t)))) return { head: true };
    return { deny: deny('2', pullSource(t)) };
  }
  if (opts.some((o) => o === '--onto' || o.startsWith('--onto='))) return { deny: deny('2', ONE_SOURCE) };
  if (pos.length === 0) return { head: true };
  if (pos.length > 1) return { deny: deny('2', ONE_SOURCE) };
  return { ref: pos[0] };
}

// The branch name a refspec destination writes.
const refBranch = (ref) => ref.replace(/^\+/, '').replace(/^refs\/heads\//i, '').replace(/^heads\//i, '');
// The branch of T a refspec-less push off T lands on through `@{push}`, or null (H-19(d)).
function pushTargetBranch(ctx, plan) {
  if (plan && plan.branch) return null;
  const m = guard.pushTargetRe.exec(ctx.pushTarget || '');
  return m ? m[1] : null;
}
// 3.12.0 (#286): the product's trunk when it is not main / master - the branch origin/HEAD names, when it is declared in
// P. null otherwise (and in a test stub without `defaultBranch`): every decision is then the 3.11.1 one.
function productTrunk(ctx) {
  if (guard.extra.length === 0) return null;
  const branch = ctx.defaultBranch;
  return branch && isExtraProtected(branch) ? branch : null;
}
function isProductTrunk(name, ctx) {
  const trunk = productTrunk(ctx);
  return trunk !== null && String(name || '').toLowerCase() === trunk.toLowerCase();
}
// The product's trunk when the candidate lands there and nowhere else of T: it is then judged on `origin/<it>...HEAD`,
// with main's exemptions. `gh pr merge` does not say where it lands: the trunk, where pull requests go - but not when it
// is run ON the trunk, whose own pull request can only go elsewhere (main).
function landsOnProductTrunk(cand, branch, ctx, plan) {
  const trunk = productTrunk(ctx);
  if (!trunk) return null;
  const is = (name) => String(name || '').toLowerCase() === trunk.toLowerCase();
  if (cand.kind === 'gh') return is(branch) ? null : trunk;
  if (cand.kind === 'git') return is(branch) ? trunk : null;
  if (cand.kind !== 'push' || cand.toBase || !cand.written) return null;
  const reached = [...cand.extras];
  if (cand.upstream) {
    const target = isMainBranch(branch) ? branch : pushTargetBranch(ctx, plan);
    if (target !== null) reached.push(target);
  }
  return reached.length > 0 && reached.every(is) ? trunk : null;
}
// 3.7.1 (D2): whether a gated candidate reaches a declared protected branch (P) - then the exemptions of main's
// route (rules 4 / 4b, the harness-only diff since the flag) do not apply to it.
function reachesExtra(cand, branch, ctx, plan) {
  if (cand.kind === 'git') return isExtraProtected(branch);
  if (cand.kind === 'write') return isExtraProtected(cand.trunk);
  if (cand.kind !== 'push') return false;
  if (cand.toExtra) return true;
  if (!cand.upstream) return false;
  return isMainBranch(branch) ? isExtraProtected(branch) : isExtraProtected(pushTargetBranch(ctx, plan));
}
// 3.7.1 (D2, from an adopter's former gate): a push whose every branch of T is a P, and whose every source tip adds
// nothing to `origin/<trunk>` (`ctx.mainPassed`), needs no flag - main to release, once main had its check. A push
// that reaches main / master too is judged as usual. 3.12.0: the same from the product's trunk (develop to release),
// but not to that trunk itself.
function mainPassedPush(cand, branch, ctx, plan) {
  if (typeof ctx.mainPassed !== 'function' || cand.toBase) return false;
  const facts = cand.inv.facts.words;
  const own = productTrunk(ctx);
  let toOwn = cand.extras.some((name) => isProductTrunk(name, ctx));
  const sources = [];
  for (const i of cand.mainSpecs) {
    const { src: written, dst } = facts[i];
    if (!isExtraProtected(refBranch(dst))) return false;
    const src = (written === null ? dst : written).replace(/^\+/, '');
    sources.push(UPSTREAM_REFS.has(src.toLowerCase()) ? 'HEAD' : src);
  }
  if (cand.upstream) {
    const target = isMainBranch(branch) ? branch : pushTargetBranch(ctx, plan);
    if (target !== null) {
      if (!isExtraProtected(target)) return false;
      if (isProductTrunk(target, ctx)) toOwn = true;
      sources.push('HEAD');
    }
  }
  const passed = (trunk) => sources.every((src) => ctx.mainPassed(src, trunk) === true);
  return sources.length > 0 && (passed(null) || (own !== null && !toOwn && passed(own)));
}

// Everything that needs ctx. Always returns a decision. `plan` is the
// command's `deferralPlan` (null when it is not one).
function contextRules(a, ctx, plan = null, commandInvocations = []) {
  // A plan that switches branch judges its calls on the branch it switches
  // to, without reading the current one.
  const branch = plan && plan.branch ? plan.branch : ctx.branch;
  if (!branch) {
    // Includes a detached HEAD: an unresolved branch with a candidate blocks.
    return deny('5', 'Cannot verify the current branch. Check out a branch, then re-run the command.');
  }
  // H-19(d): a refspec-less push off the trunk still lands on the trunk when
  // the branch's push target is one (an upstream set to origin/main).
  const toTrunk = (c) => c.kind === 'push' && c.omittedRefspec && pushTargetBranch(ctx, plan) !== null;
  const gated = a.cands.filter((c) => !c.mainOnly || isMainBranch(branch) || toTrunk(c));
  if (gated.length === 0) return allow();
  // 3.7.0 (C3h): the product's gate configuration is read for every gated call; one that cannot be read blocks.
  const config = ctx.gateConfig;
  if (config && config.error) return deny('5', configBroken(config.error));
  if (gated.length > 1) return deny('2', ONE_OPERATION);
  const cand = gated[0];
  // A trunk-only candidate gated here (on the trunk, or @{push} on it), with a merge / pull / rebase on another line.
  if (cand.mainOnly && !(plan && plan.kind)) {
    const m = gatedSyncMoverOutsideLine(commandInvocations, a.line);
    if (m) return deny('2', splitReason(m));
  }
  if (cand.kind === 'push' && cand.hard) return localizeForceTrunk(deny('2', FORCE_TRUNK), [cand], ctx);
  if (cand.kind === 'gh' && cand.repo !== null) {
    // H-19(a): another repository's PR is judged in that repository.
    const origin = ctx.originRepo;
    if (!origin || repoName(cand.repo) !== origin) return deny('2', otherRepo(cand.repo, origin));
  }
  const kind = plan ? plan.kind : null;
  if (kind === 'commit') return deny('2', COMMIT_PUSH);
  if (kind === 'newBranch') return deny('2', splitReason('checkout')); // Its branch is never a trunk.
  if (kind === 'fetch') {
    // On the trunk only the daily trunk sync: a plain fetch, then a merge
    // whose source really is the remote-tracking ref - a local tag or branch
    // named `origin/<trunk>` is what git would merge instead, and a ctx that
    // cannot answer is no exemption - or a rebase, judged by the flag below.
    const sync = plan.trunkSync;
    if (!sync) return deny('2', splitReason('fetch'));
    if (sync.sub === 'merge') {
      const trunk = String(branch).toLowerCase();
      const target = syncTarget(a.cands[0]);
      const ok = target !== null && target.trunk.toLowerCase() === trunk && sync.trunks.every((t) => t.toLowerCase() === trunk)
        && typeof ctx.fullRef === 'function' && ctx.fullRef(target.source) === `refs/remotes/origin/${trunk}`;
      return ok ? allow() : deny('2', splitReason('fetch'));
    }
  }

  // 3.7.1 (D2): content main already has goes to a declared protected branch without a flag - checked before rule 2
  // item 6, so `git push origin origin/main:release` is this route too.
  if (cand.kind === 'push' && mainPassedPush(cand, branch, ctx, plan)) return allow();
  const reverse = reverseRefspec(gated, branch, ctx); // Rule 2 item 6, ahead of every exemption.
  if (reverse) return reverse;

  if (kind === 'sync') {
    if (isSyncForm(plan.seg, branch, ctx)) return allow(); // Rule 3, sync form.
    if (plan.mover) return deny('2', splitReason(plan.mover));
  }

  // H-11 / H-13: the flag is bound to the commit the trunk receives. A ctx
  // without `resolveCommit` (a test stub) judges the flag against HEAD.
  const resolves = typeof ctx.resolveCommit === 'function';
  if (cand.kind === 'write') {
    if (cand.ref === undefined) return cand.sameName ? allow() : deny('2', FETCH_INTO_TRUNK);
    const why = integrateReason(cand.trunk, cand.ref, untrackedTrunk(ctx, cand.trunk));
    return resolves ? judgeTrunkMove(ctx, cand.trunk, cand.ref, { noFlag: why, stale: why }) : rule3Flag(ctx, why, null, STALE, undefined, isExtraProtected(cand.trunk) && !isProductTrunk(cand.trunk, ctx));
  }
  if (cand.kind === 'git') {
    const source = integrationSource(cand, branch);
    if (source.deny) return source.deny;
    // 3.7.1 (D2): on a declared protected branch, `git merge <rev>` of a commit origin's trunk holds, while the
    // branch adds nothing to it, needs no flag (release takes in main). 3.12.0: or the product's trunk, on another P.
    if (cand.sub === 'merge' && source.ref !== undefined && isExtraProtected(branch)
      && typeof ctx.mergePassed === 'function' && (ctx.mergePassed(source.ref) === true
        || (productTrunk(ctx) !== null && !isProductTrunk(branch, ctx) && ctx.mergePassed(source.ref, productTrunk(ctx)) === true))) return allow();
    if (source.ref !== undefined && resolves) {
      const why = integrateReason(branch, source.ref, untrackedTrunk(ctx, branch));
      const noFlag = syncSource(source.ref) ? needFlagReason(a, branch) : why;
      return judgeTrunkMove(ctx, branch, source.ref, { noFlag, stale: why });
    }
  }

  // 3.12.0 (#286): what lands on the product's trunk is compared with that trunk.
  const own = landsOnProductTrunk(cand, branch, ctx, plan);
  const base = own ? ctx.diffRange(`refs/remotes/origin/${own}...HEAD`) : ctx.diffSinceBase;
  if (base === null) {
    return deny('5', `Cannot verify what changed since the base ref (${own ? `origin/${own}` : 'origin/main, or main without a remote'}). Re-run the quality-check skill.`);
  }
  const baseControl = controlHits(base.files, configOf(ctx));
  // 3.7.1 (D2): on a declared protected branch neither exemption applies (only the trunk's route has them).
  const strict = !own && reachesExtra(cand, branch, ctx, plan);
  if (!strict && rule4Exempt(base, baseControl, configOf(ctx))) return allow();
  if (!strict && base.releaseOnly === true) return allow(); // 3.7.0 (#217): a release-please release diff
  let noFlag = needFlagReason(a, branch);
  if (baseControl.length > 0) noFlag = controlReason(baseControl);
  else if (overrideOnly(base, configOf(ctx))) noFlag = overrideReason(base.files);
  const range = { ...speedRange(base.files, base.overrideChanged, base.noBase, configOf(ctx)), ...(own ? { base: `origin/${own}` } : {}) };
  const verdict = rule3Flag(ctx, noFlag, null, STALE, cand.kind === 'gh' && !own ? namedRange(ctx, range) : range, strict);
  // The pull-request routes below would meet the same refusal: no hint.
  if (verdict.decision === 'block' && verdict.reason.startsWith(SPEED_PREFIX)) return verdict;
  if (cand.kind === 'gh' && verdict.decision === 'block' && verdict.rule === '3') {
    return { ...verdict, reason: `${verdict.reason}${PR_MERGE_HINT}` };
  }
  // A trunk push from a feature branch can go through a pull request instead
  // (`gh pr merge` already has one).
  const offTrunk = cand.kind === 'push' && !isMainBranch(branch);
  if (verdict.decision !== 'block' || verdict.rule !== '3' || !offTrunk) return verdict;
  const prefix = cand.kind === 'push' && cand.mainOnly ? PUSH_TARGET : '';
  const trunk = pushTrunk(cand, ctx);
  const hint = noPrRouteHere(ctx) ? noPrRoute(trunk) : PR_HINT;
  return { ...verdict, reason: `${prefix}${verdict.reason.replace(/\.$/, '')}${hint}` };
}

// 3.11.1 (#279): a refusal of a speed-mode flag for a pull request says what it was compared with, where the repository's
// default branch is not main / master but the comparison is (not declared, or run on that branch).
function namedRange(ctx, range) {
  if (range.noBase || !speedHit(range) || !ctx.flag || ctx.flag.mode !== 'speed') return range;
  const branch = ctx.defaultBranch;
  return !branch || BASE_TRUNKS.includes(branch.toLowerCase()) ? range : { ...range, base: 'main / master' };
}

// A command line the classifier will not read (over the byte budget, or a
// classifier exception) is judged on its gate words alone. Stripping quotes
// cannot undo an EXPANSION (`$'\x70'ush` is `push`, `${x}ush` may be
// anything), so a text still holding one of the expansion characters blocks
// whether or not a gate word is left visible.
const TOO_LONG = 'Command line too long to classify. Split the gated git/gh call into its own command.';
const UNCLASSIFIABLE = 'This command line could not be classified. Run the git/gh call as a single plain command.';
const EXPANDED = 'A shell expansion ($, backtick, brace or %) in a command line that cannot be classified could spell anything. Run the git/gh call as a single plain command without expansions.';
const UNREADABLE_COMMAND = 'This shell call carries no readable command (tool_input.command is missing or not a string), so the quality gate cannot check it. Run the command as a plain command string.';
const HUGE_PAYLOAD = 'The hook payload is too large to read, so this command cannot be checked. Run the git/gh call as a single plain command.';
const EXPAND_CHARS_RE = /[$`{}%]/;
function gateWordFallback(text, reason) {
  if (gateWordIn(text)) return deny('2', reason);
  if (EXPAND_CHARS_RE.test(text)) return deny('2', EXPANDED);
  return allow();
}

// --------------------------------------------------------------------------
// Always refused: a PowerShell script the gate cannot read (H-52)
// --------------------------------------------------------------------------
// See ALWAYS REFUSED in the header: one reading of the text, nothing parsed.
const UNREADABLE_PS = 'An encoded or stdin PowerShell script cannot be read by the quality gate, so it is refused whether or not it pushes or merges. Run the script as plain text instead (`pwsh -File <script>.ps1` or `pwsh -Command "<script>"`). If the command only mentions these parameters (a search term, a message), rerun it without them.';
const PS_WORD_RE = /(?:^|[\\/])(?:powershell|pwsh)(?:\.exe)?$/;
const PS_PARAM_RE = /^(?:--?|\/)([a-z]+)$/;
const PS_SEPARATOR_RE = /^[;&|()\n]$/;

function alwaysDeny(text) {
  const words = text.toLowerCase().replace(/[\\`^]\r?\n/g, '').replace(/["']/g, '')
    .match(/[;&|()\n]|[^\s;&|()]+/g) || [];
  let ps = false; // A PowerShell word earlier in this command.
  for (let i = 0; i < words.length; i++) {
    if (PS_WORD_RE.test(words[i])) {
      ps = true;
    } else if (PS_SEPARATOR_RE.test(words[i])) {
      ps = false;
    } else if (ps) {
      const m = PS_PARAM_RE.exec(words[i]);
      if (!m) continue;
      const name = m[1];
      if (name === 'ec' || 'encodedcommand'.startsWith(name)) return deny('2', UNREADABLE_PS);
      if ((name === 'command' || name === 'c') && words[i + 1] === '-') return deny('2', UNREADABLE_PS);
    }
  }
  return null;
}

// --------------------------------------------------------------------------
// Everyday forms that need not be refused
// --------------------------------------------------------------------------
// Output plumbing at the very END of the whole command is dropped before the
// command is parsed: a last pipe into `tail` / `head` (`-5`, `-n 5`) or
// `Select-Object -Last|-First <n>`, and before it any number of ` 2>&1`,
// ` >/dev/null`, ` 2> /dev/null` and the like, each after a blank. Exactly
// these, nowhere else. Each pattern is tried on a short window at the end, so
// a long run of blanks costs linear time.
const TRAILING_PIPE_RE = /[ \t]*\|[ \t]*(?:(?:tail|head)[ \t]+-(?:n[ \t]*)?|select-object[ \t]+-(?:last|first)[ \t]+)[1-9][0-9]{0,5}$/i;
const TRAILING_REDIRECT_RE = /[ \t](?:2>&1|[12]?>[ \t]*\/dev\/null)$/;
const TRAILING_WINDOW = 64;
function stripTrailingOutput(text) {
  let body = text.trimEnd();
  const cut = (re) => {
    const m = re.exec(body.slice(-TRAILING_WINDOW));
    if (m) body = body.slice(0, body.length - m[0].length).trimEnd();
    return m !== null;
  };
  cut(TRAILING_PIPE_RE);
  while (cut(TRAILING_REDIRECT_RE));
  return body;
}

// A gate word in data (#263). Recognize the WHOLE command, never replace
// pieces of it or add rg / Get-Content to the simple-command grammar. Read
// only fixed arguments: no substitutions, mixed quotes, escaped delimiters,
// script blocks, stop-parsing token or user-selected commands (rg --pre).
// A backslash inside a word covers Windows paths and regexes such as
// problems\.push. At the start it could hide an option, and at the end it
// could escape the next delimiter in a POSIX shell.
const READ_HEAD_RE = /^[ \t]*(rg(?:\.exe)?|Get-Content)[ \t]+/i;
const READ_ARG_RE = /(?:([\p{L}\p{M}\p{N}_.:/\\+-]+)|'([^']+)'|"([^"]+)")(?=[ \t|]|$)[ \t]*/uy;
const STATIC_TEXT_RE = /^[\p{L}\p{M}\p{N}_.:/\\+?*=[\](){}, |\-]+$/u;
const READ_PATH_RE = /^(?:[A-Za-z]:[\\/])?[\p{L}\p{N}_./][\p{L}\p{M}\p{N}_.+/\\ -]*$/u;
const SELECT_STRING_RE = /\|[ \t]*Select-String[ \t]+(?:'([^']+)'|"([^"]+)")$/iy;
const RG_FLAGS = new Set(['-n', '--line-number', '-F', '--fixed-strings', '-i', '--ignore-case', '-S', '--smart-case', '-s', '--case-sensitive']);

function literalRead(text) {
  const head = READ_HEAD_RE.exec(text);
  if (!head || GIT_GH_WORD_RE.test(text)) return false;
  const search = head[1].toLowerCase() !== 'get-content';
  const args = [];
  let i = head[0].length;
  while (i < text.length && text[i] !== '|') {
    READ_ARG_RE.lastIndex = i;
    const m = READ_ARG_RE.exec(text);
    if (!m) return false;
    const value = m[1] || m[2] || m[3];
    if (!STATIC_TEXT_RE.test(value) || value.startsWith('\\') || value.endsWith('\\')) return false;
    args.push(value);
    i = READ_ARG_RE.lastIndex;
  }
  if (search) {
    if (i !== text.length) return false;
    let n = 0;
    while (RG_FLAGS.has(args[n])) n++;
    if (args[n] === '--') n++;
    return n < args.length && !args[n].startsWith('-') && args.slice(n + 1).every((arg) => READ_PATH_RE.test(arg));
  }
  // Get-Content, one file, optionally piped through a quoted Select-String
  // pattern before the final output formatting handled by stripTrailingOutput.
  if (i !== text.length) {
    SELECT_STRING_RE.lastIndex = i;
    const filter = SELECT_STRING_RE.exec(text);
    if (!filter || !STATIC_TEXT_RE.test(filter[1] || filter[2]) || (filter[1] || filter[2]).endsWith('\\')) return false;
  }
  let file = false;
  for (let n = 0; n < args.length; n++) {
    const arg = args[n].toLowerCase();
    if (arg === '-raw') continue;
    if (arg === '-encoding' && /^utf-?8$/i.test(args[n + 1])) { n++; continue; }
    if (arg === '-path' || arg === '-literalpath') n++;
    if (file || n >= args.length || !READ_PATH_RE.test(args[n])) return false;
    file = true;
  }
  return file;
}

// The only variable is the assignment target. Codex can label PowerShell
// as Bash. For that label accept only a literal member call in the source
// text, with no shell or git/gh operation. Never infer a different shell
// for other commands. An unknown shell gets no assignment exception.
const ASSIGNMENT_RE = /^[ \t]*\$[A-Za-z_][A-Za-z_0-9]*[ \t]*=[ \t]*'([^']+)'[ \t]*(?:\r?\n)?$/;
const MEMBER_CALL_RE = /^[A-Za-z_][A-Za-z_0-9]*(?:\.[A-Za-z_][A-Za-z_0-9]*)+\([A-Za-z_0-9,:= .{}]*\)$/;
function literalAssignment(text) {
  const m = ASSIGNMENT_RE.exec(text);
  if (!m || GIT_GH_WORD_RE.test(text)) return false;
  return (reading === 'powershell' && STATIC_TEXT_RE.test(m[1])) || (reading === 'posix' && MEMBER_CALL_RE.test(m[1]));
}

// PowerShell 5.1 has no `&&`; `A; if ($?) { B }` is how it is written there,
// and it runs B exactly when A succeeded. Read as PowerShell, that exact
// shape - B one command with no braces, `;`, `&`, `|`, `$`, backtick or line
// break, and no `else` after it - is read as `A && B`. Text inside quotes is
// left alone.
const PS_IF_OK_RE = /;[ \t]*if[ \t]*\([ \t]*\$\?[ \t]*\)[ \t]*\{([^{}\n;&|$`]+)\}(?![ \t]*[^ \t\n;])(?!\s*(?:;\s*)?else)/iy;
function readPsIfOk(text) {
  let out = '';
  let quote = null;
  for (let i = 0; i < text.length;) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ';') {
      PS_IF_OK_RE.lastIndex = i;
      const m = PS_IF_OK_RE.exec(text);
      if (m && m[1].trim() !== '') {
        out += ` && ${m[1].trim()}`;
        i = PS_IF_OK_RE.lastIndex;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

// Message values. A gate word that only appears in the message of
// `git commit|tag` or `gh pr|issue create|edit|comment|review` is not a push
// or a merge. Such a value is masked before the gate words are looked for
// when it is a literal both shells read the same way:
//   - a quoted string with no `$`, backtick, backslash, typographic quote
//     (U+2018-U+201E), CR or NUL, ending at a word boundary (so no `'a''b'`
//     or `"a""b"`, which PowerShell reads as one string and a POSIX shell as
//     two), after the option (`-m "..."`) or attached to it (`-m"..."`,
//     `--message="..."`);
//   - `"$(cat <<'DELIM'` <LF> lines <LF> `DELIM` <LF> `)"`, also `<<-`: a
//     quoted here-document whose body ends at the first line that is exactly
//     the delimiter (a line starting `DELIM)` may end it early inside `$(`);
//   - a quoted here-document given as standard input (`--body-file -
//     <<'EOF'`, `-F - <<'EOF'`) as the last thing on its line; PowerShell
//     refuses `<<` outright, so it never runs there;
//   - PowerShell's `@'` <LF> lines <LF> `'@` with no `'` in it (a POSIX shell
//     reads that as one literal word).
// The value of a file option (`-F`, `--file`, `--body-file`) is a path and is
// masked too, written plainly or with backslashes. No form may hold a
// typographic quote anywhere: PowerShell reads U+2018-U+201B as `'` and
// U+201C-U+201E as `"`, so one of them can close a string early.
// A value that itself holds a git/gh word AND a gate word is not masked. The
// whole text must be read by this small grammar - plain words, literal quoted
// strings, separators - or nothing is masked. A masked value becomes the
// placeholder `"x"`; with no gate word left the command is allowed, and
// otherwise the masked text - every other word as written - is judged.
const MASK_OPTS = {
  git: { subs: [['commit'], ['tag']], opts: new Set(['-m', '--message']), files: new Set(['-F', '--file']) },
  gh: {
    subs: ['pr', 'issue'].flatMap((n) => ['create', 'edit', 'comment', 'review'].map((v) => [n, v])),
    opts: new Set(['-t', '--title', '-b', '--body']),
    files: new Set(['-F', '--body-file']),
  },
};
const LITERAL_RE = /^[^$`\\‘-„\r\0]*$/;
const TYPOGRAPHIC_QUOTE_RE = /[‘-„]/;
const GIT_GH_WORD_RE = /(?<![A-Za-z])(?:git|gh)(?![A-Za-z])/i;
const HEREDOC_VALUE_RE = /"\$\(cat <<(-?)'([A-Za-z_][A-Za-z0-9_]*)'\n/y;
const HEREDOC_STDIN_RE = /<<(-?)'([A-Za-z_][A-Za-z0-9_]*)'[ \t]*\n/y;
const VALUE_CLOSE_RE = /\n[ \t]*\)"/y;
const WORD_END = ' \t\n;&|';
function harmlessValue(content) {
  const plain = content.replace(LINE_CONTINUATION_RE, '').replace(ESCAPE_CHARS_RE, '');
  return !(GIT_GH_WORD_RE.test(content) || GIT_GH_WORD_RE.test(plain)) || !gateWordIn(content);
}
// A quoted here-document whose head `re` matches at `i`: `{ stop, content }`,
// `stop` at the line break after the terminator (or the end), or null.
function heredoc(re, text, i) {
  re.lastIndex = i;
  const head = re.exec(text);
  if (!head) return null;
  const [, dash, delim] = head;
  const lines = [];
  for (let k = re.lastIndex; ;) {
    let nl = text.indexOf('\n', k);
    if (nl === -1) nl = text.length;
    const line = text.slice(k, nl);
    const bare = dash ? line.replace(/^\t+/, '') : line;
    if (bare === delim) return { stop: nl, content: lines.join('\n') };
    if (nl === text.length || bare.startsWith(`${delim})`) || /[\r\0]/.test(line) || TYPOGRAPHIC_QUOTE_RE.test(line)) return null;
    lines.push(line);
    k = nl + 1;
  }
}
// A here-document or here-string message value starting at `i`:
// `{ end, content }`, or null.
function messageValue(text, i) {
  const ends = (k) => k >= text.length || WORD_END.includes(text[k]);
  const doc = heredoc(HEREDOC_VALUE_RE, text, i);
  if (doc) {
    VALUE_CLOSE_RE.lastIndex = doc.stop;
    if (!VALUE_CLOSE_RE.test(text) || !ends(VALUE_CLOSE_RE.lastIndex)) return null;
    return { end: VALUE_CLOSE_RE.lastIndex, content: doc.content };
  }
  if (text.startsWith("@'\n", i)) {
    const close = text.indexOf("'", i + 2);
    if (close === -1 || text[close - 1] !== '\n' || text[close + 1] !== '@' || !ends(close + 2)) return null;
    const content = text.slice(i + 3, close - 1);
    if (/[\r\0]/.test(content) || TYPOGRAPHIC_QUOTE_RE.test(content)) return null;
    return { end: close + 2, content };
  }
  return null;
}
// A literal quoted string at `i`: `{ end, content }`, or null.
function literalString(text, i) {
  const q = text[i];
  const close = text.indexOf(q, i + 1);
  if (close === -1) return null;
  const content = text.slice(i + 1, close);
  if (!LITERAL_RE.test(content)) return null;
  if (close + 1 < text.length && !WORD_END.includes(text[close + 1])) return null;
  return { end: close + 1, content };
}
// The text with message values masked, or null when it cannot be read.
// After PowerShell's stop-parsing token `--%` the words git gets are not the
// ones written (see checkSegment), so a command holding it anywhere is never
// masked.
function maskMessages(text) {
  if (text.includes('--%')) return null;
  let out = '';
  let words = []; // The current segment's words so far (`"` for a quoted one).
  let i = 0;
  const spec = () => {
    const s = MASK_OPTS[words[0]];
    return s && s.subs.some((sub) => sub.every((w, k) => words[k + 1] === w)) ? s : null;
  };
  // The quoted value at `i`, masked when it belongs to `opt` and is harmless.
  const quoted = (opt) => {
    const s = spec();
    const isValue = s !== null && (s.opts.has(opt) || s.files.has(opt));
    const v = (isValue && messageValue(text, i)) || (text[i] !== '@' && literalString(text, i));
    if (!v) return null;
    const masked = isValue && harmlessValue(v.content) ? '"x"' : text.slice(i, v.end);
    i = v.end;
    words.push('"'); // A quoted word: never a command or option word.
    return masked;
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t') {
      out += ch;
      i++;
    } else if (ch === '\n' || ch === ';' || ch === '|' || (ch === '&' && text[i + 1] === '&')) {
      const len = (ch === '&' || (ch === '|' && text[i + 1] === '|')) ? 2 : 1;
      out += text.slice(i, i + len);
      i += len;
      words = [];
    } else if (ch === '<' && spec() !== null) {
      const doc = heredoc(HEREDOC_STDIN_RE, text, i);
      if (!doc || !harmlessValue(doc.content)) return null;
      i = doc.stop; // The line break after it ends the segment.
    } else if (ch === '"' || ch === "'" || text.startsWith("@'\n", i)) {
      const v = quoted(words[words.length - 1]);
      if (v === null) return null;
      out += v;
    } else if (PLAIN_CHAR_RE.test(ch) || ch === '\\') {
      const s = spec();
      const file = s !== null && s.files.has(words[words.length - 1]);
      let w = '';
      while (i < text.length && (PLAIN_CHAR_RE.test(text[i]) || (file && text[i] === '\\'))) w += text[i++];
      if (w === '') return null;
      if (text[i] === '"' || text[i] === "'") {
        // Attached: `-m"..."`, `--message="..."`.
        const opt = w.startsWith('--') && w.endsWith('=') ? w.slice(0, -1) : w;
        if (s === null || !s.opts.has(opt) || (opt === w) === opt.startsWith('--')) return null;
        const v = quoted(opt);
        if (v === null) return null;
        out += v === '"x"' && opt === w ? `${w} ${v}` : `${w}${v}`;
        continue;
      }
      if (i < text.length && !WORD_END.includes(text[i])) return null;
      out += file ? 'x' : w;
      words.push(file ? '"' : w);
    } else {
      return null;
    }
  }
  return out;
}

const notSimpleReason = (why) => `This command mentions push, pull, merge or rebase but is not in the simple form the quality gate can judge (${why}). Run the git/gh push or merge as a separate command, optionally after \`cd <path>\` or as \`git -C <path>\`, without variables, special characters in quotes, or other shell constructs. For text or code that only mentions those words, use a file-writing tool to save it, then run the script separately or use \`git commit -F <file>\` or \`gh pr create --body-file <file>\`.`;

// --------------------------------------------------------------------------
// Where each gated call runs (#158)
// --------------------------------------------------------------------------
// A location change on an earlier segment, or `-C <path>` on the call itself,
// changes the repository a gated call writes to. The segments are walked in
// ONE reading from the payload cwd: every move runs, in order, and pushd /
// popd keep a stack. A location is `null` (not moved) or a resolved
// `{ logical, physical }` pair. Where the reading cannot be trusted, a gated
// call after it blocks with guidance to run the push/merge on its own:
//   - a target that does not exist now, or whose logical `..` and physical
//     path disagree: git's `-C` is held to the same rule as `cd`, and on
//     Windows git and PowerShell resolve `..` lexically on the apparent path,
//     so `-C <link>/..` (or `-C ..` after a `cd` into a link) lands
//     somewhere else there (UNRESOLVED_MOVE);
//   - a move inside an `&&` chain after a command that may fail, when a
//     gated call follows once the chain has ended - it runs in either place -
//     and a move in a command with CRLF line ends (AMBIGUOUS_MOVE).
// (PowerShell-only spellings outside PowerShell and a bare name under CDPATH
// are not simple.)
// Moves after the last candidate are not followed. Only the filesystem is
// read here (existence, real path), never git.
const UNRESOLVED = Object.freeze({ unresolved: true });

// Follow `arg` from `from` the way the kernel does: component by component,
// each one resolved to its real path, `..` taken from the real parent.
// Returns the directory, or null when a component is missing or not one.
const PATH_SEPARATORS = IS_WIN ? /[\\/]+/ : /\/+/;
function physicalWalk(from, arg) {
  let cur = from;
  let rest = arg;
  if (path.isAbsolute(arg)) {
    const root = path.parse(arg).root;
    cur = fs.realpathSync.native(path.resolve(root));
    rest = arg.slice(root.length);
  }
  for (const comp of rest.split(PATH_SEPARATORS)) {
    if (comp === '' || comp === '.') continue;
    if (comp === '..') {
      cur = path.dirname(cur);
      continue;
    }
    const next = path.join(cur, comp);
    if (!fs.existsSync(next)) return null;
    cur = fs.realpathSync.native(next);
    if (!fs.statSync(cur).isDirectory()) return null;
  }
  return fs.statSync(cur).isDirectory() ? cur : null;
}

// One move from a resolved location, or null (unresolved): the lexical and
// the physical reading of `target` must name the same directory.
function changeDir(from, target) {
  try {
    const physical = physicalWalk(from.physical, target);
    if (physical === null) return null;
    const lg = path.resolve(from.logical, target);
    if (fs.realpathSync.native(lg) !== physical) return null;
    return { logical: lg, physical };
  } catch {
    return null;
  }
}

function originOf(ctx) {
  const cwd = ctx.cwd;
  if (typeof cwd !== 'string' || cwd === '' || /^[\\/]{2}/.test(cwd)) return UNRESOLVED;
  try {
    const logical = path.resolve(cwd);
    return { logical, physical: fs.realpathSync.native(logical) };
  } catch {
    return UNRESOLVED;
  }
}

// The candidate's effective directory: its segment's location, then each
// `-C` of the call in order.
function candidateLocation(cand, here, start) {
  for (const p of cand.inv ? cand.inv.chdirs : []) {
    const from = here || start();
    if (from === UNRESOLVED) return UNRESOLVED;
    here = changeDir(from, p);
    if (here === null) return UNRESOLVED;
  }
  return here;
}

const UNRESOLVED_MOVE = 'Run git from the target repository directory as a separate command: a cd/pushd/-C target must be a local directory that exists now (and no link under ..) before a gated push/merge. Run `cd <repository path>` on its own, then the push/merge alone.';
const AMBIGUOUS_MOVE = 'Run git from the target repository directory as a separate command: where this push/merge runs depends on whether an earlier command succeeds (a cd after another command in an && chain) or on the shell (a cd at the end of a CRLF line). Run `cd <repository path>` on its own, then the push/merge alone.';
const NOT_A_WORK_TREE = 'The directory this push/merge would run in is not inside a git work tree. Run git from the target repository directory as a separate command.';
const TARGET_GIT_FAILED = 'Cannot read the repository this push/merge would run in (git failed or timed out). Run git from the target repository directory as a separate command.';
const MULTI_REPO = 'Run gated operations for one repository per command: split the push/merge for each repository into its own command.';

// A verdict decided somewhere other than the payload cwd's repository carries
// `elsewhere: true`: it must not ride rule 5's "cwd is not a git work tree"
// fail-open, which is about the payload cwd alone.
const elsewhere = (verdict) => ({ ...verdict, elsewhere: true });

// The (line, ctx) pairs to judge, or a block. A candidate line holds exactly
// one candidate here, or several only under a `deferralPlan`, which has no
// move at all - so the line is placed by its first candidate. A ctx is
// made once per directory and shared per toplevel, so each repository's git
// state is read once per command. `crlf`: the command had CRLF line ends.
function locateCandidates(lines, candLines, ctx, crlf) {
  const segs = lines.flatMap((line) => line.segments);
  const candAt = new Map(); // segment -> its line's analysis
  for (const a of candLines) candAt.set(a.cands[0].inv ? a.cands[0].inv.seg : a.cands[0].seg, a);
  let origin;
  const start = () => {
    if (origin === undefined) origin = originOf(ctx);
    return origin;
  };
  const byDir = new Map();
  const byTop = new Map();

  // Where a candidate is judged from `here`: a ctx and whether it moved, or a block.
  const judgeFor = (a, here) => {
    const loc = candidateLocation(a.cands[0], here, start);
    if (loc === UNRESOLVED) return elsewhere(deny('2', UNRESOLVED_MOVE));
    if (loc === null || (start() !== UNRESOLVED && start().physical === loc.physical)) return { ctx, moved: false };
    if (typeof ctx.at !== 'function') return elsewhere(deny('2', UNRESOLVED_MOVE));
    if (!byDir.has(loc.physical)) byDir.set(loc.physical, ctx.at(loc.physical));
    const there = byDir.get(loc.physical);
    const top = there.toplevel;
    if (!top) {
      const failed = there.state && there.state.failure === 'git-error';
      return elsewhere(deny('2', failed ? TARGET_GIT_FAILED : NOT_A_WORK_TREE));
    }
    if (top === ctx.toplevel) return { ctx, moved: false };
    if (!byTop.has(top)) byTop.set(top, there);
    return { ctx: byTop.get(top), moved: true };
  };

  let here = null; // null: not moved.
  const stack = [];
  let fallible = false; // A command that may fail ran earlier in this && chain.
  let conditional = false; // ...and a move followed it in the chain.
  let skippable = false; // A finished chain may have stopped before its move.
  let left = candAt.size;
  const out = [];
  for (const seg of segs) {
    if (left === 0) break; // Moves after the last candidate are not followed.
    if (seg.before !== '&&') {
      skippable = skippable || conditional;
      fallible = false;
      conditional = false;
    }
    const a = candAt.get(seg);
    if (a) {
      if (skippable) return elsewhere(deny('2', AMBIGUOUS_MOVE));
      const j = judgeFor(a, here);
      if (j.decision) return j;
      if (out.length > 0 && out[0].ctx !== j.ctx) return elsewhere(deny('2', MULTI_REPO));
      out.push({ a, ...j });
      left--;
    }
    if (seg.kind !== 'move') {
      fallible = true;
      continue;
    }
    // A POSIX shell keeps the CR of a CRLF line end in the path: the move
    // fails there and succeeds in PowerShell.
    if (crlf) return elsewhere(deny('2', AMBIGUOUS_MOVE));
    conditional = conditional || fallible;
    if (seg.move.op === 'pop') {
      if (stack.length === 0) return elsewhere(deny('2', UNRESOLVED_MOVE));
      here = stack.pop();
      continue;
    }
    const from = here || start();
    const next = from === UNRESOLVED ? null : changeDir(from, seg.move.path);
    if (next === null) return elsewhere(deny('2', UNRESOLVED_MOVE));
    if (seg.move.op === 'push') stack.push(here);
    here = next;
  }
  return out;
}

// Pure classifier: it only READS `ctx`, through lazy getters, and a command
// with no rule-1 candidate never touches it at all. Beyond ctx it reads the
// filesystem - existence and real paths - to place a location change or a
// `-C` target, and only when one precedes a candidate.
//
// ctx contract - every getter answers for the repository the session is in:
//   branch        current branch name, or null/'' when there is none (detached
//                 HEAD) or git failed. Either way it is UNRESOLVED -> rule 5.
//   head          HEAD sha (lower case), or null when it cannot be read.
//   flag          `{ commit, mode }` from `.quality-check-passed` (commit already
//                 lower-cased), or null. null means NO FLAG - a normal state,
//                 not a failure.
//   isAncestor    true/false for `flag.commit..HEAD`, or null when git failed;
//                 null when there is no flag (never reached in that case).
//   diffSinceFlag `{ files, overrideChanged, releaseOnly }`, or null on failure.
//   diffSinceBase `{ files, overrideChanged, releaseOnly }` for `<base>...HEAD` (BASE_REFS),
//                 or null on failure. An absent base ref is an EMPTY diff (no
//                 exemption), not null.
//   defaultBranch the branch refs/remotes/origin/HEAD names, or null (productTrunk).
//   resolveCommit(ref) the sha `ref` names, or null. ancestor(a, b): a is an
//                 ancestor of b - true / false, null on failure. diffRange(r):
//                 like diffSinceFlag for the range r. A ctx without
//                 resolveCommit (a test stub) judges merges against HEAD.
//   pushTarget    `@{push}` (`origin/main`), or null/undefined.
//   hasRemote     false when the repository has no remote (test-stub fallback
//                 for trunkTracked; no rule reads it).
//   trunkTracked(trunk) true when `refs/remotes/origin/<trunk>` exists (origin is the remote the PR hints name),
//                 false when none does, null when git failed. Read only for
//                 the remote-less hint in a reason (D9).
//   originRepo    origin's `owner/repo` in lower case, or null.
//   cwd           the payload cwd (absolute path) - where the location walk
//                 starts. Missing: every move is UNRESOLVED.
//   toplevel      real path of the work tree root, or null when there is none
//                 or git failed.
//   at(dir)       a ctx of this same shape for another directory (a real
//                 path), used when a move lands outside this toplevel.
//                 Its optional `state.failure` ('git-error') tells a git
//                 failure there apart from "not a work tree" in the reason.
//   fullRef(name) the full ref name git reads `name` as, or null when it
//                 cannot say (ambiguous, missing, git failed). Read only for
//                 the trunk sync forms; anything but the remote-tracking ref -
//                 or a ctx without this method - is no exemption.
//   gateConfig    the product's additions from `.ai-dev-helm.json` at the
//                 work tree root (`readGateConfig`: RegExp lists
//                 controlPlane / exemptDocs / harness), or `{ error }` when it
//                 cannot be read - then every gated call blocks. Missing (a
//                 test stub): no additions.
// Only `flag` uses null to mean "nothing there"; for every other getter null
// means the repository state could not be resolved, and rule 5 blocks. WHICH
// git call failed is recorded on `ctx.state` by the getters themselves, never
// by classify, and is read only by `main()`, which turns the single "not inside
// a git repository" case into a fail-open.
//   declarations  3.7.1 (D2 / D3): `{ branches, branchesError, deny, denyError, gitError }` from the manifests committed at
//                 HEAD and at the trunk (`parseDeclarations` / `combineDeclarations`), or null outside a repository.
//                 Read only for a command with a gate word, or behind the cheap screens below. Missing (a test
//                 stub): none.
//   denyMentioned / protectedMentioned  whether the work tree's manifest text holds `denyCommands` /
//                 `protectedBranches` - the cheap screens (no git) in front of `declarations` for a command with
//                 no gate word.
//   mainPassed(src) true when `src` adds nothing to origin's trunk (`git diff --quiet origin/<trunk>...<src>`
//                 exits 0), false when it does, null when it cannot be told (no origin/main or origin/master, an
//                 unknown `src`, a git failure). mergePassed(rev): `rev` is in origin's trunk and HEAD adds nothing
//                 to it - true / false / null. Both take a branch as a second argument: origin's that branch instead
//                 of its trunk (the product's trunk, 3.12.0). A ctx without them (a test stub) has no such route.
function classify(command, ctx, shell = null) {
  const saved = reading;
  const savedGuard = guard;
  reading = shell;
  guard = DEFAULT_GUARD;
  try {
    return protectedWording(classifyText(String(command || ''), ctx));
  } finally {
    reading = saved;
    guard = savedGuard;
  }
}
// 3.7.1 (D2): with declared protected branches, a refusal that speaks of main/master - or of merging into main - names
// them too.
function protectedWording(verdict) {
  if (verdict.decision !== 'block' || guard.extra.length === 0) return verdict;
  const named = `(or the protected branch ${guard.extra.join(', ')})`;
  const reason = verdict.reason.split('main/master').join(`main/master ${named}`).split('merging into main').join(`merging into main ${named}`);
  return reason === verdict.reason ? verdict : { ...verdict, reason };
}
// 3.7.1 (D3): the product's denied commands. Read only when the work tree's manifest mentions them; matched against
// the text within the command budget, as written and with line continuations folded.
function productDenied(text, ctx) {
  if (!ctx || !ctx.denyMentioned) return null;
  const decl = ctx.declarations;
  if (!decl || decl.deny.length === 0) return null;
  // Past the command budget the patterns are not tried (a declared pattern could be slow on a huge text), and a part
  // left unchecked could hold the denied form - so a declaration that is there refuses such a command.
  if (text.length > MAX_COMMAND_BYTES || Buffer.byteLength(text, 'utf8') > MAX_COMMAND_BYTES) return deny('2', DENY_TOO_LONG);
  const texts = [text, text.replace(LINE_CONTINUATION_RE, '')];
  for (const rule of decl.deny) {
    if (texts.some((t) => rule.all.every((re) => re.test(t)))) return deny('2', rule.reason);
  }
  return null;
}
// 3.7.1 (D2): read T for this call - for a command with a live gate word, or a trunk rewrite where the work tree's
// manifest mentions protected branches. Returns the reason to block a command with a gate word for, if any.
function loadGuard(ctx, live, text) {
  if (!ctx || (!live && !(TRUNK_WRITE_RE.test(text) && ctx.protectedMentioned))) return null;
  const decl = ctx.declarations;
  if (!decl) return null;
  if (decl.branches.length > 0) guard = guardSet(decl.branches);
  return declarationsReason(decl);
}
// A declaration or gate configuration that cannot be read may have denied this very command.
function unreadableConfig(ctx) {
  const decl = ctx && ctx.declarations;
  const config = ctx && ctx.gateConfig;
  return Boolean((decl && (decl.branchesError || decl.denyError)) || (config && config.error));
}
function classifyText(text, ctx) {
  const product = productDenied(text, ctx); // 3.7.1 (D3), before every other rule
  if (product) return product;
  const always = alwaysDeny(text);
  if (always) return always;
  if (Buffer.byteLength(text, 'utf8') > MAX_COMMAND_BYTES) return gateWordFallback(text, TOO_LONG);
  const gateWord = gateWordIn(text);
  if (!gateWord && !TRUNK_WRITE_RE.test(text)) return allow();
  if (gateWord && nothingToPush(text) && !unreadableConfig(ctx)) return allow();
  // A CRLF line end is read as LF (a lone CR is still not simple).
  const crlf = text.includes('\r\n');
  const stripped = stripTrailingOutput(crlf ? text.replace(/\r\n/g, '\n') : text);
  const body = reading === 'powershell' ? readPsIfOk(stripped) : stripped;
  const masked = maskMessages(body);
  // The rest of the command is judged with its message values masked.
  const judged = masked === null ? body : masked;
  // Any gate word loads the declared branches, a hidden read too: with them the text may name a trunk.
  const broken = loadGuard(ctx, anyGateWordIn(judged), judged);
  if (broken && anyGateWordIn(judged)) return deny('5', broken);
  if (masked !== null && !gateWordIn(masked) && !trunkWriteIn(masked)) return allow(); // Only in a message.
  if (!gateWord && !trunkWriteIn(text)) return allow();
  if (gateWord && (literalRead(stripped) || literalAssignment(text))) {
    const config = ctx && ctx.gateConfig;
    return config && config.error ? deny('5', configBroken(config.error)) : allow();
  }
  let lines;
  try {
    lines = parseSimple(judged);
  } catch (e) {
    // Without a gate word only a simple trunk rewrite is judged.
    if (e instanceof NotSimple) return gateWordIn(judged) ? deny('2', notSimpleReason(e.message)) : allow();
    throw e;
  }
  const analyzed = lines.map(analyzeLine);
  // A trunk rewrite (H-13) shares its command with no other gated call.
  const cands = analyzed.flatMap((a) => a.cands);
  const write = cands.find((c) => c.kind === 'write');
  if (write && cands.length > 1) return deny('2', splitReason(write.inv.sub));
  const all = analyzed.flatMap((a) => a.invocations);
  // The HEAD movers are judged over the whole command, so this answer is the
  // same for every line: compute it once.
  const commandMover = moverOf(all, 'command');
  const plan = deferralPlan(judged, lines, analyzed, commandMover);
  for (const a of analyzed) {
    const verdict = staticRules(a, commandMover, plan, all);
    if (verdict) return localizeForceTrunk(verdict, a.cands, ctx);
  }
  const candLines = analyzed.filter((a) => a.cands.length > 0);
  if (candLines.length === 0) return allow();
  const placed = locateCandidates(lines, candLines, ctx, crlf);
  if (!Array.isArray(placed)) return placed;
  for (const p of placed) {
    const verdict = contextRules(p.a, p.ctx, plan, all);
    if (verdict.decision === 'block') return p.moved ? elsewhere(judgedThere(verdict, p.ctx)) : verdict;
  }
  return allow();
}

// A block decided in another repository (a `cd` / `-C` moved the call) says
// which repository and branch it judged.
function judgedThere(verdict, there) {
  const where = `This push/merge was judged in ${there.toplevel || 'another repository'} on branch ${there.branch || '(unknown)'}`;
  const speed = verdict.reason.startsWith(SPEED_PREFIX); // the flag is there; it is a speed-mode one
  const why = verdict.rule === '3' && !speed ? ': it updates main/master there, and that repository has no current quality-check flag. ' : ': ';
  return { ...verdict, reason: `${where}${why}${verdict.reason}` };
}

// --------------------------------------------------------------------------
// ctx resolution (the only place git runs)
// --------------------------------------------------------------------------

// Every git call turns off the programs a repository's own configuration can
// make git run: the fsmonitor hook here, and the external diff driver and
// textconv filters on each diff below. A `cd` / `-C` target is another
// repository, read before the user has approved anything, and its config must
// not get to execute code through the gate.
const SAFE_GIT = ['-c', 'core.fsmonitor=false'];
const BASE_REFS = ['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master'];
// --no-color: a user's color.ui=always would prefix each diff line with an
// escape sequence and hide the +/- of a changed override string.
const SAFE_DIFF = ['--no-ext-diff', '--no-textconv', '--no-color'];
// No network either: in a partial clone a diff that needs a missing blob
// would fetch it from the promisor remote (a stall, and a request the user
// never approved), and a credential prompt would wait for input that never
// comes. A missing object is a git failure, which blocks. (One read may
// fetch: the declarations' - LAZY_FETCH_ENV.)
const GIT_ENV = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' };

function runGit(args, cwd) {
  const budget = DEADLINE - Date.now();
  if (budget <= 0) return { ok: false, out: '', err: 'deadline exceeded' };
  try {
    const out = execFileSync('git', [...SAFE_GIT, ...args], {
      cwd,
      env: GIT_ENV,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: Math.min(5000, budget),
      maxBuffer: MAX_BUFFER,
    });
    return { ok: true, out, err: '' };
  } catch (e) {
    return { ok: false, out: '', err: String((e && e.stderr) || (e && e.message) || ''), status: e && e.status };
  }
}

// 3.7.1: the one read that may fetch - the declarations' `cat-file --batch`. In a partial clone a manifest the trunk
// moved to is not in the clone until something fetches it; without the fetch a repository with no declaration would
// block its pushes after each such fetch, where 3.7.0 let them through. Only git's lazy fetch of the objects asked (a
// blob, or a tree of a treeless clone), within LAZY_FETCH_MS, and never a prompt: no terminal, no askpass program, no
// credential manager window - a fetch that needs one fails, and the read is made again without fetching.
const LAZY_FETCH_MS = 10000;
const LAZY_FETCH_ENV = { ...GIT_ENV, GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', GCM_INTERACTIVE: 'never' };
delete LAZY_FETCH_ENV.GIT_NO_LAZY_FETCH;
// 3.7.2 (C4-M1): a fetch that failed for an object this clone lacks (an unreachable or silent remote) is not tried
// again for LAZY_FETCH_RETRY_MS in that work tree while its git config stays the same - else every read waits up to
// LAZY_FETCH_MS again (with denyCommands declared: every shell call), and each try may leave a fetch behind. The record
// is a file in the work tree's git directory (not a shared temp directory another user could plant a link in), holding
// the time and a digest of the repository's config file (read as a file, no git), so fixing the remote (git remote
// set-url) tries again at once. Nothing else lifts the pause (round 6 of the quality check): FETCH_HEAD is not read,
// since every kind of git fetch - failed or not, of one remote or of all - rewrites it, so neither its time, its size
// nor its content tells whether the remote this clone fetches from came back. After a git fetch that works, wait out
// the pause or fetch the object with the git cat-file -p the reason names. A record only makes a read skip the
// fetch: the object is then unreadable (a block), never "no declaration" - a stale or forged record cannot let a
// command through. Writing or reading it may fail; then the read is the 3.7.1 one.
const LAZY_FETCH_RETRY_MS = 10 * 60 * 1000;
// The work tree's own git directory and the repository's common one (`gitdir:` -> `commondir` for a linked worktree;
// both `.git` for the main work tree), or null when `.git` is neither.
function gitDirs(top) {
  const dotGit = path.join(top, '.git');
  let st;
  try { st = fs.statSync(dotGit); } catch { return null; }
  if (st.isDirectory()) return { own: dotGit, common: dotGit };
  const m = /^gitdir:[ \t]*(.+?)[ \t]*$/m.exec(readHead(dotGit, 4096) || '');
  if (!m) return null;
  const own = path.resolve(top, m[1]);
  const common = readHead(path.join(own, 'commondir'));
  return { own, common: common !== null && common.trim() ? path.resolve(own, common.trim()) : own };
}
// One record per work tree, in its own git directory (a linked worktree's `.git/worktrees/<name>`): each work tree
// pauses after its own failed fetch, and none rewrites another's record.
const fetchRecordFile = (top) => {
  const dirs = gitDirs(top);
  return dirs && path.join(dirs.own, 'ai-dev-helm-gate-fetch.json');
};
// A digest of the repository's config file (the common one: a linked worktree's remotes are the main one's); null
// without it. Only the config: see LAZY_FETCH_RETRY_MS for why FETCH_HEAD is not read.
function gitStateDigest(top) {
  const dirs = gitDirs(top);
  if (!dirs) return null;
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(path.join(dirs.common, 'config'))).digest('hex');
  } catch {
    return null;
  }
}
function fetchRecentlyFailed(top) {
  try {
    const record = JSON.parse(readHead(fetchRecordFile(top), 512) || 'null');
    const age = Date.now() - record.at;
    const digest = gitStateDigest(top);
    return Number.isFinite(age) && age >= 0 && age < LAZY_FETCH_RETRY_MS && digest !== null && record.config === digest;
  } catch {
    return false;
  }
}
function recordFetch(top, failed) {
  const file = fetchRecordFile(top);
  if (!file) return;
  try {
    if (!failed) { if (fs.existsSync(file)) fs.unlinkSync(file); return; }
    const digest = gitStateDigest(top);
    if (digest !== null) fs.writeFileSync(file, JSON.stringify({ at: Date.now(), config: digest }), { mode: 0o600 });
  } catch {
    // Best effort: without the record the next read tries the fetch again (3.7.1).
  }
}
// `git cat-file --batch` with `input` on stdin: the raw stdout as a Buffer, or null on a failure (3.7.1). `fetch`: let
// a partial clone fetch the objects it lacks (a failed fetch fails the whole call).
function runGitBatch(input, cwd, fetch = false) {
  const budget = DEADLINE - Date.now();
  if (budget <= 0) return null;
  try {
    return execFileSync('git', [...SAFE_GIT, 'cat-file', '--batch'], {
      cwd, env: fetch ? LAZY_FETCH_ENV : GIT_ENV, input, stdio: ['pipe', 'pipe', 'pipe'], timeout: Math.min(fetch ? LAZY_FETCH_MS : 5000, budget), maxBuffer: MAX_BUFFER,
    });
  } catch {
    return null;
  }
}
// The objects of a `cat-file --batch` answer, in input order: { type, content } or null (missing / ambiguous).
function parseBatch(buf, count) {
  const out = [];
  let at = 0;
  for (let i = 0; i < count; i += 1) {
    const nl = buf.indexOf(0x0a, at);
    if (nl === -1) return null;
    const header = buf.slice(at, nl).toString('utf8');
    at = nl + 1;
    const m = /^([0-9a-f]+) (\S+) (\d+)$/.exec(header);
    if (!m) { out.push(null); continue; } // `<name> missing` / `<name> ambiguous`
    const size = Number(m[3]);
    if (buf.length < at + size) return null;
    out.push({ oid: m[1], type: m[2], size, content: buf.slice(at, at + size) });
    at += size + 1;
  }
  return out;
}
// The mode of a tree object's (from parseBatch) entry `name` (`100644`, `120000` for a symbolic link, ...), false when
// there is no such entry, or null when the tree cannot be read. An entry is `<mode> <name>\0<oid as raw bytes>`.
function treeMode(tree, name) {
  const oidBytes = tree.oid.length / 2;
  const buf = tree.content;
  let at = 0;
  while (at < buf.length) {
    const sp = buf.indexOf(0x20, at);
    const nul = sp === -1 ? -1 : buf.indexOf(0x00, sp);
    if (nul === -1 || nul + 1 + oidBytes > buf.length) return null;
    if (buf.slice(sp + 1, nul).toString('utf8') === name) return buf.slice(at, sp).toString('utf8');
    at = nul + 1 + oidBytes;
  }
  return false;
}
// A regular file's mode (git writes 100644 / 100755; 100664 is an old git's).
const FILE_MODE_RE = /^100(?:644|755|664)$/;
// The first bytes of a small file, or null.
function readHead(file, bytes = 1024) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(bytes);
    return buf.slice(0, fs.readSync(fd, buf, 0, bytes, 0)).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ }
  }
}
// 3.7.2 (C3-M2): `.git` as git reads it - a directory holding HEAD, or a worktree's file starting `gitdir:`. An empty
// `.git` directory (or any other `.git`) is no repository, and the walk goes on to the parent.
function isGitEntry(entry) {
  let st;
  try { st = fs.statSync(entry); } catch { return false; }
  if (st.isDirectory()) return fs.existsSync(path.join(entry, 'HEAD'));
  return st.isFile() && /^gitdir:/.test(readHead(entry, 16) || '');
}
// The work tree root above `dir` - the first directory holding `.git` (a directory, or a worktree's file) - found
// without running git, or null.
const isUncPath = (dir) => typeof dir === 'string' && /^[\\/]{2}/.test(dir);
function workTreeRoot(dir) {
  if (typeof dir !== 'string' || dir === '' || isUncPath(dir)) return null;
  let cur = path.resolve(dir);
  for (;;) {
    if (isGitEntry(path.join(cur, '.git'))) return cur;
    const up = path.dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

function makeCtx(cwd) {
  const state = { failure: null, notes: [] };
  const cache = new Map();
  const once = (key, fn) => {
    if (!cache.has(key)) cache.set(key, fn());
    return cache.get(key);
  };
  const fail = (kind) => {
    state.failure = state.failure || kind;
    return null;
  };

  // One call answers both questions, and the ANSWER is the exit status, not a
  // message: git localizes its errors, so matching "not a git repository" made
  // the fail-open depend on the user's locale. Outside a repository rev-parse
  // exits 128; inside one it prints `true` and the work-tree root.
  // `{ top }`, or `{ top: null, kind }` with kind 'not-a-repo' (fail-open #2) or 'git-error'. Records nothing: root()
  // records the failure when the judgement asks git where it is - the declarations only look (3.7.1), so a block decided
  // without git (not a simple form) stays a block outside a repository, as in 3.7.0.
  const probeRoot = () => once('probeRoot', () => {
    const r = runGit(['rev-parse', '--is-inside-work-tree', '--show-toplevel'], cwd);
    if (!r.ok) return { top: null, kind: r.status === 128 ? 'not-a-repo' : 'git-error' };
    const out = r.out.split(/\r?\n/).map((s) => s.trim()).filter((s) => s !== '');
    if (out[0] !== 'true') return { top: null, kind: 'not-a-repo' }; // Bare repo or inside .git.
    if (!out[1]) return { top: null, kind: 'git-error' };
    return { top: out[1] };
  });
  const root = () => once('root', () => {
    const probe = probeRoot();
    return probe.top === null ? fail(probe.kind) : probe.top;
  });
  // 3.7.1: the work tree root for the declarations - found by the `.git` walk (no git), or, where that walk is not made
  // (a UNC path) or finds nothing, by git.
  const declarationRoot = () => workTreeRoot(cwd) || probeRoot().top;
  const git = (args) => {
    const top = root();
    if (top === null) return { ok: false, out: '', err: '' };
    return runGit(['-C', top, '-c', 'diff.relative=false', ...args], cwd);
  };
  const text = (args) => {
    const r = git(args);
    return r.ok ? r.out.trim() : fail('git-error');
  };
  // -z keeps paths verbatim (a path with quotes or non-ASCII bytes still
  // matches the pattern sets); --no-renames keeps BOTH sides of a rename in
  // the list, so renaming a control-plane file out of its directory cannot
  // hide it behind the destination path alone.
  const diff = (range) => {
    const r = git(['diff', ...SAFE_DIFF, '--name-only', '-z', '--no-renames', range]);
    if (!r.ok) return fail('git-error');
    const files = r.out.split('\0').filter((f) => f !== '');
    const configs = gateConfigFiles(files);
    let overrideChanged = false;
    if (configs.length > 0) {
      const d = git(['diff', ...SAFE_DIFF, '-U0', '--no-renames', range, '--', ...configs]);
      if (!d.ok) return fail('git-error');
      overrideChanged = d.out.split(/\r?\n/).some(
        (l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l) && OVERRIDE_STRINGS.some((re) => re.test(l))
      );
    }
    let releaseOnly = false;
    if (files.length > 0 && files.every((f) => RELEASE_FILES.includes(f))) {
      // Both ends of the range: `X...HEAD` compares HEAD with the merge base, `A..B` B with A.
      const three = range.includes('...');
      const [left, right] = range.split(three ? '...' : '..');
      let from = left;
      if (three) {
        const mb = git(['merge-base', left, right]);
        if (!mb.ok) return fail('git-error');
        from = mb.out.trim();
      }
      // cat-file reads the stored blob (no textconv); a side without the file is not a release diff.
      const blob = (rev, f) => { const r = git(['cat-file', 'blob', `${rev}:${f}`]); return r.ok ? r.out : null; };
      const contents = {};
      for (const f of files.filter((name) => name !== 'CHANGELOG.md')) contents[f] = { before: blob(from, f), after: blob(right, f) };
      releaseOnly = isReleaseOnly(files, contents);
    }
    return { files, overrideChanged, releaseOnly };
  };

  const flag = () => once('flag', () => {
    const top = root();
    if (top === null) return null;
    try {
      // A regular file of a sane size only: a symlink, a FIFO or a huge file
      // in a repository the hook was moved into is no flag, not a stall.
      const file = path.join(top, FLAG_FILE);
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size > MAX_FLAG_BYTES) return null;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed.commit === 'string' && /^[0-9a-f]{7,40}$/i.test(parsed.commit)) {
        // `mode`: exactly "speed" is the speed mode (3.6.0); anything else is the normal mode.
        return { commit: parsed.commit.toLowerCase(), mode: parsed.mode === 'speed' ? 'speed' : 'quality' };
      }
    } catch {
      // Missing, empty or malformed: no flag. `branch` is never read.
    }
    return null;
  });

  // 3.7.1 (D2 / D3): the work tree's manifest text, or null when there is none. No git runs, but on a UNC path, which the
  // `.git` walk does not take: there git finds the root (the 3.7.0 gateConfig reads it there too).
  const manifestText = () => once('manifestText', () => {
    const top = workTreeRoot(cwd) || (isUncPath(cwd) ? probeRoot().top : null);
    if (top === null) return null;
    try {
      return fs.readFileSync(path.join(top, MANIFEST_FILE), 'utf8');
    } catch (e) {
      return e && (e.code === 'ENOENT' || e.code === 'ENOTDIR') ? null : '';
    }
  });
  const commit = (ref) => once(`commit:${ref}`, () => {
    const r = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    return r.ok && r.out.trim() ? r.out.trim().toLowerCase() : null;
  });
  // origin's trunk for the main-passed route: origin/main, else origin/master (a remote-tracking ref only).
  const originTrunk = (branch) => (branch ? commit(`refs/remotes/origin/${branch}`) : once('originTrunk', () => commit(BASE_REFS[0]) || commit(BASE_REFS[1])));
  // `git diff --quiet a...b`: true when b adds nothing to a, false when it does, null on a failure. Submodule changes
  // count whatever the repository's diff.ignoreSubmodules / .gitmodules say (a "nothing added" lets a push through).
  const nothingAdded = (a, b) => {
    const r = git(['diff', ...SAFE_DIFF, '--ignore-submodules=none', '--quiet', `${a}...${b}`]);
    if (r.ok) return true;
    return r.status === 1 ? false : null;
  };

  return {
    state,
    cwd,
    get denyMentioned() {
      const text = manifestText();
      return text !== null && text.includes('denyCommands');
    },
    get protectedMentioned() {
      const text = manifestText();
      return text !== null && text.includes('protectedBranches');
    },
    // The declarations of the manifests committed at HEAD and at the trunk (the first of BASE_REFS that exists),
    // read in one `git cat-file --batch` - whether or not the work tree has a manifest (a branch that removed it, or
    // was cut before it, still meets the trunk's). For each version the batch asks the manifest, the commit and its
    // root tree: a commit whose manifest git calls missing has none only when its tree has no such entry; an entry
    // that is not a regular file (a symbolic link, whose blob is the link's target path) is not a file. A partial clone
    // fetches what it lacks (LAZY_FETCH_ENV); when that fails the batch is asked again without fetching, and a blob or
    // tree still missing makes that version unreadable.
    // null only where git answers that this is not a repository (then the 3.7.0 route decides, fail-open #2
    // included); any other failure is unreadable, and blocks a command with a gate word.
    get declarations() {
      return once('declarations', () => {
        const top = declarationRoot();
        let decl;
        const names = ['HEAD', ...BASE_REFS];
        const input = names.map((n) => `${n}:${MANIFEST_FILE}\n${n}\n${n}^{tree}\n`).join('');
        const ask = (fetch) => {
          const out = runGitBatch(input, top, fetch);
          return out === null ? null : parseBatch(out, names.length * 3);
        };
        // C4-M1: no fetch for a while after one failed (fetchRecentlyFailed); `fetched` - false when the fetching read
        // failed, null when it was not made.
        const skipFetch = top !== null && fetchRecentlyFailed(top);
        let fetched = null;
        let objects = null;
        if (top !== null) {
          if (!skipFetch) {
            objects = ask(true);
            fetched = objects !== null;
          }
          if (objects === null) objects = ask(false);
        }
        let lacking = false; // a version's manifest or tree this clone does not have
        if (objects === null) {
          // Only a failure here asks rev-parse where we are. Not a repository: nothing to read (and nothing recorded -
          // the 3.7.0 route meets the same answer when it asks).
          const probe = probeRoot();
          if (probe.top === null && probe.kind === 'not-a-repo') return null;
          fail('git-error');
          decl = combineDeclarations({ unreadable: 'git failed or timed out' }, null).decl;
        } else {
          const version = (i) => {
            const [blob, ref, tree] = objects.slice(i * 3, i * 3 + 3);
            if (ref === null) return null; // No such ref: an unborn HEAD, or not this trunk.
            const fetch = `not in this clone and could not be fetched - fetch it with git cat-file -p ${names[i]}:${MANIFEST_FILE}` +
              (skipFetch ? ` (after a failed fetch the hook does not fetch for ${LAZY_FETCH_RETRY_MS / 60000} minutes, or until the git config changes)` : '');
            const mode = tree && tree.type === 'tree' ? treeMode(tree, MANIFEST_FILE) : null;
            if (mode === false) return null;
            // The mode first: a symbolic link, a directory or a submodule is no file, whatever its object.
            const notFile = mode !== null && !FILE_MODE_RE.test(mode);
            if (!notFile && (blob === null || mode === null)) {
              lacking = true;
              return { unreadable: blob === null && mode ? `${names[i]}:${MANIFEST_FILE} is ${fetch}` : `the tree of ${names[i]} is ${fetch}` };
            }
            if (notFile || blob.type !== 'blob') {
              const why = mode === '120000' ? `${MANIFEST_FILE} is a symbolic link, not a file` : `${MANIFEST_FILE} is not a file`;
              const both = { branches: true, deny: true }; // No text: it may declare either kind.
              return { ...NO_DECLARATIONS, branchesError: why, denyError: why, declared: { branches: false, deny: false }, named: both };
            }
            const text = blob.content.toString('utf8');
            if (blob.size > MAX_MANIFEST_BYTES) {
              const why = `${MANIFEST_FILE} is over 1 MB`;
              return { ...NO_DECLARATIONS, branchesError: why, denyError: why, declared: { branches: false, deny: false }, named: namedIn(text) };
            }
            return parseDeclarations(text);
          };
          const trunkAt = BASE_REFS.findIndex((_, i) => objects[(i + 1) * 3 + 1] !== null);
          // 3.7.2 (C3-M1): the batch answers `missing` for a ref that is not there and for one whose object is not in
          // the repository alike. When a ref before the trunk found is missing, git lists which of them exist (one
          // more call, only where origin/main is not the trunk); one that exists is broken, and the trunk is
          // unreadable - not the next of BASE_REFS, whose declarations may be older.
          const before = BASE_REFS.slice(0, trunkAt === -1 ? BASE_REFS.length : trunkAt);
          let broken = null;
          if (before.length) {
            const listed = runGit(['for-each-ref', '--format=%(refname)', ...before], top);
            if (!listed.ok) broken = { unreadable: 'git failed or timed out while it listed the trunk refs' };
            else {
              const ref = String(listed.out).split(/\r?\n/).map((s) => s.trim()).find((name) => before.includes(name));
              if (ref) broken = { unreadable: `${ref} names an object that is not in this repository (a broken ref) - fetch it again, or remove the ref with git update-ref -d ${ref}` };
            }
          }
          const combined = combineDeclarations(version(0), broken || (trunkAt === -1 ? null : version(trunkAt + 1)));
          decl = combined.decl;
          for (const why of combined.skipped) state.notes.push(trunkDeclarationSkipped(why));
          if (fetched === false && lacking) recordFetch(top, true);
          else if (fetched === true) recordFetch(top, false);
        }
        const reasons = decl.gitError ? [declarationsUnreadable(decl.gitError)] : [...new Set([decl.branchesError, decl.denyError].filter(Boolean))].map(declarationsBroken);
        for (const reason of reasons) state.notes.push(`quality-gate: ${reason}`);
        return decl;
      });
    },
    mainPassed(src, branch = null) {
      return once(`mainPassed:${branch || ''}:${src}`, () => {
        const trunk = originTrunk(branch);
        const tip = commit(src);
        return trunk && tip ? nothingAdded(trunk, tip) : null;
      });
    },
    mergePassed(rev, branch = null) {
      return once(`mergePassed:${branch || ''}:${rev}`, () => {
        const trunk = originTrunk(branch);
        const target = commit(rev);
        const head = commit('HEAD');
        if (!trunk || !target || !head) return null;
        const r = git(['merge-base', '--is-ancestor', target, trunk]);
        if (!r.ok) return r.status === 1 ? false : null;
        return nothingAdded(trunk, head);
      });
    },
    get toplevel() {
      return once('toplevel', () => {
        const top = root();
        if (top === null) return null;
        try {
          return fs.realpathSync.native(top);
        } catch {
          return fail('git-error');
        }
      });
    },
    // A fresh ctx for another directory: its own git calls, its own state.
    // Rule 5's fail-open reads only the payload ctx's state, never this one.
    at(dir) {
      return makeCtx(dir);
    },
    // The full ref name git reads `name` as (a tag or local branch named
    // `origin/main` wins over the remote-tracking ref), or null on failure.
    fullRef(name) {
      return once(`ref:${name}`, () => {
        const r = git(['rev-parse', '--symbolic-full-name', name]);
        return r.ok ? r.out.trim() || null : null;
      });
    },
    // Commits on the local trunk that origin's trunk lacks, or null when git
    // cannot say (read only for `git pull --rebase` on the trunk).
    localAhead(trunk) {
      return once(`ahead:${trunk}`, () => {
        const r = git(['rev-list', '--count', `refs/remotes/origin/${trunk}..refs/heads/${trunk}`]);
        const n = r.ok ? Number.parseInt(r.out.trim(), 10) : NaN;
        return Number.isInteger(n) ? n : null;
      });
    },
    get branch() {
      return once('branch', () => {
        const r = git(['branch', '--show-current']);
        if (!r.ok) return fail('git-error');
        return r.out.trim() || null; // Detached HEAD: unresolved.
      });
    },
    get head() {
      return once('head', () => text(['rev-parse', '--verify', '--quiet', 'HEAD']) || null);
    },
    get flag() {
      return flag();
    },
    // 3.7.0 (C3h): this work tree's `.ai-dev-helm.json` gate configuration, or { error } (readGateConfig).
    // Only a committed manifest counts (3.7.0 cycle 1): an untracked, modified or deleted `.ai-dev-helm.json` is in no
    // diff range the control-plane check reads, so unreviewed settings would widen the exemptions - it blocks instead.
    get gateConfig() {
      return once('gateConfig', () => {
        const top = root();
        if (top === null) return NO_GATE_CONFIG;
        const config = readGateConfig(top);
        if (config.error) return config;
        // The file as read against HEAD's blob, not `git status` (cycle 2): a differently cased name on a
        // case-insensitive file system, or a change hidden by --skip-worktree / --assume-unchanged, is not committed.
        let working = null;
        try {
          working = fs.readFileSync(path.join(top, MANIFEST_FILE), 'utf8');
        } catch (e) {
          if (!(e && (e.code === 'ENOENT' || e.code === 'ENOTDIR'))) return { error: `${MANIFEST_FILE} could not be read (${(e && e.code) || 'error'})` };
        }
        const committed = git(['cat-file', '-p', `HEAD:${MANIFEST_FILE}`]);
        if (working === null && !committed.ok) return config; // in neither: no addition
        const same = (a, b) => a.replace(/^﻿/, '').replace(/\r\n/g, '\n') === b.replace(/^﻿/, '').replace(/\r\n/g, '\n');
        if (working === null || !committed.ok || !same(working, committed.out)) {
          return { error: `${MANIFEST_FILE} has changes that are not committed (commit or revert them first)` };
        }
        return config;
      });
    },
    get isAncestor() {
      return once('anc', () => {
        const f = flag();
        if (!f) return null;
        const r = git(['merge-base', '--is-ancestor', f.commit, 'HEAD']);
        if (r.ok) return true;
        if (r.status === 1) return false;
        return fail('git-error');
      });
    },
    get diffSinceFlag() {
      return once('dsf', () => {
        const f = flag();
        return f ? diff(`${f.commit}..HEAD`) : null;
      });
    },
    get diffSinceBase() {
      return once('dsb', () => {
        // H-13: the base ref is origin's trunk, or - only when there is no
        // remote-tracking trunk at all - the local trunk (quality-check's
        // `quality-context` picks it the same way).
        for (const ref of BASE_REFS) {
          const r = git(['rev-parse', '--verify', '--quiet', ref]);
          if (r.ok && r.out.trim()) return diff(`${ref}...HEAD`);
        }
        return { files: [], overrideChanged: false, noBase: true }; // No base ref: no exemption (and no speed-mode flag).
      });
    },
    // 3.11.1 (#279): origin's default branch, or null when origin/HEAD is not there or names a branch that is not.
    get defaultBranch() {
      return once('defaultBranch', () => {
        const r = git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
        const m = r.ok && /^refs\/remotes\/origin\/(.+)$/.exec(r.out.trim());
        return m && commit(m[0]) ? m[1] : null;
      });
    },
    // H-11 / H-13: the commit `ref` names (lower case), or null.
    resolveCommit(ref) {
      return commit(ref);
    },
    // `a` is an ancestor of `b` (both shas): true / false, or null on failure.
    ancestor(a, b) {
      return once(`anc:${a}:${b}`, () => {
        const r = git(['merge-base', '--is-ancestor', a, b]);
        if (r.ok) return true;
        return r.status === 1 ? false : fail('git-error');
      });
    },
    diffRange(range) {
      return once(`diff:${range}`, () => diff(range));
    },
    // H-19(d): where a refspec-less push of this branch lands (`origin/main`),
    // or null when git cannot say (then the push itself fails or goes nowhere).
    get pushTarget() {
      return once('push', () => {
        const r = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{push}']);
        return r.ok ? r.out.trim() || null : null;
      });
    },
    // True when the repository has no remote at all. Not read by any rule here:
    // the remote-less hint reads `trunkTracked`, and `hasRemote` is only the
    // fallback for test stubs that do not provide it (D9).
    get hasRemote() {
      return once('remotes', () => {
        const r = git(['remote']);
        return r.ok ? r.out.trim() !== '' : true;
      });
    },
    // D9 / 3.4.3: whether origin - the remote the pull request hints name -
    // has a remote-tracking ref of the trunk, `refs/remotes/origin/<trunk>`
    // exactly (`origin/feature/main` is not it; a publishing or push-only
    // remote's `<remote>/main` does not count). null when git fails.
    trunkTracked(trunk) {
      return once(`tracked:${trunk}`, () => {
        const r = git(['for-each-ref', '--format=%(refname)', `refs/remotes/origin/${trunk}`]);
        if (!r.ok) return null;
        return r.out.split(/\r?\n/).some((ref) => ref.trim() === `refs/remotes/origin/${trunk}`);
      });
    },
    // H-19(a): origin's `owner/repo` (lower case), or null.
    get originRepo() {
      return once('origin', () => {
        const r = git(['remote', 'get-url', 'origin']);
        return r.ok ? repoName(r.out.trim()) : null;
      });
    },
  };
}

// --------------------------------------------------------------------------
// Entry point
// --------------------------------------------------------------------------

function emitBlock(reason) {
  // Both the current PreToolUse schema and the legacy top-level `decision`,
  // so the gate keeps blocking on old and new Claude Code alike.
  console.log(JSON.stringify({
    decision: 'block',
    reason,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  }));
}

// 3.7.1 (D4): Cursor's beforeShellExecution output - an explicit allow, since Cursor does not read silence as one.
function emitCursor(reason) {
  console.log(JSON.stringify(reason === null
    ? { permission: 'allow' }
    : { permission: 'deny', user_message: reason, agent_message: reason }));
}

function main() {
  const cursor = process.argv[2] === 'cursor';
  const block = (reason) => (cursor ? emitCursor(reason) : emitBlock(reason));
  const pass = () => { if (cursor) emitCursor(null); };
  // Buffers, not a string: the cap is in BYTES, and concatenating at the end
  // keeps a multi-byte character that straddles two chunks intact.
  const chunks = [];
  let size = 0;
  let oversized = false;
  process.stdin.on('data', (chunk) => {
    // Bounded memory - an OOM prints nothing, and nothing reads as ALLOW. Past
    // the cap the payload is DROPPED and the hook blocks: reading only the
    // first 64 KB used to hide `echo <65 KB of padding> && git push origin
    // main` from the classifier entirely, and it was allowed in silence.
    if (oversized) return;
    size += chunk.length;
    if (size > MAX_PAYLOAD_BYTES) {
      oversized = true;
      chunks.length = 0;
      return;
    }
    chunks.push(chunk);
  });
  process.stdin.on('end', () => {
    if (oversized) {
      process.stderr.write('quality-gate: hook payload over 1 MB; cannot classify, blocking.\n');
      block(HUGE_PAYLOAD);
      return;
    }
    let command;
    let shell = null;
    let cwd = process.cwd();
    let payload;
    try {
      // Windows producers may prefix JSON with a UTF-8 BOM. Strip only that
      // leading marker so valid payloads do not enter the malformed fail-open.
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, ''));
    } catch (e) {
      // Rule 5, fail-open #1: never block on a payload the hook cannot read -
      // but say so, or a hook that silently stops gating looks like a hook
      // that is passing everything.
      process.stderr.write(`quality-gate: unreadable hook payload (${e.message}); not gating.\n`);
      pass();
      return;
    }
    // Cursor (D4): every beforeShellExecution call is a shell call, with the command at the top level and no tool
    // name - the shell is unknown, so only forms both shells read alike are accepted.
    const input = cursor ? payload : (payload && payload.tool_input);
    const raw = input ? input.command : undefined;
    shell = cursor ? null : shellOf(payload && payload.tool_name);
    if (typeof raw !== 'string' && !cursor && shell === 'posix' && String(payload.tool_name || '').replace(/^.*\./, '') === 'Monitor'
      && input && input.ws !== null && typeof input.ws === 'object') {
      // D1: a Monitor call with only a WebSocket source runs no shell.
      return;
    }
    if (typeof raw !== 'string' && (cursor || shell !== null)) {
      // H-52(5) / H-07: a shell call whose command cannot be read is
      // refused, not waved through.
      process.stderr.write('quality-gate: shell call without a readable command; blocking.\n');
      block(UNREADABLE_COMMAND);
      return;
    }
    if (typeof raw !== 'string') {
      process.stderr.write('quality-gate: unreadable hook payload (tool_input.command is not a string); not gating.\n');
      return;
    }
    command = raw;
    if (typeof payload.cwd === 'string' && fs.existsSync(payload.cwd)) cwd = payload.cwd;
    const ctx = makeCtx(cwd);
    let verdict;
    try {
      verdict = classify(command, ctx, shell);
    } catch (e) {
      // A classifier bug must not become a bypass: fall back to the gate words.
      process.stderr.write(`quality-gate: classifier error (${e && e.message}); judging on gate words alone.\n`);
      verdict = gateWordFallback(command, UNCLASSIFIABLE);
    }
    // 3.7.1: a declaration that cannot be read is reported even when the command goes through.
    for (const note of ctx.state.notes) process.stderr.write(`${note}\n`);
    if (verdict.decision !== 'block') { pass(); return; }
    if (ctx.state.failure === 'not-a-repo' && !verdict.elsewhere) {
      // Rule 5, fail-open #2 - for the payload cwd only: a block decided in
      // the directory a `cd` / `-C` moved to stands (#158).
      process.stderr.write('quality-gate: not inside a git repository; skipping\n');
      pass();
      return;
    }
    block(verdict.reason);
  });
}

// The public API (3.7.0, C3h): fixed, and kept by a test (lib/quality-gate-api.test.js). isHarness, controlHits and
// speedRange take the product's configuration as an optional last argument (no argument: the distributed sets only).
module.exports = { classify, parseSimple, shellOf, isReleaseOnly, isHarness, isGateConfig, hasOverride, speedRange, controlHits };

if (require.main === module) main();
