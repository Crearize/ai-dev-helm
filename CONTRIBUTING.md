# Contributing to ai-dev-helm

## Development Setup

```bash
# Clone the repository
git clone https://github.com/Crearize/ai-dev-helm.git
cd ai-dev-helm

# Run the staged tree in an isolated Linux container with Docker
npm run test:linux
```

## Development with Claude Code

We recommend using **Claude Code** for development, which can leverage the skills defined in `skills/` for structured workflows. The ones in `skills/superpowers/` came from [superpowers](https://github.com/obra/superpowers) and are no longer synced from it (3.9.0): edit them here like any other skill.

- `/brainstorming` — Explore requirements and design before implementation
- `/writing-plans` — Create implementation plans before writing code
- `/quality-check` — Run quality checks before merging

### Testing on Linux

Use Docker in Linux container mode. Check `git status --short`, stage the exact paths to test, then run `npm run test:linux`. The runner refuses unstaged or untracked changes. It transfers the Git tree into a disposable container and checks its tree ID before installing dependencies. It uses Node 26 on Debian trixie, including a current Git. Linux dependencies stay in the container.

For a focused run use `npm run test:linux -- lib/skill-discovery.test.js`. On a Linux checkout with matching tools you can also use `npm ci --legacy-peer-deps --ignore-scripts` followed by `npm test`. CI covers the supported Node versions and runs the Gradle containment test separately. Test PowerShell input to the hooks as data on Linux.

## Pull Request Process

1. **Do not push directly to `main`** — Always create a feature branch
2. **Branch naming**: `[type]/[description]-[issue-number]` (e.g., `feat/add-python-stack-42`)
3. **Create a Pull Request** — PRs require at least **1 reviewer approval** before merging
4. **Stale reviews are automatically dismissed** — If you push new commits after receiving approval, the review resets

## One place for each rule

The review and quality-check rules (severity scale, rounds, verification round, speed mode, deferred review, completion criteria, the hook's complete contract) are written only in the `quality-check` skill (`skills/project/quality-check/SKILL.md` and its `references/`); the numbers live in `shared/documents/quality-policy.md`. The README, the templates and the other documents only name a rule and point at it - do not copy a rule into them. `lib/rule-canon.test.js` checks the canonical markers, the old copies, the links and the skill sizes (a `SKILL.md` stays within 15,000 bytes and 500 lines; move details into `references/`). This rule is for this repository only.

## Versioning Policy

This project follows [Semantic Versioning](https://semver.org/):

| Version | When |
|---------|------|
| **patch** (1.0.x) | Bug fixes, hotfixes, documentation corrections |
| **minor** (1.x.0) | New features, new tech stacks, new skills |
| **major** (x.0.0) | Breaking changes, major restructuring |

Releases are cut by release-please. Its release PR changes only `CHANGELOG.md`, the `version` line of `package.json`, the `version` fields of `package-lock.json` and `.release-please-manifest.json`, so the quality gate exempts it (the `quality-check` skill, "リリースの差分の免除"). The hook judges the diff of the branch that is checked out, so check out the release PR's branch and run `gh pr merge` from there; from a `main` checkout the exemption does not apply.

Before the release PR goes in, check out its branch (its `package.json` has the new version) and try the release on copies of every product that will get it: `node scripts/trial-release.cjs <product folder>...`. Run `git fetch` in those folders first: the copy is of the `origin` branch they have, and the first line of each product names it. It upgrades a copy of each product's default branch, twice and after a stop halfway, checks the install, looks for product lines that were lost, runs the documents' commands through the installed gate, and lists what `leftovers` would keep in the real folder (which is only read). An `NG` line is fixed first. Keep the products' names out of this repository.

The published tarball bundles the runtime dependencies (`@iarna/toml`, `yargs` and what they bring; `bundleDependencies`), so `npx` installs exactly the versions in `package-lock.json`. The `pack` job of `publish.yml` builds it without any third-party code running, and `publish` publishes that file. If a vulnerability is found in a bundled dependency, fix `package-lock.json`, commit it as `fix(deps):` and release it through release-please. Users do not get the fix until the new version is published; keep the previous versions' users in mind when you judge the urgency.

## Adding a Tech Stack

See the [README](README.md#技術スタックの追加) for instructions on adding new tech stacks.

## Reporting Issues

- **Bugs**: Open a [GitHub Issue](https://github.com/Crearize/ai-dev-helm/issues)
- **Security vulnerabilities**: See [SECURITY.md](SECURITY.md)
