#!/usr/bin/env bash
# Usage: ./scripts/transform-skills.sh <superpowers_skills_dir> <output_dir>
# Copies and transforms superpowers skills for standalone use
# Used by GitHub Actions sync workflow. Harness policy is applied from
# scripts/skill-overlays (see apply-skill-overlays.js).

set -euo pipefail

SRC="$1"
DEST="$2"

# Skills to copy (directory names). 3.9.0 (#256) ships these four only. A skill
# taken off this list takes its overlay (scripts/skill-overlays/<name>) and its
# skills/superpowers/<name> with it: this script neither copies nor deletes a
# skill that is not listed, and a leftover overlay would write its files back.
SKILLS=(
    brainstorming
    writing-plans
    subagent-driven-development
    finishing-a-development-branch
)

# Files to exclude (patterns).
# Only exclude authoring noise that no skill document references.
# Do NOT exclude content files or directories (scripts/, references/,
# examples/, helper scripts): skill documents reference them by relative
# path, and excluding them ships skills with dangling references
# (see issue #63 — subagent-driven-development requires scripts/*).
EXCLUDE_PATTERNS=(
    "CREATION-LOG.md"
    "test-*.md"
)

# Validate the upstream before touching the destination.
#
# Upstream symlinks: npm does not ship them, so a copied link would be missing
# in adopters (and fail the 100755 check on main); following one could copy
# whatever it points at outside upstream. Stop and name it instead. On Windows
# a link checked out with core.symlinks=false (Git for Windows' default) is a
# plain file holding the target path, and MSYS copies links as files, so only
# git's index (mode 120000) still shows it there. Read upstream from a git work
# tree whenever there is one: refuse any link the index records and any file
# it does not track (so the index describes everything that is copied). A
# plain directory is accepted only off Windows, where find sees links.
if [ "$(git -C "$SRC" rev-parse --is-inside-work-tree 2>/dev/null)" = true ]; then
    src_in_git=true
else
    src_in_git=false
    case "$(uname -s)" in
        MINGW* | MSYS* | CYGWIN*)
            echo "::error::On Windows, regenerate from a git clone of upstream: a symlink there is checked out as a plain file, and only git's index records it ($SRC is not in a git work tree)" >&2
            exit 1
            ;;
    esac
fi
# Build the paths by concatenation, not ${SKILLS[@]/#/$SRC/}: since bash 5.2
# (patsub_replacement) an & in the replacement, here in $SRC, is replaced by
# the match, so a path such as .../R&D/... would lose its &.
skill_dirs=()
for skill in "${SKILLS[@]}"; do
    if [ ! -d "$SRC/$skill" ]; then
        echo "::error::Required upstream skill not found: $skill" >&2
        exit 1
    fi
    skill_dirs+=("$SRC/$skill")
done
# One find and two git calls for all skills (each process start is slow on
# Windows).
links=$(find "${skill_dirs[@]}" -type l)
if [ "$src_in_git" = true ]; then
    untracked=$(git -C "$SRC" ls-files --others -- "${SKILLS[@]}")
    if [ -n "$untracked" ]; then
        echo "::error::Upstream file not tracked by git (regenerate from a clean clone of upstream): $untracked" >&2
        exit 1
    fi
    # --error-unmatch: on a case-insensitive file system (Windows, macOS) the
    # [ -d ] above finds a directory renamed by case only, but git's index is
    # case-sensitive and would answer both queries with nothing.
    if ! indexed=$(git -C "$SRC" ls-files -s --error-unmatch -- "${SKILLS[@]}"); then
        echo "::error::An upstream skill directory is not in git's index under the exact name in SKILLS (renamed by case only? update SKILLS)" >&2
        exit 1
    fi
    indexed=$(printf '%s\n' "$indexed" | awk '$1 == "120000"' | cut -f2-)
    links=$(printf '%s\n' "$links" "$indexed" | sed '/^$/d')
fi
if [ -n "$links" ]; then
    echo "::error::Upstream symlink not supported (npm does not ship symlinks): $links" >&2
    exit 1
fi

# Check overlay drift before touching the destination: a drift failure must
# leave it exactly as it was.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
node "$SCRIPT_DIR/apply-skill-overlays.js" check "$SRC"

# v7.1.0's sdd-workspace works out where the plan is from the text of its path,
# so that a deleted plan still finds its workspace. Doing so for a plan that
# exists too, it lost forms 3.8.0 read (#256): "\" (Resolve-Path in PowerShell
# prints it so), a Windows share, a ".." behind a link. The lines added below
# ask the shell where an existing plan is, as 3.8.0 did, and leave the text to
# deleted plans. They go at these lines; stop here, before touching the
# destination, if upstream changed one.
SDD_WORKSPACE=subagent-driven-development/scripts/sdd-workspace
SDD_ANCHORS=('case "$plan" in' 'plan_base=${lex_abs##*/}' 'plan_abs="$plan_dir/$plan_base"')
if [ -f "$SRC/$SDD_WORKSPACE" ]; then
    for anchor in "${SDD_ANCHORS[@]}"; do
        if [ "$(tr -d '\r' < "$SRC/$SDD_WORKSPACE" | grep -cxF -- "$anchor")" != 1 ]; then
            echo "::error::$SDD_WORKSPACE: expected one line '$anchor' to add the reading of plan paths at (upstream changed it? see transform-skills.sh)" >&2
            exit 1
        fi
    done
