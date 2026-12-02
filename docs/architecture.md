# Architecture (condensed from the design doc, Nov 30 2026)

Original: `docs/source/Email_Pre-Flight_QA_Design.pdf`. If this file and the PDF disagree, the PDF wins; fix this file. **One exception: SPEC.md ADR-006 (2026-12-01) overrides the PDF wherever it describes online services.** The product runs completely offline: no online LLM, no Redis or cloud store, no Vercel; live link checking is on by default (amended 2026-12-02) and requests only the email's web addresses; set it to off for no outbound request.
Tags: **[decided]** from the owner, **[default]** stated default, **[my call]** author assumption awaiting confirmation.

## 1. What it is
A pre-send gate. Paste finished HTML, get GO/NO-GO plus the few issues that matter most.
- Scope begins at finished HTML. Anything from pre-development is out. [decided]
- First platform: SFMC, via a profile system. [decided]
- Users: campaign managers and email developers; a reviewer can read the same report. Marketing email focus. [default]
- Delivery: demo first, built so it can be integrated later. [default]

## 2. Goals / non-goals / anti-goals
Goals: paste, get verdict with ranked top blockers; must-have checks (links, UTMs, tokens without fallbacks, subject length, alt text); nice-to-have (accessibility, spam risk, one-click fixes); fixes as a review queue then an applied-changes page with exact diffs; two front ends over one data source (raw data page + polished UI); HTML export; progress bar; LLM inference wherever it adds value.

Non-goals: pre-development checks; sending or blocking sends; real inbox/deliverability testing; accounts, multi-user, persistence (demo only, leave room); real subscriber data.

Anti-goals (failure even if it works): false-positive noise; slow results; a verdict that depends on an LLM or isn't repeatable; email content leaving the machine in any way; fixes that silently change meaning or corrupt AMPscript.

## 3. Approach (chosen: A)
One Node/TypeScript service. Check engine is a standalone library. Static rules run instantly, link checks run in parallel, progress streams to the browser, one JSON API feeds every viewer. Seams allow storage and queues later (toward the full-pipeline option C).

## 4. Pipeline
```
Pasted HTML
 1. Parse: tolerant, position-preserving, SFMC-aware
 2. Deterministic checks -> findings (instant); network checks stream in
 3. Advisory stage (deferred: there is no LLM in Phase 1, see ADR-006) -> always skipped
 4. Verdict: deterministic findings + human overrides only
```
Stack: TypeScript end to end, shared schema-validated findings format. [my call]
State: in memory per session. [my call]

Proposed API (builder may refine):
- create analysis (HTML, optional subject, optional preheader, profile; an llm flag is reserved)
- fetch full analysis JSON
- streaming channel: stage progress + findings as they arrive
- record/clear a human override on a finding
- fix queue: list, apply, dismiss (no undo)
- export report as HTML

Inputs: HTML is the focus. Subject and preheader optional; no from-name. Missing optional field = "not provided", never a blocker. [my call] Accept rendered HTML and templates with unrendered tokens. [default]

## 5. Parsing and the patch model
SFMC HTML has AMPscript blocks `%%[ ... ]%%`, inline tokens `%%FirstName%%`, inline AMPscript `%%=v(@x)=%%`, Outlook conditionals `<!--[if mso]>`. Typical parsers corrupt these on re-write.
- Parser is tolerant and records exact character offsets for every extracted element.
- AMPscript blocks, system strings, conditional comments are protected regions: rules read them, fixes never break them.
- Every fix is a text edit at exact positions in the original (start, end, replacement). Never re-serialize. This makes the applied-changes diff trustworthy.
- Detect overlapping/conflicting patches. Applying one revalidates the others against the new text.

