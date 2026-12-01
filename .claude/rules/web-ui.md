---
paths:
  - "apps/web/**"
---

# Web UI rules

- The UI renders what the API returns. It never recomputes findings, severity, ranking, or the verdict.
- Two viewers, one data source: the polished pages and the raw data page call the same JSON API. The raw page is plain, unstyled, and shows every stage: findings JSON, timings, link results, link-check mode, storage mode.
- Progress bar is driven by streamed stages: parse, static checks, link checks (n of m, skipped when link checking is off), advisory (skipped), verdict. Show static results first and update the verdict as results arrive.
- GO/NO-GO banner is the largest element. Each blocker row has Fix and Mark as OK (with a required note).
- Applied-changes page shows exact before/after diffs in application order (no undo: accepted fixes are final), and the current HTML.
- AI-suggested fixes are visibly labeled and show a preview before apply. Low-confidence findings sit behind "show more".
- HTML export is self-contained (inline CSS, no external requests) and includes verdict, summary, findings, overrides, applied changes.
- Handle loading, empty, and error states for every view. A skipped LLM stage shows "skipped", not an error.
- **Offline (ADR-006):** the UI makes no request to any origin but its own server. No CDN, web fonts, remote scripts or styles, analytics, telemetry or remote images; bundle every asset. Add a Content-Security-Policy that allows only `'self'` (plus `data:` images).
- The preview frame renders pasted HTML with `sandbox` (no scripts, no same-origin) and blocks every remote load, so a remote image or tracking pixel can never fire. The export is self-contained.
