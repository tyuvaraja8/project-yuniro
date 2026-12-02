# Build order and progress

Rule: build the engine and the raw data page first. Polished UI after. No LLM in Phase 1 (the product is offline, ADR-006). Each session ends with something you can run and see.
Update checkboxes as work lands. `/finish-task` does this for you.

## Phase 1: demo
Milestone map: S1-S3 = M1 engine core, S4+S6 = M2 rules, S5 = M3 network, S7-S8 = M4 API, S9-S10 = M5 screens, S11-S12 = M6 offline hardening and ship. All SPEC section 8 rule IDs (including Phase 2 ones) are built in M2 (owner decision). No undo (SPEC section 19).

- [x] **S1 Scaffold**: npm workspaces, TypeScript, vitest, lint/format, `npm run check`, folder layout from CLAUDE.md. Resolve S1 rows in decisions.md. _(done in M1; server and UI framework rows stay open until M4/M5)_
- [x] **S2 Schema + parser**: zod schemas (Finding, Patch, Analysis). Parser with exact offsets for links, images, text blocks, headings, tables; protected regions for AMPscript, tokens, mso conditionals. Tests prove offsets round-trip. _(subject/preheader are inputs, not parsed from HTML; unterminated-attribute-quote detection is open, see decisions.md)_
- [x] **S3 Patch model**: apply, conflict detection, revalidate (stale). Golden, property and AC-4 tests: AMPscript and conditionals byte-identical. _(no undo)_
- [x] **S4 Deterministic checks (batch 1)**: SFMC profile; links (format rule, exempt list, empty/placeholder/http/staging/whitespace, suspicious flags); UTMs; tokens + fallbacks; subject/preheader; alt text; unsubscribe. Fixtures for pass / fail / edge / not-provided.
- [x] **S5 Link checking (offline first)**: link-checker port with modes `off` (default), `recorded`, `live` (opt-in, needs acknowledgeEgress); classifier, token resolver from brand samples, fetcher with SSRF guard, HEAD-then-GET, redirect chain, https downgrade, landing capture, soft-404, cache, concurrency/politeness, `unverified` states. Mock network in tests; the egress test stays green with the default mode.
- [x] **S6 Verdict + overrides**: go/no-go, blast-radius ranking, category breakdown, override with note, live recalculation.
- [x] **S7 API + streaming**: create/fetch analysis, stage stream (parse, static, links n/m, advisory, verdict), override endpoints, fix-queue endpoints, export endpoint, self-hosted Node server, in-memory and local-file stores.
- [x] **S8 Raw data page**: plain output of every stage, timings, link results. This is the backend truth check.
- [x] **S9 Analyze page (polished)**: paste box, banner, ranked blockers, highlights, preview, progress bar, Mark as OK, "load broken sample". _(the UI must close its EventSource when `complete` arrives, and read `stages.verdict` before showing a verdict; see decisions.md, M4)_
- [x] **S10 Review queue + applied changes + HTML export** (no undo).
- [x] **S11 Advisory seam (offline)**: provider config guard and stub (done early, in the offline pass), plain-English summary template, egress test over the full flow, no online provider, no LLM calls. _(candidate: deterministic advisory heuristics; needs owner approval)_
- [x] **S12 Broken sample + demo script + offline bundle**: finish `fixtures/emails/broken-sample.html`, run `/run-broken-sample`, tune for zero false positives on negative controls, build the offline bundle and run the broken sample on it with the network disconnected (AC-10), rehearse the demo.

## Phase 2
Built on branch `phase2-breadth` (see `docs/acceptance.md`, "Phase 2 exit gate"). Every item that needs the owner is in `docs/phase2-open-questions.md`.
- [x] **P2-A Per-brand rulesets**: every threshold is a brand setting; phrase lists; rule controls (disable, lower, never raise; the unsubscribe rule is locked); every file in `config/brands` is a ruleset; a brand picker on the Analyze page; `docs/brand-rulesets.md`.
- [x] **P2-B Accessibility depth and clipping**: contrast with inherited colors, transparency, hsl and all named colors; font sizes in every unit; large-text rule; Gmail clipping that says what is lost; a contrast corpus checked against an independent calculation.
- [x] **P2-C Copy depth**: more address formats, more leftover-text patterns (also in the subject, preheader and alt text), more spam signals; hostile-input timing tests and four slow spots fixed.
- [x] **Hosted-model demo mode (ADR-006 amended, owner decision 2026-12-02)**: demo-only `hosted-demo` provider, synthetic-sample gate, AI review and AMPscript explainer, `npm run demo:ai`.
- [ ] Remaining LLM fast-follow (screen-reader transcript, subject/preheader variants, natural-language brand rules); real email needs an approved local model (Q3)
- [x] **Guided fixes ("Fix with your value", Q1/Q9)**: a typed web address (empty, placeholder or staging links), image description (missing or file-name alt text) or new subject line becomes an exact, previewed, final edit; the subject change is recorded as an input change. Deterministic advisory heuristics moved to Phase 3 (Q2).

## Phase 3
- [x] **P3-A Auto fixes**: one button proposes a suggested value for every finding that has one (deterministic, previewed, never overrides a typed value).
- [x] **P3-B Tighter AI**: the demo AI sees only the findings and writes a short rundown (AI-suggested, never part of the verdict).
- [x] **P3-C Seams**: second platform profile as a JSON file (`generic`), job queue interface, storage swap proven over memory and file stores, completion hook (drop folder).
- [x] **P3-D Deterministic heuristics (Q2)**: CONS-001 (offer differs between subject, preheader and body) and CONS-002 (weekday does not match date).
- [x] **P3-E Remaining typed fixes (owner request: Mark as OK is the fallback)**: preheader form with suggestions, contrast color, heading level, postal address, unsubscribe link, spam phrases and wrong dates as wording, subject and preheader findings from any rule. Layout-table role already had an automatic fix. See `docs/fix-coverage.md` for every rule and what is left (code-level findings only).
- [ ] Later LLM (only with an approved local model): ask-the-report chat, override learning, reviewer handoff note
- [ ] Real second ESP syntax (parser patterns from the profile), URL webhook, a database store (need owner choices; see `docs/phase3-outline.md`)
