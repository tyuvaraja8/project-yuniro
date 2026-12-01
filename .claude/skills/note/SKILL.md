---
name: note
description: Capture a decision, gotcha, assumption, open question or lesson into the knowledge vault right now. Use when the user types /note, says "write that down" or "remember this", or when a real decision or discovery has just happened mid-task.
argument-hint: [what to record, e.g. "decided SSE over WebSocket because ..."]
---

Record this in the knowledge vault: $ARGUMENTS

## Steps
1. If no argument was given, summarize the most recent decision or discovery from this conversation and use that.
2. Build a self-contained brief for the `notes-keeper` subagent: type (decision, gotcha, change, question, session), what happened, why, alternatives considered, related files or fixtures, and the current session id. The subagent cannot see this conversation, so include everything it needs.
3. Run the `notes-keeper` subagent with that brief.
4. If it reports that `docs/decisions.md` or `docs/phases.md` needs an update, make that update yourself (never change anything under "Decided" without asking).
5. Tell the user in one or two lines which note was written or changed, with its path.
