import { existsSync } from "node:fs";
import { join } from "node:path";
import { nodeVersionProblem } from "./node-version.js";

// Usage: node server.mjs [project-root] [--app-config <file>] [--web-dir <folder>]
//   project-root  the folder that holds config/ (default: the current folder)
//   --app-config  a settings file instead of config/app.json (the demo uses config/demo.app.json)
//   --models-config  a provider file instead of config/models.json (hosted demo: config/models.demo.json)
//   --web-dir     the built web app (default: web/ next to config/ in the bundle, else dist/web)
//   --live-web    re-read the web files on every request (for working on the screens)
const MIN_NODE_MAJOR = 22;

function fail(message: string): never {
  process.stderr.write(`Could not start: ${message}\n`);
  process.exit(1);
}

// checked before anything else is loaded, so an old Node gives this message and not a parse error
const problem = nodeVersionProblem(process.versions.node, MIN_NODE_MAJOR);
if (problem) fail(problem);

const options = new Map<string, string>();
let liveWeb = false;
let probe = false;
const positional: string[] = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const a = args[i] as string;
  if (a === "--app-config" || a === "--web-dir" || a === "--models-config") {
    const value = args[i + 1];
    if (value === undefined || value.startsWith("--")) fail(`${a} needs a value.`);
    options.set(a, value);
    i += 1;
  } else if (a === "--live-web") {
    liveWeb = true;
  } else if (a === "--probe") {
    probe = true;
  } else if (a.startsWith("--")) {
    fail(
      `unknown option ${a}. The options are --app-config <file>, --models-config <file>, --web-dir <folder>, --live-web and --probe.`,
    );
  } else {
    positional.push(a);
  }
}
if (positional.length > 1) fail(`unknown extra argument ${positional[1]}.`);

const root = positional[0] ?? process.cwd();
const appConfig = options.get("--app-config");
const modelsConfig = options.get("--models-config");
const webDir =
  options.get("--web-dir") ??
  (existsSync(join(root, "web", "index.html")) ? join(root, "web") : undefined);

if (probe) {
  // time each demo model on a one-word question, print the result and exit (no server starts)
  const { runProbe } = await import("./probe.js");
  const { isAbsolute, join: joinPath } = await import("node:path");
  const file = modelsConfig ?? joinPath("config", "models.demo.json");
  const code = await runProbe({
    modelsFile: isAbsolute(file) ? file : joinPath(root, file),
    env: process.env,
    write: (line) => void process.stdout.write(line + "\n"),
  });
  process.exit(code);
}

try {
  const { startServer } = await import("./main.js");
  await startServer({
    root,
    ...(appConfig ? { appConfig } : {}),
    ...(modelsConfig ? { modelsConfig } : {}),
    ...(webDir ? { webDir } : {}),
    ...(liveWeb ? { liveWeb } : {}),
  });
} catch (err: unknown) {
  fail(err instanceof Error ? err.message : String(err));
}