fi

for skill in "${SKILLS[@]}"; do
    skill_src="$SRC/$skill"
    skill_dest="$DEST/$skill"

    if [ ! -d "$skill_src" ]; then
        echo "::error::Required upstream skill not found: $skill" >&2
        exit 1
    fi

    # Remove the previous copy so files deleted upstream don't linger
    rm -rf "$skill_dest"
    mkdir -p "$skill_dest"

    # Copy files, excluding patterns
    find "$skill_src" -maxdepth 1 -type f | while read -r file; do
        filename=$(basename "$file")
        skip=false

        for pattern in "${EXCLUDE_PATTERNS[@]}"; do
            # shellcheck disable=SC2053
            if [[ "$filename" == $pattern ]]; then
                skip=true
                break
            fi
        done

        if [ "$skip" = false ]; then
            cp "$file" "$skill_dest/"
        fi
    done

    # Copy all subdirectories (scripts/, references/, examples/) — skill
    # documents reference their contents by relative path (see issue #63)
    find "$skill_src" -mindepth 1 -maxdepth 1 -type d | while read -r dir; do
        cp -r "$dir" "$skill_dest/"
    done

    echo "  $skill"
done

# Upstream uses a flat skills/<name>/ layout; this repo nests skills under
# skills/superpowers/<name>/. Rewrite absolute-style upstream paths in the
# copied documents so cross-skill references resolve in consuming projects.
# `sed -i<suffix>` (suffix attached) is the in-place form that GNU and
# BSD/macOS sed both accept. The suffix is unique to this script so removing
# the backups never deletes an upstream file.
for skill in "${SKILLS[@]}"; do
    find "$DEST" -name '*.md' -print0 | xargs -0 sed -i.helm-sed-bak "s|skills/$skill/|skills/superpowers/$skill/|g"
done
find "$DEST" -name '*.helm-sed-bak' -type f -delete

# Upstream files nest code fences inside fenced prompt templates, which breaks
# rendering in some Markdown viewers. Widen the outer fences after copying.
find "$DEST" -name '*.md' -print0 | xargs -0 "$SCRIPT_DIR/fix-nested-fences.sh"

# Files the harness does not ship: subagent-driven-development/references
# (upstream v7's five-round fix loop and final whole-branch review contradict
# the harness's review rounds, which its SKILL.md overlay defines; v7.1.0's
# branch-guard.md repeats what brainstorming and branch-workflow already say -
# a task branch first, never main - and sends the reader to a skill the harness
# does not ship) and brainstorming/builder-check-prompt.md (the harness keeps no
# prompt of its own for that check).
rm -rf "$DEST/subagent-driven-development/references" "$DEST/brainstorming/builder-check-prompt.md"

# Policy lives in harness-owned overlays (scripts/skill-overlays), not line
# patches: each overlay records the hash of the upstream file it was written
# against, so an upstream change fails loudly and names the file.
node "$SCRIPT_DIR/apply-skill-overlays.js" apply "$SRC" "$DEST"

# The lines that read plan paths (see SDD_WORKSPACE above). cat keeps the file's mode.
if [ -f "$DEST/$SDD_WORKSPACE" ]; then
    awk '{ line = $0; sub(/\r$/, "", line) }
    line == "case \"$plan\" in" {
        print "# ai-dev-helm: an existing plan is where the shell finds it. The text of the path, which does not"
        print "# always say (a link, a Windows form), is only for a deleted plan; it is split on \"/\"."
        print "if [ -f \"$plan\" ]; then"
        print "plan_dir=$(dirname \"$plan\")"
        print "case \"$plan_dir\" in [A-Za-z]:) plan_dir=\"$plan_dir/\" ;; esac # dirname C:/plan.md is C:"
        print "plan_dir=$(CDPATH=\"\" cd -P -- \"$plan_dir\" && pwd -P)"
        print "plan_abs=\"${plan_dir%/}/$(basename \"$plan\")\""
        print "else"
        print "if command -v cygpath >/dev/null 2>&1; then plan=$(cygpath -u -- \"$plan\"); fi"
    }
    line == "plan_base=${lex_abs##*/}" {
        print "# ai-dev-helm: keep the \"//\" of a Windows share, which the join above made one \"/\"."
        print "if command -v cygpath >/dev/null 2>&1; then case \"$raw_abs\" in //[!/]*) lex_abs=\"/$lex_abs\" ;; esac; fi"
    }
    { print }
    line == "plan_abs=\"$plan_dir/$plan_base\"" { print "fi # ai-dev-helm: the end of the deleted plan" }
    ' "$DEST/$SDD_WORKSPACE" > "$DEST/$SDD_WORKSPACE.helm-tmp"
    cat "$DEST/$SDD_WORKSPACE.helm-tmp" > "$DEST/$SDD_WORKSPACE"
    rm -f "$DEST/$SDD_WORKSPACE.helm-tmp"
fi

# npm ships file modes. Keep every shipped file that starts with a shebang
# executable, so a script upstream adds as 644 (or whose mode it drops) still
# reaches adopters executable and the sync PR keeps the main build green.
find "$DEST" -type f -print0 | while IFS= read -r -d '' file; do
    if [ "$(head -c 2 "$file")" = '#!' ]; then chmod +x "$file"; fi
done

echo "Done. Transformed ${#SKILLS[@]} skills."
