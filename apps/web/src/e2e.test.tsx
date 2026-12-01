// @vitest-environment happy-dom
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "preact";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startServer, type Running } from "../../server/src/main.js";
import { App } from "./App.js";
import { createApi, type Api } from "./api.js";
import { nodeFetchFor, nodeStreamFor, waitFor } from "./test-env.js";

/**
 * End to end over the broken sample: the real server (recorded link results, so the sample's
 * redirect and unverified link are there), the real screens, no mocks between them.
 */

// vitest runs from the project root (the DOM environment replaces URL, so import.meta.url is no help)
const repo = process.cwd();
let server: Running;
let webDir: string;
let api: Api;
const closedStreams: string[] = [];
const roots: HTMLElement[] = [];

beforeAll(async () => {
  webDir = await mkdtemp(join(tmpdir(), "yuniro-web-"));
  const read = (n: string) => readFile(join(repo, "fixtures/emails", `broken-sample.${n}`), "utf8");
  await writeFile(
    join(webDir, "sample.json"),
    JSON.stringify({
      html: await read("html"),
      subject: (await read("subject.txt")).trim(),
      preheader: (await read("preheader.txt")).trim(),
    }),
  );
  server = await startServer({
    root: repo,
    appConfig: "config/demo.app.json",
    webDir,
    overrides: { server: { port: 0 } },
    log: () => undefined,
  });
  api = createApi({
    fetch: nodeFetchFor(server.port),
    stream: nodeStreamFor(server.port, closedStreams),
  });
});

afterEach(() => {
  for (const r of roots.splice(0)) {
    render(null, r);
    r.remove();
  }
  window.location.hash = "";
});

afterAll(async () => {
  await server.close();
  await rm(webDir, { recursive: true, force: true });
});

function mount(hash = ""): HTMLElement {
  window.location.hash = hash;
  const root = document.createElement("div");
  document.body.append(root);
  roots.push(root);
  render(<App api={api} />, root);
  return root;
}

const click = (el: Element | null | undefined): void => (el as HTMLElement).click();
const type = (el: Element, value: string): void => {
  (el as HTMLTextAreaElement).value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
};
const rowIds = (root: HTMLElement): string[] =>
  [...root.querySelectorAll(".blockers li")].map((r) => r.getAttribute("data-finding") ?? "");
const verdictOf = (root: HTMLElement): string | null =>
  root.querySelector("[data-verdict]")?.getAttribute("data-verdict") ?? null;
const free = (root: HTMLElement): boolean =>
  ![...root.querySelectorAll("button")].some((b) => b.disabled);

