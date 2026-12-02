import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadDemoSamples } from "./demo.js";

const temps: string[] = [];
afterEach(async () => {
  for (const t of temps.splice(0)) await rm(t, { recursive: true, force: true });
});
const dir = async (): Promise<string> => {
  const d = await mkdtemp(join(tmpdir(), "yuniro-samples-"));
  temps.push(d);
  return d;
};

describe("loadDemoSamples", () => {
  it("reads html with optional subject and preheader, sorted by id, with a readable title", async () => {
    const d = await dir();
    await writeFile(join(d, "b-second-one.html"), "<p>b</p>");
    await writeFile(join(d, "a-first.html"), "<p>a</p>");
    await writeFile(join(d, "a-first.subject.txt"), "Subject A\n");
    await writeFile(join(d, "a-first.preheader.txt"), "Pre A\r\n");
    const s = await loadDemoSamples(d);
    expect(s.map((x) => x.id)).toEqual(["a-first", "b-second-one"]);
    expect(s[0]).toEqual({
      id: "a-first",
      title: "A First",
      html: "<p>a</p>",
      subject: "Subject A",
      preheader: "Pre A",
    });
    expect(s[1]).not.toHaveProperty("subject");
    expect(s[1]!.title).toBe("B Second One");
  });

  it("turns Windows line breaks into plain ones, because a browser text box does the same", async () => {
    const d = await dir();
    await writeFile(join(d, "crlf.html"), "<p>a</p>\r\n<p>b</p>\r\n");
    await writeFile(join(d, "crlf.subject.txt"), "One\r\n");
    const [s] = await loadDemoSamples(d);
    expect(s!.html).toBe("<p>a</p>\n<p>b</p>\n");
    expect(s!.html).not.toContain("\r");
    expect(s!.subject).toBe("One");
  });

  it("ignores files that are not samples and ids that are not safe names", async () => {
    const d = await dir();
    await writeFile(join(d, "ok.html"), "<p>x</p>");
    await writeFile(join(d, "Bad Name.html"), "<p>y</p>");
    await writeFile(join(d, "notes.txt"), "hi");
    await writeFile(join(d, "UPPER.html"), "<p>z</p>");
    expect((await loadDemoSamples(d)).map((x) => x.id)).toEqual(["ok"]);
  });

  it("fails clearly when the folder does not exist", async () => {
    await expect(loadDemoSamples(join(await dir(), "missing"))).rejects.toThrow(/demo samples/i);
  });

  it("the shipped samples are synthetic: example.com addresses and no real-looking data", async () => {
    const samples = await loadDemoSamples(join(process.cwd(), "fixtures", "demo"));
    expect(samples.length).toBeGreaterThanOrEqual(2);
    for (const s of samples) {
      const hosts = [...s.html.matchAll(/https?:\/\/([^/"'\s?]+)/g)].map((m) => m[1]);
      for (const h of hosts) expect(h, s.id).toMatch(/(^|\.)example\.com$/);
      expect(s.html, s.id).not.toMatch(/@(?!example\.)[a-z0-9-]+\.[a-z]{2,}/i);
      expect(s.html, s.id).not.toContain("\r");
      expect(s.html, s.id).toMatch(/%%\[/); // each demo has AMPscript to explain
    }
  });
});
