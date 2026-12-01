import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DemoSample } from "./service.js";

/**
 * The shipped synthetic demo samples (ADR-006, amended 2026-12-02): `<id>.html`, with an optional
 * `<id>.subject.txt` and `<id>.preheader.txt` beside it, in one folder (`fixtures/demo`). These are
 * the ONLY contents the hosted demo model may ever be sent, and the screens offer them as one-click
 * examples. A sample is exactly what these files hold, so the gate and the screens agree.
 */

const SAMPLE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * Plain line breaks only. A browser text box turns Windows line breaks into plain ones, so a sample
 * kept with them would never match what the page sends back, and the demo would quietly skip the AI.
 */
const lf = (text: string): string => text.replace(/\r\n?/g, "\n");

/** Trailing line breaks are not part of a one-line field. */
const oneLine = (text: string): string => text.replace(/[\r\n]+$/, "");

const titleOf = (id: string): string =>
  id
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

export async function loadDemoSamples(dir: string): Promise<DemoSample[]> {
  let names: string[];
  try {
    names = (await readdir(dir, { withFileTypes: true }))
      .filter((e) => e.isFile() && e.name.endsWith(".html"))
      .map((e) => e.name)
      .sort();
  } catch {
    throw new Error(`Cannot read the demo samples folder at ${dir}.`);
  }
  const samples: DemoSample[] = [];
  for (const name of names) {
    const id = name.slice(0, -".html".length);
    if (!SAMPLE_ID.test(id)) continue;
    const optional = async (suffix: string): Promise<string | undefined> => {
      try {
        return oneLine(await readFile(join(dir, `${id}${suffix}`), "utf8"));
      } catch {
        return undefined;
      }
    };
    const subject = await optional(".subject.txt");
    const preheader = await optional(".preheader.txt");
    samples.push({
      id,
      title: titleOf(id),
      html: lf(await readFile(join(dir, name), "utf8")),
      ...(subject !== undefined ? { subject } : {}),
      ...(preheader !== undefined ? { preheader } : {}),
    });
  }
  return samples;
}
