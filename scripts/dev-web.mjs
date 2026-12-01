// For working on the screens: builds everything once, starts the server with the demo settings
// (the broken sample's recorded link results, no network) in a mode that re-reads the web files on
// every request, then watches apps/web and rebuilds the web app whenever you save a file.
// Reload the browser page to see a change; your analysis stays in the server's memory, so you do not
// have to run the check again. Stop with Ctrl+C. Run it with: npm run dev:web
import { spawn } from "node:child_process";
import { watch } from "node:fs";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { buildServer, buildWeb } from "./lib/build.mjs";

const say = (text) => process.stdout.write(`[dev] ${text}\n`);

await buildServer("dist/server.mjs");
await buildWeb("dist/web");
say("built. Starting the server with the demo settings...");

const server = spawn(
  process.execPath,
  ["dist/server.mjs", ".", "--app-config", "config/demo.app.json", "--live-web"],
  { stdio: "inherit" },
);

function stop(code) {
  server.kill();
  process.exit(code);
}
server.on("exit", (code) => {
  say(`the server stopped (code ${code}). Is port 3100 already in use? Stop the other copy first.`);
  process.exit(code ?? 1);
});
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

let timer;
let building = false;
let again = false;

async function rebuild() {
  if (building) {
    again = true;
    return;
  }
  building = true;
  try {
    await buildWeb("dist/web");
    say("web app rebuilt: reload the page in your browser.");
  } catch (error) {
    process.stderr.write(
      `[dev] build failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  } finally {
    building = false;
    if (again) {
      again = false;
      void rebuild();
    }
  }
}

watch("apps/web", { recursive: true }, () => {
  clearTimeout(timer);
  timer = setTimeout(() => void rebuild(), 200);
});
say("watching apps/web. Open http://127.0.0.1:3100/ and edit src/styles.css or a component.");
