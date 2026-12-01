---
paths:
  - "packages/engine/src/llm/**"
---

# LLM layer rules (offline only, ADR-006)

- **There is no LLM in Phase 1 and no online provider, ever.** Do not add OpenRouter, the Anthropic API, OpenAI, Hugging Face or any hosted client, SDK, router or key. Hosted models retain prompts, which is against the owner's terms.
- `config/models.json` allows only `stub` (recorded responses, used by tests). `ModelsConfigSchema` rejects every online provider and any `local` provider whose `baseUrl` is not loopback or a private address. A model entry must be marked `runsLocally`.
- A locally hosted model is a later owner decision. Until the owner approves a runtime and where its weights come from, build nothing beyond the seam.
- The `llm` stage reads "skipped" while no model is configured. A failed or absent stage never changes the report.
- If a model is ever added, these guardrails apply: advisory only (`source: "llm"`, `confidence`, capped at `warning`, never changes the verdict); every finding cites an exact span of the original HTML that is verified, otherwise dropped; suggested fixes are Patches with `origin: "llm"` ("AI-suggested"), previewed, never auto-applied, refused if the range touches a protected region; responses validated against zod schemas; cache by content hash; send structured extracts, not raw HTML; never log full email HTML.
- Only `src/network/` may open a socket. The `llm/` module must not import any network module (an architecture test enforces this); a future local provider would talk to loopback through the network module.
- Tests use the stub and recorded responses. `npm run check` makes no network call.
