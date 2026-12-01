# Brand rulesets

A brand file changes what the checks flag, with no code change. Each file in `config/brands/` is one
ruleset; its id is the file name without `.json` (`example-strict.json` is `example-strict`). The
server loads every file at start, and a file that is not valid stops the start with a message naming
the file and the setting. The brand named in `config/app.json` (`"brand"`) is the default; when more
than one file exists, the Analyze page shows a "Brand ruleset" picker and the choice is recorded on
the analysis (`input.brand`).

Every setting is optional; a missing one takes the default shown. Files written before Phase 2 stay
valid.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `brand` | (required) | A display name |
| `ownDomains` | `[]` | Domains that count as the brand's own (link and UTM checks, lookalike detection) |
| `utm.required` | `[]` | UTM parameters every tracked link must carry (UTM-001) |
| `utm.campaignPattern` | none | A pattern `utm_campaign` values should match (UTM-003) |
| `utm.allowlist` | `[]` | Links exempt from UTM checks; entries containing "unsub" also count as an unsubscribe link |
| `subject.warnAt`, `subject.blockAt` | 50, 70 | Subject length: warning, and blocker (SUBJ-001, SUBJ-002) |
| `preheader.warnAt` | 100 | Preheader length (PRE-001) |
| `compliance.addressRequired` | `true` | Whether a physical address is expected (CMP-002) |
| `compliance.addressPhrases` | `[]` | Text that counts as the physical address when it appears in the copy, for example the company's own address line |
| `accessibility.minFontPx` | 14 | Warn below this body text size (A11Y-005) |
| `accessibility.contrastNormal` | 4.5 | WCAG ratio for normal text (A11Y-005) |
| `accessibility.contrastLarge` | 3 | WCAG ratio for large text: 18 pt, or 14 pt bold (A11Y-005) |
| `size.warnKb`, `size.clipKb` | 90, 102 | Warn from `warnKb` of HTML, clipping warning from `clipKb` (SPAM-002). `clipKb` must be above `warnKb` |
| `spam.extraPhrases` | `[]` | More phrases to flag (SPAM-001, information only) |
| `spam.allowedPhrases` | `[]` | Built-in phrases this brand uses on purpose, so they are not flagged |
| `spam.imageOnlyWords` | 20 | An email with images and fewer visible words than this is "mostly images" |
| `spam.linkDensity` | 10 links, ratio 0.25 | Flag when there are at least `minLinks` links and more than `ratio` links per word |
| `content.extraLeftoverPhrases` | `[]` | More placeholder text to flag (TXT-001), for example `[client name]` |
| `rules.disabled` | `[]` | Rules switched off for this brand: no finding, no fix, left out of the pass/warn/fail counts |
| `rules.downgrade` | `{}` | Rules whose severity is lowered, for example `{ "SUBJ-002": "warning" }`. A severity can only go down (blocker to warning or info, warning to info), never up |
| `tokenDefaults` | `{}` | Fallback text used by the token fix, per token name |
| `tokenSampleValues` | `{}` | Sample values for tokens inside links, so the link can be checked |

Phrase lists are plain text, not patterns (case does not matter): at most 100 phrases of 1 to 80
characters each.

## Rules a brand cannot switch off

`CMP-001` (no unsubscribe link) is a legal requirement: it cannot be disabled or lowered, and a file
that tries is rejected at start. See `docs/phase2-open-questions.md` (Q5) if you want that list
changed.

## Examples

- `config/brands/example-brand.json`: the default, with the SPEC defaults.
- `config/brands/example-strict.json`: a stricter brand (16 px body text, 7:1 contrast, 70 KB
  warning, shorter subjects, extra UTM and spam phrases). Pick it on the Analyze page to see the same
  email judged differently.

A relaxed brand that accepts 12 px footer text and treats a long subject as a warning:

```json
{
  "brand": "relaxed-brand",
  "accessibility": { "minFontPx": 12 },
  "rules": { "downgrade": { "SUBJ-002": "warning" } }
}
```
