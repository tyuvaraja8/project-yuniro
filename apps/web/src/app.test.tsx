// @vitest-environment happy-dom
import { render } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import type { Analysis } from "@yuniro/engine";
import { App } from "./App.js";
import { ApiError, type Api, type Health, type PatchView, type StreamMessage } from "./api.js";
import { flush, makeAnalysis, makeFinding, makePatch, waitFor } from "./test-env.js";

const ID = "a".repeat(32);
const roots: HTMLElement[] = [];

afterEach(() => {
  for (const r of roots.splice(0)) {
    render(null, r);
    r.remove();
  }
  window.location.hash = "";
});

interface Fake {
  api: Api;
  calls: Array<[string, ...unknown[]]>;
  emit(m: StreamMessage): void;
  closed(): number;
  set(analysis: Analysis, patches?: PatchView[]): void;
}

function fake(
  initial: Analysis,
  patches: PatchView[] = [],
  health: Health = { version: "0.1.0", linkCheckMode: "off", storageMode: "memory" },
): Fake {
  let analysis = initial;
  let queue = patches;
  const calls: Fake["calls"] = [];
  let handler: ((m: StreamMessage) => void) | undefined;
  let closes = 0;
  const api: Api = {
    create: async (input) => {
      calls.push(["create", input]);
      return { id: ID };
    },
    get: async () => analysis,
    patches: async () => queue,
    setOverride: async (_id, findingId, note) => {
      calls.push(["setOverride", findingId, note]);
      return { verdict: analysis.verdict };
    },
    clearOverride: async (_id, findingId) => {
      calls.push(["clearOverride", findingId]);
      return { verdict: analysis.verdict };
    },
    apply: async (_id, ids) => {
      calls.push(["apply", ids]);
      return {
        applied: [],
        rejected: [],
        currentHtml: "",
        patches: [],
        findings: [],
        verdict: analysis.verdict,
      };
    },
    dismiss: async (_id, patchId) => {
      calls.push(["dismiss", patchId]);
      return queue[0]!;
    },
    health: async () => health,
    sample: async () => ({ html: "<p>sample</p>", subject: "Sub", preheader: "Pre" }),
    stream: (_url, onMessage) => {
      handler = onMessage;
      return () => {
        closes += 1;
      };
    },
    streamUrl: (id) => `/api/analyses/${id}/events`,
    exportUrl: (id) => `/api/analyses/${id}/export.html`,
  };
  return {
    api,
    calls,
    emit: (m) => handler?.(m),
    closed: () => closes,
    set: (a, p) => {
      analysis = a;
      if (p) queue = p;
    },
  };
}

function mount(api: Api, hash = `#/?id=${ID}`): HTMLElement {
  window.location.hash = hash;
  const root = document.createElement("div");
  document.body.append(root);
  roots.push(root);
  render(<App api={api} />, root);
  return root;
}

const text = (root: HTMLElement): string => root.textContent ?? "";
const buttons = (root: HTMLElement, label: string): HTMLButtonElement[] =>
  [...root.querySelectorAll("button")].filter((b) => (b.textContent ?? "").includes(label));
const type = (el: Element, value: string): void => {
  (el as HTMLTextAreaElement).value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
};

const twoBlockers = (): { analysis: Analysis; patches: PatchView[] } => {
  const a = makeFinding("a", { message: "First in document order", patchIds: [] });
  const b = makeFinding("b", { message: "Second in document order", patchIds: ["pb"] });
  const analysis = makeAnalysis({
    findings: [a, b, makeFinding("w", { severity: "warning", message: "A warning" })],
    verdict: {
      result: "no-go",
      openBlockers: ["b", "a"],
      byCategory: { link: { pass: 1, warn: 1, fail: 2 } },
    },
    ranking: [
      { findingId: "b", rank: 1, reason: "It is in the main button" },
      { findingId: "a", rank: 2, reason: "It appears near the top" },
    ],
  });
  return { analysis, patches: [makePatch("pb", "b")] };
};

