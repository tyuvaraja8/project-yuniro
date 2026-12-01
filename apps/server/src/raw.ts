/**
 * The raw data page: plain, unstyled output of every stage, read from the same JSON API the
 * polished UI uses, so a UI bug can be told apart from a backend bug (SPEC section 13). It loads
 * nothing from outside this server and writes everything with textContent, never as markup.
 */

const SECTIONS: Array<[string, string]> = [
  ["health", "Health (version, link-check mode, storage mode)"],
  ["stages", "Stages and timings"],
  ["verdict", "Verdict"],
  ["findings", "Findings"],
  ["links", "Link results"],
  ["patches", "Patches (fix queue)"],
  ["events", "Event log (as received)"],
  ["analysis", "Full analysis JSON"],
];

export const RAW_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Email Pre-Flight QA: raw data</title>
<style>body{font:14px/1.4 ui-monospace,Consolas,monospace;margin:1rem}pre{white-space:pre-wrap;word-break:break-word;border:1px solid #888;padding:.5rem;max-height:24rem;overflow:auto}textarea{width:100%;height:10rem}input{width:100%}</style>
</head><body>
<h1>Email Pre-Flight QA: raw data</h1>
<p>Plain output of every stage, read from the same JSON API as the polished page.</p>
<form id="form">
<p><label>HTML<br><textarea id="html"></textarea></label></p>
<p><label>Subject (optional)<br><input id="subject"></label></p>
<p><label>Preheader (optional)<br><input id="preheader"></label></p>
<p><button id="analyze" type="button">Analyze</button> <label>or load analysis id <input id="load" size="34"></label> <button id="loadbtn" type="button">Load</button></p>
</form>
<p id="status">Idle.</p>
${SECTIONS.map(([id, title]) => `<h2>${title}</h2>\n<pre id="${id}"></pre>`).join("\n")}
<script src="/raw.js"></script>
</body></html>
`;

export const RAW_JS = `(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var source = null;
  var current = null;

  function show(id, value) {
    $(id).textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  }

  function get(path) {
    return fetch(path).then(function (r) {
      if (!r.ok) { throw new Error(path + " answered " + r.status); }
      return r.json();
    });
  }

  function render(a) {
    show("stages", a.stages);
    show("verdict", a.verdict);
    show("findings", a.findings);
    show("links", a.links);
    show("analysis", a);
    return get("/api/analyses/" + a.id + "/patches").then(function (p) { show("patches", p); });
  }

  function refresh() {
    if (!current) { return Promise.resolve(); }
    return get("/api/analyses/" + current).then(render);
  }

  function follow(id) {
    if (source) { source.close(); }
    current = id;
    $("events").textContent = "";
    $("status").textContent = "Analysis " + id + " running...";
    get("/api/health").then(function (h) { show("health", h); });
    var pending = false;
    function soon() {
      if (pending) { return; }
      pending = true;
      setTimeout(function () { pending = false; refresh(); }, 50);
    }
    source = new EventSource("/api/analyses/" + id + "/events");
    ["stage", "findings", "link", "verdict", "complete"].forEach(function (type) {
      source.addEventListener(type, function (e) {
        $("events").textContent += type + " " + e.lastEventId + " " + e.data + "\\n";
        soon();
        if (type === "complete") {
          source.close();
          $("status").textContent = "Analysis " + id + " complete.";
        }
      });
    });
    source.onerror = function () { $("status").textContent = "Stream interrupted; the browser will retry."; };
    refresh();
  }

  $("form").addEventListener("submit", function (e) { e.preventDefault(); });

  $("analyze").addEventListener("click", function () {
    var body = { html: $("html").value };
    if ($("subject").value !== "") { body.subject = $("subject").value; }
    if ($("preheader").value !== "") { body.preheader = $("preheader").value; }
    fetch("/api/analyses", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) { $("status").textContent = "Rejected: " + JSON.stringify(j); return; }
        history.replaceState(null, "", "?id=" + j.id);
        follow(j.id);
      });
    });
  });

  $("loadbtn").addEventListener("click", function () {
    var id = $("load").value.trim();
    if (id) { history.replaceState(null, "", "?id=" + id); follow(id); }
  });

  var q = new URLSearchParams(location.search).get("id");
  if (q) { follow(q); } else { get("/api/health").then(function (h) { show("health", h); }); }
})();
`;
