# Phase 3 outline (production seams)

> **Status 2026-12-02:** built: Auto fixes (P3-A in `docs/phases.md`), the tighter AI rundown, platform profiles as files, the job queue seam, the completion hook, CONS-001 and CONS-002. Not built: a real second ESP syntax, a URL webhook, a database store, the remaining typed fixes, a local model. See `docs/phases.md`.

Drawn up on 2026-12-02 so that Phase 2 can close even if live AI inference stays flaky. Scope comes from
SPEC section 18 (Phase 3: later LLM list, persistence, integration hooks, an additional platform profile)
plus the items parked during Phase 2. Nothing here is started.

**Exit gate (SPEC section 18):** the engine is unchanged when storage and a queue are swapped in, and a
second platform profile loads without engine edits.

## Closing Phase 2 first (small, time-boxed)

Phase 2 is feature-complete. What is left is the live AI demo, and it has a hard stop:

1. Run `npm run demo:probe` once. It times each model on a one-word question and says which answer, how
   slowly, and why the others fail.
2. Run `npm run demo:ai` once with the updated request (low reasoning effort) and `openrouter/free` at
   the end of the queue.
3. **If it works:** record the log lines, merge, done.
4. **If it still fails:** stop debugging the hosted models. Take the fallback below and move to Phase 3.

**Fallback for the live demo: replay a recorded answer.** Save one real reply per demo sample (from the
`model_reply` log, or written by hand from a reply you accept) and add a `replay` provider that returns
it for those exact samples, labeled "Recorded AI answer" in the screen. Same gate (only the shipped
synthetic samples), no network, no key, no waiting. It shows the AI findings and AMPscript explanations
exactly as the live path would, and the screen says it is a recording. About half a session.

## Order of work

| Step | What | Why this order | Done means | Size |
| --- | --- | --- | --- | --- |
| P3-A | **Storage and queue seams proven**: a second storage implementation (for example SQLite or a folder-per-analysis store with locking) and an in-process queue interface, behind the existing `Storage` interface | It is the exit gate's first half, and the interface already exists | The full test suite runs against both stores with no engine change; `analyze()` untouched | 1 to 2 sessions |
| P3-B | **Second platform profile** (candidate: Adobe Campaign or Braze, owner's choice) loaded from `profiles/` | Second half of the exit gate | A fixture email for the new platform gets platform-correct findings; no edit under `checks/`, `parser/`, `patch/` or `verdict/` | 2 sessions |
| P3-C | **Integration hooks**: a signed webhook or file drop when an analysis finishes (verdict, blockers, export link), off by default and never sending email content | Production use needs the verdict to reach other tools | A hook fires once per finished analysis in a test, carries ids and counts only, and the egress test stays green with hooks off | 1 session |
| P3-D | **Deterministic advisory heuristics** (Q2): blank-token read test; consistency of discounts, dates and weekdays across subject, body and footer | Real value with no model, and it removes the hosted-AI dependency from the story | Each heuristic has pass, fail and exempt fixtures; findings are warnings; the verdict is unchanged | 1 to 2 sessions |
| P3-E | **Remaining typed fixes**: preheader (its own form, like the subject), contrast color, heading order, layout-table role, postal address | Finishes "every blocker or warning can be fixed by a person" | Each rule has a form, a refusal test and a golden patch test | 1 session |
| P3-F | **Local model for real email** (Q3), only with an approved runtime and approved weights | The only way AI features may ever touch real email; the hosted demo path stays demo-only | The `local` provider answers on loopback; every guardrail test passes with it; documented install | Needs an owner decision first |

## Needs you before it can start

- P3-B: which second platform.
- P3-A: whether a database file (SQLite) is acceptable to ship, or the store must stay plain files.
- P3-C: what the hook should reach (a URL, a folder, a queue name).
- P3-F: an approved local runtime and where its model files come from (your laptop policy decides this).

## Not in Phase 3

Sending or blocking sends, real inbox or deliverability testing, accounts and multi-user, anything that
sends real email content off the machine.

## Already waiting on you from earlier work

- Run `npm run bundle` on a machine with the network off and rehearse the demo (steps in `docs/runbook.md`).
- Confirm or overrule the "My call" entries added during Phase 2 in `docs/decisions.md`.
