# Acceptance: AC-1 to AC-10 and the deployment checklist

Every criterion in SPEC section 15 maps to tests that run in `npm run check`. AC-10 is checked on
the real offline bundle, started with nothing but Node.js.

| # | Criterion | Where it is tested |
| --- | --- | --- |
| AC-1 | The broken sample is NO-GO with its top blockers ranked by blast radius | `packages/engine/src/fixtures.test.ts` (broken sample, ranking); `apps/web/src/e2e.test.tsx` (the screens show the server's ranking) |
| AC-2 | A 50-link email reaches a final verdict in under about 5 seconds | `apps/server/src/ac2.test.ts` (60 links, recorded results); `packages/engine/src/network/live.test.ts` (live mode against a local server) |
| AC-3 | The same input and link results give an identical verdict | `packages/engine/src/analyze.test.ts`, `fixtures.test.ts`; `apps/server/src/service.test.ts` (whole analysis, summary included) |
| AC-4 | Applying every fix leaves AMPscript, system strings and conditional comments byte-identical | `packages/engine/src/patch/ac4.test.ts` (property tests); `fixtures.test.ts`; `apps/server/src/service.test.ts` |
| AC-5 | An absent, skipped or failing advisory stage still yields a complete deterministic report | `apps/server/src/advisory.test.ts` (throws, never answers, nonsense, junk: report identical to no provider); `packages/engine/src/llm/advisory.test.ts` |
| AC-6 | A link behind bot protection is "unverified" and creates no blocker | `packages/engine/src/network/pipeline.test.ts`, `classify.test.ts`; `fixtures.test.ts` |
| AC-7 | Marking a blocker OK flips the verdict live and shows in the export | `apps/server/src/service.test.ts`, `http.test.ts`; `apps/web/src/e2e.test.tsx` (every blocker marked OK in the screens until GO, then the export is read) |
| AC-8 | The raw data page matches the polished UI for the same analysis | `apps/web/src/e2e.test.tsx` (the screens' numbers equal the API's); `apps/server/src/http.test.ts` (raw page) |
| AC-9 | On a corpus of clean emails, zero blockers (and zero warnings) | `packages/engine/src/fixtures.test.ts`: every `fixtures/emails/clean-*.html` (six emails, new ones join automatically) |
| AC-10 | With the network disconnected and link checking off: start, analyze the broken sample, apply a fix, mark a blocker OK, export; the egress test fails on any outbound attempt | `apps/server/src/bundle.test.ts` (the built bundle, started under `scripts/block-network.mjs`, whole flow, zero attempts); `apps/server/src/main.test.ts`; `packages/engine/src/offline.test.ts` |

A test cannot unplug the network cable. `bundle.test.ts` does the next best thing: the bundle runs
under a hook that turns every outbound socket (anything but loopback or a local pipe), every kind of
name lookup, `fetch`, WebSocket, UDP send and child process into a failure that leaves an
`EGRESS-ATTEMPT` line, and the test fails if one appears. The hook is tested on its own (including
named ESM imports) and against the server's own link checker: with live checking switched on and a
web link in the email, the attempt is caught, so the zero-attempts result on the shipped
configuration is not vacuous. The hook is a safety net for tests, not a sandbox. To also check it
by hand with the real network off, follow `docs/runbook.md`.

## Deployment checklist (SPEC section 20)

| Item | Status |
| --- | --- |
| Build the offline bundle and record the Node version it needs | `npm run bundle` writes `dist/bundle` with a `NODE_VERSION` file (needs Node.js 22 or newer) |
| Copy it to a machine with the network disconnected, start it, run the broken sample (AC-10) | Tested by `bundle.test.ts`; the manual steps are in `docs/runbook.md` |
| `config/app.json` has `linkCheck.mode: "off"`; `config/models.json` allows only the stub | Checked on the built bundle by `bundle.test.ts` |
| Egress test over the full flow | `bundle.test.ts` (screens, stream, fix, override, export) |
| The raw page shows link-check mode, storage mode and version | `apps/server/src/http.test.ts`, `/api/health` |
| File store: data directory, time-to-live, purge on start | `apps/server/src/storage/storage.test.ts`, `apps/server/src/hardening.test.ts`, `apps/server/src/main.test.ts` |

## Not covered by an automated test

- A real browser's `EventSource` reconnection and form behavior (the UI tests run in a simulated DOM;
  checked by hand against the built bundle during M5).
- The network physically disconnected (see the runbook).
- Deterministic advisory heuristics (SPEC section 10, option B) and a locally hosted model (option
  C) are not built: both wait for the owner's decision.

## Phase 2 exit gate (SPEC section 18)

| Gate | Where it is tested |
| --- | --- |
| A brand ruleset changes behavior with no code change | `packages/engine/src/checks/brand-rules.test.ts` (the same email under two brand settings: disabled and lowered rules, font size, contrast, clipping size, spam limits and phrases, leftover phrases, address text); `packages/engine/src/config/brand.test.ts` (the settings and their limits); `apps/server/src/brands.test.ts` (one server, two brand files, a different report for the same email, a bad brand file stops the start) |
| Contrast verified on a sample corpus | `packages/engine/src/checks/contrast-corpus.test.ts` over `fixtures/corpus/contrast/` (a passing, a failing and an edge-case email with an oracle file; every expected ratio is recomputed by a separate WCAG implementation); `color.test.ts`; `a11y-depth.test.ts` |
| Clipping verified on a sample corpus | `packages/engine/src/checks/clipping-corpus.test.ts` (emails built at exact sizes from 80 to 150 KB, multibyte text, the unsubscribe link before and after the cut, embedded images, brand sizes) |
| Address, leftover text and spam checks beyond the basics | `packages/engine/src/checks/copy-depth.test.ts` |
| Untrusted input cannot make the checks slow | `packages/engine/src/hostile-input.test.ts` (twenty-one worst-case 1 to 2 MB payloads, including unclosed AMPscript and Outlook blocks, many tables, headings, links, tokens and a 100-phrase brand, each analyzed in a few seconds); `packages/engine/src/patch/protection-index.test.ts` (the protected-region lookup against its definition on random cases) |
