---
paths:
  - "packages/engine/src/llm/**"
---

# LLM layer rules

- Advisory only. Output findings are `source: "llm"`, have `confidence`, and are capped at `warning` unless a human promotes them. Nothing here may change the verdict.
- Every finding must cite an exact span of the original HTML. After the model responds, verify the span exists (and that quoted text matches); drop the finding if not. Log drops to the raw data page.
- Send structured extracts (links with anchor text, text blocks, alt text, rendered token variants), not raw HTML.
- About four calls per analysis: (1) content + consistency, (2) links + landing pages, (3) alt text + accessibility, (4) fixes + summary. Don't add calls without a reason.
- Responses are validated against zod schemas. Invalid JSON or a timeout means that stage is `skipped` and the run continues.
- Provider is OpenRouter. Model and fallback chain come from config (`OPENROUTER_MODELS`), never hardcoded in logic. Back off on 429.
- Cache by content hash (extract + prompt version + model).
- Count every call; the raw page shows remaining daily budget (`LLM_DAILY_LIMIT`).
- On/off toggle per analysis. Off means zero network calls to the provider.
- Suggested fixes become Patches marked `source: "llm"` ("AI-suggested"), with reason and risk, shown as a preview in the review queue, never auto-applied. Refuse a fix whose range touches a protected region.
- Prompt-retention policy is UNCONFIRMED: treat as sample-content-only. Never send real subscriber data. Never log full email HTML or keys.
- Tests use mocked or recorded responses. No live provider calls in `npm run check`.
