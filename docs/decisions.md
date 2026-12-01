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

## My call (assumed by the design author; confirm before relying on them)
- TypeScript/Node, in-memory state.
- Exempt-from-format-rule list: `mailto:`, `tel:`, `#` anchors, SFMC system strings.
- "Mark as OK" = per-finding human override with a note.
- LLM findings capped at Warning; AI-suggested fixes never auto-applied.
- Tokenized URLs: resolve with sample values, else "unverified".
- Missing optional subject/preheader = "not provided", never a blocker.
- Blocker list and subject thresholds (warn ~50, block ~70).
- Undo for applied changes.
- `www` fix proposed only after the www host is confirmed to resolve; failing link that lands live is downgraded to Review.

## Left to the builder (open; decide in the sessions noted, record the answer here)
| Question | Decide in | Answer |
|---|---|---|
| HTML parser that gives exact offsets and tolerates SFMC syntax (e.g. htmlparser2 vs parse5 vs custom tokenizer for protected regions) | Session 2 | |
| Server framework + streaming transport (SSE vs WebSocket) | Session 1 | |
| UI framework | Session 1 | |
| Test runner / lint / format | Session 1 | |
| Exact SFMC "has a fallback" patterns per AMPscript form | Session 3 (validate against real templates in `fixtures/sfmc/`) | |
| Full SFMC system-string list | Session 3 | |
| OpenRouter model + fallback order; vision-capable model for alt text | Session 11 | |
| Color-contrast method and dark-mode handling | Phase 2 | |
| Heuristic: content images vs tracking pixels vs spacers | Session 3 | |
| Link-check concurrency and timeout values | Session 5 | |

## Open questions for the owner (unverified; do not assume)
- OpenRouter prompt-retention policy. Until confirmed, LLM layer is sample-content-only.
- Are tokenized sample values available per brand for resolving URLs?
- Which UTM parameters are required, and the campaign-name pattern?
- Does an apex link that lands on a live page really only warrant a warning for the SFMC use case? (Design author's reading.)
