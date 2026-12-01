// Builds the offline bundle: one folder that is copied to the target machine and started with one
// command. It needs no install and no network: the server and its libraries are one file, the web
// app is bundled, and the settings are plain files. Usage: node scripts/make-bundle.mjs [--out dir]
import { createHash } from "node:crypto";
import { chmod, copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { argv, stdout, version } from "node:process";
import { buildServer, buildWeb } from "./lib/build.mjs";

const at = argv.indexOf("--out");
const out = at >= 0 && argv[at + 1] ? argv[at + 1] : "dist/bundle";
const MIN_NODE = 22;

await rm(out, { recursive: true, force: true });
await mkdir(`${out}/config`, { recursive: true });

await buildServer(`${out}/server.mjs`);
await buildWeb(`${out}/web`);

// the shipped settings: link checking off, memory storage, loopback only, stub provider only
await cp("config/brands", `${out}/config/brands`, { recursive: true });
await copyFile("config/app.json", `${out}/config/app.json`);
await copyFile("config/models.json", `${out}/config/models.json`);

// the demo: the broken sample's recorded link results (no network involved)
await copyFile(
  "fixtures/emails/broken-sample.links.json",
  `${out}/config/broken-sample.links.json`,
);
const demo = JSON.parse(await readFile("config/demo.app.json", "utf8"));
demo.linkCheck.recordedFile = "config/broken-sample.links.json";
await writeFile(`${out}/config/demo.app.json`, JSON.stringify(demo, null, 2) + "\n");

const pkg = JSON.parse(await readFile("apps/server/package.json", "utf8"));
await writeFile(`${out}/VERSION`, `${pkg.version}\n`);
await writeFile(
  `${out}/NODE_VERSION`,
  `Built with Node.js ${version}. Needs Node.js ${MIN_NODE} or newer on the machine that runs it.\n`,
);

await writeFile(`${out}/start.cmd`, '@echo off\r\ncd /d "%~dp0"\r\nnode server.mjs .\r\n');
await writeFile(`${out}/start.sh`, '#!/bin/sh\ncd "$(dirname "$0")" && exec node server.mjs .\n');
await writeFile(
  `${out}/start-demo.cmd`,
  '@echo off\r\ncd /d "%~dp0"\r\nnode server.mjs . --app-config config/demo.app.json\r\n',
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
  Other:    ./start.sh
  Then open http://127.0.0.1:3100/ in a browser. Press Ctrl+C in the terminal to stop.
  start-demo.cmd / start-demo.sh does the same with the broken sample's recorded link results.

Needs
  Node.js ${MIN_NODE} or newer. Nothing else: no install step, no internet, no accounts, no keys.

What stays on this machine
  Everything. Nothing is sent anywhere. There is no model, no telemetry and no remote asset.
  Link checking is OFF in config/app.json, so no link is ever requested. The only way to change
  that is to edit config/app.json yourself (linkCheck.mode "live" plus "acknowledgeEgress": true),
  which makes the server contact the websites named in the email. Do not do that on a machine that
  must stay offline.

Settings (config/app.json)
  server.host / server.port   where it listens (127.0.0.1 = this machine only; port 3100)
  linkCheck.mode              off (default) | recorded | live
  storage.mode                memory (default, nothing written to disk) | file (needs dataDir)
  storage.ttlSeconds          how long an analysis is kept (the file store is emptied on start)

Check the files
  SHA256SUMS lists the hash of every file in this folder.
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
