import { startServer } from "./main.js";

// Usage: node dist/server.mjs [project-root] [--app-config <file>]
//   project-root  the folder that holds config/ (default: the current folder)
//   --app-config  a settings file instead of config/app.json (the demo uses config/demo.app.json)
const args = process.argv.slice(2);
const flag = args.indexOf("--app-config");
const appConfig = flag >= 0 ? args[flag + 1] : undefined;
const positional = args.filter((_, i) => i !== flag && i !== flag + 1);
const root = positional[0] ?? process.cwd();

startServer({ root, ...(appConfig ? { appConfig } : {}) }).catch((err: unknown) => {
  process.stderr.write(`Could not start: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