## 6. Deterministic layer (owns the verdict; repeatable, explainable)
### Links (key area)
- Format rule [decided]: every link must use `https://www.` form (required for SFMC links to work). Scope [decided]: only links with NO subdomain (e.g. `https://brand.com`) fail. Any other subdomain (`shop.brand.com`, branded tracking domain) passes.
- A failing link is also checked live: lands on a live page -> **Review** (warning); does not -> **blocker**. [my reading]
- Exempt from the format rule [my call]: `mailto:`, `tel:`, `#` anchors, SFMC system strings (`%%unsub_center_url%%`, `%%view_email_url%%`, `%%=RedirectTo(...)=%%`), each with its own checks.
- Also flag: empty/placeholder hrefs, `http`, localhost or staging hosts, stray whitespace.
- Suspicious-link flags [decided]: raw IP hosts, URL shorteners, lookalike/punycode domains, anchor text showing one domain while href goes to another, `user@host` tricks.
- Live checks [decided]: HTTP status, redirect chains, landing-page checks. URLs with tokens can't be fetched as written: resolve with sample values where possible, else "unverified". [my call]

### UTMs [default]
Present on non-exempt links, consistent across links, sane casing. Required params and campaign-name patterns configurable. Unsubscribe, `mailto:`, ESP-wrapped tracking links exempt via allowlist.

### Tokens (SFMC first)
Detect SFMC token/AMPscript syntax. Flag tokens with no fallback, and malformed/unclosed ones. The exact definition of "has a fallback" per SFMC pattern (empty-value check, conditional default, ...) is left to the builder, validated against sample SFMC templates.

### Subject and preheader [default]
Warn around 50 chars, block above about 70. Flag ALL CAPS, repeated punctuation ("!!!"), tokens in subject. Preheader: too long, missing, repeats subject.

### Images and alt text [default]
Missing alt on a content image = blocker. Tracking pixels and spacers excluded. Intentionally empty alt on decorative images is fine. Junk alt (filename) = warning.

### Compliance, placeholders, accessibility, spam
Compliance: unsubscribe link, physical address. Leftover text: lorem ipsum, `[Insert ...]`, TODO. Accessibility (basics + contrast, mapped to WCAG levels): lang attribute, vague link text, heading order, `role="presentation"` tables, contrast, font sizes. Spam heuristics + size: trigger words, image-to-text ratio, link density, shorteners, Gmail ~102KB clipping. No real inbox testing.

### Network checks
Lightweight request first, fall back to full request when sites reject it. Capture redirect chain, final URL, domain change, https downgrade. Parallel with concurrency limit and per-host politeness; cache. Link states: OK, OK with redirect warning, broken, unverified (bot protection, timeout, tokenized). Landing-page capture: final status, title, main heading, short text excerpt (feeds LLM landing-page match). Mechanical soft-404 signs flagged deterministically. Unreachable links are "unverified", never false blockers.

## 7. LLM layer (deferred; offline only, ADR-006)
Provider [ADR-006, amended 2026-12-02]: the shipped build has only a stub. A demo-only `hosted-demo` provider (free OpenRouter models) may be switched on with its own config; it can send only the shipped synthetic samples, checked by exact content match in code. Real email never reaches a hosted model; a model on this machine or the owner's private network could be added later with the owner's approval. The rest of this section is the design for that possible later layer.
Role [my call]: advisory only. Tagged LLM-sourced, with confidence, capped at Warning unless a human promotes. LLM fixes go to the review queue marked "AI-suggested" with preview; never auto-applied.

Phase 1 (first demo) [decided]: blank-token read test (render each token blank, LLM flags broken sentences like "Hi , your order..."); landing-page match vs CTA promise; alt text quality + suggested replacements (use the image if a vision model is available, else filename + surrounding copy); cross-element consistency (discounts, dates, codes, deadlines across subject/body/CTA/footer; past dates; wrong weekdays); plain-English verdict summary; fix suggestions with one-line reason and risk level.
Phase 2 (fast follow): screen-reader transcript; AMPscript plain-English explainer; subject/preheader variants within length rules; natural-language per-brand custom rules.
Phase 3 (later): ask-the-report chat; override learning; reviewer handoff note.
Also in scope: AI-artifact sweep (placeholders, invented claims, unsupported superlatives), typo/grammar, semantic link sanity (anchor/destination/copy disagree; wrong locale or brand).

