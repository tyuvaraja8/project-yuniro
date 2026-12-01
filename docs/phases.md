# Build order and progress

Rule: build the engine and the raw data page first. Polished UI after. LLM last. Each session ends with something you can run and see.
Update checkboxes as work lands. `/finish-task` does this for you.

## Phase 1: demo
- [ ] **S1 Scaffold**: npm workspaces, TypeScript, vitest, lint/format, `npm run check`, folder layout from CLAUDE.md. Resolve S1 rows in decisions.md.
- [ ] **S2 Schema + parser**: zod schemas (Finding, Patch, Analysis). Parser with exact offsets for links, images, text blocks, subject/preheader; protected regions for AMPscript, tokens, mso conditionals. Tests prove offsets round-trip.
- [ ] **S3 Patch model**: apply, conflict detection, revalidate, undo. Golden tests: AMPscript and conditionals byte-identical after unrelated patches.
- [ ] **S4 Deterministic checks (batch 1)**: SFMC profile; links (format rule, exempt list, empty/placeholder/http/staging/whitespace, suspicious flags); UTMs; tokens + fallbacks; subject/preheader; alt text; unsubscribe. Fixtures for pass / fail / edge / not-provided.
- [ ] **S5 Network checks**: HEAD-then-GET, redirect chain, https downgrade, landing capture, soft-404, cache, concurrency/politeness, `unverified` states. Mock network in tests.
- [ ] **S6 Verdict + overrides**: go/no-go, blast-radius ranking, category breakdown, override with note, live recalculation.
- [ ] **S7 API + streaming**: create/fetch analysis, stage stream (parse, static, links n/m, LLM, verdict), override endpoints, fix-queue endpoints, export endpoint, in-memory state.
- [ ] **S8 Raw data page**: plain output of every stage, timings, link results. This is the backend truth check.
- [ ] **S9 Analyze page (polished)**: paste box, banner, ranked blockers, highlights, preview, progress bar, Mark as OK, "load broken sample".
- [ ] **S10 Review queue + applied changes + undo + HTML export**.
- [ ] **S11 LLM layer (first-demo list)**: client, fallback chain, cache, 429 backoff, call counter, span verification, schema-validated output, skipped-stage behavior, the four grouped calls. Mocked tests plus recorded responses.
- [ ] **S12 Broken sample + demo script**: finish `fixtures/emails/broken-sample.html`, run `/run-broken-sample`, tune for zero false positives on negative controls, rehearse the demo.

## Phase 2
- [ ] Accessibility and spam checks beyond basics (contrast, heading order, size/clipping)
- [ ] Fast-follow LLM: screen-reader transcript, AMPscript explainer, subject/preheader variants, natural-language brand rules
- [ ] Per-brand rulesets in config

## Phase 3
- [ ] Later LLM: ask-the-report chat, override learning, reviewer handoff note
- [ ] Persistence and integration hooks
