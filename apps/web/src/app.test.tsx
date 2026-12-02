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
  brandList = [{ id: "example-brand", isDefault: true }];
  demoList = [];
  profileList = [{ id: "sfmc", isDefault: true }];
  autoAnswer = { proposed: [], skipped: [] };
  guidedAnswer = () => ({ message: "not set" });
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
  fail(): void;
  closed(): number;
  set(analysis: Analysis, patches?: PatchView[]): void;
}

let guidedAnswer: (value: string) => PatchView | { message: string } = () => ({
  message: "not set",
});
let autoAnswer: {
  proposed: PatchView[];
  skipped: Array<{ findingId: string; ruleId: string; reason: string }>;
  record?: Array<{ name: string; value: string }>;
} = {
  proposed: [],
  skipped: [],
};
let profileList: Array<{ id: string; isDefault: boolean }> = [{ id: "sfmc", isDefault: true }];
let demoList: Array<{
  id: string;
  title: string;
  html: string;
  subject?: string;
  preheader?: string;
}> = [];
let brandList: Array<{ id: string; isDefault: boolean }> = [
  { id: "example-brand", isDefault: true },
];

function fake(
  initial: Analysis,
  patches: PatchView[] = [],
  health: Health = { version: "0.1.0", linkCheckMode: "off", storageMode: "memory", aiDemo: false },
): Fake {
  let analysis = initial;
  let queue = patches;
  const calls: Fake["calls"] = [];
  let handler: ((m: StreamMessage) => void) | undefined;
  let failHandler: (() => void) | undefined;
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
    brands: async () => brandList,
    profiles: async () => profileList,
    demoSamples: async () => demoList,
    autoFixes: async () => {
      calls.push(["autoFixes"]);
      return autoAnswer;
    },
    changePreheader: async (_id, value) => {
      calls.push(["changePreheader", value]);
      return { verdict: analysis.verdict };
    },
    changeSubject: async (_id, value) => {
      calls.push(["changeSubject", value]);
      return { verdict: analysis.verdict };
    },
    guidedFix: async (_id, findingId, value) => {
      calls.push(["guidedFix", findingId, value]);
      const answer = guidedAnswer(value);
      if ("message" in answer)
        throw new ApiError(400, {
          error: "invalid_input",
          fields: ["value"],
          message: answer.message,
        });
      return answer;
    },
    sample: async () => ({ html: "<p>sample</p>", subject: "Sub", preheader: "Pre" }),
    stream: (_url, onMessage, onError) => {
      handler = onMessage;
      failHandler = onError;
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
    fail: () => failHandler?.(),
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

  it("an address with an analysis the server no longer has loses its id, and the message stays", async () => {
    const f = fake(makeAnalysis());
    f.api.get = async () => {
      throw new ApiError(404, { error: "not_found" });
    };
    const root = mount(f.api);
    await waitFor(() => !window.location.hash.includes("id="), "the old id to leave the address");
    expect(root.querySelector("[role=alert]")?.textContent).toContain("no longer exists");
  });
});

