---
name: add-llm-check
description: Add an advisory LLM-powered check (blank-token read test, landing-page match, alt text quality, consistency, summary, AI-artifact sweep, and similar) with all required guardrails. Use whenever the user wants the LLM to analyze, judge, summarize, or suggest anything about an email.
argument-hint: [what the LLM should judge]
---

Add an advisory LLM check: $ARGUMENTS

LLM output never changes the verdict. Read `.claude/rules/llm-layer.md` before starting.

## Steps
1. Confirm the check is in the phase being built (see `docs/architecture.md` section 7). If it is a later-phase item, say so and ask.
2. Decide which of the ~4 grouped calls it belongs to. Do not add a new call without a reason.
3. Write the extractor: the structured input (links + anchor text, text blocks, alt text, rendered token variants). No raw HTML, no secrets.
4. Define the zod output schema: findings with `span` (exact offsets or verbatim quoted text to resolve), `confidence`, `message`, optional suggested patch with `reason` and `risk`.
5. Write the prompt with a version string (used in the cache key). Ask for JSON only.
6. Post-process: validate against the schema; verify every span exists in the original HTML (drop and log failures); cap severity at `warning`; tag `source: "llm"`; send low-confidence results behind "show more".
7. Failure path: invalid JSON, timeout, or provider error means the stage is `skipped`; the deterministic report still completes.
8. Tests use recorded or mocked responses only: a good response, a response with a bad span (dropped), invalid JSON (skipped), a 429 (backoff), a cache hit.
9. Run `npm run check`, then the `invariant-reviewer` subagent. Update `docs/phases.md`.
