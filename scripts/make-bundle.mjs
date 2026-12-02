// Builds the offline bundle: one folder that is copied to the target machine and started with one
// command. It needs no install and no network: the server and its libraries are one file, the web
// app is bundled, and the settings are plain files. Usage: node scripts/make-bundle.mjs [--out dir]
import { createHash } from "node:crypto";
import { chmod, copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, parse, resolve, sep } from "node:path";
import { argv, chdir, cwd, exit, stderr, stdout, version } from "node:process";
import { fileURLToPath } from "node:url";
import { buildServer, buildWeb } from "./lib/build.mjs";

function fail(message) {
  stderr.write(`make-bundle: ${message}\n`);
  exit(1);
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const at = argv.indexOf("--out");
if (at >= 0 && (argv[at + 1] === undefined || argv[at + 1].startsWith("--"))) {
  fail("--out needs a folder.");
}
const requested = at >= 0 ? argv[at + 1] : "dist/bundle";
// a relative --out means relative to where the command was typed; everything else is read from the
// project folder, so the script gives the same result from any folder
const out = resolve(cwd(), requested);
chdir(repoRoot);
const MIN_NODE = 22;

// The output folder is emptied before every build, so refuse anything that is not clearly a bundle:
// a drive root, the project or one of its parents, or a folder that holds other files.
if (out === parse(out).root) fail(`${out} is a drive root; choose a folder such as dist/bundle.`);
if (out === repoRoot || repoRoot.startsWith(out + sep)) {
  fail(`${out} is or contains the project; choose a folder such as dist/bundle.`);
}
if (existsSync(out)) {
  const entries = await readdir(out);
  if (entries.length > 0 && !entries.includes("SHA256SUMS")) {
    fail(`${out} already holds other files and is not an earlier bundle; choose an empty folder.`);
  }
}

await rm(out, { recursive: true, force: true });
await mkdir(`${out}/config`, { recursive: true });

await buildServer(`${out}/server.mjs`);
await buildWeb(`${out}/web`);

// the shipped settings: link checking live (ADR-006, amended 2026-12-02), memory storage, loopback only, stub provider only
await cp("config/brands", `${out}/config/brands`, { recursive: true });
await cp("config/profiles", `${out}/config/profiles`, { recursive: true });
await copyFile("config/app.json", `${out}/config/app.json`);
await copyFile("config/models.json", `${out}/config/models.json`);

// refuse to ship settings that are not the safe ones (a locally edited file must not slip through)
{
  const app = JSON.parse(await readFile("config/app.json", "utf8"));
  const models = JSON.parse(await readFile("config/models.json", "utf8"));
  const problems = [];
  if (app.linkCheck?.mode !== "live") problems.push('linkCheck.mode must be "live"');
  if (app.linkCheck?.acknowledgeEgress !== true) problems.push("acknowledgeEgress must be true");
  if (app.storage?.mode !== "memory") problems.push('storage.mode must be "memory"');
  if (!["127.0.0.1", "localhost", "::1"].includes(app.server?.host)) {
    problems.push("server.host must be a loopback address");
  }
  if (models.activeProvider !== "stub" || JSON.stringify(models.allowedProviders) !== '["stub"]') {
    problems.push("config/models.json must allow only the stub provider");
  }
  if (problems.length > 0) {
    await rm(out, { recursive: true, force: true });
    fail(`config/ is not safe to ship: ${problems.join("; ")}.`);
  }
}

// the demo: the broken sample's recorded link results (no network involved)
await copyFile(
  "fixtures/emails/broken-sample.links.json",
  `${out}/config/broken-sample.links.json`,
);
// the shipped settings offer the two sample emails too; in the bundle they live in demo-samples
{
  const shipped = JSON.parse(await readFile(`${out}/config/app.json`, "utf8"));
  shipped.demoSamplesDir = "demo-samples";
  await writeFile(`${out}/config/app.json`, JSON.stringify(shipped, null, 2) + "\n");
}
const demo = JSON.parse(await readFile("config/demo.app.json", "utf8"));
demo.linkCheck.recordedFile = "config/broken-sample.links.json";
demo.demoSamplesDir = "demo-samples";
await cp("fixtures/demo", `${out}/demo-samples`, { recursive: true });
await writeFile(`${out}/config/demo.app.json`, JSON.stringify(demo, null, 2) + "\n");

const pkg = JSON.parse(await readFile("apps/server/package.json", "utf8"));
await writeFile(`${out}/VERSION`, `${pkg.version}\n`);
await writeFile(
  `${out}/NODE_VERSION`,
  `Built with Node.js ${version}. Needs Node.js ${MIN_NODE} or newer on the machine that runs it.\n`,
);

await writeFile(
  `${out}/start.cmd`,
  '@echo off\r\ncd /d "%~dp0"\r\nnode server.mjs .\r\nif errorlevel 1 pause\r\n',
);
await writeFile(`${out}/start.sh`, '#!/bin/sh\ncd "$(dirname "$0")" && exec node server.mjs .\n');
await writeFile(
  `${out}/start-demo.cmd`,
  '@echo off\r\ncd /d "%~dp0"\r\nnode server.mjs . --app-config config/demo.app.json\r\nif errorlevel 1 pause\r\n',
);
await writeFile(
  `${out}/start-demo.sh`,
  '#!/bin/sh\ncd "$(dirname "$0")" && exec node server.mjs . --app-config config/demo.app.json\n',
);
await chmod(`${out}/start.sh`, 0o755);
await chmod(`${out}/start-demo.sh`, 0o755);

await writeFile(
  `${out}/README.txt`,
  `Email Pre-Flight QA, offline bundle ${pkg.version}

What it is
  A pre-send gate for finished SFMC marketing email HTML. Paste the HTML, get GO or NO-GO, the
  blockers that matter most, and fixes you can apply. It runs entirely on this machine.

Run it
  Windows:  double-click start.cmd   (or run it in a terminal)
  Other:    sh start.sh   (a copy may lose the executable bit, so run it through sh)
  Then open http://127.0.0.1:3100/ in a browser. Press Ctrl+C in the terminal to stop.
  start-demo.cmd / sh start-demo.sh does the same with the broken sample's recorded link results.

Needs
  Node.js ${MIN_NODE} or newer. Nothing else: no install step, no accounts, no keys. Link checking
  needs internet access to the websites named in the email.

What stays on this machine
  The email itself (its HTML, subject and preheader), the findings and the fixes. There is no model,
  no telemetry and no remote asset.
  Link checking is ON in config/app.json: the server opens each web address found in the email from
  this machine, as a browser would. Only those addresses are requested; the email text is never sent.
  Set linkCheck.mode to "off" in config/app.json (and acknowledgeEgress to false) to make no request
  at all, for an email whose link addresses are confidential or a machine that must stay offline.

Settings (config/app.json)
  server.host / server.port   where it listens (127.0.0.1 = this machine only; port 3100)
  linkCheck.mode              live (default) | recorded | off
  storage.mode                memory (default, nothing written to disk) | file (needs dataDir)
  storage.ttlSeconds          how long an analysis is kept (the file store is emptied on start)

Check the files
  SHA256SUMS lists the hash of every file in this folder. It catches accidental corruption of a
  copy. It does not prove who made the bundle (the list is not signed and sits beside the files),
  so get the bundle from a source you trust.
  PowerShell:  Get-FileHash -Algorithm SHA256 server.mjs
`,
);

// a hash of every file, so a copy can be checked after it moves
async function list(dir, prefix = "") {
  const found = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix === "" ? e.name : `${prefix}/${e.name}`;
    if (e.isDirectory()) found.push(...(await list(`${dir}/${e.name}`, rel)));
    else found.push(rel);
  }
  return found;
}
const lines = [];
for (const rel of (await list(out)).filter((f) => f !== "SHA256SUMS").sort()) {
  const hash = createHash("sha256")
    .update(await readFile(`${out}/${rel}`))
    .digest("hex");
  lines.push(`${hash}  ${rel}`);
}
await writeFile(`${out}/SHA256SUMS`, lines.join("\n") + "\n");

stdout.write(`offline bundle written to ${out} (${lines.length} files)\n`);
