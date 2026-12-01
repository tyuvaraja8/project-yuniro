---
paths:
  - "packages/engine/src/profiles/**"
  - "packages/engine/src/parser/**"
  - "packages/engine/src/checks/**"
  - "fixtures/sfmc/**"
---

# SFMC rules

## Protected regions (read, never break)
`%%[ ... ]%%` AMPscript blocks, `%%Name%%` inline tokens, `%%=...=%%` inline AMPscript, `<!--[if mso]> ... <![endif]-->` Outlook conditionals. The parser records their offsets. No patch may start, end, or sit inside one unless it is deliberately editing that exact token (for example adding a fallback), and then only via a dedicated, tested fix.

## Link format rule (decided; easy to get wrong)
- Required form: `https://www.<domain>`.
- ONLY links with no subdomain at all (`https://brand.com`) fail.
- Any other subdomain passes: `shop.brand.com`, branded tracking domains, `www.` itself.
- A failing link is also fetched: lands on a live page -> **Review** (warning); does not -> **blocker**.
- Propose the `www.` rewrite as a fix only after confirming the `www.` host resolves.
- Exempt from this rule (each has its own checks): `mailto:`, `tel:`, `#anchors`, SFMC system strings (`%%unsub_center_url%%`, `%%view_email_url%%`, `%%=RedirectTo(...)=%%`).
- Also flagged: empty/placeholder hrefs, `http`, localhost/staging hosts, stray whitespace.
- Suspicious: raw IP hosts, URL shorteners, lookalike/punycode domains, anchor text domain differs from href domain, `user@host` tricks.

## Tokens
- Detect: `%%Name%%`, `%%[ ... ]%%` blocks, `%%=Fn(...)=%%`.
- Flag tokens without a fallback and malformed/unclosed ones.
- The precise definition of "has a fallback" per pattern is OPEN (see `docs/decisions.md`). Do not invent it. Encode what the fixtures in `fixtures/sfmc/` prove, add a fixture for each pattern, and log the rule in decisions.md.
- Tokenized URLs cannot be fetched as written: resolve with sample values if available, else mark `unverified`.

## Profile design
Everything SFMC-specific (token syntax, system strings, link rules, exempt list) lives in `profiles/sfmc`. Checks ask the profile; they do not hardcode SFMC strings. A second platform must be addable by writing a new profile only.
