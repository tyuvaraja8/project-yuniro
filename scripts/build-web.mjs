// Builds the web app into dist/web.
import { stdout } from "node:process";
import { buildWeb } from "./lib/build.mjs";

await buildWeb("dist/web");
stdout.write("web build written to dist/web\n");
