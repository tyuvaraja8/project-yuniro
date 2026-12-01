import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * The built web app, held in memory. The server only ever serves a file whose exact name is in
 * this map, so no request path can reach anything else on disk.
 */
export interface StaticFile {
  type: string;
  body: Buffer;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot).toLowerCase();
};

async function walk(dir: string, prefix: string, out: Map<string, StaticFile>): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const name = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      await walk(join(dir, entry.name), name, out);
    } else if (entry.isFile()) {
      const type = TYPES[extensionOf(entry.name)];
      if (type) out.set(name, { type, body: await readFile(join(dir, entry.name)) });
    }
  }
}

/** Read every servable file under `dir` (none if the folder does not exist). */
export async function loadStaticFiles(dir: string): Promise<Map<string, StaticFile>> {
  const out = new Map<string, StaticFile>();
  try {
    await walk(dir, "", out);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return out;
}