describe("the broken sample, through the screens", () => {
  it("runs the whole flow: analyze, rank, fix, mark OK, flip to GO, export", async () => {
    const root = mount();

    // load the sample and analyze it
    click(root.querySelector("#sample"));
    await waitFor(
      () => (root.querySelector("#html") as HTMLTextAreaElement).value.includes("<html"),
      "the sample",
    );
    click(root.querySelector("#analyze"));
    await waitFor(() => verdictOf(root) === "no-go", "a final NO-GO", 8000);

    // the hash now names the analysis, so a reload keeps it
    const id = /id=([0-9a-f]{32})/.exec(window.location.hash)?.[1];
    expect(id).toBeDefined();

    // the screens show the server's ranking and nothing else
    const analysis = await api.get(id!);
    expect(rowIds(root)).toEqual(analysis.ranking.map((r) => r.findingId));
    expect(rowIds(root)).toEqual(analysis.verdict.openBlockers);
    expect(rowIds(root).length).toBeGreaterThan(3);

    // progress: links were checked (recorded results), the advisory stage is skipped, nothing failed
    expect(root.querySelector("[data-stage=links]")!.getAttribute("data-state")).toBe("done");
    expect(root.querySelector("[data-stage=llm]")!.getAttribute("data-state")).toBe("skipped");
    expect(root.querySelector("[data-stage=verdict]")!.getAttribute("data-state")).toBe("done");
    expect(root.textContent).toContain("Link checking: recorded");

    // the stream was closed when the run completed
    expect(closedStreams.some((u) => u.includes(id!))).toBe(true);

    // the preview is sandboxed and cannot load anything remote
    const frame = root.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("srcdoc")).toContain("default-src 'none'");

    // Fix: the first blocker that has a fix
    const before = rowIds(root).length;
    const fixable = [...root.querySelectorAll(".blockers li")].find((li) =>
      [...li.querySelectorAll("button")].some((b) => b.textContent === "Fix"),
    );
    expect(fixable).toBeDefined();
    const fixedId = fixable!.getAttribute("data-finding")!;
    click([...fixable!.querySelectorAll("button")].find((b) => b.textContent === "Fix"));
    await waitFor(
      () => !rowIds(root).includes(fixedId) && free(root),
      "the fixed blocker to leave the list",
    );
    expect(rowIds(root).length).toBeLessThan(before);

    // the applied page shows it, with exact before and after
    window.location.hash = `#/applied?id=${id}`;
    const applied = await waitFor(
      () => root.querySelector(".applied-list li"),
      "the applied change",
    );
    expect(applied.querySelectorAll("pre").length).toBe(2);
    expect((await api.get(id!)).appliedOrder.length).toBeGreaterThan(0);
    expect(root.textContent).toContain("There is no undo");

    // the review queue still has the rest
    window.location.hash = `#/queue?id=${id}`;
    await waitFor(() => root.querySelector("[aria-label='Review queue']"), "the queue");

    // Mark as OK, one blocker at a time, until the verdict flips (AC-7)
    window.location.hash = `#/?id=${id}`;
    await waitFor(() => root.querySelector(".blockers") && free(root), "the analyze page");
    let guard = 0;
    while (rowIds(root).length > 0 && guard++ < 40) {
      const row = root.querySelector(".blockers li")!;
      const first = row.getAttribute("data-finding")!;
      click([...row.querySelectorAll("button")].find((b) => b.textContent === "Mark as OK"));
      await waitFor(() => row.querySelector("textarea"), "the note box");
      type(row.querySelector("textarea")!, "Reviewed and accepted for this send");
      await waitFor(
        () => !(row.querySelector("form button") as HTMLButtonElement).disabled,
        "the save button",
      );
      row
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await waitFor(
        () => !rowIds(root).includes(first) && free(root),
        "the marked blocker to leave the list",
      );
    }
    expect(rowIds(root)).toEqual([]);
    await waitFor(() => verdictOf(root) === "go", "the verdict to flip to GO");
    expect(root.textContent).toContain("Marked OK");

    // the export shows the same verdict and the notes (AC-7), and is self-contained
    const exported = await nodeFetchFor(server.port)(api.exportUrl(id!));
    const page = await exported.text();
    expect(page).toContain(">GO<");
    expect(page).toContain("Reviewed and accepted for this send");
    expect(page).toContain("Applied changes");
    expect(page).not.toMatch(/<script|<link|src=["']https?:/i);

    // and it agrees with the raw data page's source (the same JSON)
    const final = await api.get(id!);
    expect(final.verdict.result).toBe("go");
    expect(final.overrides.length).toBeGreaterThan(0);
  }, 40000);

  it("shows the same numbers as the API for a second run (AC-8: one data source)", async () => {
    const root = mount();
    click(root.querySelector("#sample"));
    await waitFor(
      () => (root.querySelector("#html") as HTMLTextAreaElement).value.includes("<html"),
      "the sample",
    );
    click(root.querySelector("#analyze"));
    await waitFor(() => verdictOf(root) === "no-go", "a final NO-GO", 8000);
    const id = /id=([0-9a-f]{32})/.exec(window.location.hash)![1]!;
    const a = await api.get(id);
    const shown = [...root.querySelectorAll(".breakdown tbody tr")].map((tr) =>
      [...tr.querySelectorAll("td")].map((td) => td.textContent),
    );
    const expected = Object.entries(a.verdict.byCategory).map(([cat, c]) => [
      cat,
      String(c.pass),
      String(c.warn),
      String(c.fail),
    ]);
    expect(shown).toEqual(expected);
    expect(root.querySelector(".banner-detail")!.textContent).toContain(
      `${a.verdict.openBlockers.length} blocker`,
    );
  }, 20000);

  it("reloading a page keeps its analysis (the hash names it)", async () => {
    const first = mount();
    click(first.querySelector("#sample"));
    await waitFor(
      () => (first.querySelector("#html") as HTMLTextAreaElement).value.includes("<html"),
      "the sample",
    );
    click(first.querySelector("#analyze"));
    await waitFor(() => verdictOf(first) === "no-go", "a final NO-GO", 8000);
    const hash = window.location.hash;
    const second = mount(hash);
    await waitFor(() => verdictOf(second) === "no-go", "the reloaded verdict", 8000);
    expect(rowIds(second)).toEqual(rowIds(first));
  }, 20000);
});
