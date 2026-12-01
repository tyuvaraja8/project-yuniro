# Working on the screens

Everything you see in the browser lives in `apps/web/`. You can restyle it without touching the
engine or the server.

## The quick loop

```powershell
npm run dev:web
```

This builds everything, starts the server with the demo settings (the broken sample's recorded link
results, no network) on `http://127.0.0.1:3100/`, and watches `apps/web`. Save a file, wait for
`[dev] web app rebuilt`, then reload the page. The server keeps your analysis in memory, so you do not
have to run the check again after each change. Stop it with Ctrl+C.

If it says the server stopped, port 3100 is probably in use by another copy: stop that one first.

## Where things are

| File | What it controls |
| --- | --- |
| `apps/web/src/styles.css` | All colors, spacing, fonts and layout. Light and dark colors are variables at the top (`:root`). Start here. |
| `apps/web/src/components/Banner.tsx` | The large GO / NO-GO / CHECKING banner |
| `apps/web/src/components/Progress.tsx` | The stage progress bar |
| `apps/web/src/components/Summary.tsx` | The plain-English summary |
| `apps/web/src/components/Findings.tsx` | Blockers, warnings, "Marked OK", the category table, Fix and Mark as OK |
| `apps/web/src/components/Fixes.tsx` | The review queue and the applied-changes page |
| `apps/web/src/components/Html.tsx` | The highlighted HTML and the sandboxed preview |
| `apps/web/src/App.tsx` | The page layout, the navigation and the three pages |
| `apps/web/index.html` | The page shell and the tab icon |

## Rules to keep

These come from `.claude/rules/web-ui.md` and the offline decision (ADR-006):

- **No remote assets.** No web fonts, CDN links, remote images, analytics or scripts. Use system
  fonts, or bundle a font file into `apps/web` (tell me and I will wire it in). The page's content
  policy only allows this server's own files plus `data:` images.
- **The screens only display what the server sends.** Do not compute findings, rankings or the
  verdict in the browser.
- **Keep the hooks the tests use:** the `data-verdict`, `data-stage`, `data-state`, `data-finding` and
  `data-patch` attributes, the element ids `html`, `subject`, `preheader`, `analyze` and `sample`, and
  the `aria-label`s on the checkboxes, the progress bar and the Before / After blocks. Restyle freely,
  but keep these.
- **Keep it readable:** severity must never rely on color alone (the badges carry text), buttons need
  a visible focus outline, and text needs enough contrast in both light and dark.

## Before you commit

```powershell
npm run check
```

It runs the type check, the lint and all the tests, including the UI tests and the end-to-end test
over the broken sample. If a UI test fails after a restyle, the message names the element it could
not find; usually a `data-` attribute or a label was renamed.

## Designing before building

A sketch in Figma (or any design tool) and a screenshot is the easiest way to give me a target. Tell
me what feels off (hierarchy, spacing, the order of the sections, too much on one page) and I will
implement it against the rules above. For bigger layout changes it helps to decide the page order
first: banner, summary, progress, blockers, then the HTML and preview are the current order.
