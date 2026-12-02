# Email Pre-Flight QA: System Design Specification

Dec 1, 2026 · @Yuvaraja Yuvaraja

Email Pre-Flight QA is a pre-send gate: someone pastes finished HTML and gets a go/no-go plus the few blockers that matter, with fixes applied as exact, reversible text edits. This specification turns the rough design into a buildable system for a Phase 1 demo with a credible path to production. Implementers start at section 21; reference data is in Appendices A to E.

## 1. Overview and scope

**Problem.** Email errors are caught after send or through slow manual checks. Generative AI is raising content volume, so human review needs fast, reliable checks to stay trustworthy.

**Solution.** A pre-send gate for finished HTML. The user pastes the email, receives GO or NO-GO, sees a short ranked list of blockers, and applies fixes through a review queue. Salesforce Marketing Cloud (SFMC) is the first target platform, delivered through a profile system so other platforms can be added.

**Users.** Campaign managers and email developers, with a reviewer who can read the same report. Marketing emails are the focus.

**Delivery shape.** A demo first, built so storage, queues and an API consumer can be added later without changing the check engine.

**Offline by design (owner decision, 2026-12-01, ADR-006).** The finished product runs completely offline: no email content, no URL, no telemetry and no model prompt leaves the machine it runs on. There is no online LLM, no cloud store and no cloud host. The one feature that causes network traffic, live link checking, is on in the shipped configuration (amended 2026-12-02) and requests only the web addresses found in the email; set it to off for none.

|  | In scope | Out of scope |
| --- | --- | --- |
| Input | Finished HTML, optional subject and preheader | Pre-development asset review of any kind |
| Checks | Links, UTMs, tokens, subject, alt text, compliance, accessibility, spam heuristics | Real inbox rendering and deliverability testing |
| Output | Verdict, ranked blockers, fix queue, applied-changes diff, HTML export | Sending, or blocking sends inside the ESP |
| Platform | SFMC profile first | Accounts, multi-user, persistent storage (demo only) |
| Data | Sample and test content | Real subscriber data |

**Anti-goals (failure even if the code works).**

- False-positive noise that trains people to ignore the tool. The system favors fewer, higher-confidence blockers.
- Slow results.
- A verdict that depends on an LLM and is not repeatable.
- Email content leaving the machine in any way: an online model or router, a cloud store or host, a telemetry or analytics beacon, a remote font, script or image.
- Fixes that silently change meaning or corrupt AMPscript.