Guardrails:
1. Every LLM finding points to an exact HTML span; the engine verifies it exists or drops the finding. Lets LLM fixes reuse the patch model.
2. Send structured extracts (links, text blocks, alt text, rendered token variants), not raw HTML.
3. About four calls per analysis: content+consistency; links+landing pages; alt text+accessibility; fixes+summary.
4. Confidence floor: low-confidence findings sit behind "show more".
5. Output is schema-validated JSON. On failure/timeout the stage shows "skipped"; deterministic report still completes.
6. On/off toggle; cache by content hash; configurable model with fallback chain; back off on 429.
7. Until provider prompt-retention policy is confirmed, treat as sample-content-only. UNVERIFIED; owner must confirm.
8. Raw page shows the link-check mode and the storage mode.

## 8. Verdict
No-go if any open, non-overridden blocker exists; otherwise go.
Blockers [my defaults]: broken or unreachable critical links; links failing the `https://www.` rule that don't land on a live page; tokens without fallbacks; missing unsubscribe; missing alt on content images; subject above hard limit. Everything else is warning or info.
Ranking by blast radius: primary CTA links and tokens near the top first, then by occurrences. Per-category pass/warn/fail breakdown, no numeric score.
"Mark as OK": per-finding human override with a note. Verdict recalculates live; override appears in the export. [my reading]

## 9. Review queue and applied changes
Review queue [decided]: list of proposed changes, each with the finding it resolves, before/after edit, reason, risk level, source (rule or AI-suggested). Apply, dismiss, or apply a selection.
Applied changes page [decided]: each applied change appears in order with exact before/after diff; also shows current HTML.
Additions [my call]: (undo was dropped, see docs/decisions.md); re-run deterministic checks after each apply so the verdict visibly updates; deterministic fixes one click, LLM fixes preview first; the `www` fix is proposed only after confirming the www host resolves.

## 10. Pages
1. Analyze (polished): paste box, optional subject/preheader, profile choice, "load broken sample". After run: big GO/NO-GO banner, ranked blockers each with Fix and Mark as OK, category breakdown, HTML with inline highlights, rendered preview with offenders outlined, plain-English summary.
2. Raw data: plain unstyled output of every stage (findings JSON, timings, link results, link-check mode). Purpose: confirm the backend is right when the polished UI looks wrong.
3. Review queue. 4. Applied changes. 5. HTML export [decided]: self-contained report with verdict, summary, findings, overrides, applied changes.
Progress [decided]: bar driven by streamed stages: parse, static checks, link checks (n of m, skipped when link checking is off), advisory (skipped), verdict. Static results first; verdict updates as results arrive. Target under ~5s with 50+ links.

## 11. Configuration
SFMC profile (token syntax, system strings, link rules); other platforms = new profiles. Per-brand rulesets (UTM convention, subject limits, compliance requirements) in a config file by default; natural-language rule authoring arrives in Phase 2.

## 12. Phasing and success
Phase 1 demo; Phase 2 accessibility/spam beyond basics, fast-follow LLM, per-brand rulesets; Phase 3 later LLM, persistence, integration hooks.
Success: a fast, convincing result on a deliberately broken sample email, and a credible path to production, without noisy false positives.

## Proposed shapes (confirm in session 2, then move into `packages/engine/src/schema/`)
```ts
type Severity = 'blocker' | 'warning' | 'info';
interface Finding {
  id: string; checkId: string; category: string;
  severity: Severity; source: 'rule' | 'llm'; confidence?: 'low'|'medium'|'high';
  span: { start: number; end: number };        // offsets into ORIGINAL html
  message: string; evidence?: Record<string, unknown>;
  status: 'open' | 'overridden' | 'fixed';
  override?: { note: string; at: string };
  fixIds?: string[];
}
interface Patch {
  id: string; findingId: string; start: number; end: number; replacement: string;
  source: 'rule' | 'llm'; risk: 'low'|'medium'|'high'; reason: string;
  state: 'proposed' | 'applied' | 'dismissed';
}
```
