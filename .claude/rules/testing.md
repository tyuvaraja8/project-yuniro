---
paths:
  - "**/*.test.ts"
  - "**/*.test.tsx"
  - "fixtures/**"
---

# Testing rules

- Vitest. Tests sit next to the code (`foo.ts`, `foo.test.ts`). Shared HTML lives in `fixtures/`.
- Each check gets fixtures for: pass, fail, edge, exempt, and (when it depends on an optional field) not-provided.
- Negative controls matter as much as positives. A check isn't done until a test proves it does NOT flag the exempt and fine cases in `docs/broken-sample-spec.md`.
- Patch tests are golden tests: apply, compare to the exact expected string, and assert protected regions are byte-identical.
- Determinism test: run an analysis twice on the same input and assert deep-equal findings and verdict.
- Offsets test: for every finding, `html.slice(span.start, span.end)` must contain what the finding claims.
- Network and LLM are always mocked. No live HTTP in unit tests.
- Never weaken or delete a test to make it pass. If a test is wrong, say why and fix it deliberately.
