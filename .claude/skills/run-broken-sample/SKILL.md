---
name: run-broken-sample
description: Run the deliberately broken sample email through the engine and compare the result to docs/broken-sample-spec.md, reporting missed detections and false positives. Use when the user wants to demo, smoke-test, tune for noise, or check that the pre-flight catches everything it should and nothing it shouldn't.
---

Evaluate the engine against the broken sample.

## Steps
1. Read `docs/broken-sample-spec.md`. Check that `fixtures/emails/broken-sample.html` (plus subject and preheader files) exists. If not, say what is missing and offer to build it with the `sfmc-fixture-author` subagent.
2. Run the engine on it with the network layer mocked from `fixtures/` (and, only if the user asks, live network). LLM off unless the user says otherwise.
3. Build a table with every row of the spec: Expected vs Actual, with Pass / MISSED / WRONG SEVERITY.
4. Check every negative control (N1-N10). Any flagged control is a false positive: list it first. False positives are the worst failure for this project.
5. Check the verdict: NO-GO, with blockers ranked per the spec's expected order.
6. If the user has applied fixes, confirm the verdict updated and protected regions are byte-identical.
7. Summarize in 5 lines or fewer: counts, the worst misses, the worst false positives, and the single next fix to make. Do not change code in this step unless asked.
