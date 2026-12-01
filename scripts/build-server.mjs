// Builds the server into dist/server.mjs (one file, libraries included).
import { stdout } from "node:process";
import { buildServer } from "./lib/build.mjs";

await buildServer("dist/server.mjs");
stdout.write("server build written to dist/server.mjs\n");
