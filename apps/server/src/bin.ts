import { existsSync } from "node:fs";
import { join } from "node:path";
import { startServer } from "./main.js";

// Usage: node server.mjs [project-root] [--app-config <file>] [--web-dir <folder>]
//   project-root  the folder that holds config/ (default: the current folder)
//   --app-config  a settings file instead of config/app.json (the demo uses config/demo.app.json)
//   --web-dir     the built web app (default: web/ next to config/ in the bundle, else dist/web)
const MIN_NODE_MAJOR = 22;
const major = Number(process.versions.node.split(".")[0]);
if (major < MIN_NODE_MAJOR) {
  process.stderr.write(
    `Could not start: this needs Node.js ${MIN_NODE_MAJOR} or newer (this is ${process.version}).\n`,
  );
  process.exit(1);
}

const args = process.argv.slice(2);
const valueOf = (flag: string): string | undefined => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};
const appConfig = valueOf("--app-config");
const positional = args.filter((a, i) => {
  if (a.startsWith("--")) return false;
  const before = args[i - 1];
  return before !== "--app-config" && before !== "--web-dir";
});
const root = positional[0] ?? process.cwd();
const webDir =
  valueOf("--web-dir") ??
  (existsSync(join(root, "web", "index.html")) ? join(root, "web") : undefined);

startServer({
  root,
  ...(appConfig ? { appConfig } : {}),
  ...(webDir ? { webDir } : {}),
}).catch((err: unknown) => {
  process.stderr.write(`Could not start: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
