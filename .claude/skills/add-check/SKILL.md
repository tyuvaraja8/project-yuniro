---
name: add-check
description: Add a new deterministic check to the engine end to end (fixtures, failing test, implementation, registry, docs). Use whenever the user wants a new rule, validation, or detection such as links, UTMs, tokens, subject, alt text, compliance, accessibility, or spam, even if they do not say "check".
argument-hint: [what the check should detect]
---

Add a deterministic check: $ARGUMENTS

Work test-first. Deterministic checks own the verdict, so they must be repeatable, explainable, and quiet.

## Steps
1. Restate the rule in one sentence and name the section of `docs/architecture.md` it comes from. If it is not in the design, say so and ask before building.
2. Decide and state: `checkId`, category, default severity, what is exempt, and what happens when an input it depends on is missing (`not-provided`) or cannot be verified (`unverified`). Remember the invariants: unverified and not-provided are never blockers; when unsure, warn.
3. Write fixtures in `fixtures/` for: pass, fail, edge, exempt, and not-provided (if applicable). Include the relevant negative controls from `docs/broken-sample-spec.md`.
4. Write failing tests first: findings, exact `{start,end}` spans (`html.slice` must contain the offender), severity, and determinism (run twice, deep-equal).
5. Implement in `packages/engine/src/checks/`. Pure function of (parsed document, profile, config). SFMC specifics come from the profile, not hardcoded strings. Never touch protected regions.
6. If the check has an automatic fix, emit a `Patch` only when the range is safe, and add a golden test showing protected regions are byte-identical after applying it.
7. Register the check so the streaming stages pick it up. Add it to the category breakdown.
8. Run `npm run check`. Then run the `invariant-reviewer` subagent on the diff.
9. Update `docs/phases.md`, and log any new assumption under "My call" in `docs/decisions.md`.
