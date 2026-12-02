# Phase 2: questions and decisions waiting for the owner

Everything here was set aside so Phase 2 could be finished in one go. Answer them together at the
end; none of them blocks anything already built. Each entry says what I would do by default, so a
plain "go with your defaults" is a valid answer.

| # | Question | Why it is open | My default if you say "go with defaults" |
| --- | --- | --- | --- |
| Q1 | **Guided fixes ("Fix with your value").** For blockers that have no automatic fix (empty link, staging link, missing alt, subject too long), add a button where the person types the real value and the engine applies it as an exact, previewed edit. | Not in the spec; it changes what "Fix" means and adds a small form to the screens. | Build it in Phase 3 or right after Phase 2: URL, alt text and subject replacement only; never inside protected code; previewed before applying; no undo. |
| Q2 | **Deterministic advisory heuristics (SPEC section 10, option B).** Blank-token read test and cross-element consistency (discounts, dates and weekdays across subject, body and footer). | Not committed in the spec; the owner must approve entering scope. | Do not build yet. |
| Q3 | **Locally hosted model (option C) and the LLM fast-follow list (FR-23):** screen-reader transcript, AMPscript explainer, subject variants, natural-language brand rules. | Needs your decision on a runtime and where the weights come from; the fast-follow list depends on it. | Do not build. The advisory seam stays as it is. |
| Q4 | **Brand rule controls: can a brand raise a warning to a blocker?** I built "disable a rule" and "lower a rule's severity" only. | SPEC says a rule may lower its severity, never raise it; raising is a policy choice. | Keep it lower-only. |
| Q5 | **Locked rules.** I made the unsubscribe check (CMP-001) impossible to disable or downgrade from a brand file, because it is a legal requirement. Should any other rule be locked (for example token and AMPscript errors), or should nothing be locked? | Policy. | Lock only CMP-001. |
| Q6 | **Brand picker on the Analyze page.** I added a "Brand ruleset" choice (shown only when more than one brand file exists) and a `brand` field on the create request, so one server can serve several brands. | A small UI and API addition beyond the single configured brand. | Keep it. |
| Q7 | **Placeholder words in the subject or preheader.** TXT-001 now reads the subject and the preheader too, so "Event date TBD" or "TODO" there is flagged (a warning). Keep that, or skip those two words in the subject and preheader? | Some subjects say "TBD" on purpose; it is the first thing a user sees, so noise there costs trust. | Keep it (it is a warning, and an unfinished subject is a real mistake far more often). |
| Q8 | **Colors and sizes set in a `<style>` block.** The contrast and small-text checks read inline styles and attributes only, as emails are normally inlined before sending. Should they also resolve `<style>` classes and element rules? | It is more work and more ways to be wrong (cascade, media queries, dark mode); today the check skips what it cannot know, which means fewer false alarms but some misses. | Stay inline-only. |
| Q9 | **Guided fixes: scope.** If you approve Q1, which kinds of value may the person supply: URL, alt text and subject only, or also preheader and button text? | Each added field is another edit the engine applies from typed text. | URL, alt text and subject only. |

## What changed my mind on defaults during the build

- The unsubscribe check is locked at two levels (the schema, and where findings are made), so even a raw brand object cannot switch it off.
- Raising a rule's severity by brand stays off until you say otherwise (Q4), because the engine's own catalog says a rule may lower its severity, never raise it.

## Owner answers (2026-12-02)

| # | Answer | Status |
| --- | --- | --- |
| Q1, Q9 | Guided fixes in Phase 2 (not Phase 3). Scope: any value that can be swapped in cleanly (URL, alt text, subject; preheader and button text where the replacement is a plain text span). | Built for URL, alt text and subject. Preheader and button text are not offered: no check produces a blocker for them that a typed value would resolve, so there is nothing to attach a form to yet. |
| Q2 | Deterministic advisory heuristics go to Phase 3. | Deferred |
| Q3 | Wants a hosted-LLM demo with synthetic HTML and AMPscript only. This reverses ADR-006 (Decided), so it waits for explicit confirmation. | Waiting on owner |
| Q4 | Lower-only. | Done |
| Q5 | Also lock the https://www. link rule (LINK-001, LINK-002). | Done |
| Q6, Q7 | Keep. | Done |
| Q8 | Stay inline-only. "Before you send" notes added to every report (inline-style limit, live rendering, test sends, dark mode, link checking). | Done |
