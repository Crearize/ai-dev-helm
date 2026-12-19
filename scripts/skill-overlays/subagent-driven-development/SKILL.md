---
name: subagent-driven-development
description: Use when independent bounded tasks benefit from delegation during implementation
---

# Subagent-Driven Development

Choose delegation by total effort: briefing, implementation, rediscovery, integration, and rework. The parent may implement or fix code directly. Do not require a particular implementation model or forbid the parent model from writing code. Select available models for task difficulty and use the runtime's actual tool contract.

Delegate only work with clear ownership, interfaces, acceptance criteria, and useful independence. Parallel tasks must not edit the same files or depend on unfinished shared state. Give each worker concise requirements, relevant source paths, the workspace, constraints, and expected verification; do not ask it to transcribe a complete implementation from a plan.

Use [implementer-prompt.md](implementer-prompt.md) as an optional brief template. The controller integrates results, resolves dependencies, and can handle a small fix itself. Workers report evidence and uncertainties; they do not launch extra reviewers. Maintain a concise progress record only when it aids resumption, using existing runtime records where available.

Run appropriate tests while implementing. After integration, use the project's independent quality-check and its review budget. There is no mandatory task-by-task review, spec/quality double review, or additional whole-branch reviewer. A targeted investigation can still be requested when a concrete unresolved concern requires another perspective; account for it in the existing review budget.

The task-brief and workspace scripts remain optional utilities for larger handoffs. Run this skill's scripts by their absolute path from the working tree you are executing in, without `-C DIR`: they act on the current directory's repository, never the one the plan file sits in, and `-C` changes directory without clearing `CDPATH`. Let task-brief write to its default file under `.superpowers/sdd/` instead of passing OUTFILE: when it succeeds it replaces whatever file is at the output path (a failure leaves that file as it was). Legacy task review/re-review templates are optional formats for an explicitly selected quality-check investigation, not additional gates. Do not create their ledgers, snapshots, or packages unless the chosen workflow needs them.

Workers report changed files, test evidence, deviations from the design and limitations to the controller; the controller records the deviations. Before completion, verify the integrated result; the report to the user follows the final-message rule in `documents/development/development-policy.md` §1.0 "承認後の進め方" (deviations from the design only; test evidence goes into the PR body). Continue integration within existing authorization and project branch policy.