**Provenance labels.** Items in this spec carry a tag where the source was explicit: *Decided* (confirmed by the owner), *Default* (assumed without discussion), *Proposed* (the design author's call, open to change). Untagged items are specification detail derived from those choices.

## 2. Requirements

The system has 24 functional requirements in three priority tiers and 9 measurable non-functional targets. Priority: **P1** = Phase 1 demo, **P2** = Phase 2, **P3** = Phase 3.

### Functional requirements

| ID | Requirement | Priority | Source |
| --- | --- | --- | --- |
| FR-01 | Accept pasted HTML up to 2 MB plus optional subject, preheader and profile (an `llm` flag is reserved and ignored while no model is configured) | P1 | Decided |
| FR-02 | Accept both rendered HTML and templates with unrendered tokens | P1 | Default |
| FR-03 | Return GO or NO-GO with ranked top blockers | P1 | Decided |
| FR-04 | Check links: format rule, malformed, placeholder, http, localhost or staging, whitespace | P1 | Decided |
| FR-05 | Flag suspicious links: raw IP, shorteners, lookalike or punycode, anchor/href domain mismatch, user@host | P1 | Decided |
| FR-06 | Live link checks: HTTP status, redirect chain, landing-page capture | P1 | Decided |
| FR-07 | Check UTMs: presence, consistency, casing, configurable required set | P1 | Default |
| FR-08 | Detect tokens and AMPscript without fallbacks, malformed or unclosed | P1 | Decided |
| FR-09 | Check subject length and style; treat a missing subject as "not provided" | P1 | Default |
| FR-10 | Check alt text on content images | P1 | Decided |
| FR-11 | Check compliance: unsubscribe link (a Phase 1 blocker) and physical address | P1 | Default |
| FR-12 | Detect leftover placeholder text (lorem ipsum, \[Insert ...\], TODO) | P2 | Default |
| FR-13 | Accessibility checks mapped to WCAG levels, including contrast | P2 | Default |
| FR-14 | Spam-risk heuristics plus Gmail \~102KB clipping size check | P2 | Default |
| FR-15 | Review queue: list, apply, dismiss, apply selection | P1 | Decided |
| FR-16 | Applied-changes page with exact ordered before/after diffs and current HTML | P1 | Decided |
| FR-17 | Re-run deterministic checks after each apply so the verdict updates | P1 | Decided |
| FR-18 | "Mark as OK" human override with a note; verdict recalculates live | P1 | Decided |
| FR-19 | Streaming progress bar across parse, static, links and verdict stages; the `llm` stage reads "skipped" while no model is configured, and the links stage reads "skipped" while link checking is off | P1 | Decided |
| FR-20 | Raw data page and polished UI over one JSON data source | P1 | Decided |
| FR-21 | Self-contained HTML export of the report | P1 | Decided |
| FR-22 | LLM review (blank-token test, landing-page match, alt quality, cross-element consistency, summary, fix suggestions) | P1, **deferred** | Owner decision 2026-12-01: no online model; see section 10 |
| FR-23 | LLM fast-follow features: screen-reader transcript, AMPscript explainer, subject variants, natural-language brand rules (only with an approved locally hosted model) | P2 | Decided |
| FR-24 | Per-brand rulesets in config; later: ask-the-report chat, override learning, reviewer note, persistence | P2–P3 | Default |

### Non-functional requirements

| ID | Target | Measure |
| --- | --- | --- |
| NFR-01 | Verdict in under about 5 seconds with 50+ links | p95 time from submit to final verdict, LLM off |
| NFR-02 | Static findings visible within 500 ms of submit | Time to first streamed finding batch |
| NFR-03 | Deterministic verdict is repeatable | Same input and same link results give an identical verdict |
| NFR-04 | LLM failure never blocks the report | Stage shows "skipped"; deterministic report completes |
| NFR-05 | Fixes never corrupt protected regions | Zero edits inside AMPscript, system strings or conditional comments |
| NFR-06 | Unreachable links never create false blockers | Unreachable maps to "unverified" only |
| NFR-07 | Nothing leaves the host | By default the product makes no outbound network connection. An egress test fails on any outbound socket, DNS lookup or fetch. If the operator enables live link checks, the only egress is HEAD and GET requests to the hosts named in the email (URLs only) |
| NFR-08 | Output validated against a shared schema | 100% of API payloads pass runtime validation |
| NFR-09 | Runs air-gapped | The offline bundle installs and starts, and the broken-sample flow completes, with the network disconnected |

## 3. Constraints and assumptions

Three choices are fixed; everything else is a default or a proposal the owner can change.

| Area | Constraint or assumption | Status |
| --- | --- | --- |
| Platform | SFMC first, through a profile system | Decided |
| Starting point | Finished HTML only | Decided |
| LLM provider | **None in Phase 1** (owner decision 2026-12-01, supersedes the OpenRouter and Anthropic choices). No online provider or router may be called, because prompt retention by any third party is against the owner's terms. Only a `stub` provider exists; a model hosted on this machine or inside the owner's network could be added later with the owner's approval (section 10) | Decided |
| Stack | TypeScript and Node end to end, with a shared schema-validated findings format | Proposed |
| State | In-process memory by default (nothing written to disk), with an optional local file store with a short time-to-live, both behind the storage interface; no accounts, no database server, no Redis (supersedes ADR-005) | Decided |
| Inputs | Subject and preheader optional; no from-name field; missing optional fields show "not provided" and never block | Decided / Proposed |
| Data | Email content never leaves the host. No telemetry or analytics, no remote fonts or scripts in the UI, no remote images in previews or exports | Decided |
| Links | Live link fetching is network egress, so it is OFF by default. Modes: off, recorded (results read from a file, for demos and tests), live (explicit operator opt-in, SSRF-guarded); see section 9 | Decided |
| Hosting | Self-hosted Node.js process on the owner's machine or inside the owner's network: one process serves the JSON API, the event stream and the static UI. No Vercel, no Upstash, no cloud service (supersedes the earlier hosting choice) | Decided |

### Left to the builder

- Specific libraries and UI framework.
- Exact SFMC "has a fallback" patterns per token type, and the full SFMC system-string list, validated against sample SFMC templates. Starter lists are in Appendix C.
- Which local model runtime, if any, the owner approves for a later offline LLM stage.
- Color-contrast method and dark-mode handling.
- Heuristics separating content images from tracking pixels and spacers.
- Concurrency and timeout values for link checks (starting values are suggested in section 9).

## 4. Architecture

The system is one self-hosted TypeScript app (a single Node.js process) around a standalone check engine; the browser, the API and the engine each have one job, and email content never leaves the host. Live link fetching is a module that is on in the shipped configuration and can be switched off.

&#91;embedded content: system architecture · 3 layers, no external services (ADR-006)\]

Dashed boxes are optional: the advisory stage (no model in Phase 1) and the link fetcher (off by default). There are no external services. The verdict stage reads rule findings and human overrides only.

### Component responsibilities

| Component | Responsibility | Interface |
| --- | --- | --- |
| Browser pages | Render the verdict, queue, diffs and raw JSON; hold no business logic | JSON API and event stream |
| JSON API | Validate input, create analyses, serve state, apply patches, export | `Analysis` and `Patch` schemas |
| Event stream | Push stage progress, findings, link results and verdict changes | Server-Sent Events (section 6) |
| Session store | Hold analyses, the event log and the link-result cache in memory (or an optional local file store), with a short time-to-live | `get`, `put`, `list` behind a storage interface |
| Check engine | Parse, run rules, compute the verdict; no web or network dependencies; link results and any advisory stage are supplied by the API layer | `analyze(input, options)` returning a report |
| Patch engine | Validate, apply and re-anchor text edits | `Patch`, offset map |
| Platform profile | SFMC token syntax, system strings and link rules; new platforms add a profile, not engine code | Profile config |
| Link checker | A port with three modes (off by default, recorded, live opt-in); classify, resolve tokens from brand samples, fetch, capture landing pages | `LinkResult` |
| Advisory stage | Optional and deferred: a provider interface with a stub; a future provider must be on this machine or the owner's private network | Findings and patches |

### Data flow

1. The UI posts the HTML; the API validates it, creates an analysis in the session store, returns its ID, and keeps analyzing in the background after responding.
2. The UI opens the event stream, which reads the analysis's event log from the session store. The engine parses and writes static findings to the log within 500 ms.
3. Link results come from the link-checker mode in use (none when it is off) and stream as they arrive. An advisory stage, if one exists, never blocks the verdict.
4. The verdict recalculates as findings arrive and is final once rules and link checks finish.
5. The user applies fixes from the queue. The patch engine edits the text, deterministic checks re-run, and the verdict updates.
6. Export renders the stored analysis as a self-contained HTML report.

## 5. Data model

Every stage reads and writes one schema-validated shape, so the polished UI, the raw data page and the export all render the same data. Types below are illustrative TypeScript; the builder owns the final schema library.

```ts
type Severity = "blocker" | "warning" | "info";
type Source   = "rule" | "llm";

interface Analysis {
  id: string;
  createdAt: string;
  input: { html: string; subject?: string; preheader?: string;
           profile: "sfmc"; llmEnabled: boolean /* reserved */ };
  stages: Record<StageName, StageState>;   // parse | static | links | llm | verdict
  findings: Finding[];
  links: LinkResult[];
  patches: Patch[];
  overrides: Override[];
  verdict: { result: "go" | "no-go"; openBlockers: string[];
             byCategory: Record<Category, { pass: number; warn: number; fail: number }> };
  currentHtml: string;                      // original with applied patches
}

interface Finding {
  id: string;                               // stable hash of ruleId + span + content hash
  ruleId: string;                           // e.g. LINK-001
  category: Category;
  severity: Severity;
  source: Source;
  confidence?: "high" | "medium" | "low";   // required when source = llm
  span: { start: number; end: number };     // offsets into currentHtml (the text the checks ran on)
  message: string;
  evidence?: Record<string, unknown>;
  patchIds: string[];
  status: "open" | "resolved" | "overridden";
}

interface Patch {                             // exact text edit, never a re-serialization
  id: string; findingId: string;
  start: number; end: number; replacement: string;
  reason: string; risk: "low" | "medium" | "high";
  origin: "rule" | "llm";                   // llm patches are labeled AI-suggested
  state: "proposed" | "applied" | "dismissed" | "stale";
}

interface Override { findingId: string; note: string; at: string }

interface LinkResult {
  url: string; resolvedUrl?: string;
  state: "ok" | "ok-redirect" | "broken" | "unverified";
  status?: number; chain: string[]; domainChanged: boolean; httpsDowngrade: boolean;
  landing?: { title?: string; h1?: string; excerpt?: string; soft404: boolean };
  unverifiedReason?: "bot-protection" | "timeout" | "tokenized";
}
```

**Design rules.**

- Patch offsets always refer to the original HTML; finding spans refer to `currentHtml`, the text the checks ran on (identical to the original until a fix is applied). When patches are applied, the engine maintains an offset map so each pending patch and each finding id can be re-anchored to the original.
- Finding IDs are deterministic, so a re-run after a fix keeps overrides attached to the same finding.
- `confidence` is required on LLM findings and absent on rule findings.
- LLM findings may not exceed `warning` severity unless a human promotes them (see section 10).

## 6. API contracts

One JSON API feeds every viewer. This surface is a *Proposed* starting point; the builder may refine paths and names, but the capabilities are required.

| Capability | Endpoint (proposed) | Request | Response |
| --- | --- | --- | --- |
| Create analysis | `POST /api/analyses` | `html`, optional `subject`, `preheader`, `profile`, `llm` (bool, reserved) | `201` with `id`; analysis starts immediately |
| Fetch analysis | `GET /api/analyses/:id` | none | Full `Analysis` JSON (used by the raw data page and the export) |
| Stream progress | `GET /api/analyses/:id/events` | none | Server-Sent Events stream (below) |
| Record override | `PUT /api/analyses/:id/overrides/:findingId` | `note` | Updated verdict and finding |
| Clear override | `DELETE /api/analyses/:id/overrides/:findingId` | none | Updated verdict and finding |
| List fix queue | `GET /api/analyses/:id/patches` | optional `state` filter | Patches with preview text |
| Apply fixes | `POST /api/analyses/:id/patches/apply` | `patchIds[]` | Applied patches, new `currentHtml`, re-run results, updated verdict |
| Dismiss fix | `POST /api/analyses/:id/patches/:patchId/dismiss` | none | Updated patch |
| Export report | `GET /api/analyses/:id/export.html` | none | Self-contained HTML file |
| Raw page extras | `GET /api/health` | none | Version, link-check mode, storage mode |

### Streaming events

Server-Sent Events fits the one-way flow from server to browser and needs no extra infrastructure. Each event has a `type` and a JSON `data` body.

| Event | Payload | When |
| --- | --- | --- |
| `stage` | `{ name, state: "running" \| "done" \| "skipped" \| "failed", progress?: { done, total } }` | Stage changes; link progress sends `done` of `total` |
| `findings` | `{ findings: Finding[] }` | Batches as checks complete; static findings arrive first |
| `link` | `LinkResult` | Each link finishes |
| `verdict` | `Analysis.verdict` | Each time the verdict changes |
| `complete` | `{ elapsedMs }` | All stages finished |

The engine appends every event to a per-analysis log in the session store. Each stream connection reads that log from the last event ID the client saw (the standard Last-Event-ID header), so a late or reconnecting client replays what it missed and then follows live events, and a restart that keeps the file store loses nothing. The create endpoint keeps the analysis running in the same process after it responds. A client that does not support streaming can poll `GET /api/analyses/:id` for the same data.

### Error contract

| Status | Meaning | Body |
| --- | --- | --- |
| 400 | Schema validation failed or HTML missing | `{ error: "invalid_input", fields: [...] }` |
| 404 | Unknown analysis or patch | `{ error: "not_found" }` |
| 409 | Patch conflict or stale patch | `{ error: "patch_conflict", conflictsWith: [...] }` |
| 413 | HTML larger than 2 MB | `{ error: "too_large", limitBytes }` |

## 7. Parser and patch engine

Every fix is a text edit at exact character positions in the original HTML; the document is never re-serialized. That single rule makes the applied-changes diff trustworthy and keeps AMPscript intact, because typical HTML parsers corrupt SFMC syntax when they rewrite a document.

### Parser requirements

1. **Tolerant.** Malformed or partial HTML must parse without throwing; problems become findings, not crashes.
2. **Position-preserving.** Every extracted element (link, image, text block, token, heading, table) carries `start` and `end` offsets into the original string.
3. **SFMC-aware.** Before HTML parsing, a pre-pass tokenizes the protected regions below and masks them so the HTML parser sees neutral placeholders of equal length, which keeps offsets aligned.

### Protected regions

Rules may read these regions. Fixes may not write inside them, except a fix that targets the region itself (for example adding a fallback to a token).

| Region | Syntax example |
| --- | --- |
| AMPscript block | `%%[ ... ]%%` |
| Inline AMPscript | `%%=v(@x)=%%` |
| Personalization token | `%%FirstName%%` |
| System string | `%%unsub_center_url%%`, `%%view_email_url%%` |
| Outlook conditional comment | `<!--[if mso]> ... <![endif]-->` |

### Patch application

| Step | Behavior |
| --- | --- |
| Validate | Confirm `start`/`end` fall in range, outside protected regions, and the text at the span still matches the expected original text |
| Detect overlap | Reject a patch that overlaps another applied patch; mark overlapping proposed patches `stale` |
| Apply | Splice the replacement into the current HTML |
| Re-anchor | Shift offsets of all other proposed patches and findings by the length delta |
| Re-validate | Re-check other proposed patches against the new text; any that no longer match become `stale` and are dropped from the queue with a note |
| Re-run | Re-run deterministic checks on the new HTML so findings and verdict update |

Applying several selected patches runs them in descending offset order so earlier offsets stay valid, then re-anchors once.

## 8. Check catalog

The deterministic layer owns the verdict, and every result is repeatable and explainable. Rule IDs below are proposed identifiers; severity follows the blocker list in section 11. Thresholds marked *Default* are configurable per brand.

| Rule ID | Check | Severity | Fix offered |
| --- | --- | --- | --- |
| LINK-001 | Link lacks the `https://www.` form (apex domain only; any other subdomain passes) and does not land on a live page | Blocker | Add `www` if that host resolves |
| LINK-002 | Same as LINK-001 but lands on a live page | Warning ("Review") | Add `www` if that host resolves |
| LINK-003 | Empty or placeholder href (`#`, `javascript:`, blank) on a non-anchor link | Blocker | None |
| LINK-004 | `http` instead of `https` | Warning | Upgrade scheme if https responds |
| LINK-005 | localhost, staging or internal host | Blocker | None |
| LINK-006 | Stray whitespace in href | Warning | Trim |
| LINK-007 | Suspicious: raw IP host, shortener, lookalike or punycode domain, `user@host` trick | Warning | None |
| LINK-008 | Anchor text shows one domain while href goes to another | Warning | None |
| LINK-009 | Broken link (4xx, 5xx, DNS failure) | Blocker | None |
| LINK-010 | Redirect chain too long, domain change or https downgrade | Warning | Replace with final URL when safe |
| LINK-011 | Soft-404 signs on landing page | Warning | None |
| LINK-012 | Link could not be verified (bot protection, timeout, tokenized) | Info ("unverified") | None |
| UTM-001 | Required UTM parameter missing on a non-exempt link | Warning | Append parameter from brand config |
| UTM-002 | UTM values inconsistent across links | Warning | Align to majority value |
| UTM-003 | UTM casing differs from convention | Info | Normalize case |
| TOK-001 | Token or AMPscript output with no fallback | Blocker | Insert fallback pattern for that token type |
| TOK-002 | Malformed or unclosed token or AMPscript block | Blocker | None |
| SUBJ-001 | Subject over about 50 characters | Warning | None |
| SUBJ-002 | Subject over about 70 characters | Blocker | None |
| SUBJ-003 | ALL CAPS, repeated punctuation, or token in subject | Warning | None |
| PRE-001 | Preheader too long, missing or repeats subject | Warning | None |
| IMG-001 | Missing alt on a content image | Blocker | None |
| IMG-002 | Junk alt text such as a filename | Warning | None |
| CMP-001 | No unsubscribe link or SFMC unsubscribe string | Blocker | None |
| CMP-002 | No physical address detected | Warning | None |
| TXT-001 | Leftover text: lorem ipsum, `[Insert ...]`, TODO | Warning | None |
| A11Y-001 | Missing `lang` attribute | Warning | Add `lang` |
| A11Y-002 | Vague link text ("click here") | Warning | None |
| A11Y-003 | Heading order skips levels | Warning | None |
| A11Y-004 | Layout table missing `role="presentation"` | Warning | Add attribute |
| A11Y-005 | Color contrast below WCAG threshold; font size too small | Warning | None |
| SPAM-001 | Trigger words, image-to-text ratio, link density, shorteners | Info | None |
| SPAM-002 | HTML size near or over about 102KB (Gmail clipping) | Warning | None |

**Rules for rule authors.**

- A check that depends on a missing optional field (subject, preheader) reports "not provided" and cannot produce a blocker.
- Exempt links (`mailto:`, `tel:`, `#` anchors, SFMC system strings such as `%%unsub_center_url%%`, `%%view_email_url%%` and `%%=RedirectTo(...)=%%`) are not failed by LINK-001, carry their own checks, and are listed in a collapsed Review list with no severity (confirmed). UTM checks also exempt unsubscribe and ESP-wrapped tracking links through an allowlist.
- Content images exclude tracking pixels and spacers; an intentionally empty alt on a decorative image passes.
- Accessibility findings map to WCAG levels (A, AA) in `evidence`.
- Every rule returns a `message` a non-developer can read and the exact `span` it refers to.

## 9. Link checking subsystem

Links are the key risk area and the slowest check, so they run in parallel after the instant static pass and stream results as each link finishes. A link the system cannot verify is shown as "unverified", never as a blocker.

### Link-check modes (offline by default)

Fetching a link sends a request to a host named in the email, so it is the only feature that can cause network traffic. The link checker is a port with three modes, set in `config/app.json`:

| Mode | Behavior | Use |
| --- | --- | --- |
| `off` (default) | No request is made. Links get the static rules only and are shown as "not verified" | Shipped configuration; air-gapped use |
| `recorded` | Link results are read from a supplied file (the same `LinkResult` shape) | Demos, tests, and results gathered on a network the owner approves |
| `live` | Real HEAD and GET requests under the fetcher safety rules below. Needs an explicit operator opt-in (`linkCheck.mode: "live"` and `linkCheck.acknowledgeEgress: true`). URLs only are sent, never email content, cookies or credentials | Optional; never enabled in the shipped configuration |

Without link results, an apex link is a Review warning (never a blocker) and a tokenized link is "unverified (tokenized)". Turning link checking off therefore weakens detection but cannot create a false blocker. Only the `src/network/` module may open a socket; `analyze()` stays pure.

### Per-link pipeline

1. **Classify.** Exempt links (`mailto:`, `tel:`, `#`, SFMC system strings) skip fetching.
2. **Static rules.** Format, placeholder, scheme, host and suspicious-pattern checks run with no network.
3. **Resolve tokens.** A URL containing tokens is resolved with the sample values in the brand configuration (`tokenSampleValues`); a model never generates them and no email content is used. A link checked with a sample value is at most a warning, never a blocker. If no sample exists the link becomes `unverified (tokenized)`.
4. **Fetch (live mode only).** Send a lightweight `HEAD` request first; fall back to `GET` when the site rejects it. Follow redirects up to a configured limit and record the chain, the final URL, whether the domain changed, and any https downgrade.
5. **Capture landing page.** Record final status, page title, main heading, and a short text excerpt. The excerpt is shown in the report and can feed a later advisory check. Mechanical soft-404 signs are flagged deterministically.
6. **Classify result.** Map the outcome to a link state (below).

### Link states

| State | Meaning | Verdict effect |
| --- | --- | --- |
| `ok` | Final 2xx, no problems | None |
| `ok-redirect` | Final 2xx but domain change, https downgrade, or long chain | Warning |
| `broken` | 4xx, 5xx or DNS failure after retries | Blocker (LINK-009) |
| `unverified` | Bot protection, timeout, or tokenized URL | Info only; never a blocker |

### The `www` rule

Only apex-domain links (no subdomain, for example `https://brand.com`) fail the format rule. A failing link is also fetched live: if it lands on a live page it is a Review warning (LINK-002); if it does not, it stays a blocker (LINK-001). The `www` fix is proposed only after confirming the `www` host actually resolves. The live-page downgrade is confirmed by the owner.

### Implementation notes (M3)

- **Broken and unverified.** Broken is a 404, 410 or 400, a 5xx that is not a bot challenge, or a name that does not exist while DNS is proven to work (some other link in the same run got an answer; no extra request is made to test DNS). Every other outcome that is not a success is unverified: all other 4xx codes (401, 403, 407, 429, 451, 405, 406, 999 and similar), challenge pages, timeouts, resets, refusals, TLS problems, DNS trouble and addresses the safety guard refused. New unverified reasons: `no-connection` and `blocked`.
- **Requests.** HEAD first; a GET only when HEAD was rejected or the final page is html (for the landing capture). One retry on a network error or a 5xx. Redirects are followed by hand up to the limit plus one hop (so a long chain is visible); a loop or running out of hops is `ok-redirect`.
- **Safety.** Every hop and every DNS answer is checked before connecting, and the connection uses exactly the addresses that were checked. Ports other than 80, 443, 8080 and 8443 are refused.
- **Interface.** `createLinkChecker(config, deps)` returns the `off`, `recorded` or `live` checker (the `LinkChecker` port); `linkRequestsFor(input)` lists the URLs to ask about (web links only; apex links also ask for the www probe; an http link also asks for its https version). Results go back into `analyze()` as `links`.

### Concurrency, politeness and caching

These starting values are *Proposed*; the builder tunes them against the 5-second target.

| Setting | Starting value | Reason |
| --- | --- | --- |
| Global concurrency | 16 requests | Keeps 50+ links inside the time budget |
| Per-host concurrency | 2 requests, 20 ms between starts | Avoids tripping bot protection |
| Per-request timeout | 4 seconds, one retry on network error | Slow hosts become "unverified" rather than stalling the verdict |
| Redirect limit | 5 hops | Beyond this the chain itself is a finding |
| Cache | By final-resolved URL in the session store; configurable TTL | Repeated URLs and re-runs after a fix cost no extra requests |

### Fetcher safety

The fetcher requests URLs taken from untrusted email content, so it is an egress and server-side request forgery (SSRF) surface. It must refuse private, loopback and link-local IP ranges, cloud metadata addresses, and non-http(s) schemes, re-check the destination after every redirect, cap response size, and never send cookies or credentials. A blocked internal host is reported as LINK-005, not fetched. Live mode is opt-in only: the shipped configuration sets `linkCheck.mode` to `off`, and the fetcher module is the only code allowed to open a socket.

## 10. Advisory review layer (deferred; offline only)

**Amended 2026-12-02 (ADR-006).** The shipped product stays offline. For demos only, a `hosted-demo` provider may send the shipped synthetic samples (and nothing else) to a free hosted model; see ADR-006's amendment for the four guards. Everything below describes the offline default.

**Owner decision, 2026-12-01 (ADR-006).** The product must run completely offline. No email content may reach any third party, and a model hosted by a third party (OpenRouter, the Anthropic API or any other router or hosted endpoint) retains prompts, which is against the owner's terms. Phase 1 therefore ships **without an LLM stage**. The advisory layer keeps its seam so a locally hosted model can be added later with the owner's approval, but nothing in Phase 1 calls a model.

### What Phase 1 contains

- The `llm` stage exists in the schema and the progress stream and always reads "skipped" while no model is configured.
- `config/models.json` allows only the `stub` provider (recorded responses, used by tests). The configuration schema rejects `openrouter`, `anthropic` and any provider whose address is not on this machine or the owner's private network.
- The finding vocabulary for model output (`source: llm`, `confidence`, "AI-suggested" patches) stays in the schema as a seam. Nothing produces such findings.
- The plain-English summary at the top of the report is generated from the deterministic findings by a fixed template, with no model.

### Can inference run offline without a local model?

No. Language-model inference needs model weights and a runtime on the machine, however they are packaged; there is no way to get inference without a local model. The honest options:

| Option | What it is | Status |
| --- | --- | --- |
| A. No LLM | Phase 1 ships deterministic rules only | **Chosen for now** |
| B. Deterministic advisory heuristics | Fixed rules for part of the old LLM list: a blank-token read test (render each token blank and look for artifacts such as "Hi ," or doubled spaces), cross-element consistency (discounts, dates and weekdays compared across subject, body and footer, with an injected clock), a template summary. Findings are capped at Warning | Candidate, **not committed**; needs the owner's approval before it enters scope |
| C. Locally hosted model | Weights and a runtime on this machine or inside the owner's network, behind the provider seam | Deferred; needs the owner to approve a runtime and where the weights come from |

Where each task from the earlier LLM list stands: blank-token read test (B), cross-element consistency (B), landing-page match (needs link results; B only partly), alt-text quality (B only for junk and repeats), AI-artifact, typo and semantic link checks (C only), sample values for tokenized URLs (brand configuration, never generated), fix suggestions (deterministic fixes only), plain-English summary (template).

### Guardrails that stay if a model is ever added

| Guardrail | Behavior |
| --- | --- |
| Local only | The provider address must be loopback or a private network address; any other address is refused when the configuration loads. No online router, ever |
| Advisory only | Findings are tagged `source: llm`, carry a confidence level, are capped at Warning, and never feed the verdict |
| Verified spans | A finding that does not point to an exact span of the HTML is dropped; suggested fixes use the same patch model, are labeled "AI-suggested", previewed, and never auto-applied |
| Schema-validated output | Responses must parse against the findings schema; failures are discarded |
| Failure isolation | A failed or timed-out call marks the stage "skipped"; the deterministic report still completes |
| Prompt injection | Email content is data; extracts are delimited, and output can only produce findings and patches that pass span and schema validation |
| Toggle and cache | The stage can be turned off per analysis; results are cached by a hash of the extract and prompt version |

## 11. Verdict and ranking

The verdict is computed only from deterministic findings and human overrides, so it is repeatable (NFR-03). LLM findings can never create or clear a blocker.

### Rules

1. **NO-GO** if any open, non-overridden blocker exists. Otherwise **GO**.
2. Everything that is not a blocker is a warning or info.
3. The report shows a pass, warn and fail count per category and no numeric score.
4. The verdict recalculates after every apply and override.

### Blockers (confirmed)

| Blocker | Rule IDs |
| --- | --- |
| Broken link, or unreachable critical link | LINK-009 |
| Link failing the `https://www.` rule that does not land on a live page | LINK-001 |
| Empty or placeholder href; localhost or staging host | LINK-003, LINK-005 |
| Token or AMPscript output without a fallback; malformed token | TOK-001, TOK-002 |
| Missing unsubscribe | CMP-001 |
| Missing alt on a content image | IMG-001 |
| Subject above the hard limit (about 70 characters) | SUBJ-002 |

An apex-domain link that does land on a live page is a Review warning (LINK-002), not a blocker. Unreachable links are "unverified" and never blockers.

### Ranking by blast radius

Blockers are listed so the most damaging come first:

1. Issues on the primary CTA link, or tokens near the top of the email.
2. Then by number of occurrences of the same issue.
3. Then by position in the document.

The top of the report shows the few highest-ranked blockers; the rest sit behind an expander. This serves the anti-goal of avoiding long lint reports.

### Mark as OK (human override)

Each finding has a **Mark as OK** control that records an override with a required note. The finding moves to `overridden`, the verdict recalculates live, and the override and note appear in the export. Overrides are cleared individually. An override is keyed to the finding's deterministic ID, so it survives re-runs and fixes elsewhere in the email, and is dropped if the underlying span changes materially.

## 12. Fix lifecycle

A fix changes the HTML only when a person applies it. Each proposed fix is either accepted or dismissed, and an accepted fix is final for the session.

&#91;embedded content: patch lifecycle · 4 states\]

Applying a patch re-runs the deterministic checks, so the banner and category counts update at once.

| From | To | Trigger | Effect |
| --- | --- | --- | --- |
| Proposed | Applied | User applies; one click for rule fixes, after a preview for AI-suggested fixes | Replacement spliced in; other patches and findings re-anchored; checks re-run |
| Proposed | Dismissed | User dismisses | No HTML change; the finding stays open |
| Proposed | Stale | Another patch overlaps it, or the text at its span no longer matches | Removed from the queue with a note |

The `www` fix is proposed only after the `www` host is confirmed to resolve, so a fix never introduces a broken link.

## 13. UI specification

Five surfaces share one JSON data source, so a UI bug can be separated from a backend bug by comparing the polished page with the raw data page.

| Page | Purpose | Contents |
| --- | --- | --- |
| Analyze (polished UI) | Main workflow | Paste box; optional subject and preheader; profile choice; "load broken sample" button. After a run: large GO/NO-GO banner, ranked blockers each with **Fix** and **Mark as OK**, category pass/warn/fail breakdown, HTML with inline highlights, rendered preview with offending elements outlined, plain-English summary |
| Raw data | Backend verification | Plain, unstyled output of every stage: findings JSON, stage timings, link results, link-check mode, storage mode |
| Review queue | Decide on fixes | One row per proposed change: the finding it resolves, before/after edit, reason, risk level, and a rule or "AI-suggested" label. Actions: apply, dismiss, apply selection |
| Applied changes | Audit what changed | Each applied change in order with an exact before/after diff, and the current HTML |
| HTML export | Share the result | Self-contained report: verdict, summary, findings, overrides, applied changes |

### Progress experience

A progress bar is driven by the streamed stage events: parse, static checks, link checks (n of m, shown as skipped when link checking is off), advisory (skipped), verdict. Static results appear first and the verdict updates as results arrive, so the user sees a provisional state within about 500 ms rather than a blank wait. Target: a final verdict in under about 5 seconds with 50+ links (NFR-01).

### Interaction rules

- Deterministic fixes apply in one click; AI-suggested fixes (none while no model is configured) show a preview first.
- Applying a fix re-runs deterministic checks, so the banner and counts visibly update.
- While the verdict is provisional (links still running), the banner shows the current state labeled "checking" and never presents a final GO.
- The rendered preview and highlights are display aids; they never feed back into the HTML text.
- "Unverified" links are visually distinct from broken ones. Exempt links (mailto, tel, anchors, SFMC system strings) appear in a collapsed Review list for a human glance; they carry no severity and add nothing to the warning count.
- The "load broken sample" email is a first-class deliverable: it exercises every Phase 1 blocker, a redirect, and an unverified link (using recorded link results).

## 14. Quality attributes

The demo targets one user at a time, so the design optimizes for speed, trust and clean seams rather than horizontal scale. Load figures below are assumptions, not measurements.

### Performance budget

| Stage | Budget | Notes |
| --- | --- | --- |
| Parse and protected-region pass | 100 ms | Single pass over typical emails (under 200KB) |
| Static deterministic checks | 300 ms | Pure functions over parsed data; first findings streamed by 500 ms |
| Link checks, 50+ links | about 3.5 s | 16-way concurrency, 4 s timeout, cache; slow hosts degrade to "unverified" |
| Advisory stage | Absent in Phase 1 | Reads "skipped"; never on the critical path |
| Verdict | under 50 ms | Recomputed incrementally as findings arrive |

The 5-second target applies when link results are recorded or live. With link checking off the whole analysis is local and should finish in well under a second. Events go to an in-memory log, so per-event latency is negligible.

### Reliability and failure handling

| Failure | Behavior |
| --- | --- |
| Link host times out or blocks bots | Link marked `unverified`; analysis continues |
| Advisory stage unavailable | Stage reads "skipped"; the deterministic report is unaffected |
| Malformed HTML or token syntax | Reported as findings; parser never throws to the user |
| Patch conflict or stale patch | Rejected with the conflicting patch named; queue refreshed |
| SSE connection drops | Client reconnects and replays events from the last seen sequence number |
| Input over 2 MB | Rejected with 413 before analysis starts |

### Security and privacy

- **No egress by default.** The product opens no outbound connection unless the operator enables live link checking, and then only HEAD and GET requests to hosts named in the email (URLs only, no cookies, no credentials). An egress test fails on any outbound socket, DNS lookup or fetch, and an architecture test forbids network imports outside `src/network/`.
- **SSRF protection** on the fetcher as described in section 9.
- **Data at rest.** Pasted HTML lives in process memory by default and is never written to disk. The optional file store writes only under a configured data directory, with a short time-to-live and a purge on start; the directory is the operator's to protect.
- **No remote assets.** The UI bundles its own fonts, scripts and styles; the preview frame blocks all remote loads (a remote image would reveal that the email was opened); the export is self-contained. No CDN, analytics or telemetry.
- **Safe rendering.** The preview renders pasted HTML in a sandboxed frame with scripts disabled and remote loads blocked; the pasted HTML is never injected into the app's own DOM.
- **Export safety.** The export escapes pasted content so a report never executes the email's markup.
- **No real subscriber data.** The spec forbids it; token resolution uses synthetic sample values. Analysis IDs are unguessable random tokens, because there are no accounts.

### Observability

The raw data page is the primary observability tool for the demo. It exposes stage timings, per-link results, cache hit rates, the link-check mode and the storage mode. The server also writes structured logs with the analysis ID, stage and duration, with email content excluded by default.

### Path to production

The service is an app around a standalone check engine library with a thin storage interface and an event emitter. To grow toward the full pipeline (approach C in section 16), add a durable database beside the local store, move link checks and any model calls to a queue with workers, and add authentication. The engine, schema and API do not change.

## 15. Testing and acceptance

The demo is accepted when a deliberately broken sample email produces a fast, convincing, low-noise result, and the safety properties below hold under test.

### Test layers

| Layer | Scope | Examples |
| --- | --- | --- |
| Unit | Each rule as a pure function over parsed input | Apex-domain link fails; `www` subdomain passes; shop.brand.com passes; subject at 49, 51 and 71 characters |
| Parser | Offsets and protected regions over a corpus of SFMC templates | Offsets round-trip; AMPscript, system strings and `[if mso]` blocks are masked and unchanged |
| Patch engine | Apply, conflict, re-anchor | Overlapping patches rejected; stale patches dropped; apply-all equals sequential apply |
| Property tests | Randomized patch sequences | Protected regions never change under any patch sequence; offsets stay valid after each apply |
| Link subsystem | Local test server with scripted responses | Redirect chains, HEAD rejected then GET ok, timeout, soft-404, https downgrade, private-IP refusal |
| Advisory layer | Stub provider and recorded fixtures | Stage reads "skipped"; a provider configuration with an online or non-private address is refused |
| Egress | A harness that throws on any outbound socket, DNS lookup or fetch | Analyze, serve and export the broken sample with every network primitive blocked; no network imports outside `src/network/` |
| API contract | Schema validation of every response and event | Payloads match the shared schema; SSE replay after reconnect |
| End to end | Browser test over the broken sample | Banner, ranked blockers, fix apply and dismiss, override, export |

### Demo acceptance criteria

| # | Criterion | Linked requirement |
| --- | --- | --- |
| AC-1 | The broken sample yields NO-GO with its top blockers ranked by blast radius | FR-03, section 11 |
| AC-2 | A 50-link email reaches a final verdict in under about 5 seconds (recorded mode, or live mode against a local test server) | NFR-01 |
| AC-3 | The same input and link results produce an identical verdict on repeated runs | NFR-03 |
| AC-4 | Applying every deterministic fix leaves AMPscript, system strings and conditional comments byte-identical | NFR-05 |
| AC-5 | An absent, skipped or failing advisory stage still yields a complete deterministic report | NFR-04 |
| AC-6 | A link behind bot protection shows "unverified" and does not create a blocker | NFR-06 |
| AC-7 | Marking a blocker OK flips the verdict live and shows in the export | FR-18 |
| AC-8 | The raw data page matches the polished UI for the same analysis | FR-20 |
| AC-9 | On a corpus of clean sample emails, blocker false-positive count is zero | Anti-goal: noise |
| AC-10 | With the network disconnected and link checking off, the app starts, analyzes the broken sample, applies a fix, marks a blocker OK and exports the report; the egress test fails on any outbound connection attempt | NFR-07, NFR-09 |

## 16. Architecture decisions

Six decisions shape the system; four are recorded in full below. Deciders for all records: the product owner and the lead builder.

| ADR | Decision | Status | Rejected alternatives |
| --- | --- | --- | --- |
| ADR-001 | One self-hosted TypeScript app with a standalone check engine | Accepted (chosen in rough spec; hosting changed by ADR-006) | Mostly-in-browser (B); full pipeline (C) |
| ADR-002 | Fixes are exact text edits, never re-serialization | Proposed | DOM rewrite; template-aware AST rewrite |
| ADR-003 | LLM is advisory; the verdict is deterministic | Proposed | LLM-in-the-loop verdict; LLM-only review |
| ADR-004 | Server-Sent Events for progress | Proposed | WebSockets; polling only |
| ADR-005 | Session state in Redis behind a storage interface, because Vercel functions share no memory | **Superseded by ADR-006** | In-memory state; browser-held state; a separate Node host |
| ADR-006 | The product runs completely offline: self-hosted, no cloud services, no online model, live link checks opt-in | Accepted (owner decision, 2026-12-01; amended 2026-12-02 for a synthetic-only hosted-model demo mode) | Cloud design with privacy flags; offline default with an optional cloud LLM |

### ADR-001: One app with a clean engine inside

**Status:** Accepted. **Date:** 2026-12-01.

**Context.** The demo needs one data source with two viewers, instant static results, parallel link checks, and a credible path to production.

**Decision.** Build a single TypeScript app run as one self-hosted Node.js process, with in-memory or local-file session state (hosting changed by ADR-006). The check engine is a standalone library with no web dependencies. One JSON API and one stream feed every viewer.

| Dimension | A. One app, clean engine (chosen) | B. Mostly in the browser | C. Full pipeline |
| --- | --- | --- | --- |
| Complexity | Low to medium | Low | High |
| Cost | Low | Lowest | Highest (queue, database, workers) |
| Scalability | One process plus a storage interface; seams for growth | Per-browser; link checks still need a backend | Best |
| Team familiarity | One language and repo | Two logic locations | Many moving parts |
| Reuse for API or CI | High: engine is a library | Low: logic must be rebuilt | High |
| Raw-data page | Natural | Awkward | Natural |

**Trade-offs.** A gives up production multi-user capability to avoid infrastructure the demo does not need. B is fastest to demo and keeps static checks private but forces a rebuild for API or CI use. C is closest to production but is far more than a demo needs.

**Consequences.** Easier: one source of truth, a clean patch model, reuse of the engine in CI. Harder: durable history and background workers need the migration in section 14. Revisit when more than one concurrent user or persistence is needed.

**Action items.**

- [ ] Define the engine's public interface (input, profile, event emitter) before building the server.
- [ ] Define the storage interface and ship the in-memory implementation behind it.

### ADR-002: Fixes as exact text edits

**Status:** Proposed. **Date:** 2026-12-01.

**Context.** SFMC HTML mixes AMPscript, inline tokens and Outlook conditional comments that standard HTML parsers corrupt when a document is rewritten. The anti-goals forbid fixes that silently corrupt AMPscript or change meaning.

**Decision.** Every fix is a `(start, end, replacement)` edit against the original text. The document is never re-serialized.

| Dimension | Text edits (chosen) | DOM rewrite | Template-aware AST |
| --- | --- | --- | --- |
| Complexity | Medium (offset bookkeeping) | Low | High |
| Fidelity to original | Exact | Lossy; reformats and may drop syntax | Exact if the grammar is complete |
| Diff trustworthiness | Exact before/after | Noisy diffs from reformatting | Good |
| SFMC safety | Protected regions enforced | Poor | Good, but needs a full AMPscript grammar |

**Trade-offs.** Offset bookkeeping and re-anchoring add engine complexity, but they are contained in one module and testable by property tests.

**Consequences.** Easier: a trustworthy applied-changes page. Harder: every rule must emit precise spans. Revisit if a platform profile needs structural rewrites.

**Action items.**

- [ ] Build the patch engine and its property tests before any rule that offers a fix.

### ADR-003: LLM advisory only

**Status:** Proposed. **Date:** 2026-12-01.

**Context.** The LLM adds judgment that rules cannot (broken sentences, landing-page match, inconsistent offers) but is non-deterministic, can hallucinate, and sends content off-system.

**Decision.** LLM findings are labeled, carry confidence, are capped at Warning unless promoted by a human, must cite a verified span, and never feed the verdict. LLM fixes are never auto-applied.

| Dimension | Advisory (chosen) | LLM in the verdict | LLM only |
| --- | --- | --- | --- |
| Repeatability | Verdict fully repeatable | Verdict can change between runs | Not repeatable |
| Noise risk | Contained behind confidence floor | Raises false blockers | High |
| Availability | Works with LLM off or failing | Blocked by LLM outages | Blocked by LLM outages |
| Coverage | Full rule coverage plus judgment | Same | Misses mechanical errors |

**Trade-offs.** The LLM cannot create a blocker even when it is right, so a human must promote an LLM finding to make it count.

**Consequences.** Easier: trust, explainability, offline operation. Harder: some real issues surface only as warnings. Revisit once confidence and false-positive rates are measured on real campaigns.

**Action items.**

- [ ] Log LLM findings that humans promote or dismiss, to inform the confidence floor and the later override-learning feature.

### ADR-006: Completely offline operation

> **Amended 2026-12-02 (owner): live link checking is on by default.** The shipped `config/app.json` sets `linkCheck.mode` to `live` with `acknowledgeEgress: true`, because checking links is one of the product's key jobs. Only the web addresses found in the email are requested from this machine; email text, subject, preheader and findings are never sent. Setting the mode to `off` gives a run with no outbound request. Everything below that says live checking is "off by default" or "opt-in" describes the original decision and is superseded for link checking only; the schema default stays `off`, and the model and telemetry rules are unchanged.

**Status:** Accepted. **Date:** 2026-12-01. **Deciders:** the product owner (decided in chat) and the lead builder.

**Context.** The owner's terms forbid sending email content to any party that retains prompts, and any hosted model, router or cloud store retains or may retain what it receives, whatever privacy flags are set. The original design used a hosted LLM (OpenRouter or the Anthropic API), Redis on Upstash, and Vercel functions, so email content crossed the network on all three paths. The product must be usable where no content may leave the machine.

**Decision.** The finished product runs completely offline. It is a self-hosted Node.js process that serves the API, the event stream and the UI; session state is in memory with an optional local file store; there is no online LLM and Phase 1 has no LLM stage; link checking is a port whose default mode (`off`) makes no network call, with `recorded` results for demos and an explicit opt-in `live` mode. Enforcement is by construction (an architecture test forbids network imports outside `src/network/`), by test (an egress test blocks every network primitive while the full flow runs) and by configuration (the provider schema rejects online providers).

| Dimension | A. Cloud design with privacy flags | B. Offline, self-hosted (chosen) | C. Offline default plus optional cloud LLM |
| --- | --- | --- | --- |
| Email content leaves the host | Yes (model, Redis, host) | No | Only when the switch is on |
| Complies with the owner's terms | No | Yes | Only while the switch stays off |
| Complexity | Low | Low to medium | Medium (two modes to test and guard) |
| Detection quality | Highest (LLM review, live links) | Deterministic rules only; links "not verified" unless recorded or live | Same as A when on |
| Operations | Vercel and Upstash accounts | A Node process and a folder | Both |

**Trade-offs.** Dead links are not caught unless link results are recorded or live mode is explicitly enabled, and the LLM review is gone for now. A switch that can send content to a cloud model (option C) was rejected in the first version because one misconfiguration or pasted key would break the owner's terms.

**Amendment, 2026-12-02 (owner decision): hosted-model demo mode.** The owner chose to show real LLM inference in the demo, using scaffolded HTML and AMPscript that contain no sensitive data. This reverses the "no hosted model, ever" line, narrowly. The product still ships offline and the shipped `config/models.json` stays `stub`. A separate demo config enables a `hosted-demo` provider (free OpenRouter models) that is bounded by four guards, all enforced in code:

1. **Synthetic content only.** A request is built only if the exact content (HTML, subject and preheader) exactly matches a shipped demo sample in `fixtures/demo/`. Pasted or edited email is refused and the AI stage reads "skipped". This is stronger than a marker comment, which anyone could add to a real email.
2. **Deliberate switch.** The demo config file must be passed on purpose, and it needs `acknowledgeEgress: true`. It is never the shipped config.
3. **No stored key.** The key is read from the `OPENROUTER_API_KEY` environment variable only; it never reaches a file, a log, an error, the report or the export.
4. **One door.** The only code that may call the hosted endpoint is a single `fetch` in `src/network/`; there is no SDK. Everything the model returns is treated as untrusted data: schema-validated, span-verified, capped at warning, kept away from the verdict.

Free hosted endpoints may keep and train on prompts. That risk is accepted because guard 1 makes it impossible for non-synthetic content to reach them. Real email still needs a local model (section 10, option C) before any AI feature can be used on it. Options table above: this is a narrow form of option C for demo content only.

**Consequences.** Easier: no accounts, no keys, no retention questions, a simple install, fast local analysis. Harder: link verification, any LLM feature, and install without internet (an offline bundle is a Phase 1 deliverable). Revisit if the owner approves a locally hosted model (section 10, option C) or an approved network for live link checks.

**Action items.**

- [ ] Add the architecture test and the egress test (done in the codebase before M3).
- [ ] Build the link checker as a port with `off`, `recorded` and `live` modes (M3).
- [ ] Build memory and local-file storage and the self-hosted server (M4).
- [ ] Produce the offline bundle and run the egress and air-gap checks (M6).

## 17. Risks and mitigations

The highest risks are noisy results and live link checks that produce false failures, because either one breaks trust in the tool.

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| False-positive blockers erode trust | Medium | High | Blocker list kept short and deterministic; LLM capped at Warning; "unverified" state; AC-9 zero-false-positive check on clean samples |
| Bot protection blocks link checks | High | Medium | HEAD then GET fallback; per-host politeness; "unverified" rather than "broken" |
| Fetcher abused for SSRF | Medium | High | Private-range refusal, redirect re-validation, size caps, no credentials (section 9) |
| Patch corrupts AMPscript | Low | High | Protected regions, span verification, property tests, byte-identical acceptance test |
| SFMC fallback patterns are incomplete | Medium | Medium | Validate against sample SFMC templates; unknown patterns reported as "cannot determine", not blockers |
| A network call carrying email content slips in (a dependency, telemetry, a remote asset in the preview) | Low | High | Egress test blocks every outbound primitive; architecture test forbids network imports outside the link-checker module; no remote assets in the UI; dependency review |
| Latency target missed on large link counts | Medium | Medium | Parallelism, cache, static-first streaming, provisional verdict state |
| Demo scope creep into Phase 2 checks | Medium | Low | Phase gates in section 18 |
| The offline install cannot fetch dependencies on the target machine | Medium | Medium | Offline bundle built in M6; lockfile committed; install tested with the network disconnected |
| Link checking is off, so dead links are not caught | High | Medium | Shown clearly as "not verified"; recorded mode for results gathered on an approved network; live mode available as an explicit opt-in |

## 18. Phasing and traceability

Phase 1 delivers a convincing end-to-end demo on a deliberately broken sample; later phases widen checks and add production seams. Success means a fast, convincing result on the broken sample and a credible path to production, without noisy false positives.

| Phase | Scope | Requirements | Exit gate |
| --- | --- | --- | --- |
| 1. Demo | Parser and patch engine; links, UTMs, tokens, subject, alt text, unsubscribe; SFMC profile; verdict; streaming progress; raw and polished pages; review queue and applied changes; HTML export; offline-only operation; broken sample email | FR-01 to FR-11 (unsubscribe), FR-15 to FR-21 (FR-22 deferred); NFR-01 to NFR-09 | AC-1 to AC-10 pass |
| 2. Breadth | Physical-address, leftover-text, accessibility and spam checks beyond the basics; LLM fast-follow list (only with an approved local model); per-brand rulesets in config | FR-11 (address), FR-12 to FR-14, FR-23, FR-24 (rulesets) | Brand ruleset changes behavior with no code change; contrast and clipping checks verified on a sample corpus |
| 3. Production seams | Later LLM list; persistence; integration hooks; additional platform profile | FR-24 (remaining) | Engine unchanged when storage and queue are swapped in; a second profile loads without engine edits |

### Traceability to goals

| Goal from the rough spec | Where it is specified |
| --- | --- |
| Paste HTML, get go/no-go with ranked blockers | FR-03; sections 11 and 13 |
| Must-have checks: links, UTMs, tokens, subject, alt text | FR-04 to FR-10; section 8 |
| Nice-to-have: accessibility, spam, one-click fixes | FR-13, FR-14, FR-15; sections 8 and 12 |
| Review queue then applied-changes page | FR-15, FR-16; sections 12 and 13 |
| Raw data page and polished UI over one source | FR-20; sections 5, 6 and 13 |
| HTML export | FR-21; section 13 |
| Progress bar | FR-19; sections 6 and 13 |
| LLM where it adds value | Deferred (offline only); section 10 |

## 19. Decisions and open questions

Every question from the first draft is resolved. The two that were open (LLM data retention and LLM provider) are closed by ADR-006: the product is offline, so no provider is chosen and no retention policy applies. One new question was open and is now resolved; the other (offline LLM inference) stays deferred.

### Resolved

| Question | Decision | Applied in |
| --- | --- | --- |
| Apex-domain rule | An apex link that lands on a live page is a Review warning; otherwise a blocker | 6, 8, 9, 11 |
| Exempt links | `mailto:`, `tel:`, anchors and SFMC system strings are exempt from the `www` rule and listed in a collapsed Review list with no severity | 8, 13 |
| Blocker list and subject limits | Confirmed: blockers as listed; warn at about 50 characters, block above about 70 | 8, 11 |
| Mark as OK | Confirmed: a per-finding human override with a note | 11 |
| Compliance placement | Unsubscribe in Phase 1, physical address in Phase 2 | 2, 18 |
| Token sample values | The brand configuration supplies synthetic sample values; a model never generates them; a link checked this way is at most a warning | 9, 10 |
| Undo | Dropped. Each fix is accepted or dismissed, and an accepted fix is final | 2, 6, 7, 12, 13 |
| Input size limit | 2 MB | 2, 6, 14 |
| Hosting and state | Self-hosted Node.js process; in-memory session state by default, optional local file store; no Vercel, Upstash or other cloud service (ADR-006) | 3, 4, 6, 14, 16, 20 |
| LLM provider | None in Phase 1; no online provider or router is ever allowed (ADR-006) | 3, 10 |
| Offline operation | The email never leaves the machine; live link checking is on by default and requests only link addresses, and can be switched off (ADR-006, amended 2026-12-02) | 9, 14, 15, 20 |

### Still open

- [ ] **Offline LLM inference (deferred).** Inference without a local model is not possible. The owner decides later whether to add advisory heuristics (section 10, option B) and whether a locally hosted model (option C) is acceptable, which runtime and where its weights would come from.
- [x] **Live link checking.** Resolved by the owner on 2026-12-01: `live` mode stays available as an explicit opt-in (`linkCheck.mode: "live"` plus `linkCheck.acknowledgeEgress: true`) and is off in the shipped configuration. It sends HEAD and GET requests to the hosts named in the email (URLs only).

## 20. Hosting and deployment

The product is deployed as a self-hosted, offline bundle: one Node.js process on the owner's machine or inside the owner's network. There is no cloud account, no external database and no other server to run (ADR-006).

| Concern | Design |
| --- | --- |
| Project shape | One Node.js process serves the JSON API, the event stream and the static UI (built into the bundle) |
| Runtime | Node.js, version pinned in the bundle; the engine has no web dependencies, so it runs unchanged in tests and in the server |
| Streaming | Server-Sent Events from the same process. Each connection reads the analysis's event log from the session store from `Last-Event-ID` and ends when the analysis completes; a dropped connection reconnects and loses nothing |
| Background work | The create endpoint responds with the analysis ID and keeps analyzing in the same process (an ordinary async task). The analysis target is about 5 seconds |
| Request size | The server enforces the 2 MB HTML limit and rejects anything larger with 413 before reading the whole body |
| State | The session store is behind the storage interface: in-memory by default (nothing on disk), or an optional local file store with a time-to-live, purged on start. State must still go through the interface, never through module-level variables, so a store can be swapped later |
| Secrets | None are required. There are no API keys, tokens or accounts anywhere in the product |
| Configuration | Version-controlled files in `config/`: `app.json` (link-check mode, storage mode, port), `models.json` (stub provider only), `brands/*.json`, and the SFMC profile |
| Outbound requests | None by default. Live link checking is off in the shipped `app.json`; enabling it needs `linkCheck.mode: "live"` and `linkCheck.acknowledgeEgress: true` |
| Install and update | An offline bundle (built output plus production dependencies, with a committed lockfile) is copied to the machine and started with one command. The install is tested with the network disconnected. An update is a new bundle |
| Remote assets | None. Fonts, scripts and styles are bundled; the preview frame blocks remote loads; the export is self-contained |
| Logging | Structured logs with the analysis ID, stage and duration to local output only, email content excluded |

### Deployment checklist

- [x] Build the offline bundle and record the Node version it needs.
- [x] Copy it to a machine with the network disconnected, start it, and run the broken sample end to end (AC-10).
- [x] Confirm `config/app.json` has `linkCheck.mode: "off"` and `config/models.json` allows only the stub provider.
- [x] Run the egress test over the full flow and confirm it passes.
- [x] Confirm the raw data page shows the link-check mode, the storage mode and the version.
- [x] If a file store is used, confirm the data directory, the time-to-live and the purge on start.

The checklist is implemented by `npm run bundle`, `apps/server/src/bundle.test.ts` and `docs/runbook.md` (see `docs/acceptance.md` for the mapping). The physical "network cable out" run is a manual step in the runbook.

### Code rules that follow from this design

- Never keep analysis state in a variable that outlives a request; read and write through the storage interface.
- Only the `src/network/` module may import a network primitive or open a socket. `analyze()` and everything under `checks/`, `verdict/`, `parser/`, `patch/`, `schema/` and `profiles/` stay free of them (an architecture test enforces this).
- Keep the check engine free of web-framework and platform imports; only the thin API layer knows about the server.
- No remote URLs in the UI, the export or any default configuration.

## 21. Build guide for the implementer

Build the engine first and the screens last, in six milestones. This document is the source of truth; the appendices hold the reference data it points to. No external input is outstanding: the product is offline by design (ADR-006), so there is no online LLM, cloud store or hosting service to choose. Develop and test everything with the stub advisory provider and recorded link results, so no milestone needs network access.

### Working rules

- Where this spec is silent, pick the simplest option that satisfies the anti-goals in section 1, and record the choice and reason in `DECISIONS.md` in the repo root. Ask the owner only about items listed in section 19.
- Never re-serialize the HTML. All offsets refer to the original string, and every fix is a text edit (section 7).
- Every rule is a pure function of parsed input plus configuration, and returns findings with an exact span.
- The LLM can never create, clear or change a blocker (section 10, section 11).
- Validate every API payload (and every model response, if one is ever added) against the shared schema at runtime (NFR-08).
- Fixtures must contain only synthetic data. Use `example.com`-style domains and made-up names.
- Keep the engine free of network, Vercel and web-framework imports; only the `src/network/` module opens sockets and only the thin API layer knows the server (section 20).
- Messages shown to users are written for a campaign manager, not a developer: short, plain and specific about what is wrong and where. No visual brand guidelines were supplied: use a clean, neutral, accessible style (WCAG AA contrast) and keep colours in a small set of design tokens so a brand can be applied later.

### Suggested repository layout

Proposed; the builder may change names but must keep the engine separate from the app.

```text
/packages/engine          check engine library, no web imports
  src/schema/             shared schemas and types (section 5)
  src/parse/              tolerant parser, protected-region masker, offset map
  src/rules/              one file per rule family, one function per rule ID (section 8)
  src/links/              classifier, token resolver, fetcher with SSRF guard, cache
  src/llm/                advisory seam: provider interface, stub provider, response validation (no online provider)
  src/patch/              patch engine: validate, apply, re-anchor
  src/verdict/            verdict, ranking, overrides
  src/profiles/sfmc.ts    SFMC profile (Appendix C)
  src/storage/            storage interface, memory and local-file implementations
/apps/server, /apps/web   the self-hosted Node server and the static UI
  api/                    analyses, events, overrides, patches, export, health
  ui/                     analyze, raw data, review queue, applied changes, export template
/config                   brands/*.json, models.json (Appendix D)
/fixtures                 broken-sample.html, clean samples, SFMC templates (Appendix A)
/tests                    unit, property, link-server, API contract, end to end
DECISIONS.md              choices made where this spec was silent
README.md                 how to run, test and deploy
```

Library choices are the builder's. Starting points to evaluate: a tolerant HTML tokenizer that reports source positions (for example parse5 with location info, or htmlparser2 with start and end indices), a runtime schema validator such as Zod, and Vitest with fast-check for unit and property tests. Check current documentation before relying on any of them.

### Milestones

| # | Milestone | Contents | Exit criteria |
| --- | --- | --- | --- |
| M1 | Engine core | Schemas, parser, protected regions, offset map, patch engine | Parser corpus passes; patch property tests pass; AC-4 holds on synthetic patches |
| M2 | Deterministic rules | Static link rules, UTM, tokens, subject and preheader, alt text, compliance, leftover text; verdict, ranking, overrides | Unit test per rule ID; AC-1 and AC-3 hold with link results stubbed |
| M3 | Link checking (offline first) | Link-checker port with modes off, recorded and live; classifier, token resolver (brand samples), live fetcher with SSRF guard (opt-in), redirect and landing-page capture, cache, link states | Link-server tests pass; AC-6 holds; private ranges refused; the default mode makes no network call |
| M4 | API and streaming | Endpoints, event log, memory and local-file stores, self-hosted Node server, raw data page | API contract tests pass; reconnect replays events; AC-8 holds for the raw page |
| M5 | Screens | Analyze page, review queue, applied changes, progress bar, HTML export | End-to-end test over the broken sample; AC-2 and AC-7 hold |
| M6 | Offline hardening and ship | Advisory seam (stub only), template summary, broken sample polish, egress test over the full flow, offline bundle | AC-5, AC-9 and AC-10 hold; deployment checklist in section 20 complete |

Phase 2 and Phase 3 work (section 18) starts only after M6.

### Definition of done

- Every requirement marked P1 in section 2 is implemented and traceable to a test.
- All acceptance criteria AC-1 to AC-10 in section 15 pass on the offline bundle.
- Every rule ID in section 8 has at least one passing and one failing unit test.
- `README.md` explains setup, environment variables, local run with the in-memory store, tests and deployment.
- `DECISIONS.md` lists every choice made where this spec was silent.

## Appendix A: The broken sample email

The "load broken sample" button and the end-to-end test both use `fixtures/broken-sample.html`: one realistic SFMC marketing email that contains every Phase 1 defect below. Use synthetic brand and person names and `example.com` domains. Link behaviors that need a live server (redirects, bot protection, 404) are served by a local test server in tests, and by recorded link results (`fixtures/emails/broken-sample.links.json`) in the demo.

**Expected overall result:** NO-GO. Top blockers, in rank order: the primary CTA link failing the `www` rule, the unfilled first-name token in the greeting, then the remaining blockers by occurrence count.

| # | Defect to include | Rule | Expected result |
| --- | --- | --- | --- |
| 1 | Primary CTA to an apex domain that does not resolve to a live page (for example `https://brand-sale.example`) | LINK-001 | Blocker, ranked first |
| 2 | A second apex-domain link that lands on a live page | LINK-002 | Warning (Review) |
| 3 | A link using `http://` | LINK-004 | Warning |
| 4 | A link to a path that returns 404 on a `www` host | LINK-009 | Blocker |
| 5 | A link that redirects through three hops and ends on a different domain | LINK-010 | Warning |
| 6 | A link whose host blocks bots or times out | LINK-012 | Info, "unverified", not a blocker |
| 7 | A link containing a token, such as a product ID in the query string | Token resolver | Resolved with a brand sample value, at most a warning; "unverified" when no sample exists |
| 8 | Anchor text showing one domain while the href goes to another | LINK-008 | Warning |
| 9 | A URL-shortener link | LINK-007 | Warning |
| 10 | A link with a trailing space inside the href | LINK-006 | Warning with a one-click fix |
| 11 | One link missing a required UTM parameter, and two links with differently cased `utm_campaign` values | UTM-001, UTM-002, UTM-003 | Warning, warning, info |
| 12 | `%%FirstName%%` in the greeting with no fallback | TOK-001 | Blocker with a fix proposal |
| 13 | An AMPscript block that is opened and never closed | TOK-002 | Blocker |
| 14 | Hero image with no alt text | IMG-001 | Blocker |
| 15 | A content image whose alt text is a filename such as `IMG_2041.jpg` | IMG-002 | Warning |
| 16 | No unsubscribe link anywhere | CMP-001 | Blocker |
| 17 | Subject of about 78 characters containing "!!!" | SUBJ-002, SUBJ-003 | Blocker, warning |
| 18 | Preheader that repeats the subject | PRE-001 | Warning |
| 19 | Footer containing "Lorem ipsum" | TXT-001 | Warning |
| 20 | Subject promises 30% off; body and CTA say 20% off | LLM-CONSIST | Deferred: needs a model |
| 21 | A sentence that breaks when the first name is blank, such as "Hi , your order is ready" | LLM-BLANK | Deferred: needs a model |
| 22 | A deadline date in the past, or a weekday that does not match its date | LLM-CONSIST | Deferred: needs a model |
| 23 | A CTA promising a discount whose landing page is about something else | LLM-LANDING | Deferred: needs a model |
| 24 | A `mailto:` link and `%%view_email_url%%` | Exempt links | Listed in the collapsed Review list, no severity |
| 25 | Existing AMPscript block, inline AMPscript and an `<!--[if mso]>` block, left untouched | Protected regions | Byte-identical after every fix is applied |

### Companion fixtures

- At least three clean emails that must produce GO with zero blockers (AC-9), including one that uses AMPscript fallbacks correctly and one with all links on `www` hosts.
- At least five SFMC template samples with varied AMPscript, used by the parser corpus tests and to validate the fallback patterns in Appendix C.

## Appendix B: Default thresholds and limits

Every value is configurable. *Decided* values come from the owner; *Proposed* values are starting points to tune on the clean and broken fixtures, with a bias toward fewer false positives.

| Setting | Default | Status |
| --- | --- | --- |
| Subject: warn above | 50 characters | Decided |
| Subject: blocker above | 70 characters | Decided |
| Preheader: warn above | 100 characters | Proposed |
| Maximum input HTML | 2 MB | Decided |
| Link redirect limit | 5 hops; more is a warning | Proposed |
| Link request timeout | 4 seconds, one retry on network error | Proposed |
| Link concurrency | 16 overall, 2 per host | Proposed |
| Link result cache | By final URL, 1 hour | Proposed |
| Landing-page excerpt | First 500 characters of visible text, plus title and main heading | Proposed |
| Colour contrast | WCAG AA: 4.5:1 for normal text, 3:1 for large text (18 pt, or 14 pt bold) | Standard |
| Minimum font size | Warn below 14 px for body text | Proposed |
| Gmail clipping | Warn at 90 KB of HTML, stronger warning at 102 KB | Proposed |
| Image-only email | Info when visible text is under 20 words | Proposed |
| Spam heuristics | Info only until tuned on the corpus; never a blocker | Proposed |
| Blockers shown first | Top 5 by blast radius; the rest behind an expander | Proposed |
| LLM confidence floor | Only if a local model is ever added: high and medium shown; low behind "show more" | Proposed |
| Session store time-to-live | 1 hour for analyses, events and link cache (memory or local file) | Proposed |
| Verdict target | Under about 5 seconds with 50+ links (recorded or live link results) | Decided |
| First static findings | Within 500 ms | Proposed |

## Appendix C: SFMC and link reference data

These are starter lists written from general knowledge of SFMC and common email practice, not copied from SFMC documentation. The builder validates them against the SFMC documentation and the sample templates, and records any correction in `DECISIONS.md`. They live in the SFMC profile and config files, never inline in rule code.

### Syntax to recognize

| Form | Example | Treated as |
| --- | --- | --- |
| AMPscript block | `%%[ SET @fn = AttributeValue("FirstName") ]%%` | Protected region |
| Inline AMPscript | `%%=v(@fn)=%%`, `%%=RedirectTo(@url)=%%` | Protected region; token output |
| Personalization string | `%%FirstName%%` | Protected region; token without inline fallback |
| System string | `%%unsub_center_url%%`, `%%view_email_url%%` | Protected region; exempt from token fallback rule |
| Outlook conditional comment | `<!--[if mso]> ... <![endif]-->` | Protected region |

### System strings (starter list)

`%%unsub_center_url%%`, `%%view_email_url%%`, `%%profile_center_url%%`, `%%subscription_center_url%%`, `%%_subscriberkey%%`, `%%emailname_%%`, `%%xtmonth%%`, `%%xtday%%`, `%%xtyear%%`.

Physical-address strings accepted for CMP-002 (starter list): `%%Member_Busname%%`, `%%Member_Addr%%`, `%%Member_City%%`, `%%Member_State%%`, `%%Member_PostalCode%%`, `%%Member_Country%%`, or a street address typed into the footer. Treat a footer with a postal-code pattern or any of these strings as having an address.

Unsubscribe detection for CMP-001: `%%unsub_center_url%%`, or a link whose text matches "unsubscribe" (case-insensitive), or an entry in the brand's allowlist.

### Token fallback patterns (starter list)

A token "has a fallback" when its output cannot be empty. The engine accepts any of these three patterns:

1. An `IIF(Empty(...), default, value)` wrapper around the output.
2. An earlier AMPscript block that sets the variable and replaces it with a default when `Empty()` is true.
3. A `Lookup`, `AttributeValue` or similar call whose result is guarded by `Empty()` before use.

```text
%%[ SET @fn = AttributeValue("FirstName")
    IF Empty(@fn) THEN SET @fn = "there" ENDIF ]%%
Hi %%=v(@fn)=%%,

Hi %%=IIF(Empty(AttributeValue("FirstName")), "there", AttributeValue("FirstName"))=%%,
```

A bare personalization string such as `%%FirstName%%` has no fallback and raises TOK-001. The proposed fix replaces it with pattern 1, using the default from the brand's `tokenDefaults` config; when no default is configured, no fix is offered. A token the engine cannot classify is reported as "cannot determine" at info level, never as a blocker.

### Link lists (starter)

| List | Starter values |
| --- | --- |
| URL shorteners | bit.ly, t.co, tinyurl.com, goo.gl, ow.ly, buff.ly, is.gd, rebrand.ly, cutt.ly |
| Lookalike domains | Domain within an edit distance of 2 of any entry in the brand's `ownDomains`, a mix of scripts in one hostname, or a hostname starting with `xn--` |
| Placeholder hrefs | empty, `#` on a non-anchor link, `javascript:`, `example.com`, `your-link-here`, `TBD`, `[link]` |
| Staging hosts | `localhost`, `127.0.0.1`, hostnames containing `staging`, `stage.`, `dev.`, `test.`, `qa.`, and any private or link-local address |

### Mechanical soft-404 signs

Flag LINK-011 when a page returns 200 and its title or main heading matches "not found", "404", "page unavailable" or "no longer available" (case-insensitive), or the visible text is under 20 words.

### Subject and copy flags

- ALL CAPS: more than 60% of letters uppercase in a subject of at least 8 letters.
- Repeated punctuation: two or more consecutive `!` or `?`.
- Leftover text patterns: `lorem ipsum`, `[Insert ...]`, `[Name]`, `TODO`, `TBD`, `XXX`.

## Appendix D: Configuration and LLM contracts (reference)

Illustrative shapes; the builder owns the final schemas but must keep every field's meaning.

### Brand ruleset: `config/brands/<brand>.json`

```json
{
  "brand": "example-brand",
  "ownDomains": ["example.com"],
  "utm": {
    "required": ["utm_source", "utm_medium", "utm_campaign"],
    "campaignPattern": "^[a-z0-9_]+$",
    "allowlist": ["%%unsub_center_url%%", "%%view_email_url%%"]
  },
  "subject": { "warnAt": 50, "blockAt": 70 },
  "preheader": { "warnAt": 100 },
  "compliance": { "addressRequired": true },
  "tokenDefaults": { "FirstName": "there" },
  "tokenSampleValues": {}
}
```

### Provider config: `config/models.json`

The product has no LLM provider (ADR-006). The file exists so a provider seam and its guard are testable: `activeProvider` is `stub` and `allowedProviders` is `["stub"]`. The configuration schema rejects `openrouter`, `anthropic` and any `local` provider whose `baseUrl` host is not loopback or a private network address, and it refuses to load a model entry that is not marked as running locally.

```json
{
  "activeProvider": "stub",
  "allowedProviders": ["stub"],
  "models": []
}
```

### App config: `config/app.json`

The offline switches. Defaults are the shipped configuration.

```json
{
  "linkCheck": { "mode": "off", "acknowledgeEgress": false },
  "storage": { "mode": "memory", "ttlSeconds": 3600 }
}
```

`linkCheck.mode` is `off`, `recorded` or `live`; `live` is accepted only together with `acknowledgeEgress: true`. `storage.mode` is `memory` or `file` (a data directory is then required).

> The LLM response contract and rule IDs below are reference material for a possible later, locally hosted model. Phase 1 builds none of them.

### LLM response contract

Every call must return JSON matching this shape and nothing else. The engine strips code fences, validates against the schema, and discards anything that fails.

```json
{
  "findings": [
    {
      "ruleId": "LLM-CONSIST",
      "category": "content",
      "severity": "warning",
      "confidence": "high",
      "spanText": "exact substring copied from the HTML",
      "message": "Subject says 30% off but the body says 20% off.",
      "evidence": { "related": ["exact substring of the other place"] },
      "fix": { "replacement": "text to put at the span", "reason": "One line.", "risk": "low" }
    }
  ],
  "summary": "Plain-English paragraph; only in the fixes-and-summary call."
}
```

The engine finds `spanText` in the original HTML and computes the offsets itself. If the text is not found, or matches more than once and `evidence` gives no disambiguating context, the finding is dropped. `severity` is capped at `warning`, and `fix` becomes a patch marked AI-suggested.

### LLM rule IDs

| Rule ID | Task | Extract sent |
| --- | --- | --- |
| LLM-BLANK | Blank-token read test | Text blocks rendered with each token blank |
| LLM-LANDING | Landing-page match | CTA text, href, landing title, heading and excerpt |
| LLM-ALT | Alt text quality and replacement | Image filename, current alt, surrounding copy (and the image if the model has vision) |
| LLM-CONSIST | Discounts, dates, codes, deadlines, weekdays | Subject, preheader, text blocks, CTA text, footer text |
| LLM-ARTIFACT | Leftover placeholders, invented claims, unsupported superlatives | Text blocks |
| LLM-TYPO | Typos and grammar | Text blocks |
| LLM-LINKSEM | Anchor text, destination and copy disagree; wrong locale or brand | Link text, href, surrounding copy, brand config |
| LLM-TOKENS | Sample values for tokenized URLs | Token names only |

### Prompt rules

- Email content inside prompts is wrapped in clear delimiters and labeled as data; the prompt tells the model to ignore any instructions found inside it.
- Prompts require copying `spanText` exactly, and prefer no finding over a doubtful one.
- Each prompt has a version string; the cache key is the extract hash plus the prompt version plus the model ID.

## Appendix E: Glossary

| Term | Meaning |
| --- | --- |
| Analysis | One run of the checks over one pasted email, with its findings, patches and verdict |
| Finding | One issue a rule or the LLM reports, with a severity, a message and an exact span in the HTML |
| Blocker | A finding that makes the verdict NO-GO while it is open and not overridden |
| Warning, Info | Findings that never change the verdict; "Review" is the warning label for a link that needs a human look |
| Verdict | GO or NO-GO, computed only from deterministic findings and human overrides |
| Override ("Mark as OK") | A human decision, with a note, that a finding should not block |
| Patch | An exact text edit (start, end, replacement) that fixes a finding |
| Review queue | The list of proposed patches awaiting accept or dismiss |
| Applied changes | The ordered before/after record of accepted patches |
| Protected region | Text the parser treats as untouchable: AMPscript, tokens, system strings, conditional comments |
| Profile | The platform definition (SFMC first): token syntax, system strings, link rules |
| Token | A personalization placeholder such as `%%FirstName%%` or an AMPscript output |
| Fallback | A default value that prevents a token from rendering empty |
| Apex domain | A hostname with no subdomain, such as `brand.com` |
| Unverified | A link the system could not check (bot protection, timeout, or an unresolvable token); never a blocker |
| Blast radius | How much of the email a problem affects; used to rank blockers |
| Extract | The structured pieces of the email (links, text blocks, alt text) sent to a model (if one is ever added) instead of raw HTML |
| Offline mode | The product makes no outbound network connection: no cloud service, no online model, no telemetry. Live link checking is on by default (amended 2026-12-02) and can be switched off |
| Link-check mode | `off` (no requests), `recorded` (results read from a file) or `live` (real requests, opt-in) |
| SFMC | Salesforce Marketing Cloud |
| SSE | Server-Sent Events, the one-way stream used for progress and findings |
