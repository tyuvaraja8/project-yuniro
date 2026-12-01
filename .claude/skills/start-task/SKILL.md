---
name: start-task
description: Begin a new unit of work on the Email Pre-Flight QA project. Use at the start of every session or whenever the user says what they want to build next, names a phase or session (S1-S12), or asks "what should we do next". Explores the repo, reads the design, and produces a short plan for approval before any code is written.
argument-hint: [session id or task description]
---

Starting task: $ARGUMENTS

If no argument was given, read `docs/phases.md`, find the first unchecked item, and propose it.

## Steps
1. Read `docs/phases.md` and the part of `docs/architecture.md` that covers this task. Read `docs/decisions.md` for anything Decided or Open that touches it.
2. Read `../knowledge/INDEX.md`, then the decisions, gotchas and latest session note that touch this task. Treat gotchas as constraints on the plan.
3. Look at the code that already exists in the affected folders. Do not assume; open the files.
4. List which invariants in CLAUDE.md this task could violate and how the plan avoids that.
5. Produce a plan, 10 lines or fewer:
   - What will exist at the end, and how the user can see it working
   - Files to create or change
   - Test and fixture strategy (positive, negative, exempt, not-provided)
   - Any decision from the Open table that must be made now, with a recommended answer and a plain-English trade-off
   - What is explicitly out of scope for this task
6. Stop and wait for approval. Do not write code in this step. If the task touches the parser, patch model, verdict, schema, or API shape, ask the user to switch to plan mode (Shift+Tab) first.
