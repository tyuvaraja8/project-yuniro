---
name: finish-task
description: Wrap up the current unit of work. Runs the full gate, reviews the diff against the project invariants, updates the progress docs, and commits on the current branch. Use when the user says they are done, wants to commit, or asks to wrap up or ship the current task.
disable-model-invocation: true
allowed-tools: Bash(npm run *) Bash(git status *) Bash(git diff *) Bash(git add *) Bash(git commit *) Bash(git branch *)
---

Wrap up the current task. Be honest: if something fails, stop and report it instead of papering over it.

## Steps
1. `git branch --show-current`. If it is `main` or `master`, stop and ask the user to create a branch.
2. Run `npm run check`. If it fails, show the failures and fix them, or stop and explain. Do not weaken or delete tests to get green.
3. Run the `invariant-reviewer` subagent on the diff if anything under `packages/engine/` or `apps/server/` changed. Address every item it marks as a violation.
4. Update `docs/phases.md`: tick completed items, add a short note for anything left partial.
5. Update `docs/decisions.md` with any new assumption (under "My call") or answered open question.
6. Run the `notes-keeper` subagent with a brief covering this task: the session id, what was built, every decision and assumption made (with reasons and rejected alternatives), gotchas hit, behavior changes for the changelog, and what is left. Apply any repo-doc updates it reports.
7. Show `git status` and a diff summary. Propose a commit message in the form `type(scope): summary` with a 2-3 line body.
8. Commit with `git add` for the intended files only (never `.env`, `CLAUDE.local.md`, or stray build output). Do not push.
9. Finish with 2-3 plain-English lines: what changed, how to see it working, and the suggested next task from `docs/phases.md`.
