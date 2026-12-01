import { startServer } from "./main.js";

// Usage: node dist/server.mjs [project-root]   (the folder that holds config/; default: here)
const root = process.argv[2] ?? process.cwd();

startServer({ root }).catch((err: unknown) => {
  process.stderr.write(`Could not start: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
