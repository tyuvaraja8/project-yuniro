# Decisions log

Claude: don't change **Decided** items without asking. Add new assumptions under **My call**. Move items between sections only when the owner confirms.

## Decided (owner confirmed)
- Scope starts at finished HTML; pre-development checks are out.
- First platform SFMC, via a profile system.
- Link format rule: `https://www.` form required; only no-subdomain (apex) links fail; any other subdomain passes.
- Suspicious-link flags: raw IP, shorteners, lookalike/punycode, anchor-vs-href domain mismatch, `user@host`.
- Live link checks: status, redirect chains, landing-page checks.
- LLM provider: OpenRouter (1,000 req/day tier available).
- First-demo LLM scope: blank-token read test, landing-page match, alt text quality, cross-element consistency, plain-English summary, fix suggestions.
- Review queue page, applied-changes page (exact before/after diffs), HTML export, progress bar, raw data page + polished UI over one data source.
- No from-name field; subject and preheader optional.

## Decided at M1 kickoff (owner confirmed in chat, 2026-12-01)
- Build ALL rule IDs in SPEC section 8 now, including the Phase 2 ones (CMP-002, TXT-001, A11Y-001..005, SPAM-001/002). Phase 2 LLM fast-follow features and per-brand ruleset machinery stay out.
- Repo layout follows `CLAUDE.md` (`parser`, `checks`, `network`, `apps/server` + `apps/web`), not the SPEC section 21 names. One decisions file: this one. The 12 sessions below map to milestones: S1-S3 = M1, S4+S6 = M2, S5 = M3, S7-S8 = M4, S9-S10 = M5, S11-S12 = M6.
- No undo anywhere (SPEC section 19). Each fix is accepted or dismissed; accepted is final. (Stale undo wording was removed from `CLAUDE.md`, `.claude/rules/web-ui.md`, `docs/architecture.md` and `docs/phases.md`.)
- An apex link that times out or is bot-blocked is "unverified" plus a Review warning; only a confirmed 4xx/5xx/DNS failure is a LINK-001/LINK-009 blocker (NFR-06 beats the "unreachable critical link" line in SPEC section 11).
- Sample emails: use the union of SPEC Appendix A and `docs/broken-sample-spec.md`; Appendix A wins on conflicts.
- Small rulings: primary CTA = first button-like link, else the largest text link, in document order; apex detection uses a small built-in two-level suffix list (co.uk etc.); only the higher subject rule fires above 70 characters; missing preheader = not-provided; the 429 error applies only to LLM-budget exhaustion and create still succeeds; anything unclassifiable is "cannot determine" at info level.

## My call (assumed by the design author; confirm before relying on them)
- Undo for applied changes. **Superseded: no undo (see above).**
- TypeScript/Node, in-memory state.
- Exempt-from-format-rule list: `mailto:`, `tel:`, `#` anchors, SFMC system strings.
- "Mark as OK" = per-finding human override with a note.
- LLM findings capped at Warning; AI-suggested fixes never auto-applied.
- Tokenized URLs: resolve with sample values, else "unverified".
- Missing optional subject/preheader = "not provided", never a blocker.
- Blocker list and subject thresholds (warn ~50, block ~70).
- `www` fix proposed only after the www host is confirmed to resolve; failing link that lands live is downgraded to Review.

