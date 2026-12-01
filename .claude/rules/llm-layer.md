---
paths:
  - "packages/engine/src/llm/**"
---

# LLM layer rules (ADR-006, amended 2026-12-02)

- **Offline is the default and the shipped state.** `config/models.json` is `stub`. No model is called unless someone passes the demo config on purpose.
- **Hosted models are demo-only.** The `hosted-demo` provider (free OpenRouter models) may send only the exact content of the shipped synthetic samples. The gate is an exact-content allowlist built from `fixtures/demo/`, checked in code before any request is built. Pasted or other content is refused and the stage reads "skipped". Free endpoints may keep and train on prompts; that is acceptable only because nothing but synthetic content can reach them.
- The key comes from the `OPENROUTER_API_KEY` environment variable only. Never write it to a file, a log, an error message, the report or the export. Never print it in chat.
- The hosted client is one `fetch` call inside `src/network/`. No SDK. The `llm/` module imports no network module (the architecture test enforces this); a provider is injected.
- Demo mode needs `acknowledgeEgress: true`, like live link checking. Never enable it in the shipped config or in a test that is not against a local fake server.
- A `local` provider (loopback or private address) stays the route for real email. `ModelsConfigSchema` rejects any other provider and any `local` address that is not private.
- The `llm` stage reads "skipped" while no model is configured, when the content is not a demo sample, or when a call fails or times out. A failed or absent stage never changes the report or the verdict.
- Guardrails for everything a model says: advisory only (`source: "llm"`, `confidence`, capped at `warning`, never changes the verdict); every finding cites an exact span of the original HTML that is verified, otherwise dropped; suggested fixes are Patches with `origin: "llm"` ("AI-suggested"), previewed, never auto-applied, refused if the range touches a protected region; responses validated against zod schemas; cache by content hash; never log full email HTML or the model's raw reply.
- Tests use the stub and a local fake server. `npm run check` makes no outside call.