describe("the summary", () => {
  it("shows the server's plain-English summary under the banner", async () => {
    const analysis = makeAnalysis({
      summary: {
        headline: "No blockers remain, so this email can go.",
        points: ["No link was checked."],
        notes: ["Check live rendering before you send."],
      },
    });
    const root = mount(fake(analysis).api);
    await waitFor(() => root.querySelector(".summary"), "the summary");
    expect(root.querySelector(".summary .send-notes")!.textContent).toContain(
      "Check live rendering",
    );
    expect(root.querySelector(".summary .headline")!.textContent).toBe(
      "No blockers remain, so this email can go.",
    );
    expect(root.querySelector(".summary li")!.textContent).toBe("No link was checked.");
  });

  it("shows nothing while the server has not written one yet", async () => {
    const root = mount(fake(makeAnalysis()).api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    expect(root.querySelector(".summary")).toBeNull();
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

describe("the banner and the session (review fixes)", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const runningGo = () =>
    makeAnalysis({
      stages: {
        parse: { state: "done" },
        static: { state: "done" },
        links: { state: "running", progress: { done: 1, total: 4 } },
        llm: { state: "pending" },
        verdict: { state: "pending" },
      },
    });
  const finalNoGo = () => {
    const { analysis } = twoBlockers();
    return analysis;
  };

  it("never shows a final verdict from data that was loaded before the run completed", async () => {
    const f = fake(runningGo());
    const root = mount(f.api);
    await waitFor(() => root.querySelector("[data-verdict='checking']"), "the checking banner");
    // the final data takes a moment to arrive
    const realGet = f.api.get;
    f.api.get = async (id) => {
      await sleep(150);
      return realGet(id);
    };
    f.set(finalNoGo());
    f.emit({ id: 9, type: "complete", data: { elapsedMs: 5 } });
    await sleep(60);
    // still the old data: the banner must not claim a final GO
    expect(root.querySelector("[data-verdict='go']")).toBeNull();
    expect(root.querySelector("[data-verdict='checking']")).not.toBeNull();
    await waitFor(() => root.querySelector("[data-verdict='no-go']"), "the final NO-GO");
  });

  it("does not present a plain GO when a stage failed", async () => {
    const analysis = makeAnalysis({
      stages: {
        parse: { state: "done" },
        static: { state: "done" },
        links: { state: "failed" },
        llm: { state: "skipped" },
        verdict: { state: "pending" },
      },
    });
    const root = mount(fake(analysis).api);
    const banner = await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    await waitFor(
      () => root.querySelector("[data-stage=links]")?.getAttribute("data-state") === "failed",
      "stages",
    );
    expect(banner.getAttribute("data-verdict")).toBe("incomplete");
    expect(text(root)).toMatch(/INCOMPLETE/);
    expect(root.querySelector("[data-verdict='go']")).toBeNull();
  });

  it("takes the blocker count from the server's list and shows no count of its own for warnings", async () => {
    const { analysis } = twoBlockers();
    const root = mount(fake(analysis).api);
    const banner = await waitFor(() => root.querySelector(".banner-detail"), "the banner detail");
    expect(banner.textContent).toContain("2 blockers");
    expect(banner.textContent).not.toMatch(/warning/);
  });

  it("opens the analysis named by the address when the address changes", async () => {
    const A = "a".repeat(32);
    const B = "b".repeat(32);
    const one = makeAnalysis({
      id: A,
      findings: [makeFinding("fa", { message: "In analysis A" })],
      verdict: { result: "no-go", openBlockers: ["fa"], byCategory: {} },
      ranking: [{ findingId: "fa", rank: 1, reason: "r" }],
    });
    const two = makeAnalysis({
      id: B,
      findings: [makeFinding("fb", { message: "In analysis B" })],
      verdict: { result: "no-go", openBlockers: ["fb"], byCategory: {} },
      ranking: [{ findingId: "fb", rank: 1, reason: "r" }],
    });
    const f = fake(one);
    f.api.get = async (id) => (id === B ? two : one);
    const root = mount(f.api, `#/?id=${A}`);
    await waitFor(() => text(root).includes("In analysis A"), "analysis A");
    window.location.hash = `#/?id=${B}`;
    await waitFor(
      () => text(root).includes("In analysis B"),
      "analysis B after the address changed",
    );
    expect(text(root)).not.toContain("In analysis A");
  });

  it("clearing the form also clears the analysis from the address", async () => {
    const f = fake(makeAnalysis());
    const root = mount(f.api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    (root.querySelector("details.input-panel") as HTMLDetailsElement).open = true;
    const clear = [...root.querySelectorAll("button")].find((b) => b.textContent === "Clear")!;
    clear.click();
    await waitFor(() => !window.location.hash.includes("id="), "the id to leave the address");
    await waitFor(() => !root.querySelector("[data-verdict]"), "the results to go");
  });

  it("applies a fix once even if the button is clicked twice in a row", async () => {
    const { analysis, patches } = twoBlockers();
    const f = fake(analysis, patches);
    const root = mount(f.api);
    await waitFor(() => root.querySelectorAll(".blockers li").length === 2, "blockers");
    const fix = buttons(root.querySelector(".blockers li") as HTMLElement, "Fix")[0]!;
    fix.click();
    fix.click();
    await waitFor(() => f.calls.some((c) => c[0] === "apply"), "apply call");
    await sleep(80);
    expect(f.calls.filter((c) => c[0] === "apply")).toHaveLength(1);
  });

  it("follows the newest Analyze when two creates finish out of order", async () => {
    const first = "1".repeat(32);
    const second = "2".repeat(32);
    const f = fake(makeAnalysis());
    let releaseFirst: (v: { id: string }) => void = () => undefined;
    let n = 0;
    f.api.create = () =>
      ++n === 1 ? new Promise((r) => (releaseFirst = r)) : Promise.resolve({ id: second });
    const seen: string[] = [];
    const realGet = f.api.get;
    f.api.get = async (id) => {
      seen.push(id);
      return realGet(id);
    };
    const root = mount(f.api, "");
    type(root.querySelector("#html")!, "<p>x</p>");
    await sleep(20);
    const analyze = root.querySelector("#analyze") as HTMLButtonElement;
    analyze.click();
    analyze.click();
    await waitFor(
      () => window.location.hash.includes(second),
      "the second analysis in the address",
    );
    releaseFirst({ id: first });
    await sleep(120);
    expect(window.location.hash).toContain(second);
    expect(seen).not.toContain(first);
  });

  it("drops the interrupted-connection notice when events start arriving again", async () => {
    const f = fake(runningGo());
    const root = mount(f.api);
    await waitFor(() => root.querySelector("[data-verdict='checking']"), "the banner");
    f.fail();
    await waitFor(() => text(root).includes("live connection was interrupted"), "the notice");
    f.emit({ id: 3, type: "stage", data: {} });
    await waitFor(
      () => !text(root).includes("live connection was interrupted"),
      "the notice to go",
    );
  });

  it("keeps the selection in the queue when applying fails", async () => {
    const { analysis } = twoBlockers();
    const patches = [makePatch("p1", "a")];
    const f = fake(analysis, patches);
    f.api.apply = async () => {
      throw new ApiError(409, { error: "patch_conflict" });
    };
    const root = mount(f.api, `#/queue?id=${ID}`);
    const box = await waitFor(
      () => root.querySelector("input[type=checkbox]") as HTMLInputElement | null,
      "the row",
    );
    box.click();
    await waitFor(() => buttons(root, "Apply selection (1)")[0], "selection");
    const b = buttons(root, "Apply selection (1)")[0]!;
    b.click();
    await waitFor(() => root.querySelector("[role=alert]"), "the error");
    await waitFor(() => !buttons(root, "Apply all")[0]!.disabled, "buttons free");
    expect(buttons(root, "Apply selection (1)")).toHaveLength(1);
  });
});

describe("AI notes (review fixes)", () => {
  it("offers no Mark as OK on an AI note, which cannot affect the verdict, and labels it", async () => {
    const note = makeFinding("n", {
      severity: "warning",
      source: "llm",
      confidence: "high",
      ruleId: "LLM-NOTE",
      message: "A model's observation",
    });
    const root = mount(fake(makeAnalysis({ findings: [note] })).api);
    const row = await waitFor(
      () => root.querySelector("[data-finding='n']") as HTMLElement | null,
      "the AI note",
    );
    expect(row.textContent).toContain("AI-suggested");
    expect(buttons(row, "Mark as OK")).toHaveLength(0);
  });

  it("does not collide when two summary points read the same", async () => {
    const analysis = makeAnalysis({
      summary: { headline: "h", points: ["Same line.", "Same line."], notes: [] },
    });
    const root = mount(fake(analysis).api);
    await waitFor(() => root.querySelector(".summary"), "the summary");
    expect(root.querySelectorAll(".summary li")).toHaveLength(2);
  });
});

describe("the brand picker", () => {
  const type2 = (el: Element, value: string): void => {
    (el as HTMLSelectElement).value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  it("is not shown when there is only one brand, and nothing about brands is sent", async () => {
    const f = fake(makeAnalysis());
    const root = mount(f.api, "");
    await flush(60);
    expect(root.querySelector("#brand")).toBeNull();
    type(root.querySelector("#html")!, "<p>x</p>");
    await flush();
    (root.querySelector("#analyze") as HTMLButtonElement).click();
    await waitFor(() => f.calls.some((c) => c[0] === "create"), "create call");
    expect(f.calls.find((c) => c[0] === "create")![1]).toEqual({ html: "<p>x</p>" });
  });

  it("is shown with several brands, starts on the default, and sends the chosen one", async () => {
    brandList = [
      { id: "example-brand", isDefault: true },
      { id: "example-strict", isDefault: false },
    ];
    const f = fake(makeAnalysis());
    const root = mount(f.api, "");
    const select = await waitFor(
      () => root.querySelector("#brand") as HTMLSelectElement | null,
      "the picker",
    );
    expect([...select.options].map((o) => o.value)).toEqual(["example-brand", "example-strict"]);
    expect(select.value).toBe("example-brand");
    expect(root.querySelector("label[for=brand], label")!.textContent).toBeDefined();
    type2(select, "example-strict");
    type(root.querySelector("#html")!, "<p>x</p>");
    await flush();
    (root.querySelector("#analyze") as HTMLButtonElement).click();
    await waitFor(() => f.calls.some((c) => c[0] === "create"), "create call");
    expect(f.calls.find((c) => c[0] === "create")![1]).toEqual({
      html: "<p>x</p>",
      brand: "example-strict",
    });
  });

  it("shows which brand an analysis used", async () => {
    const analysis = makeAnalysis({
      input: { html: "<p>x</p>", profile: "sfmc", llmEnabled: false, brand: "example-strict" },
    });
    const root = mount(fake(analysis).api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    expect(text(root)).toContain("Brand ruleset: example-strict");
  });
});

describe("the demo samples without the AI", () => {
  const sample = {
    id: "spring-sale",
    title: "Spring Sale",
    html: "<p>Spring</p>",
    subject: "Spring subject",
    preheader: "Spring preheader",
  };

  it("offers the samples under a plain 'demo samples' heading, with no AI wording", async () => {
    demoList = [sample];
    const root = mount(fake(makeAnalysis()).api, "");
    const button = await waitFor(
      () => root.querySelector("[data-demo-sample='spring-sale']") as HTMLButtonElement | null,
      "the sample button",
    );
    const box = root.querySelector(".demo-samples") as HTMLElement;
    expect(box.textContent).toMatch(/demo sample/i);
    expect(box.textContent).not.toMatch(/\bAI\b/);
    button.click();
    await flush();
    expect((root.querySelector("#html") as HTMLTextAreaElement).value).toBe(sample.html);
    expect((root.querySelector("#subject") as HTMLInputElement).value).toBe(sample.subject);
  });
});

describe("the AI demo", () => {
  const sample = {
    id: "spring-sale",
    title: "Spring Sale",
    html: "<p>Spring</p>%%[ SET @a = 1 ]%%",
    subject: "Spring subject",
    preheader: "Spring preheader",
  };
  const explained = (over: Partial<Analysis> = {}) =>
    makeAnalysis({
      currentHtml: sample.html,
      explanations: [
        {
          id: "e1",
          source: "llm",
          span: { start: 13, end: 31 },
          text: "Sets a number to one.",
        },
      ],
      ...over,
    });

  it("shows no demo controls when the server is not in demo mode", async () => {
    const root = mount(fake(makeAnalysis()).api, "");
    await flush(60);
    expect(root.querySelector(".demo-samples")).toBeNull();
    expect(text(root)).not.toMatch(/AI demo/i);
  });

  it("offers each shipped sample, and loading one fills the whole form exactly", async () => {
    demoList = [sample];
    const f = fake(makeAnalysis(), [], {
      version: "0.1.0",
      linkCheckMode: "off",
      storageMode: "memory",
      aiDemo: true,
    });
    const root = mount(f.api, "");
    const button = await waitFor(
      () => root.querySelector("[data-demo-sample='spring-sale']") as HTMLButtonElement | null,
      "the demo sample button",
    );
    expect(button.textContent).toContain("Spring Sale");
    expect(text(root)).toMatch(/AI demo/i);
    button.click();
    await flush();
    expect((root.querySelector("#html") as HTMLTextAreaElement).value).toBe(sample.html);
    expect((root.querySelector("#subject") as HTMLInputElement).value).toBe(sample.subject);
    expect((root.querySelector("#preheader") as HTMLInputElement).value).toBe(sample.preheader);
    (root.querySelector("#analyze") as HTMLButtonElement).click();
    await waitFor(() => f.calls.some((c) => c[0] === "create"), "create call");
    expect(f.calls.find((c) => c[0] === "create")![1]).toEqual({
      html: sample.html,
      subject: sample.subject,
      preheader: sample.preheader,
    });
  });

  it("shows the AMPscript explanations with the code they explain, labeled AI-suggested", async () => {
    const root = mount(fake(explained()).api);
    const section = await waitFor(() => root.querySelector(".explanations"), "explanations");
    expect(section.textContent).toContain("%%[ SET @a = 1 ]%%");
    expect(section.textContent).toContain("Sets a number to one.");
    expect(section.textContent).toMatch(/AI-suggested/);
    expect(section.textContent).toMatch(/do(es)? not (change|affect) the verdict/i);
  });

  it("shows no explanations section when there are none", async () => {
    const root = mount(fake(makeAnalysis()).api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    expect(root.querySelector(".explanations")).toBeNull();
  });

  it("drops an explanation whose span no longer matches the email text", async () => {
    const root = mount(
      fake(explained({ currentHtml: "<p>edited, so the old positions are wrong</p>" })).api,
    );
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    expect(root.querySelector(".explanations")).toBeNull();
  });

  it("renders the explanation text as plain text, never as markup", async () => {
    const a = explained({
      explanations: [
        {
          id: "e2",
          source: "llm",
          span: { start: 13, end: 31 },
          text: "<img src=x onerror=alert(1)>",
        },
      ],
    });
    const root = mount(fake(a).api);
    const section = await waitFor(() => root.querySelector(".explanations"), "explanations");
    expect(section.querySelector("img")).toBeNull();
    expect(section.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});

describe("guided fixes: Fix with your value", () => {
  const offer = (findingId: string, kind: "url" | "alt" = "url") => ({
    findingId,
    ruleId: kind === "url" ? "LINK-003" : "IMG-001",
    kind,
    label: kind === "url" ? "Web address for this link" : "Describe what the image shows",
    hint: kind === "url" ? "Starts with https://www." : "A short phrase",
  });
  const scenario = () => {
    const a = makeFinding("a", { message: "Empty link" });
    const b = makeFinding("b", { message: "Other blocker", ruleId: "TOK-001" });
    return makeAnalysis({
      findings: [a, b],
      guided: [offer("a")],
      verdict: { result: "no-go", openBlockers: ["a", "b"], byCategory: {} },
      ranking: [
        { findingId: "a", rank: 1, reason: "r" },
        { findingId: "b", rank: 2, reason: "r" },
      ],
    });
  };
  const rowOf = (root: HTMLElement, id: string) =>
    root.querySelector(`[data-finding='${id}']`) as HTMLElement;

  it("shows the button only on a finding the server offered a form for", async () => {
    const root = mount(fake(scenario()).api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    expect(buttons(rowOf(root, "a"), "Fix with your value")).toHaveLength(1);
    expect(buttons(rowOf(root, "b"), "Fix with your value")).toHaveLength(0);
    expect(rowOf(root, "a").textContent).not.toContain("No automatic fix");
  });

  it("opens a form with the label and hint; Preview stays disabled until something is typed", async () => {
    const root = mount(fake(scenario()).api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    buttons(rowOf(root, "a"), "Fix with your value")[0]!.click();
    const row = await waitFor(
      () => rowOf(root, "a").querySelector(".guided-form") as HTMLElement | null,
      "form",
    );
    expect(row.textContent).toContain("Web address for this link");
    expect(row.textContent).toContain("Starts with https://www.");
    expect(buttons(row, "Preview")[0]!.disabled).toBe(true);
    type(row.querySelector("input")!, "https://www.example.com/sale");
    await flush();
    expect(buttons(row, "Preview")[0]!.disabled).toBe(false);
  });

  it("previews exactly what will change, then applies that patch and nothing else", async () => {
    guidedAnswer = (value) =>
      makePatch("g-1", "a", {
        replacement: `href="${value}"`,
        preview: { before: 'href=""', after: `href="${value}"` },
        reason: "Use the address you typed for this link.",
      });
    const f = fake(scenario());
    const root = mount(f.api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    buttons(rowOf(root, "a"), "Fix with your value")[0]!.click();
    const form = await waitFor(
      () => rowOf(root, "a").querySelector(".guided-form") as HTMLElement | null,
      "form",
    );
    type(form.querySelector("input")!, "  https://www.example.com/sale  ");
    await flush();
    buttons(form, "Preview")[0]!.click();
    await waitFor(() => rowOf(root, "a").querySelector(".guided-preview"), "the preview");
    expect(f.calls.find((c) => c[0] === "guidedFix")).toEqual([
      "guidedFix",
      "a",
      "https://www.example.com/sale",
    ]);
    const preview = rowOf(root, "a").querySelector(".guided-preview") as HTMLElement;
    expect(preview.textContent).toContain('href=""');
    expect(preview.textContent).toContain('href="https://www.example.com/sale"');
    expect(f.calls.some((c) => c[0] === "apply")).toBe(false); // nothing applied by previewing
    buttons(preview, "Apply")[0]!.click();
    await waitFor(() => f.calls.some((c) => c[0] === "apply"), "apply call");
    expect(f.calls.find((c) => c[0] === "apply")).toEqual(["apply", ["g-1"]]);
  });

  it("shows the server's reason next to the box when the value is refused, and keeps what was typed", async () => {
    guidedAnswer = () => ({ message: "The address must start with https://." });
    const f = fake(scenario());
    const root = mount(f.api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    buttons(rowOf(root, "a"), "Fix with your value")[0]!.click();
    const form = await waitFor(
      () => rowOf(root, "a").querySelector(".guided-form") as HTMLElement | null,
      "form",
    );
    type(form.querySelector("input")!, "www.example.com");
    await flush();
    buttons(form, "Preview")[0]!.click();
    const alert = await waitFor(() => form.querySelector("[role=alert]"), "the reason");
    expect(alert.textContent).toBe("The address must start with https://.");
    expect((form.querySelector("input") as HTMLInputElement).value).toBe("www.example.com");
    expect(rowOf(root, "a").querySelector(".guided-preview")).toBeNull();
    expect(f.calls.some((c) => c[0] === "apply")).toBe(false);
  });

  it("lets the person change the value after a preview, and cancel the form", async () => {
    guidedAnswer = (value) => makePatch("g-" + value.length, "a");
    const root = mount(fake(scenario()).api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    buttons(rowOf(root, "a"), "Fix with your value")[0]!.click();
    const form = await waitFor(
      () => rowOf(root, "a").querySelector(".guided-form") as HTMLElement | null,
      "form",
    );
    type(form.querySelector("input")!, "https://www.example.com/a");
    await flush();
    buttons(form, "Preview")[0]!.click();
    await waitFor(() => rowOf(root, "a").querySelector(".guided-preview"), "the preview");
    buttons(rowOf(root, "a"), "Change value")[0]!.click();
    await waitFor(() => !rowOf(root, "a").querySelector(".guided-preview"), "preview gone");
    buttons(rowOf(root, "a"), "Cancel")[0]!.click();
    await waitFor(() => !rowOf(root, "a").querySelector(".guided-form"), "form gone");
    expect(buttons(rowOf(root, "a"), "Fix with your value")).toHaveLength(1);
  });

  it("uses the image wording for an alt-text offer", async () => {
    const a = makeFinding("a", { ruleId: "IMG-001", category: "image", message: "No alt" });
    const root = mount(
      fake(
        makeAnalysis({
          findings: [a],
          guided: [offer("a", "alt")],
          verdict: { result: "no-go", openBlockers: ["a"], byCategory: {} },
          ranking: [{ findingId: "a", rank: 1, reason: "r" }],
        }),
      ).api,
    );
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    buttons(rowOf(root, "a"), "Fix with your value")[0]!.click();
    const form = await waitFor(
      () => rowOf(root, "a").querySelector(".guided-form") as HTMLElement | null,
      "form",
    );
    expect(form.textContent).toContain("Describe what the image shows");
  });
});

describe("guided fixes: the subject line", () => {
  const SUBJECT = "An extremely long subject line that goes well past what an inbox shows";
  const subjectScenario = () =>
    makeAnalysis({
      input: { html: "<p>Hello</p>", profile: "sfmc", llmEnabled: false, subject: SUBJECT },
      findings: [
        makeFinding("s", { ruleId: "SUBJ-002", category: "subject", message: "Subject too long" }),
      ],
      guided: [
        {
          findingId: "s",
          ruleId: "SUBJ-002",
          kind: "subject",
          label: "New subject line",
          hint: "About 50 characters",
        },
      ],
      verdict: { result: "no-go", openBlockers: ["s"], byCategory: {} },
      ranking: [{ findingId: "s", rank: 1, reason: "r" }],
    });

  it("previews the old and new subject on the page, then applies through the subject call only", async () => {
    const f = fake(subjectScenario());
    const root = mount(f.api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    const row = root.querySelector("[data-finding='s']") as HTMLElement;
    buttons(row, "Fix with your value")[0]!.click();
    const form = await waitFor(
      () => row.querySelector(".guided-form") as HTMLElement | null,
      "form",
    );
    type(form.querySelector("input")!, "  Spring savings are here  ");
    await flush();
    buttons(form, "Preview")[0]!.click();
    const preview = await waitFor(
      () => row.querySelector(".guided-preview") as HTMLElement | null,
      "preview",
    );
    expect(preview.textContent).toContain(SUBJECT);
    expect(preview.textContent).toContain("Spring savings are here");
    expect(f.calls.some((c) => c[0] === "guidedFix")).toBe(false); // the subject is not an HTML patch
    buttons(preview, "Apply")[0]!.click();
    await waitFor(() => f.calls.some((c) => c[0] === "changeSubject"), "subject call");
    expect(f.calls.find((c) => c[0] === "changeSubject")).toEqual([
      "changeSubject",
      "Spring savings are here",
    ]);
  });

  it("refuses an empty value without calling the server", async () => {
    const f = fake(subjectScenario());
    const root = mount(f.api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    const row = root.querySelector("[data-finding='s']") as HTMLElement;
    buttons(row, "Fix with your value")[0]!.click();
    const form = await waitFor(
      () => row.querySelector(".guided-form") as HTMLElement | null,
      "form",
    );
    expect(buttons(form, "Preview")[0]!.disabled).toBe(true);
  });

  it("lists subject changes on the Applied changes page, with before and after", async () => {
    const analysis = makeAnalysis({
      inputChanges: [
        {
          field: "subject",
          before: SUBJECT,
          after: "Spring savings",
          at: "2026-12-02T00:00:00.000Z",
        },
      ],
    });
    const root = mount(fake(analysis).api, `#/applied?id=${ID}`);
    const section = await waitFor(
      () => root.querySelector(".input-changes") as HTMLElement | null,
      "the list",
    );
    expect(section.textContent).toContain("Subject line");
    expect(section.textContent).toContain(SUBJECT);
    expect(section.textContent).toContain("Spring savings");
  });
});

describe("guided fixes: wording per kind", () => {
  const withOffer = (kind: "text" | "fallback", source: "llm" | "rule") => {
    const f = makeFinding("a", {
      source,
      ...(source === "llm"
        ? { confidence: "medium" as const, ruleId: "LLM-NOTE", severity: "warning" as const }
        : { ruleId: "TOK-001" }),
    });
    return makeAnalysis({
      findings: [f],
      guided: [
        {
          findingId: "a",
          ruleId: f.ruleId,
          kind,
          label: "Your replacement wording",
          hint: "Plain text",
        },
      ],
      verdict:
        source === "rule"
          ? { result: "no-go", openBlockers: ["a"], byCategory: {} }
          : { result: "go", openBlockers: [], byCategory: {} },
      ranking: source === "rule" ? [{ findingId: "a", rank: 1, reason: "r" }] : [],
    });
  };

  it("calls the AI-text form 'Edit this text', and keeps the AI badge on the finding", async () => {
    const root = mount(fake(withOffer("text", "llm")).api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    const row = root.querySelector("[data-finding='a']") as HTMLElement;
    expect(buttons(row, "Edit this text")).toHaveLength(1);
    expect(buttons(row, "Fix with your value")).toHaveLength(0);
    expect(row.textContent).toContain("AI-suggested");
    expect(buttons(row, "Mark as OK")).toHaveLength(0); // an AI note is not something a person marks OK
  });

  it("keeps 'Fix with your value' for a fallback on a personalization finding", async () => {
    const root = mount(fake(withOffer("fallback", "rule")).api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    const row = root.querySelector("[data-finding='a']") as HTMLElement;
    expect(buttons(row, "Fix with your value")).toHaveLength(1);
  });
});

describe("Auto fixes", () => {
  const scenario = (withProposal = false) => {
    const a = makeFinding("a", { message: "Staging link" });
    const b = makeFinding("b", { message: "Other blocker", ruleId: "TOK-001" });
    const offer = {
      findingId: "a",
      ruleId: "LINK-005",
      kind: "url" as const,
      label: "Web address for this link",
      hint: "Starts with https://www.",
      ...(withProposal ? { proposed: "g-1" } : {}),
    };
    return makeAnalysis({
      findings: [a, b],
      guided: [offer],
      verdict: { result: "no-go", openBlockers: ["a", "b"], byCategory: {} },
      ranking: [
        { findingId: "a", rank: 1, reason: "r" },
        { findingId: "b", rank: 2, reason: "r" },
      ],
    });
  };
  const suggestion = makePatch("g-1", "a", {
    reason:
      "Suggested: Use the address you typed for this link. (https://www.example.com/p) Check it before applying.",
    risk: "medium",
    preview: {
      before: 'href="https://staging.example.com/p"',
      after: 'href="https://www.example.com/p"',
    },
  });

  it("shows the button only when something can be suggested, and says how many findings it covers", async () => {
    const none = mount(fake(makeAnalysis()).api);
    await waitFor(() => none.querySelector("[data-verdict]"), "the banner");
    expect(buttons(none, "Auto fixes")).toHaveLength(0);
    const root = mount(fake(scenario()).api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    expect(buttons(root, "Auto fixes")).toHaveLength(1);
  });

  it("asks the server once, applies nothing, and reports how many were suggested and how many are left", async () => {
    autoAnswer = {
      proposed: [suggestion],
      skipped: [
        {
          findingId: "b",
          ruleId: "TOK-001",
          reason: "There is no safe default for this one: a person has to type the value.",
        },
      ],
    };
    const f = fake(scenario());
    const root = mount(f.api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    buttons(root, "Auto fixes")[0]!.click();
    const note = await waitFor(
      () => root.querySelector("p.notice") as HTMLElement | null,
      "the notice",
    );
    expect(f.calls.filter((c) => c[0] === "autoFixes")).toHaveLength(1);
    expect(f.calls.some((c) => c[0] === "apply")).toBe(false);
    expect(note.textContent).toMatch(/1 suggested/i);
    expect(note.textContent).toMatch(/1 .*left for you/i);
  });

  it("lists the sample record the default values came from, and offers a way to the review queue", async () => {
    autoAnswer = {
      proposed: [suggestion],
      skipped: [],
      record: [{ name: "FirstName", value: "there" }],
    };
    const f = fake(scenario(), [suggestion]);
    const root = mount(f.api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    expect(root.querySelector(".sample-record")).toBeNull();
    buttons(root, "Auto fixes")[0]!.click();
    const panel = await waitFor(
      () => root.querySelector(".sample-record") as HTMLElement | null,
      "the record panel",
    );
    expect(panel.textContent).toContain("FirstName");
    expect(panel.textContent).toContain("there");
    await waitFor(() => buttons(root, "Review all fixes")[0], "the review button");
  });

  it("a row with a suggestion shows it as a previewed fix with Fix, and still lets the person use their own value", async () => {
    const f = fake(scenario(true), [suggestion]);
    const root = mount(f.api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    const row = root.querySelector("[data-finding='a']") as HTMLElement;
    expect(row.textContent).toContain('href="https://www.example.com/p"');
    expect(row.textContent).toMatch(/medium risk/);
    expect(buttons(row, "Use my own value")).toHaveLength(1);
    expect(buttons(row, "Fix with your value")).toHaveLength(0);
    buttons(row, "Fix")
      .find((b) => b.textContent === "Fix")!
      .click();
    await waitFor(() => f.calls.some((c) => c[0] === "apply"), "apply");
    expect(f.calls.find((c) => c[0] === "apply")).toEqual(["apply", ["g-1"]]);
  });
});

describe("the AI rundown", () => {
  const withRundown = (text: string) =>
    makeAnalysis({
      summary: {
        headline: "2 blockers must be fixed or marked OK before this email can go.",
        points: [],
        notes: [],
      },
      rundown: { text, source: "llm" },
    });

  it("shows the rundown under the summary, labeled AI-suggested, with a reminder it is not the verdict", async () => {
    const root = mount(fake(withRundown("Fix the staging link first, then the alt text.")).api);
    const box = await waitFor(
      () => root.querySelector(".rundown") as HTMLElement | null,
      "the rundown",
    );
    expect(box.textContent).toContain("Fix the staging link first, then the alt text.");
    expect(box.textContent).toMatch(/AI-suggested/);
    expect(box.textContent).toMatch(
      /does not (change|affect) the verdict|not part of the verdict/i,
    );
  });

  it("is absent when there is none", async () => {
    const root = mount(
      fake(
        makeAnalysis({
          summary: { headline: "No blockers remain, so this email can go.", points: [], notes: [] },
        }),
      ).api,
    );
    await waitFor(() => root.querySelector(".summary"), "the summary");
    expect(root.querySelector(".rundown")).toBeNull();
  });

  it("renders markup in the text as plain words", async () => {
    const root = mount(fake(withRundown("Fix <img src=x onerror=alert(1)> now")).api);
    const box = await waitFor(
      () => root.querySelector(".rundown") as HTMLElement | null,
      "the rundown",
    );
    expect(box.querySelector("img")).toBeNull();
    expect(box.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});

describe("the platform picker", () => {
  const change = (el: Element, value: string): void => {
    (el as HTMLSelectElement).value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  it("is a fixed, disabled label while SFMC is the only platform, and nothing about it is sent", async () => {
    const f = fake(makeAnalysis());
    const root = mount(f.api, "");
    await flush(60);
    const select = root.querySelector("#profile") as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    type(root.querySelector("#html")!, "<p>x</p>");
    await flush();
    (root.querySelector("#analyze") as HTMLButtonElement).click();
    await waitFor(() => f.calls.some((c) => c[0] === "create"), "create call");
    expect(f.calls.find((c) => c[0] === "create")![1]).toEqual({ html: "<p>x</p>" });
  });

  it("lists every platform when there are several, starts on the default, and sends the chosen one", async () => {
    profileList = [
      { id: "generic", isDefault: false },
      { id: "sfmc", isDefault: true },
    ];
    const f = fake(makeAnalysis());
    const root = mount(f.api, "");
    const select = await waitFor(() => {
      const el = root.querySelector("#profile") as HTMLSelectElement | null;
      return el && !el.disabled ? el : null;
    }, "the picker");
    expect([...select.options].map((o) => o.value)).toEqual(["generic", "sfmc"]);
    expect(select.value).toBe("sfmc");
    change(select, "generic");
    type(root.querySelector("#html")!, "<p>x</p>");
    await flush();
    (root.querySelector("#analyze") as HTMLButtonElement).click();
    await waitFor(() => f.calls.some((c) => c[0] === "create"), "create call");
    expect(f.calls.find((c) => c[0] === "create")![1]).toEqual({
      html: "<p>x</p>",
      profile: "generic",
    });
  });

  it("shows which platform an analysis used", async () => {
    const root = mount(
      fake(
        makeAnalysis({
          input: { html: "<p>x</p>", profile: "generic", llmEnabled: false },
        }),
      ).api,
    );
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    expect(root.textContent).toContain("Platform: generic");
  });
});

describe("the preheader form and the field suggestions", () => {
  const LONG =
    "A very long preview line that keeps going and going and going well past the limit here";
  const scenario = (suggested?: string) =>
    makeAnalysis({
      input: { html: "<p>Hello</p>", profile: "sfmc", llmEnabled: false, preheader: LONG },
      findings: [
        makeFinding("p", {
          ruleId: "PRE-001",
          category: "preheader",
          severity: "warning",
          message: "Preheader too long",
        }),
      ],
      guided: [
        {
          findingId: "p",
          ruleId: "PRE-001",
          kind: "preheader",
          label: "New preheader",
          hint: "The preview line",
          ...(suggested ? { suggested } : {}),
        },
      ],
      verdict: { result: "go", openBlockers: [], byCategory: {} },
    });

  it("prefills the suggestion, previews old and new on the page, and applies through the preheader call only", async () => {
    const f = fake(scenario("A shorter preview line"));
    const root = mount(f.api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    const row = root.querySelector("[data-finding='p']") as HTMLElement;
    buttons(row, "Fix with your value")[0]!.click();
    const form = await waitFor(
      () => row.querySelector(".guided-form") as HTMLElement | null,
      "form",
    );
    expect((form.querySelector("input") as HTMLInputElement).value).toBe("A shorter preview line");
    expect(form.textContent).toMatch(/suggested/i);
    buttons(form, "Preview")[0]!.click();
    const preview = await waitFor(
      () => row.querySelector(".guided-preview") as HTMLElement | null,
      "preview",
    );
    expect(preview.textContent).toContain(LONG);
    expect(preview.textContent).toContain("A shorter preview line");
    expect(f.calls.some((c) => c[0] === "guidedFix")).toBe(false);
    buttons(preview, "Apply")[0]!.click();
    await waitFor(() => f.calls.some((c) => c[0] === "changePreheader"), "preheader call");
    expect(f.calls.find((c) => c[0] === "changePreheader")).toEqual([
      "changePreheader",
      "A shorter preview line",
    ]);
    expect(f.calls.some((c) => c[0] === "changeSubject")).toBe(false);
  });

  it("starts empty when there is no suggestion", async () => {
    const root = mount(fake(scenario()).api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    const row = root.querySelector("[data-finding='p']") as HTMLElement;
    buttons(row, "Fix with your value")[0]!.click();
    const form = await waitFor(
      () => row.querySelector(".guided-form") as HTMLElement | null,
      "form",
    );
    expect((form.querySelector("input") as HTMLInputElement).value).toBe("");
    expect(buttons(form, "Preview")[0]!.disabled).toBe(true);
  });

  it("the Applied changes page labels each change with the field it changed", async () => {
    const analysis = makeAnalysis({
      inputChanges: [
        {
          field: "subject",
          before: "OLD SUBJECT",
          after: "New subject",
          at: "2026-12-02T00:00:00.000Z",
        },
        {
          field: "preheader",
          before: "Old preview",
          after: "New preview",
          at: "2026-12-02T00:01:00.000Z",
        },
      ],
    });
    const root = mount(fake(analysis).api, `#/applied?id=${ID}`);
    const section = await waitFor(
      () => root.querySelector(".input-changes") as HTMLElement | null,
      "the list",
    );
    expect(section.textContent).toContain("Subject line changed");
    expect(section.textContent).toContain("Preheader changed");
    expect(section.textContent).toContain("Old preview");
    expect(section.textContent).toContain("New preview");
  });

  it("Auto fixes is not offered when the only offers are the subject and preheader forms", async () => {
    const root = mount(fake(scenario("A shorter preview line")).api);
    await waitFor(() => root.querySelector("[data-verdict]"), "the banner");
    expect(buttons(root, "Auto fixes")).toHaveLength(0);
  });
});

describe("uploading an HTML file", () => {
  const choose = (root: HTMLElement, file: File): void => {
    const input = root.querySelector("#html-file") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const open = (root: HTMLElement): void => {
    (root.querySelector("details.input-panel") as HTMLDetailsElement).open = true;
  };

  it("fills the HTML box from the file, names it, and sends nothing until Analyze", async () => {
    const f = fake(makeAnalysis());
    const root = mount(f.api, "#/");
    open(root);
    choose(root, new File(["<html><body><p>From a file</p></body></html>"], "campaign.html"));
    const box = root.querySelector("#html") as HTMLTextAreaElement;
    await waitFor(() => box.value.includes("From a file"), "the file text in the box");
    expect(root.textContent).toContain("Loaded campaign.html");
    expect(f.calls.some((c) => c[0] === "create")).toBe(false);
  });

  it("refuses a file that is too large, or that is not HTML, with a reason", async () => {
    const f = fake(makeAnalysis());
    const root = mount(f.api, "#/");
    open(root);
    choose(root, new File(["<p>" + "x".repeat(2 * 1024 * 1024 + 10)], "huge.html"));
    const alert = await waitFor(() => root.querySelector("[role=alert]"), "the size error");
    expect(alert.textContent).toContain("2 MB");
    choose(root, new File(["just words"], "notes.txt"));
    await waitFor(
      () =>
        (root.querySelector("[role=alert]")?.textContent ?? "").includes("does not look like HTML"),
      "the type error",
    );
    expect((root.querySelector("#html") as HTMLTextAreaElement).value).toBe("");
  });
});