## My call, made while building M1 (builder's choices; confirm or overrule)
- **Libraries (checked against current docs, 2026-12-01):** `zod` 4, `htmlparser2` 12, `vitest` 5, `fast-check` 4, `eslint` 10 + `typescript-eslint` 8, `prettier` 3. **TypeScript is pinned to ~6.0.3**: latest is 7.0.2, but `typescript-eslint` only supports TypeScript below 6.1.
- **Parser design:** htmlparser2 reads a copy of the HTML in which protected regions are replaced by same-length `_` placeholders; a small own scanner reads attributes (htmlparser2 gives no attribute offsets). All offsets are UTF-16 code units into the original string, `end` exclusive. Text blocks keep tokens but drop AMPscript blocks and mso content.
- **Unclosed `%%[` or `%%=` ends at the end of its line or the first `<`/`>`, not at the end of the document.** Swallowing the rest of the email would hide the real unsubscribe link and create a false CMP-001 blocker. A quote directly before the `>` stays outside the region so a surrounding attribute still closes. TOK-002 reads `closed: false`.
- **Inline AMPscript closer:** an `=%%` that is really the `=` of a following token (`?k=%%_subscriberkey%%`) does not close an earlier unclosed `%%=`, unless it follows a `)` (so `%%=v(@a)=%%Smith%%=v(@b)=%%` stays two regions).
- **LLM patches never touch protected regions, not even by exact span; only rule patches may target a whole region.** Replacement text containing `%%`, `<!--[if` or `<![endif]` is rejected unless the patch targets a whole region (reason `protected-syntax`). Non-integer/NaN offsets and spans that split a surrogate pair are rejected as `out-of-range`.
- **Known risks carried into M2 (found by the M1 invariant review, not fixed in M1):** (a) an unclosed `%%[` protects only its first line, so rule authors must propose no fix after the start of an unclosed AMPscript block; (b) links and images inside `<!--[if mso]>` blocks are invisible to every check (decide in M2 whether to read them); (c) a nested mso block ends at the first `<![endif]-->`, and the `<![if !mso]> ... <![endif]>` form is not handled; (d) after an apply, `PatchState.regions` still describes the original: rules must re-parse `current`; (e) a `=%%` inside an AMPscript string literal closes the region early.
- **mso conditionals:** `<!--[if ...]> ... <![endif]-->` is one region; an unclosed one is not a region. For the revealed form (`<!--[if !mso]><!-->` ... `<!--<![endif]-->`) only the opener and closer comments are protected; the content between them is normal HTML. Any `[if ...]` condition counts, not just `mso`.
- **Overlapping regions:** the outermost wins (an AMPscript block inside an mso block is part of the mso region).
- **Patch shape:** `Patch` gets an `expected` field (the original text at the span) so drift is detectable. Touching edits are allowed; two insertions at the same point conflict; a patch may touch a protected region only by matching its exact span (for example replacing `%%FirstName%%` with a fallback). Applied batches run in descending offset order; patches that overlap an applied one become `stale`.
- **Offset maps:** `originalToCurrent` takes `edge: "start" | "end"` so text inserted right next to a span is never counted inside it; `currentToOriginal` returns null inside inserted text.
- **Parse issues:** a document whose tail cannot be tokenized (for example an unterminated tag swallowing the rest) reports `unparsed-tail`. An unterminated attribute quote that is closed by a later quote is NOT detected yet; revisit in M2 (a TOK/HTML-structure finding).
- **Tooling:** Prettier ignores `*.md` (owner's docs are not reformatted); `.gitattributes` forces LF for source and leaves `fixtures/**` byte-exact (CRLF fixture).
- **Test hygiene:** two of my own test expectations were wrong and were corrected deliberately (an offset-boundary assertion, and a corpus assertion that expected an unparsed-tail on the malformed fixture). No test was weakened to hide a code bug; the mutation check (protection disabled) makes 8 tests fail.
- **Fixture author caveat:** the corpus fixtures and their `.regions.json` oracles were written without being able to run them. The corpus test is their first real verification; it found one oracle/definition clash (the `k=%%` case above), resolved by the inline-closer rule.

## Left to the builder (open; decide in the sessions noted, record the answer here)
| Question | Decide in | Answer |
|---|---|---|
| HTML parser that gives exact offsets and tolerates SFMC syntax (e.g. htmlparser2 vs parse5 vs custom tokenizer for protected regions) | Session 2 | **Answered (M1):** htmlparser2 12 on a masked copy plus an own protected-region pass and attribute scanner. |
| Server framework + streaming transport (SSE vs WebSocket) | Session 1 | Streaming = SSE (SPEC ADR-004). Server framework: decide at M4 (Vercel functions). |
| UI framework | Session 1 | Open until M5. |
| Test runner / lint / format | Session 1 | **Answered (M1):** Vitest + fast-check, ESLint (flat config) + Prettier, `npm run check`. |
| Exact SFMC "has a fallback" patterns per AMPscript form | Session 3 (validate against real templates in `fixtures/sfmc/`) | |
| Full SFMC system-string list | Session 3 | |
| OpenRouter model + fallback order; vision-capable model for alt text | Session 11 | |
| Color-contrast method and dark-mode handling | Phase 2 | |
| Heuristic: content images vs tracking pixels vs spacers | Session 3 | |
| Link-check concurrency and timeout values | Session 5 | |

## Open questions for the owner (unverified; do not assume)
- OpenRouter prompt-retention policy. Until confirmed, LLM layer is sample-content-only. **Still open.** Owner wants to use the Nemotron 3 Ultra free model via OpenRouter; the model's id and its providers' data policies must be checked and recorded in `config/models.json` before any real email content is sent (needed from M6). Owner asked how to verify; see the chat answer on 2026-12-01.

- **Open, to test in M6:** the spec sets `data_collection: deny` on every request, but the free Nemotron 3 Ultra and Gemma 4 26B/31B endpoints reportedly each run on one provider that retains prompts (NVIDIA: logs, may train; Google: about 55 days, no training; all third-party, unverified, openrouter.ai was unreachable from the build machine). With `deny`, OpenRouter may route to no free endpoint, so the LLM stage would show "skipped". Until the owner verifies a model, the LLM layer is synthetic-content-only (the builder's recommendation; owner has not ruled on real content).

### Answered by the owner (2026-12-01)
- Tokenized sample values per brand: none exist yet. The builder invents synthetic ones (fake data only) in the example brand's `tokenSampleValues`. _(My call, from owner permission.)_
- UTM parameters and campaign pattern: no fixed set or pattern. The builder invents defaults: `utm_source`, `utm_medium`, `utm_campaign` required, campaign pattern `^[a-z0-9_]+$` (already in `config/brands/example-brand.json`). _(My call, from owner permission.)_
- **Decided:** an apex link that lands on a live page is only a Review warning (LINK-002) for the SFMC use case. (Moved from the open list.)