describe("the analyze page", () => {
  it("starts with a plain empty state and asks for HTML when there is none", async () => {
    const f = fake(makeAnalysis());
    const root = mount(f.api, "");
    expect(text(root)).toContain("Paste a finished email");
    (root.querySelector("#analyze") as HTMLButtonElement).click();
    await waitFor(() => text(root).includes("Paste the email HTML to check."), "the paste prompt");
    expect(f.calls.filter((c) => c[0] === "create")).toEqual([]);
  });

  it("loads the broken sample into the form, and sends subject and preheader when analyzing", async () => {
    const f = fake(makeAnalysis());
    const root = mount(f.api, "");
    (root.querySelector("#sample") as HTMLButtonElement).click();
    await waitFor(
      () => (root.querySelector("#html") as HTMLTextAreaElement).value !== "",
      "the sample",
    );
    expect((root.querySelector("#subject") as HTMLInputElement).value).toBe("Sub");
    (root.querySelector("#analyze") as HTMLButtonElement).click();
    await waitFor(() => f.calls.some((c) => c[0] === "create"), "create call");
    expect(f.calls.find((c) => c[0] === "create")![1]).toEqual({
      html: "<p>sample</p>",
      subject: "Sub",
      preheader: "Pre",
    });
  });

  it("shows CHECKING, never a final GO, until the run has finished", async () => {
    const running = makeAnalysis({
      stages: {
        parse: { state: "done" },
        static: { state: "done" },
        links: { state: "running", progress: { done: 3, total: 10 } },
        llm: { state: "pending" },
        verdict: { state: "pending" },
      },
    });
    const f = fake(running);
    const root = mount(f.api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    expect(root.querySelector("[data-verdict]")!.getAttribute("data-verdict")).toBe("checking");
    expect(text(root)).toContain("CHECKING");
    expect(text(root)).not.toMatch(/\bGO\b/);
    expect(text(root)).toContain("3 of 10");

    f.set(makeAnalysis());
    f.emit({ id: 9, type: "complete", data: { elapsedMs: 5 } });
    await waitFor(() => root.querySelector("[data-verdict='go']"), "the final GO");
    expect(f.closed()).toBeGreaterThan(0); // the stream is closed once the run completes
  });

  it("labels a skipped link stage as 'link checking is off' and the advisory stage as skipped", async () => {
    const f = fake(makeAnalysis());
    const root = mount(f.api);
    await waitFor(() => text(root).includes("Link checking: off"), "the health footer");
    expect(root.querySelector("[data-stage=links]")!.textContent).toContain(
      "skipped (link checking is off)",
    );
    expect(root.querySelector("[data-stage=llm]")!.textContent).toContain("skipped");
    expect(root.querySelector("[data-stage=llm]")!.getAttribute("data-state")).toBe("skipped");
    expect(text(root)).not.toMatch(/failed/i);
  });

  it("lists blockers in the server's ranked order, not document order", async () => {
    const { analysis, patches } = twoBlockers();
    const f = fake(analysis, patches);
    const root = mount(f.api);
    const rows = await waitFor(() => {
      const r = [...root.querySelectorAll(".blockers li")];
      return r.length === 2 ? r : null;
    }, "two blockers");
    expect(rows.map((r) => r.getAttribute("data-finding"))).toEqual(["b", "a"]);
    expect(rows[0]!.textContent).toContain("#1");
    expect(rows[0]!.textContent).toContain("It is in the main button");
  });

  it("offers Fix only where a fix exists, and applies exactly that finding's patches", async () => {
    const { analysis, patches } = twoBlockers();
    analysis.findings[1]!.patchIds = ["pb"];
    const f = fake(analysis, patches);
    const root = mount(f.api);
    await waitFor(() => root.querySelectorAll(".blockers li").length === 2, "blockers");
    const [rowB, rowA] = [...root.querySelectorAll(".blockers li")] as HTMLElement[];
    expect(buttons(rowA!, "Fix")).toHaveLength(0);
    expect(rowA!.textContent).toContain("No automatic fix");
    buttons(rowB!, "Fix")[0]!.click();
    await waitFor(() => f.calls.some((c) => c[0] === "apply"), "apply call");
    expect(f.calls.find((c) => c[0] === "apply")![1]).toEqual(["pb"]);
  });

  it("requires a note before Mark as OK, and sends the trimmed note", async () => {
    const { analysis, patches } = twoBlockers();
    const f = fake(analysis, patches);
    const root = mount(f.api);
    await waitFor(() => root.querySelectorAll(".blockers li").length === 2, "blockers");
    const row = root.querySelector(".blockers li") as HTMLElement;
    buttons(row, "Mark as OK")[0]!.click();
    const save = await waitFor(() => buttons(row, "Save note and mark OK")[0], "the note form");
    expect(save.disabled).toBe(true);
    type(row.querySelector("textarea")!, "   ");
    await flush();
    expect(buttons(row, "Save note and mark OK")[0]!.disabled).toBe(true);
    type(row.querySelector("textarea")!, "  Approved by Sam  ");
    await waitFor(
      () => !buttons(row, "Save note and mark OK")[0]!.disabled,
      "the enabled save button",
    );
    row
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => f.calls.some((c) => c[0] === "setOverride"), "override call");
    expect(f.calls.find((c) => c[0] === "setOverride")!.slice(1)).toEqual(["b", "Approved by Sam"]);
  });

  it("shows overridden findings with their note and a way to clear the mark", async () => {
    const o = makeFinding("o", { status: "overridden" });
    const f = fake(
      makeAnalysis({ findings: [o], overrides: [{ findingId: "o", note: "Reviewed", at: "t" }] }),
    );
    const root = mount(f.api);
    await waitFor(() => text(root).includes("Marked OK (1)"), "the marked OK list");
    expect(text(root)).toContain("Note: Reviewed");
    buttons(root, "Clear the OK mark")[0]!.click();
    await waitFor(() => f.calls.some((c) => c[0] === "clearOverride"), "clear call");
  });

  it("makes an AI-suggested fix visibly different and previews it before applying", async () => {
    const finding = makeFinding("b", { patchIds: ["pa"] });
    const analysis = makeAnalysis({
      findings: [finding],
      verdict: { result: "no-go", openBlockers: ["b"], byCategory: {} },
      ranking: [{ findingId: "b", rank: 1, reason: "r" }],
    });
    const f = fake(analysis, [makePatch("pa", "b", { origin: "llm" })]);
    const root = mount(f.api);
    const review = await waitFor(() => buttons(root, "Review AI fix")[0], "the AI fix button");
    review.click();
    const apply = await waitFor(
      () => buttons(root, "Apply AI-suggested fix")[0],
      "the apply button",
    );
    expect(f.calls.some((c) => c[0] === "apply")).toBe(false);
    apply.click();
    await waitFor(() => f.calls.some((c) => c[0] === "apply"), "apply call");
  });

  it("keeps low-confidence warnings behind 'show more'", async () => {
    const analysis = makeAnalysis({
      findings: [
        makeFinding("hi", {
          severity: "warning",
          source: "llm",
          confidence: "high",
          message: "Sure thing",
        }),
        makeFinding("lo", {
          severity: "warning",
          source: "llm",
          confidence: "low",
          message: "Maybe thing",
        }),
      ],
    });
    const f = fake(analysis);
    const root = mount(f.api);
    await waitFor(() => text(root).includes("Sure thing"), "the confident warning");
    expect(text(root)).not.toContain("Maybe thing");
    buttons(root, "Show 1 more")[0]!.click();
    await waitFor(() => text(root).includes("Maybe thing"), "the low confidence warning");
  });

  it("renders the preview in a frame with no scripts and no remote loads", async () => {
    const f = fake(
      makeAnalysis({ currentHtml: '<p>Hi</p><img src="https://tracker.example.net/p.gif">' }),
    );
    const root = mount(f.api);
    const frame = await waitFor(() => root.querySelector("iframe"), "the preview frame");
    expect(frame.getAttribute("sandbox")).toBe("");
    const doc = frame.getAttribute("srcdoc") ?? "";
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain("img-src data:");
  });

  it("shows a plain error, not a blank page, when the server cannot be reached", async () => {
    const f = fake(makeAnalysis());
    f.api.get = async () => {
      throw new ApiError(404, { error: "not_found" });
    };
    const root = mount(f.api);
    const alert = await waitFor(() => root.querySelector("[role=alert]"), "the error");
    expect(alert.textContent).toContain("no longer exists");
  });
});

