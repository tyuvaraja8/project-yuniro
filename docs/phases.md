# Build order and progress

Rule: build the engine and the raw data page first. Polished UI after. LLM last. Each session ends with something you can run and see.
Update checkboxes as work lands. `/finish-task` does this for you.

## Phase 1: demo
Milestone map: S1-S3 = M1 engine core, S4+S6 = M2 rules, S5 = M3 network, S7-S8 = M4 API, S9-S10 = M5 screens, S11-S12 = M6 LLM and ship. All SPEC section 8 rule IDs (including Phase 2 ones) are built in M2 (owner decision). No undo (SPEC section 19).

- [x] **S1 Scaffold**: npm workspaces, TypeScript, vitest, lint/format, `npm run check`, folder layout from CLAUDE.md. Resolve S1 rows in decisions.md. _(done in M1; server and UI framework rows stay open until M4/M5)_
- [x] **S2 Schema + parser**: zod schemas (Finding, Patch, Analysis). Parser with exact offsets for links, images, text blocks, headings, tables; protected regions for AMPscript, tokens, mso conditionals. Tests prove offsets round-trip. _(subject/preheader are inputs, not parsed from HTML; unterminated-attribute-quote detection is open, see decisions.md)_
- [x] **S3 Patch model**: apply, conflict detection, revalidate (stale). Golden, property and AC-4 tests: AMPscript and conditionals byte-identical. _(no undo)_
- [x] **S4 Deterministic checks (batch 1)**: SFMC profile; links (format rule, exempt list, empty/placeholder/http/staging/whitespace, suspicious flags); UTMs; tokens + fallbacks; subject/preheader; alt text; unsubscribe. Fixtures for pass / fail / edge / not-provided.
- [ ] **S5 Network checks**: HEAD-then-GET, redirect chain, https downgrade, landing capture, soft-404, cache, concurrency/politeness, `unverified` states. Mock network in tests.
- [x] **S6 Verdict + overrides**: go/no-go, blast-radius ranking, category breakdown, override with note, live recalculation.
- [ ] **S7 API + streaming**: create/fetch analysis, stage stream (parse, static, links n/m, LLM, verdict), override endpoints, fix-queue endpoints, export endpoint, in-memory state.
- [ ] **S8 Raw data page**: plain output of every stage, timings, link results. This is the backend truth check.
- [ ] **S9 Analyze page (polished)**: paste box, banner, ranked blockers, highlights, preview, progress bar, Mark as OK, "load broken sample".
- [ ] **S10 Review queue + applied changes + HTML export** (no undo).
- [ ] **S11 LLM layer (first-demo list)**: client, fallback chain, cache, 429 backoff, call counter, span verification, schema-validated output, skipped-stage behavior, the four grouped calls. Mocked tests plus recorded responses.
- [ ] **S12 Broken sample + demo script**: finish `fixtures/emails/broken-sample.html`, run `/run-broken-sample`, tune for zero false positives on negative controls, rehearse the demo.

## Phase 2
- [ ] Accessibility and spam checks beyond basics (contrast, heading order, size/clipping)
- [ ] Fast-follow LLM: screen-reader transcript, AMPscript explainer, subject/preheader variants, natural-language brand rules
- [ ] Per-brand rulesets in config

## Phase 3
- [ ] Later LLM: ask-the-report chat, override learning, reviewer handoff note
- [ ] Persistence and integration hooks
