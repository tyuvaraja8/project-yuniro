# Email Pre-Flight QA (project-yuniro)

A pre-send gate for finished SFMC marketing email HTML: paste the HTML, get GO or NO-GO, a short
ranked list of blockers, and fixes applied as exact, reviewable text edits. The full specification
is [SPEC.md](SPEC.md); project rules are in [CLAUDE.md](CLAUDE.md); decisions are in
[docs/decisions.md](docs/decisions.md); progress is in [docs/phases.md](docs/phases.md).

**The product runs completely offline by default.** No email content, URL, telemetry or model prompt leaves the machine: no cloud store, no cloud host (ADR-006 in SPEC.md). Live link checking is an opt-in mode and is off in the shipped `config/app.json`. For demos only, an opt-in hosted-model mode can send the shipped synthetic samples (nothing else) to a free hosted model; it is off in every shipped config (ADR-006 amendment, 2026-12-02).

**Status:** milestones M1 (engine core) and M2 (deterministic rules, verdict, ranking, overrides)
are built. The engine runs all 33 rules over an email and returns a verdict, ranked blockers and
proposed fixes. Link results are still stubbed (M3 adds live link checks). There is no server or
UI yet (M4, M5).

## Setup

Requirements: Node 22.12 or newer (developed on Node 26), npm 11, and `jq` on the PATH for the
Claude Code hooks (on Windows without admin rights: `scoop install jq`).

```powershell
npm install
```

## Commands

| Command             | What it does                                                    |
| ------------------- | --------------------------------------------------------------- |
| `npm run test`      | Unit, corpus, property and architecture tests (Vitest)          |
| `npm run typecheck` | TypeScript strict check, no output                              |
| `npm run lint`      | ESLint plus a Prettier check                                    |
| `npm run check`     | Typecheck + lint + test. This is the gate; run it before commit |
| `npm run format`    | Rewrite files with Prettier                                     |
| `npm run build`     | Bundle the server (`dist/server.mjs`) and the web app (`dist/web`) |
| `npm start`         | Build, then start the server (settings in `config/app.json`)    |
| `npm run demo`      | Build, then start with the broken sample's recorded link results |
| `npm run demo:live` | Same as demo, but really checks every link in your email (opt-in, see below) |
| `npm run bundle`    | Build the offline bundle into `dist/bundle`                     |
| `npm run dev:web`   | Work on the screens: rebuild on save, reload the page (see `docs/ui-dev.md`) |

To run one package's tests: `npx vitest run packages/engine`.

## Environment variables and configuration

None are needed. There are no API keys, tokens or accounts anywhere in the product. Settings live in
`config/app.json`:

| Setting | Values | Shipped default |
| --- | --- | --- |
| `linkCheck.mode` | `off` (no requests; links shown as "not verified"), `recorded` (results read from a file), `live` (real requests; also needs `linkCheck.acknowledgeEgress: true`) | `off` |
| `server.host`, `server.port` | Where the server listens (loopback only unless you change the host) | `127.0.0.1`, `3100` |
| `brand` | Which `config/brands/<name>.json` ruleset to use | `example-brand` |
| `linkCheck.recordedFile` | Recorded mode only: the JSON file of link results | none |
| `storage.mode` | `memory` (nothing written to disk) or `file` (needs `storage.dataDir`) | `memory` |
| `storage.ttlSeconds` | 1 to 86400 | `3600` |

`config/models.json` allows only the `stub` provider; the configuration schema rejects every online
provider and any provider that is not on this machine or a private network.

## Local run

```powershell
npm start
```

This bundles the server and the web app and starts one Node.js process on
`http://127.0.0.1:3100` (change `server.port` in `config/app.json` if it is taken). It makes no
network request. Open `http://127.0.0.1:3100/`:

- **Analyze:** paste an email (or press "Load broken sample"), press Analyze, and watch the progress
  bar fill while the GO/NO-GO banner, the ranked blockers and the category counts arrive. Each
  blocker has **Fix** (one click, with a preview) and **Mark as OK** (a note is required).
- **Review queue:** every proposed fix with its exact before and after; apply one, apply a
  selection, or dismiss.
- **Applied changes:** what was changed, in order, with the current HTML. Applied fixes are final
  (there is no undo).
