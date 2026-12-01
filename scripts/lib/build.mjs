// Shared build steps. Everything is bundled; nothing is loaded from outside this server.
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { build } from "rolldown";

/** The server as one file: the engine and its libraries are inside it, so nothing is installed. */
export async function buildServer(file) {
  await build({
    input: "apps/server/src/bin.ts",
    platform: "node",
    // one file only (the start-up check imports the server lazily, which would otherwise split it)
    output: { file, format: "esm", codeSplitting: false },
    logLevel: "warn",
  });
}

/** The web app: one script, one stylesheet, the page, and the sample email. */
export async function buildWeb(out) {
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });

  await build({
    input: "apps/web/src/main.tsx",
    platform: "browser",
    // Preact's JSX runtime is set here; tsconfig.json says the same for the editor and type checks
    tsconfig: false,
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
}
