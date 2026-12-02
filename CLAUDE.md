# CLAUDE.md

## Email Pre-Flight QA

A pre-send gate for finished SFMC (Salesforce Marketing Cloud) marketing email HTML. A user pastes the HTML and gets **GO or NO-GO**, a short ranked list of blockers (not a long lint report), and fixes applied as exact text edits (accepted fixes are final; there is no undo).

SFMC is the first platform, delivered through a profile system so other platforms can be added later. This is a demo-first build that must be integrable later.

**The product keeps email content on the machine (ADR-006, amended 2026-12-02 twice).** No email text, telemetry or model prompt leaves the machine: no cloud store, no cloud host, no model call. Live link checking is ON in the shipped configuration and requests only the web addresses found in the email (set it to off for none). The one other switch that can touch the network is off in the shipped configuration: the **hosted-model demo mode**, which may send only the shipped synthetic demo samples (never pasted or real email) to a hosted model so the AI features can be shown.

**The full specification is `SPEC.md`. It is the source of truth.** Start with section 21 (build guide), then read the sections it points to. Reference data is in Appendices A to E.

## Where things live

- `SPEC.md`: full specification (source of truth).
- `docs/architecture.md`: condensed design. The original PDF is in `docs/source/` (never edit).
- `DECISIONS.md`: three sections: **Decided** (don't change without asking), **My call** (assumed, needs confirmation), **Left to builder** (open).
- `docs/phases.md`: milestone progress. Update it when you finish something.
- `docs/broken-sample-spec.md`: the deliberately broken sample email and what must (and must not) be flagged.
- `.claude/rules/`: path-scoped rules that load when you touch matching files.
- `README.md`: install, dev, test, build and deploy commands.
- Read the relevant doc section before designing anything non-trivial.

## Scope and how to work

- **Phases 1 and 2 are built; Phase 3 (production seams, `docs/phase3-outline.md`) is in progress.** Work from `docs/phases.md`; do not start anything outside it without asking.
- Build in the six milestones from SPEC section 21, in order. Do not start a milestone before the previous one meets its exit criteria:
  1. **M1** engine core
  2. **M2** rules
  3. **M3** network checks
  4. **M4** API and streaming
  5. **M5** screens
  6. **M6** LLM and ship
- Where the spec is silent, choose the simplest option that satisfies the anti-goals in SPEC section 1, and record the choice and reason in `DECISIONS.md`. Ask the owner only about items in SPEC section 19.
- Don't guess SFMC behavior. Add an open question to `DECISIONS.md` and a fixture that pins it down.
- **Out of scope** (leave seams only): pre-development checks, sending or blocking sends, real inbox or deliverability testing, accounts, multi-user.

## Layout (npm workspaces, TypeScript end to end)

- `packages/engine/`: standalone check engine library. No server, UI, web-framework or Vercel imports, ever.
  - `src/schema/` shared zod schemas (findings, patches, analysis, API payloads)
  - `src/parser/` tolerant, position-preserving, SFMC-aware
  - `src/patch/` apply, conflict detection, revalidate (no undo)
  - `src/checks/` deterministic checks (one file per check family)
  - `src/network/` link-checker port (modes off, recorded, live), fetcher, redirect chains, landing-page capture, cache. **The only place a socket may be opened.**
  - `src/profiles/` platform profiles (`sfmc` first)
  - `src/llm/` advisory seam: provider config guard, stub provider, and the demo gate (synthetic-sample allowlist). The hosted client itself lives in `src/network/`.
  - `src/verdict/` verdict and ranking
- `apps/server/`: thin self-hosted Node API layer: HTTP API, streaming progress, HTML export, serves the static UI. The only code that knows the server.
- `apps/web/`: polished UI plus the plain raw-data page. Both read the same JSON API.
- `config/app.json`: the offline switches (link-check mode, storage mode). `config/models.json`: provider guard (stub only).
- `fixtures/`: synthetic sample emails and expected-findings files used by tests.

## Commands

Install, dev, test, build and deploy commands may not exist yet. Create them and document them in `README.md` as you go. Planned set:

- `npm run dev`: server and web together
- `npm run test`: unit tests (vitest). Single package: `npm run test -w packages/engine`
- `npm run typecheck`, `npm run lint`
- `npm run check`: typecheck + lint + test. **This is the gate.** A Stop hook runs it.
- `package.json` is authoritative for libraries and versions. Don't add a dependency without saying why.

## Hard rules

### Verdict and LLM
1. The verdict comes only from deterministic findings plus human overrides. `verdict/` and `checks/` must not import from `llm/`.
2. The LLM is advisory only. It can never create, clear or change a blocker, and its fixes are never auto-applied (SPEC sections 10 and 11).
3. LLM findings are tagged `source: "llm"`, carry confidence, are capped at Warning unless a human promotes them, and must cite an exact HTML span the engine verifies (otherwise dropped). LLM fixes are labeled "AI-suggested" and previewed.
4. If an LLM call fails or times out, that stage shows "skipped" and the deterministic report still completes.
5. Validate every API payload and every LLM response against the shared schema at runtime.

### HTML and fixes
6. Never re-serialize HTML. Every fix is an exact `(start, end, replacement)` text edit against the original string (SPEC section 7).
7. Protected regions are read by rules but never edited, except by a fix that targets the region itself: AMPscript blocks `%%[ ... ]%%`, inline tokens `%%Name%%`, inline AMPscript `%%=...=%%`, system strings, and Outlook conditionals `<!--[if mso]>`.
8. Applying a patch revalidates the others. Overlaps are detected. There is no undo: each proposed fix is accepted or dismissed, and an accepted fix is final. Deterministic checks re-run after each apply.

### Severity discipline
9. Unreachable, bot-blocked, timed-out or tokenized links are "unverified", never blockers. A missing optional field (subject, preheader) is "not provided", never a blocker.
10. Bias to fewer, higher-confidence blockers. False-positive noise is a failure. When unsure, warn.

### Architecture and state
11. One JSON API feeds every viewer. The UI holds no check or verdict logic.
12. The engine has no web-framework or Vercel imports. Only the thin API layer knows the platform.
13. No module-level state across requests. All state goes through the storage interface: in-memory by default, optional local file store. No Redis or other external store.
14. Speed: static results first, then stream. Target a verdict in about 5 seconds with 50+ links.

### Data and privacy
15. Email content never leaves the host. Never log full email HTML, even locally. Fixtures are synthetic.
16. Fixtures use only synthetic data: `example.com`-style domains and made-up names. Never commit real subscriber data or keys.

### Offline (ADR-006)
17. Only `src/network/` may import a network or process module (`http`, `https`, `net`, `dns`, `tls`, `child_process`, `undici`, `axios`, `ws`, ...) or call `fetch`. An architecture test and an ESLint rule enforce it. `analyze()`, `checks/`, `verdict/`, `parser/`, `patch/`, `schema/` and `profiles/` stay pure.
18. Link checking is on in the shipped `config/app.json` (owner decision, 2026-12-02); the schema default stays `off` and `live` needs `linkCheck.acknowledgeEgress: true`. It may request only the email's web addresses, never email content. Tests must not reach the web: any test that runs a whole flow uses an explicit off config or a local server. An egress test blocks every network primitive over the full flow and must stay green.
19. Hosted models are demo-only (ADR-006 amended). The shipped `config/models.json` stays `stub`. The `hosted-demo` provider needs its own config file passed on purpose, `acknowledgeEgress: true`, and a key read from the `OPENROUTER_API_KEY` environment variable (never a file, never logged, never printed). It may send **only the exact content of the shipped synthetic samples** (an exact-content allowlist built from `fixtures/demo/`); any other content is refused in code, not in the UI, and the stage reads "skipped". The hosted client lives in `src/network/` only. No SDK: one `fetch` call. A `local` provider on loopback or a private address remains the route for real email.
20. No remote assets in the UI or the export: no CDN, web fonts, analytics or remote images. The preview frame blocks all remote loads.

## Vocabulary (use exactly these)

- severity: `blocker` | `warning` | `info`. "Review" is a labeled warning, not a fourth level.
- finding source: `rule` | `llm`
- verdict: `go` | `no-go` (no numeric score; pass/warn/fail counts per category)
- link state: `ok` | `ok-redirect` | `broken` | `unverified`
- optional input missing: `not-provided`
- link-check mode: `off` (default) | `recorded` | `live` (opt-in). A link with no result is "not checked", never a blocker.

## LLM provider

The shipped `config/models.json` is `"activeProvider": "stub"` with `allowedProviders: ["stub"]`. The demo mode uses a separate `config/models.demo.json` (`hosted-demo`, free models, synthetic samples only; see rule 19). Everything is built and tested with the stub and a local fake server, so `npm run check` makes no outside call. Free hosted models may keep and train on prompts: that is accepted only because nothing but synthetic content can reach them. Whether a locally hosted model is added for real email is the owner's later decision (SPEC section 10). No key is ever stored in the repo.

## Environment

- Deploy target: a self-hosted offline bundle, one Node.js process on the owner's machine or inside the owner's network (SPEC section 20). No Vercel, Upstash or other cloud service.
- No environment variable is required to run the product. The only one the project ever reads is the optional `OPENROUTER_API_KEY`, and only in demo mode. Settings live in `config/app.json`.
- Never edit `.env`, lockfiles by hand, or `docs/source/`.

## Working agreement

- Work on a branch, never on main. Small, focused commits.
- Use plan mode (Shift+Tab) for the parser, patch model, verdict, schema, and API shape before writing code.
- Checks are test-first: fixture, failing test, implementation.
- Don't change anything marked Decided in `DECISIONS.md` without asking. Record new assumptions under "My call".

## Workflows (type the name)

- `/start-task`: explore, plan against milestones, wait for approval
- `/add-check`: add a deterministic check end to end
- `/add-llm-check`: add an advisory LLM check with all guardrails
- `/run-broken-sample`: run the broken sample and diff against the spec
- `/finish-task`: gate, invariant review, docs update, commit
- Subagents: `invariant-reviewer` (review engine changes), `sfmc-fixture-author` (write realistic fixtures)

## Done means

- Every P1 requirement in SPEC section 2 is implemented and traceable to a test.
- Acceptance criteria AC-1 to AC-10 (SPEC section 15) pass on the offline bundle.
- Every rule ID in SPEC section 8 has a passing and a failing unit test.
- `npm run check` is green, new behavior has a fixture and test, and no hard rule above is violated.
- `docs/phases.md` is updated, and `README.md` and `DECISIONS.md` are complete.

---

# Behavioral guidelines

Guidelines to reduce common LLM coding mistakes. **Tradeoff:** these bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think before coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them. Don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity first

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it. Don't delete it.

When your changes create orphans:
- Remove imports, variables and functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: every changed line should trace directly to the user's request.

## 4. Goal-driven execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:

```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

**These guidelines are working if:** diffs contain fewer unnecessary changes, there are fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.