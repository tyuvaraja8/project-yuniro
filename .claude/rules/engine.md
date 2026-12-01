---
paths:
  - "packages/engine/**"
---

# Engine rules

- The engine is a library. No imports from `apps/*`, no HTTP, no UI concerns, no global state.
- Spans are character offsets into the ORIGINAL pasted string. Never re-serialize or normalize the HTML. Do not mutate the input.
- Every finding carries `{start, end}`, a stable `checkId`, a `severity`, and a `source`. Every check is a pure function of (parsed document, profile, config). Same input gives the same output. No `Date.now()` or randomness inside deterministic checks; inject a clock if a check needs "today".
- Fixes are `Patch` objects `{start, end, replacement}`. Before proposing one, confirm the range does not intersect a protected region. If it does, propose no fix and say why.
- `verdict/` and `checks/` must never import from `llm/`. Keep an architecture test that fails if they do.
- Missing optional input returns a `not-provided` result. Unreachable, bot-blocked, timed-out and tokenized links return `unverified`. Neither is ever a blocker.
- Prefer fewer, higher-confidence findings. A check that cannot be sure emits a warning, not a blocker.
- Schemas live in `src/schema/` (zod). Parse at every boundary (API in, LLM out). Types come from the schemas.
- Errors in one check must not take down the run: catch per check, emit an `info` finding "check failed" with the check id, continue.
