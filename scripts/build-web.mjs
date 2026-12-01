// Builds the web app into dist/web: one script, one stylesheet, the page, and the sample email.
// Everything is bundled; nothing is loaded from outside this server.
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { stdout } from "node:process";
import { build } from "rolldown";

const out = "dist/web";
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

await build({
  input: "apps/web/src/main.tsx",
  platform: "browser",
  transform: { jsx: { runtime: "automatic", importSource: "preact" } },
  output: { file: `${out}/app.js`, format: "esm", minify: true },
  logLevel: "warn",
});

await copyFile("apps/web/index.html", `${out}/index.html`);
await copyFile("apps/web/src/styles.css", `${out}/app.css`);

const read = (name) => readFile(`fixtures/emails/broken-sample.${name}`, "utf8");
const sample = {
  html: await read("html"),
  subject: (await read("subject.txt")).trim(),
  preheader: (await read("preheader.txt")).trim(),
};
await writeFile(`${out}/sample.json`, JSON.stringify(sample));
stdout.write(`web build written to ${out}
`);
