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

/** Where the server looks files up by exact name: a fixed map, or the live source below. */
export interface StaticSource {
  get(name: string): StaticFile | undefined | Promise<StaticFile | undefined>;
}

/**
 * For working on the screens: every lookup re-reads the build folder, so an edited and rebuilt file
 * shows on the next page reload without restarting the server. A request still only ever names a
 * file that exists in the folder's listing; the path is never joined onto the folder.
 */
export function createLiveStaticFiles(dir: string): StaticSource {
  return { get: async (name) => (await loadStaticFiles(dir)).get(name) };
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