- **Export report:** a self-contained HTML file with the verdict, findings, notes and changes.

`npm run demo` starts the same server with the broken sample's recorded link results
(`config/demo.app.json`), so the sample shows a redirect, a soft 404 and a link that could not be
verified. It also offers two extra made-up emails, **Spring Sale** and **Order Update**, with a Load
button each under the form; both have problems that Auto fixes and the typed fixes can work on, and both
are the samples the optional AI demo reads. Link checking is on in the shipped `config/app.json` (see below).

The Analyze page also offers the two sample emails (**Spring Sale**, **Order Update**) with `npm start` and in the bundle.

**Link checking is on by default** (`linkCheck.mode: "live"` in `config/app.json`, and in the bundle): it
opens each web address found in the email from this machine and reports broken, redirecting and unverifiable
ones. Only those addresses are requested, never the email text. To run with no outbound request, set
`linkCheck.mode` to `"off"` and `acknowledgeEgress` to `false`. Plain `npm run demo` uses the broken
sample's recorded results instead.

`npm run demo:live` (`config/demo.live.app.json`) is the demo server with live link checking on any email you
paste or upload: it opens each link in the email from this machine (web addresses only; no email text,
subject or settings are sent) and reports broken, redirecting and unverifiable ones. It needs network
access to those sites. Do not use it
for an email whose link addresses are confidential.

### Auto fixes, platforms, hooks