describe("the review queue and applied changes", () => {
  it("says so when there is no analysis yet", () => {
    const root = mount(fake(makeAnalysis()).api, "#/queue");
    expect(text(root)).toContain("Run a check first");
  });

  it("lists proposed fixes with before and after, and applies a selection, one fix, or dismisses", async () => {
    const { analysis } = twoBlockers();
    const patches = [makePatch("p1", "a"), makePatch("p2", "b", { risk: "medium" })];
    const f = fake(analysis, patches);
    const root = mount(f.api, `#/queue?id=${ID}`);
    const rows = await waitFor(() => {
      const r = [...root.querySelectorAll(".queue-row")];
      return r.length === 2 ? r : null;
    }, "two queue rows");
    expect(rows[0]!.querySelector("[aria-label=Before]")!.textContent).toBe("<p>");
    expect(rows[0]!.querySelector("[aria-label=After]")!.textContent).toBe("<div>");
    expect(rows[1]!.textContent).toContain("medium risk");
    expect(rows[1]!.textContent).toContain("Rule fix");

    (rows[1]!.querySelector("input[type=checkbox]") as HTMLInputElement).click();
    await waitFor(() => {
      const b = buttons(root, "Apply selection (1)")[0];
      return b && !b.disabled;
    }, "selection enabled");
    buttons(root, "Apply selection (1)")[0]!.click();
    await waitFor(() => f.calls.some((c) => c[0] === "apply"), "apply selection");
    expect(f.calls.find((c) => c[0] === "apply")![1]).toEqual(["p2"]);

    const dismiss = buttons(rows[0]!, "Dismiss")[0]!;
    await waitFor(() => !dismiss.disabled, "the buttons to be free again"); // they are disabled while a change is in flight
    dismiss.click();
    await waitFor(() => f.calls.some((c) => c[0] === "dismiss"), "dismiss call");
    expect(f.calls.find((c) => c[0] === "dismiss")![1]).toBe("p1");
  });

  it("says no fixes are waiting when the queue is empty", async () => {
    const root = mount(fake(makeAnalysis()).api, `#/queue?id=${ID}`);
    await waitFor(() => text(root).includes("No fixes are waiting."), "the empty queue");
  });

  it("shows applied changes in the order they were applied, says there is no undo, and shows the current HTML", async () => {
    const patches = [
      makePatch("p1", "a", { state: "applied", reason: "Add www" }),
      makePatch("p2", "b", { state: "applied", reason: "Add alt text" }),
    ];
    const analysis = makeAnalysis({ appliedOrder: ["p2", "p1"], currentHtml: "<main>now</main>" });
    const root = mount(fake(analysis, patches).api, `#/applied?id=${ID}`);
    const items = await waitFor(() => {
      const r = [...root.querySelectorAll(".applied-list li")];
      return r.length === 2 ? r : null;
    }, "two applied changes");
    expect(items.map((i) => i.getAttribute("data-patch"))).toEqual(["p2", "p1"]);
    expect(items[0]!.textContent).toContain("1. Add alt text");
    expect(text(root)).toContain("There is no undo");
    expect(text(root)).toContain("<main>now</main>");
    expect(root.textContent).not.toMatch(/\bundo\b.*button/i);
    expect(buttons(root, "Undo")).toHaveLength(0);
  });

  it("says nothing has been applied yet", async () => {
    const root = mount(fake(makeAnalysis()).api, `#/applied?id=${ID}`);
    await waitFor(
      () => text(root).includes("No fixes have been applied yet."),
      "the empty applied page",
    );
  });
});
