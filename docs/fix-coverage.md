# How every finding can be fixed

"Mark as OK" is the fallback, not the way out. For each rule this table says what a person can do
instead. Four ways, from least to most effort:

- **Automatic**: a Fix button on the finding (the check proposes the edit itself).
- **Auto fixes**: the Auto fixes button fills in a suggested value, shown as a previewed edit.
- **Typed**: Fix with your value / Edit this text: you type the value, the engine builds an exact,
  previewed, final edit (a subject or preheader change is recorded instead, because it is not HTML).
- **Source**: the problem is in code or structure a person has to change in the email's source. The
  finding says what to do; Mark as OK is the only in-tool way to accept it.

| Rule | What it finds | Automatic | Auto fixes (suggestion) | Typed | Source |
| --- | --- | --- | --- | --- | --- |
| LINK-001 / 002 | Link without `www` | when the `www` host loads | | a web address | |
| LINK-003 | Empty or placeholder link | | the brand's home page (not for unsubscribe or preferences links) | a web address | |
| LINK-004 | `http` link | yes | | | |
| LINK-005 | Staging or local link | | the same page without the staging label | a web address | |
| LINK-006 | Stray space in a link | yes | | | |
| LINK-007, 008, 009, 010, 011 | Suspicious, mismatched, broken, redirecting or "not found" link | (010 where safe) | | a web address | |
| LINK-012 | Link could not be verified | | | | information only |
| UTM-001 / 002 / 003 | Missing, differing or oddly cased UTM values | yes | | | |
| TOK-001 | Personalization with no fallback | yes, when the field has a default (the brand's own, or the built-in sample record: first name, tier, city and similar) | the same defaults, as a previewed edit | a fallback | an output that is not a single value (Concat, FormatDate, a calculation), or a field with no stand-in (order number, balance, surname) |
| TOK-002 | Unclosed or malformed code | | | | yes (the fix is a guess) |
| SUBJ-001 / 002 | Subject too long | | a shorter subject | a new subject | |
| SUBJ-003 | Shouting, repeated punctuation, token in subject | | sentence case, one mark | a new subject | |
| PRE-001 | Preheader too long or repeats the subject | | a shorter preheader | a new preheader | |
| IMG-001 / 002 | No alt text, or a file name as alt text | | words from the image name | a description | |
| CMP-001 | No unsubscribe link | | the platform's own unsubscribe string | an https address or that string | |
| CMP-002 | No postal address | | the brand's `compliance.postalAddress` if set | an address | |
| TXT-001 | Leftover placeholder text | | | wording (body), or the field's form (subject, preheader, alt) | |
| A11Y-001 | No page language | yes | | | |
| A11Y-002 | Vague link text ("click here") | | "View ..." or "Visit ..." from the address | what the link should say | |
| A11Y-003 | Heading level skipped | | the next level down | a heading level | a heading with code inside |
| A11Y-004 | Layout table without a role | yes | | | |
| A11Y-005 (size) | Text too small | | the brand's minimum | a pixel size | a size set in em, %, pt or a class |
| A11Y-005 (contrast) | Text hard to read on its background | | dark or light text that passes | a hex color that passes the measured contrast | a color set by a font tag, class or style block |
| SPAM-001 | Trigger phrase | | | wording (the phrase's text) | image-heavy and link-density findings |
| SPAM-002 | Email close to Gmail's clipping size | | | | yes (shorten the email) |
| CONS-001 | Offer differs between subject, preheader and body | | | the subject or preheader form | |
| CONS-002 | Weekday does not match its date | | the weekday the calendar says (the date is kept) | wording (the date), or the subject or preheader form | |

## The sample record

Auto fixes and the automatic TOK-001 fix share one list of stand-in values (`config/sample-record.ts`),
shown on screen under the Auto fixes button. Only fields with a natural stand-in are listed; anything
that must be real (an order number, a balance, a surname, a promo code) is deliberately absent, so it
is reported and never papered over. A brand's `tokenDefaults` win over the built-in values, matched
ignoring case, spaces, underscores and hyphens. A value that could break an AMPscript string (quotes,
backslash, angle brackets, line breaks, `%%`) is ignored.

## What is left without an in-tool fix, and why

- **TOK-002** (code opened and never closed): any automatic closing would be a guess about code that
  decides what subscribers see.
- **LINK-012** is information, not a problem.
- **SPAM-001 image-heavy and link-density, SPAM-002 size**: these describe the whole email, not a piece of
  text to replace.
- A fix is refused, with a plain reason, when the text is code, sits in a style block or class, or was
  already rewritten by a fix that was applied.

Mark as OK stays available for every finding that is not an AI note, and always needs a written reason.
