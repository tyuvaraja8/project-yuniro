# Demo script (about 8 minutes)

Setup: `npm run demo` (or `start-demo.cmd` in the bundle), then open `http://127.0.0.1:3100/`. Have
`docs/broken-sample-spec.md` open to show what was planted.

1. **The promise (30 s).** "A pre-send gate for finished SFMC email HTML. GO or NO-GO, the few
   blockers that matter, and fixes as exact text edits. It never rewrites your HTML, and nothing leaves
   this machine." Point out the footer: link checking, storage mode, version.
2. **Load and analyze (1 min).** Press Load broken sample, then Analyze. Watch the progress bar fill:
   parse, static checks, link checks (21 links), advisory (skipped: there is no model), verdict. The
   banner says CHECKING and only turns final when the run is over.
3. **NO-GO and the ranking (1 min).** Read the plain-English summary. Walk the top three blockers:
   the main button's link (apex domain that does not load), the personalization with no fallback near
   the top, then the empty links. Open "Why it is here" on the first.
4. **Not every link problem is a blocker (1 min).** Scroll to the link results: the blocked site is
   "could not be verified", not a blocker; the soft 404 and the redirect to another domain are
   warnings. Say why: false alarms are the failure mode of linters.
5. **Fix (1 min).** Press Preview fix, then Fix on the main button's link. For a blocker that says "No automatic fix" the row now has Fix with your value: type the right web address or image description, Preview shows the exact before and after, Apply makes it final. The blocker leaves the list
   and the counts update. Open Applied changes: the exact before and after, in order, and the line
   "Applied fixes are final. There is no undo."
6. **The protected code (1 min).** In the HTML pane find the AMPscript block and the Outlook
   conditional: untouched. Say: "Fixes never go inside AMPscript, tokens or conditional comments,
   except the one fix that targets a token itself."
7. **Review queue (30 s).** Show the queue: apply a selection, dismiss one.
8. **Mark as OK (1 min).** Press Mark as OK on a blocker: the note is required. Do it for the rest;
   the banner flips to GO. "A person decided, and the report says so."
9. **Export (30 s).** Press Export report: the verdict, summary, notes and applied changes in one
   self-contained page with no scripts and no remote assets.
10. **AI demo (optional, 3 min; start with `npm run demo:ai`).** Press Load Spring Sale, then Analyze.
    The advisory stage runs a real model. Show the AI-suggested findings (a badge, warning at most)
    and "What the AMPscript does": plain-English readings of the discount logic. Then edit one word
    of the sample and analyze again: the stage reads "skipped". Say: "only these synthetic samples
    can ever reach a hosted model; real email never does, and the model never decides GO or NO-GO."
11. **Offline (30 s).** Open `/raw`: the same JSON the screens read. Finish with the offline claims:
    no model, no cloud, no telemetry; link checking is off unless the owner turns it on twice.

Questions to expect: "Can it use an AI model?" (Not in Phase 1: any hosted model keeps prompts, which
is against the owner's terms; a local model is a later decision.) "Does it send my email anywhere?"
(No. The bundle is tested with every outbound attempt turned into a failure.)
