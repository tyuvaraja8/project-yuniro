# Email Pre-Flight QA (project-yuniro)

A pre-send gate for finished SFMC marketing email HTML: paste the HTML, get GO or NO-GO, a short
ranked list of blockers, and fixes applied as exact, reviewable text edits. The full specification
is [SPEC.md](SPEC.md); project rules are in [CLAUDE.md](CLAUDE.md); decisions are in
[docs/decisions.md](docs/decisions.md); progress is in [docs/phases.md](docs/phases.md).

**The product runs completely offline.** No email content, URL, telemetry or model prompt leaves the machine: no online LLM, no cloud store, no cloud host (ADR-006 in SPEC.md). Live link checking is an opt-in mode and is off in the shipped `config/app.json`.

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

To run one package's tests: `npx vitest run packages/engine`.

## Environment variables and configuration

None are needed. There are no API keys, tokens or accounts anywhere in the product. Settings live in
`config/app.json`:

| Setting | Values | Shipped default |
| --- | --- | --- |
| `linkCheck.mode` | `off` (no requests; links shown as "not verified"), `recorded` (results read from a file), `live` (real requests; also needs `linkCheck.acknowledgeEgress: true`) | `off` |
| `storage.mode` | `memory` (nothing written to disk) or `file` (needs `storage.dataDir`) | `memory` |
| `storage.ttlSeconds` | 1 to 86400 | `3600` |

`config/models.json` allows only the `stub` provider; the configuration schema rejects every online
provider and any provider that is not on this machine or a private network.

## Local run

The self-hosted server arrives with the API (M4): one Node.js process serving the API, the event
stream and the UI, with the in-memory store. Until then everything runs as library code under tests.
The test suite includes an egress test that blocks every network primitive while the whole engine
flow runs.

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
  network/ llm/   later milestones
config/      models.json (stub provider), brands/example-brand.json
fixtures/    synthetic SFMC templates (fixtures/sfmc, byte-exact) and the broken sample plus clean
             emails with expected findings and stubbed link results (fixtures/emails)
docs/        architecture, decisions, phases, broken-sample spec
```

## Deploy

The product ships as an offline bundle (milestone M6): one Node.js process, installed from a local
folder with the network disconnected. There is no Vercel, Upstash or other cloud service. See SPEC
section 20 and ADR-006.