- **Auto fixes** (button above the blockers): proposes a suggested value for every finding that has a safe
  one (a staging link without its staging label, alt text from the image name, a fallback from the
  brand's token defaults, a pixel size at the brand minimum, link text from where the link goes). Each is a
  previewed edit marked "medium risk, check it"; nothing is applied until you accept, and a value you typed
  yourself is never replaced. Where only a person can know, the finding is left and the reason is shown.
  No model is involved.
- **Typed fixes for (almost) everything:** a finding with no automatic fix has a **Fix with your value** form that previews the exact change: web addresses, alt text, link text, text size and color, heading level, the postal address, the unsubscribe link, fallbacks, and wording for the subject, preheader and body. `docs/fix-coverage.md` lists every rule and how it can be fixed. **Mark as OK** (with a written reason) is the fallback.
- **Platforms:** a platform is a JSON file in `config/profiles/` (`generic` is included; SFMC is built in).
  Add a file, restart, and it appears in the Platform picker. A profile holds lists such as system
  strings, shorteners and staging labels; it does not yet change the personalization syntax the parser reads.
- **Job queue:** analyses run through `JobQueue` in `apps/server/src/service.ts` (default: right away, in
  this process). A real work queue implements one method.
- **Completion hook (off by default):** set `"hooks": { "dropFolder": "hook-drop" }` in `config/app.json`
  and each finished analysis writes one small JSON file there (id, verdict, counts, brand, profile; never
  the email, subject or any finding text).

### AI demo (optional, synthetic samples only)

`npm run demo:ai` starts the demo server with a hosted model switched on (ADR-006, amended
2026-12-02). Only the shipped synthetic samples in `fixtures/demo/` can ever be sent to it; pasted or
edited email is refused in code and the AI stage reads "skipped". By default it asks for a short
plain-English **rundown** of the findings (the model sees only the findings, never the email; the text is
shown as AI-suggested and is never part of the verdict). `config/models.demo.json` can also switch on
`review` (AI-flagged wording) and `explain` (AMPscript in plain English), which send the whole sample and
are slow on free models.

1. Put a free OpenRouter key in `.env` as `OPENROUTER_API_KEY=...` (see `.env.example`; `.env` is
   git-ignored), or set it in the shell: `$env:OPENROUTER_API_KEY = "..."`.
2. `config/models.demo.json` lists the models in the order to try them (nemotron-3-ultra, then nemotron-3.5-super-vl, then nemotron-3.5-lightning, then nemotron-3-nano-omni reasoning). Each gets 10 seconds; if one fails, is throttled or answers with something unusable, the next is asked. Check that they are still free on OpenRouter, or change the list. The terminal shows a `model_attempt` line for each try (model, ok, HTTP status; never any email text).
3. `npm run demo:probe` first if the AI stage says skipped: it asks each model one question ("reply with OK"), prints how long each took and why a failure happened, and sends no email content.
4. `npm run demo:ai`, then use **Load Spring Sale** or **Load Order Update** on the Analyze page.

Free hosted models may keep and train on prompts. That is acceptable here only because nothing but
the synthetic samples can reach them. The offline bundle never includes the demo config or samples.

`http://127.0.0.1:3100/raw` is the raw data page: the same JSON the screens read, unstyled, for
telling a screen bug from a backend bug.

The API (SPEC section 6): `POST /api/analyses`, `GET /api/analyses/:id`,
`GET /api/analyses/:id/events` (Server-Sent Events; reconnect with `Last-Event-ID` to replay what you
missed), `PUT` and `DELETE /api/analyses/:id/overrides/:findingId`, `GET /api/analyses/:id/patches`,
`POST /api/analyses/:id/patches/apply`, `POST /api/analyses/:id/patches/:patchId/dismiss`,
`GET /api/analyses/:id/export.html` and `GET /api/health`.

The server only answers requests addressed to this machine (it checks the `Host` and `Origin`
headers), so a web page you have open cannot talk to it. The test suite includes an egress test that
blocks every network primitive while the whole engine flow runs, and a second one that proves the
server opens no connection except to itself.

## Checking links

Link checking is a port (`packages/engine/src/network/`, imported as `@yuniro/engine/network`) with
three modes set by `linkCheck.mode` in `config/app.json`:

- `off` (the default): no request is made; links are shown as "not verified".
- `recorded`: results are read from a JSON file (the same shape as `fixtures/emails/*.links.json`).
- `live`: real HEAD and GET requests, only with `"acknowledgeEgress": true`. It sends URLs (never
  email content) to the hosts named in the email, refuses private and internal addresses, never
  sends cookies, and treats anything it cannot be sure about as "unverified", never as a blocker.

The server (M4) does: `linkRequestsFor(input)` to list the URLs, `createLinkChecker(...).check(...)`
to get results, then `analyze({ ...input, links })`. The live tests run against a scripted local
server on loopback; no test reaches the internet.

## Layout

```text
packages/engine/src/
  schema/    zod schemas and types (findings, patches, analysis, API payloads, events)
  parser/    protected-region masker and position-preserving HTML parser
  patch/     patch engine: validate, apply, stale detection, offset maps
  profiles/  platform profiles (sfmc first)
  checks/    the 33 deterministic rules (one file per family), rule catalog, runner
  verdict/   verdict, ranking by blast radius, overrides
  analyze.ts the engine front door: analyze(input, { overrides, state })
  network/   link-checker port (off, recorded, live) and the only socket code
  llm/       provider guard and stub
apps/web/src/
  App.tsx    the three pages and the router (hash based)
  session.ts the one analysis the screens show, refreshed from the API as events arrive
  api.ts     the only code that talks to the server (relative paths only)
  preview.ts highlights and the sandboxed preview document (display aids only)
  components/ banner, progress, findings, fixes, html and preview
apps/server/src/
  storage/   storage interface, in-memory store, local file store
  service.ts the analysis pipeline, events, overrides, fixes, export
  http.ts    node:http routes, body limits, error contract, local-server safety
  report.ts  the self-contained HTML export;  raw.ts the raw data page
  static.ts  the built web app held in memory (exact file names only)
  main.ts    reads config/, builds everything and starts;  bin.ts the entry point
config/      models.json (stub provider), brands/*.json (one ruleset per file, see docs/brand-rulesets.md)
fixtures/    synthetic SFMC templates (fixtures/sfmc, byte-exact) and the broken sample plus clean
             emails with expected findings and stubbed link results (fixtures/emails)
docs/        architecture, decisions, phases, broken-sample spec
```

## Deploy

The product ships as an offline bundle: one folder, one Node.js process, no install and no network.
There is no Vercel, Upstash or other cloud service. See SPEC section 20 and ADR-006.

```powershell
npm run bundle
```

writes `dist/bundle` (server, screens, settings, start scripts, `SHA256SUMS`). Copy it to the target
machine and run `start.cmd`. Steps, the manual offline check and troubleshooting are in
`docs/runbook.md`; which test proves which acceptance criterion is in `docs/acceptance.md`; the demo
walkthrough is `docs/demo-script.md`.
