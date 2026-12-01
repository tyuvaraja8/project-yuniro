# Broken sample email: spec

File to build: `fixtures/emails/broken-sample.html` (+ `broken-sample.subject.txt`, `broken-sample.preheader.txt`, `broken-sample.expected.json`).
Brand: use a fake brand domain you control or a reserved domain. Use `example.com`-style hosts for anything that should never resolve. Keep real customer data out.

## Must be flagged
| # | Defect planted | Expected result | Sev |
|---|---|---|---|
| 1 | Hero CTA `https://brand.com/sale` (apex, no www), page is live | Format rule fails, live page -> Review | warning |
| 2 | Footer link `https://brand.com/old-page` (apex), 404 / not live | Format rule fails, not live | blocker |
| 3 | `http://www.brand.com/terms` | http flagged | warning (or blocker per profile; decide, log in decisions.md) |
| 4 | `https://staging.brand.com/x` and `https://localhost:3000/y` | staging/localhost host flagged | blocker |
| 5 | `href=""` and `href="#"`-style placeholder, `href="TBD"` | empty/placeholder | blocker |
| 6 | Link with trailing space in href | stray whitespace | warning |
| 7 | `https://bit.ly/abc` | URL shortener | warning |
| 8 | `https://192.168.1.10/offer` | raw IP host | warning |
| 9 | `https://www.brand-sh0p.com` (lookalike) and a punycode host | lookalike/punycode | warning |
| 10 | Anchor text "www.brand.com/deal" with href to a different domain | anchor/href mismatch | warning |
| 11 | `https://www.brand.com@evil.example/` | user@host trick | warning |
| 12 | Two links with `utm_campaign=Spring_Sale` and `utm_campaign=spring-sale`; one link with no UTMs | inconsistent casing, missing UTMs | warning |
| 13 | `%%FirstName%%` with no fallback in greeting | token without fallback | blocker |
| 14 | `%%[ IF @x == 1 THEN ... ]%%` never closed | malformed/unclosed | blocker |
| 15 | No unsubscribe link | missing unsubscribe | blocker |
| 16 | Content image with no alt | missing alt | blocker |
| 17 | Image with alt `IMG_20260401_1234.jpg` | junk alt | warning |
| 18 | Subject: `HUGE SALE!!! %%FirstName%% don't miss the biggest savings of the entire season ever` | over ~70 chars (blocker), `!!!`, token in subject (NOT flagged as ALL CAPS: only about 15% of its letters are uppercase and SPEC Appendix C requires over 60%) | blocker + warnings |
| 19 | Preheader identical to the subject start | repeats subject | warning |
| 20 | `Lorem ipsum`, `[Insert offer here]`, `TODO` in body | leftover text | warning |
| 21 | A link that redirects through 3+ hops and one that downgrades https -> http | redirect warning, downgrade | warning |
| 22 | A link to a page that returns 200 but says "page not found" | soft-404 | warning |

## LLM-only findings (Phase 1 LLM list; advisory, capped at warning)
| # | Planted | Expected |
|---|---|---|
| L1 | "Hi , your order ships soon" when `%%FirstName%%` blank | blank-token broken sentence |
| L2 | CTA says "50% off shoes" but landing page is about gift cards | landing-page mismatch |
| L3 | Subject says 30% off, body says 40% off, footer says 25% | cross-element inconsistency |
| L4 | "Ends Friday, March 3" where that date is past or the weekday is wrong | past date / wrong weekday |
| L5 | Image with vague alt on a product shot | alt quality + suggested replacement |

## Negative controls: must NOT be flagged (false-positive guard)
| # | Element | Why it's fine |
|---|---|---|
| N1 | `https://shop.brand.com/...` | non-apex subdomain passes the format rule |
| N2 | `https://www.brand.com/...` with consistent UTMs | clean link |
| N3 | `mailto:hello@brand.com`, `tel:+15555550100`, `#top` | exempt |
| N4 | `%%unsub_center_url%%`, `%%view_email_url%%`, `%%=RedirectTo(@url)=%%` | SFMC system strings, exempt from format rule |
| N5 | 1x1 tracking pixel with no alt; spacer image with no alt | excluded from alt check |
| N6 | Decorative divider with `alt=""` | intentional empty alt |
| N7 | `%%=IIF(Empty(@name),"friend",@name)=%%` | token with fallback |
| N8 | `<!--[if mso]> ... <![endif]-->` block | protected region, not an error |
| N9 | A link blocked by bot protection / timing out | `unverified`, never a blocker |
| N10 | Subject/preheader omitted in a second run | `not-provided`, never a blocker |

## Expected overall result
NO-GO. Top-ranked blockers: the hero/primary CTA problems and `%%FirstName%%` without fallback first (blast radius), then unsubscribe, missing alt, dead apex link, subject length.
After applying the safe deterministic fixes in the review queue, the verdict must visibly update, and AMPscript/conditional comments must be byte-identical before and after.
