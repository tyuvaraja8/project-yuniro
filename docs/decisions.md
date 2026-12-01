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

## My call, made while building M2 (builder's choices; confirm or overrule)
- **Rule count:** SPEC section 8 lists 33 rule IDs (not 37 as first estimated); all 33 are built, each with a failing and a passing case in `packages/engine/src/checks/coverage.test.ts`.
- **How rules run:** each rule returns proposals; the runner turns them into findings with ids `hash(ruleId, original span, text)`. A rule that throws becomes an info `CHECK-FAILED` finding and the others still run. Two findings that propose the identical edit share one patch. A fix is dropped if it touches a protected region or starts at or after an unclosed AMPscript block (M1 risk a). Findings and patches use the original coordinates; after fixes, `analyze(..., { state })` re-checks the current text and maps ids back to original coordinates so overrides survive.
- **Findings with no place in the HTML:** subject and preheader findings use span `{0,0}` plus `evidence.field`; "missing" findings (unsubscribe, address, image-heavy, size) point at the end of the document with `evidence.reason: "missing"`.
- **Subject:** length counts characters (an emoji counts once); above 50 warns, above 70 blocks, and only the higher rule fires. ALL CAPS follows Appendix C (more than 60% uppercase, at least 8 letters), so the broken sample's subject is NOT flagged as caps (its `!!!` and token are); `docs/broken-sample-spec.md` item 18 contradicts Appendix C here and Appendix C wins. Preheader "repeats the subject" = equal, or opens with a common prefix of at least 10 characters covering at least 60% of the shorter text. A missing or blank subject or preheader produces no finding at all.
- **Images:** not content images (skipped by IMG-001/002): 1 to 3 px both ways, a side of 2 px or less, a pixel/spacer/track/beacon filename, or `display:none`. `alt=""`, `alt` with no value or blank alt = decorative, passes. Junk alt = filename with an image extension, camera names (`IMG_123`, `DSC00123`), the single words image/photo/picture/img/graphic, or alt equal to the file name.
- **Tokens (TOK-001):** a bare `%%Name%%` is a blocker, with the `IIF(Empty(...))` fix only when the brand has a safe default. A fallback is recognised as `IIF(Empty(..))` around the output, an earlier `Empty(@var)` guard, or an assignment through `IIF(Empty(..))`. A variable set from a literal or non-data function cannot be empty. Unknown functions or variables are info "cannot determine". Tokens inside `href`/`src`/`action` values are exempt (ids and keys in URLs have no sensible fallback; the link rules treat them as "tokenized"). `%%Member_*%%` are system strings in the SFMC profile.
- **TOK-002:** unclosed `%%[` / `%%=`, `IF` without `ENDIF` and `FOR` without `NEXT` (string contents ignored, balanced across blocks), and a `%%Name` that lost its closing `%%`.
- **Compliance:** unsubscribe = the `%%unsub_center_url%%` system string, a link whose text contains "unsubscribe", or a brand allowlist entry containing "unsub"; `%%view_email_url%%` and preference links do not count. Address = a `%%Member_*%%` string, a US ZIP, UK or Canadian postcode, or a street-address pattern in the visible text; the brand can switch the check off.
- **TXT-001:** `lorem ipsum`, `[Insert ...]`, bracketed field names (`[Name]`, `[First Name]`, ...), and uppercase `TODO`, `TBD`, `XXX` as whole words, in visible text only (not script, style, comments or AMPscript strings).
- **Accessibility:** the `lang` fix adds `lang="en"` and is marked medium risk (it assumes English). Contrast only judges text whose color and background are both explicit (element and nearest background-setting ancestor); unknown, tokenized, `var()` or `transparent` backgrounds are skipped. Body text under 14px warns. Vague link text list: click here, here, read more, learn more, more, click, link, this link, click this link, tap here, see more. Tables with `<th>` count as data tables.
- **Spam / size:** SPAM-001 is info only: a fixed trigger-phrase list, image-heavy (a content image and under 20 words), and link density (10 or more links and over 0.25 links per word). SPAM-002 warns from 90 KB and says "clipped" from 102 KB.
- **Links:** exempt = `mailto:`/`tel:`/`sms:`, `#anchor`, a system string, or an href starting with an ESP redirect function (`RedirectTo`, ...); a bare `#` is a placeholder (LINK-003). Placeholder `example.com` matches only a bare host with no path. A private IP is both LINK-005 (internal) and LINK-007 (raw IP). LINK-007 is one finding per link listing every reason. Suspicious, internal and placeholder links get no LINK-001/002 and no UTM checks. LINK-001/002 apply to any apex host (not only the brand's): not live = blocker, live = Review warning, unverified or not yet checked = Review warning (never a blocker). An apex link reports LINK-001 or LINK-002, never also LINK-009. A link with no supplied result is "not checked" and produces no finding (except the apex Review warning). Tokenized links use the brand's `tokenSampleValues`; with no sample they are LINK-012 info "tokenized"; checked with a sample value, a broken result is only a warning. Fixes: LINK-006 deletes the leading and trailing whitespace (two edits); LINK-004 inserts the `s` only when the https twin is confirmed to respond; the `www.` fix only when `wwwHostResolves` is true; LINK-010 offers the final URL only for a same-domain https redirect.
- **UTM:** applies to links on the brand's own domains (every web link when the brand lists none), never to exempt, internal, suspicious, unsubscribe or allowlisted links. UTM-002 compares only the brand's required keys (utm_content varies per link on purpose); the majority value wins, ties go to the first seen. UTM-001's fix appends the majority value of each missing key (only when every missing key has one). UTM-003 flags uppercase (fix: lowercase) and a campaign that breaks `campaignPattern` (no fix). Values touching a token are never edited.
- **Verdict:** pass/warn/fail are counted per rule ID inside each category; an overridden finding counts as passing; LLM findings and `CHECK-FAILED` are not counted. **Ranking:** tier 0 = findings inside the primary CTA link, tier 1 = token findings in the first 8 visible body text blocks, then by how often the same rule appears, then position. Primary CTA = first button-like link (inline background, border-radius, a btn/button/cta class, or a styled table cell holding only the link), else the link with the largest declared font size, else the first web link.
- **Known limits (accepted for now):** links inside AMPscript string literals are not read; links inside `[if mso]` blocks are not checked (M1 risk b); third-party apex links (not shorteners or lookalikes) get a Review warning because the www rule applies to any apex host.
- **Fixture author's questions, as ruled:** tokens in hrefs do not get TOK-001; `%%Member_*%%` are system strings; the private IP gets LINK-005 too; `example.com` is a placeholder only when bare; shorteners, punycode and lookalikes get LINK-007 instead of an apex warning; an apex broken link is only LINK-001; the oracle's `spanText` is matched by overlap (field and "missing" findings match by rule and evidence).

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
