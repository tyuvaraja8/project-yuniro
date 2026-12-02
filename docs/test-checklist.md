# Everything the pre-check can find and fix (reference for breaking a production email)

Use this to break a real email on purpose and see whether the tool catches and fixes it. It lists all
35 rules. Severity is the default; a brand file can lower or switch off a rule. For the fix column see
`docs/fix-coverage.md`: **Automatic** = a Fix button; **Auto fixes** = the Auto fixes button suggests
a value; **Typed** = you type the value and the tool builds the exact edit; **Source** = you change it
in your own email source.

Links need real checking for some rules (marked **needs link check**). Link checking is on in the final
build (`npm start` and the bundle). Plain `npm run demo` only knows the broken sample's recorded results;
use `npm run demo:live` or `npm start` for these.

## How to break an email (one change per row, then run the check)

| Rule | Break it like this | Result | Fix |
| --- | --- | --- | --- |
| LINK-001 | Change a link to a bare domain with no `www`, e.g. `https://brand.com/sale`, where `www` does not load (**needs link check**) | blocker | Automatic when the `www` host loads, else Typed |
| LINK-002 | Same, where `www.brand.com` does load (**needs link check**) | warning | Automatic, or Typed |
| LINK-003 | Make a link empty (`href=""`), `href="#"` alone, or `javascript:` (a real `#section` anchor is fine) | blocker | Auto fixes (brand home page, not for unsubscribe, preferences or view-online links), or Typed |
| LINK-004 | Change `https://` to `http://` | warning | Automatic |
| LINK-005 | Point a link at `staging.`, `qa.`, `dev.`, `localhost` or an internal host | blocker | Auto fixes (same page without the staging label), or Typed |
| LINK-006 | Put a space or line break inside an `href` value | warning | Automatic |
| LINK-007 | Use a raw IP address, a URL shortener, a punycode lookalike, or `user@host` in a link | warning | Typed |
| LINK-008 | Make the link text say `www.brand.com` while the link goes to another domain | warning | Typed |
| LINK-009 | Link to a page that does not exist or a dead host (**needs link check**) | blocker | Typed |
| LINK-010 | Link through a long redirect chain, a different domain, or a downgrade to `http` (**needs link check**) | warning | Automatic where safe, else Typed |
| LINK-011 | Link to a page that loads but says "not found" (**needs link check**) | warning | Typed |
| LINK-012 | Link to a site that blocks bots or times out (**needs link check**) | info | Information only |
| UTM-001 | Remove `utm_source`, `utm_medium` or `utm_campaign` from a link (the brand file lists the required ones) | warning | Automatic |
| UTM-002 | Give two links different UTM values | warning | Automatic |
| UTM-003 | Write a UTM value in a different case, e.g. `Spring_Sale` where the convention is lower case | info | Automatic |
| TOK-001 | Use `%%FirstName%%`, `%%=v(@tier)=%%` or `%%=AttributeValue("City")=%%` with no fallback | blocker | Automatic when a default exists (brand value, built-in sample record, or made from the field name); Typed; fields that must be real (order number, balance, surname, promo code, dates, links) are fixed by hand |
| TOK-002 | Open `%%[` or `%%=` and never close it, add an `IF` with no `ENDIF` (or an `ENDIF` with no `IF`), or a `FOR` with no `NEXT` | blocker | Automatic (previewed) for: a plain unclosed output (`%%=v(@x` before a tag), a lone stray `ENDIF`/`NEXT` block, a missing `ENDIF`/`NEXT` when the body is in the same block; otherwise Source (stays a blocker) |
| SUBJ-001 | Make the subject over 50 characters (brand setting) | warning | Auto fixes (shorter at a word boundary), or Typed |
| SUBJ-002 | Make the subject over 70 characters (brand setting) | blocker | Auto fixes, or Typed |
| SUBJ-003 | Write the subject in ALL CAPS, add `!!!` or `???`, or put a token in it | warning | Auto fixes (sentence case, one mark), or Typed |
| PRE-001 | Make the preheader over 100 characters, or the same as the subject | warning | Auto fixes (shorter), or Typed |
| IMG-001 | Remove `alt` from an image (a tracking pixel is exempt) | blocker | Auto fixes (words from the file name), or Typed |
| IMG-002 | Set alt text to a file name such as `IMG_2041.jpg` | warning | Auto fixes, or Typed |
| CMP-001 | Delete the unsubscribe link | blocker | Auto fixes (the platform's unsubscribe string), or Typed |
| CMP-002 | Delete the postal address from the footer | warning | Auto fixes (the brand's `compliance.postalAddress` if set), or Typed |
| CONS-001 | Say "Save 30%" in the subject and "20% off" in the body | warning | Typed (change the subject or preheader) |
| CONS-002 | Write a date whose weekday is wrong, e.g. "Saturday, March 14, 2025" (a Friday) | warning | Auto fixes (corrects the weekday), or Typed |
| TXT-001 | Leave `lorem ipsum`, `[insert name]`, `TODO`, `TBD`, `{{first_name}}`, `${name}`, `#REF!`, "headline goes here" or similar in the copy | warning | Typed |
| A11Y-001 | Remove `lang` from `<html>` | warning | Automatic |
| A11Y-002 | Make link text "click here", "read more", "learn more" or "here" | warning | Auto fixes ("View ..." from the address), or Typed |
| A11Y-003 | Jump from an `h1` to an `h3` | warning | Auto fixes (next level down), or Typed |
| A11Y-004 | Remove `role="presentation"` from a layout table | warning | Automatic |
| A11Y-005 | Set text under 14px, or pale text on a light background below the contrast ratio | warning | Auto fixes (minimum size, a readable color), or Typed |
| SPAM-001 | Use trigger phrases ("act now", "100% free"), shouting, many `!`, image-heavy layout with little text, or very many links for the words | info | Typed for phrases; the others are Source |
| SPAM-002 | Grow the HTML to near 102 KB (Gmail clips there; warning from 90 KB) | warning | Source (shorten the email) |

## What the tool deliberately does not do

- It never sends, schedules or blocks a send, and it does not test real inboxes or rendering.
- Pre-development checks (design against copy, image mapping) are out of scope.
- The AI notes are advisory only, capped at a warning, and never change the verdict.
- A link it could not check, a missing optional field (no subject or preheader given), and tokenized
  links are never blockers.

## Tips for a production test

1. Keep a copy of the original. Fixes are final once accepted; there is no undo.
2. Break one rule at a time first, then several together, and check that each fix leaves `%%` code and
   Outlook conditionals byte-identical.
3. Paste or upload the HTML, add the real subject and preheader (the subject and preheader rules need them), and pick the
   brand file with your own domains, required UTM values and default values.
4. Press Auto fixes, read each preview, then use Review all fixes.
5. After applying fixes, the checks run again; the verdict should flip to GO only when no blocker is left.
