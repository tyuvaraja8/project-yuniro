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
