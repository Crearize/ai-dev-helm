# Harness skill overlays

`transform-skills.sh` copies the selected upstream superpowers skills, then
`apply-skill-overlays.js` applies the files here on top. The harness owns these
files; they carry the harness policy (proportional workflow, Design Gate with
design review before implementation, model-table references).

- `<skill>/<file>` replaces the upstream file (or adds a harness-only file).
- `<skill>/<file>.prepend` is prepended to the upstream file.
- `manifest.json` records, per file, the SHA-256 of the upstream file the
  overlay was written against (`null` when upstream has no such file).

If upstream changes a file an overlay owns, the sync fails and names the file.
Compare that file between the `upstreamVersion` in the manifest and the new
release, port what matters into the overlay, then run
`node scripts/apply-skill-overlays.js update <upstream_skills_dir> <version>`,
write the same `<version>` to `.superpowers-version`, regenerate
`skills/superpowers` with `scripts/transform-skills.sh` from a clean git clone
of upstream (it refuses upstream symlinks, untracked files and a skill
directory that is not in git's index under the exact name in `SKILLS`, such
as one renamed by case only; on Windows,
where a symlink checks out as a plain file, it refuses anything but a git
work tree), and run
`npx vitest run lib/skill-transform.test.js`. The scheduled sync reports such
drift as an issue instead of failing every day; once `.superpowers-version`
is the latest release, the sync has nothing left to do and does not close that
issue, so close it from the PR (`Closes #<issue>`).

When upstream moves, removes or adds files (3.7.0, #206):

- A replacing overlay whose upstream file is removed stays as a harness-owned
  file (`update` records `null`; upstream shipping the name again is drift) or
  is deleted when the harness no longer needs it.
- A `.prepend` overlay follows the file to its new path (it needs the upstream
  hash, so it cannot stay behind).
- `update` records the upstream files of each skill whose `SKILL.md` an overlay
  replaces (`inventory` in `manifest.json`). A file upstream adds or removes
  there later is drift: decide to ship it, or drop it in `transform-skills.sh`
  with the reason (v7.0.1's `subagent-driven-development/references/` and
  `brainstorming/builder-check-prompt.md` are dropped there).
- A skill the harness stops shipping (3.9.0, #256) leaves `SKILLS` in
  `transform-skills.sh`, `scripts/skill-overlays/<name>/` and
  `skills/superpowers/<name>/` together: the script neither copies nor deletes
  a skill it does not list, and a leftover overlay would write its files back
  (`lib/skill-transform.test.js` fails on one).
- Do not write `$1`, `$ARGUMENTS` and similar in a skill body: Claude Code
  replaces them with the arguments the skill was invoked with.
