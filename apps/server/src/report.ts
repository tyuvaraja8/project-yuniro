import type { Analysis, Finding } from "@yuniro/engine";

/**
 * The self-contained HTML export. Everything that came from the pasted email is escaped, the page
 * has no script, no remote asset and a content-security policy that forbids loading anything, so
 * opening a report can never run the email's markup or reveal that it was opened.
 */

export const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const e = escapeHtml;

const CSS = `
body{font:15px/1.5 system-ui,Segoe UI,Arial,sans-serif;margin:2rem auto;max-width:60rem;padding:0 1rem;color:#1b1f24}
h1{margin:0 0 .25rem} h2{margin-top:2rem;border-bottom:1px solid #d0d7de;padding-bottom:.25rem}
.banner{padding:1rem 1.25rem;border-radius:.5rem;font-weight:700;font-size:1.4rem}
.go{background:#dafbe1;color:#0a3d1b} .nogo{background:#ffebe9;color:#82071e}
table{border-collapse:collapse;width:100%;margin:.5rem 0} th,td{border:1px solid #d0d7de;padding:.35rem .5rem;text-align:left;vertical-align:top}
th{background:#f6f8fa} code,pre{font:13px/1.4 ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-word}
.muted{color:#57606a}
`;

function summary(a: Analysis): string {
  const open = a.findings.filter((f) => f.status === "open");
  const blockers = open.filter((f) => f.severity === "blocker").length;
  const warnings = open.filter((f) => f.severity === "warning").length;
  if (a.verdict.result === "go") {
    return `No blockers remain. ${warnings} warning${warnings === 1 ? "" : "s"} still open.`;
  }
  return `${blockers} blocker${blockers === 1 ? "" : "s"} must be fixed or marked OK before this email can go. ${warnings} warning${warnings === 1 ? "" : "s"} open.`;
}

function findingRows(findings: Finding[]): string {
  if (findings.length === 0) return `<tr><td colspan="5" class="muted">None.</td></tr>`;
  return findings
    .map(
      (f) =>
        `<tr><td><code>${e(f.ruleId)}</code></td><td>${e(f.severity)}</td><td>${e(f.status)}</td><td>${e(f.message)}</td><td>${f.span.start}&ndash;${f.span.end}</td></tr>`,
    )
    .join("");
}

export function renderReport(a: Analysis): string {
  const blockers = a.findings.filter((f) => f.severity === "blocker" && f.status !== "resolved");
  const warnings = a.findings.filter((f) => f.severity === "warning" && f.status !== "resolved");
  const applied = a.patches.filter((p) => p.state === "applied");
  const go = a.verdict.result === "go";

  const categories = Object.entries(a.verdict.byCategory)
    .map(
      ([cat, c]) =>
        `<tr><td>${e(cat)}</td><td>${c.pass}</td><td>${c.warn}</td><td>${c.fail}</td></tr>`,
    )
    .join("");

  const overrides = a.overrides
    .map((o) => {
      const f = a.findings.find((x) => x.id === o.findingId);
      return `<tr><td><code>${e(f?.ruleId ?? o.findingId)}</code></td><td>${e(f?.message ?? "")}</td><td>${e(o.note)}</td><td>${e(o.at)}</td></tr>`;
    })
    .join("");

  const changes = applied
    .map(
      (p) =>
        `<tr><td>${e(p.reason)}</td><td><pre>${e(p.expected)}</pre></td><td><pre>${e(p.replacement)}</pre></td><td>${e(p.risk)}</td></tr>`,
    )
    .join("");

  const links = a.links
    .map(
      (l) =>
        `<tr><td><code>${e(l.url)}</code></td><td>${e(l.state)}${l.unverifiedReason ? ` (${e(l.unverifiedReason)})` : ""}</td><td>${l.status ?? ""}</td></tr>`,
    )
    .join("");

  const stages = Object.entries(a.stages)
    .map(([n, s]) => `<tr><td>${e(n)}</td><td>${e(s.state)}</td><td>${s.ms ?? ""}</td></tr>`)
    .join("");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Email Pre-Flight QA report</title><style>${CSS}</style></head>
<body>
<h1>Email Pre-Flight QA report</h1>
<p class="muted">Analysis ${e(a.id)} &middot; ${e(a.createdAt)}</p>
<div class="banner ${go ? "go" : "nogo"}">${go ? "GO" : "NO-GO"}</div>
<p>${e(summary(a))}</p>
<h2>By category</h2>
<table><tr><th>Category</th><th>Pass</th><th>Warn</th><th>Fail</th></tr>${categories}</table>
<h2>Blockers</h2>
<table><tr><th>Rule</th><th>Severity</th><th>Status</th><th>Finding</th><th>Position</th></tr>${findingRows(blockers)}</table>
<h2>Warnings</h2>
<table><tr><th>Rule</th><th>Severity</th><th>Status</th><th>Finding</th><th>Position</th></tr>${findingRows(warnings)}</table>
<h2>Marked OK</h2>
<table><tr><th>Rule</th><th>Finding</th><th>Note</th><th>When</th></tr>${overrides || `<tr><td colspan="4" class="muted">None.</td></tr>`}</table>
<h2>Applied changes</h2>
<table><tr><th>Reason</th><th>Before</th><th>After</th><th>Risk</th></tr>${changes || `<tr><td colspan="4" class="muted">None.</td></tr>`}</table>
<h2>Links</h2>
<table><tr><th>URL</th><th>State</th><th>HTTP</th></tr>${links || `<tr><td colspan="3" class="muted">No link results (link checking off or no links).</td></tr>`}</table>
<h2>Stages</h2>
<table><tr><th>Stage</th><th>State</th><th>ms</th></tr>${stages}</table>
</body></html>
`;
}
