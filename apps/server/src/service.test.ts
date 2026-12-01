import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  analyze,
  BrandConfigSchema,
  linkRequestsFor,
  parse,
  sfmcProfile,
  type LinkResult,
  type StreamEvent,
} from "@yuniro/engine";
import { createRecordedChecker, createOffChecker, type LinkChecker } from "@yuniro/engine/network";
import { ServiceError, createAnalysisService } from "./service.js";
import { createMemoryStorage } from "./storage/memory.js";

const root = new URL("../../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
const brand = BrandConfigSchema.parse(JSON.parse(read("config/brands/example-brand.json")));
const html = read("fixtures/emails/broken-sample.html");
const subject = read("fixtures/emails/broken-sample.subject.txt").trim();
const preheader = read("fixtures/emails/broken-sample.preheader.txt").trim();
const recorded = JSON.parse(read("fixtures/emails/broken-sample.links.json")) as LinkResult[];
const cleanHtml = read("fixtures/emails/clean-01-www-links.html");

let n = 0;
function make(checker: LinkChecker = createRecordedChecker(recorded)) {
  const storage = createMemoryStorage({ ttlMs: 3_600_000 });
  const service = createAnalysisService({
    storage,
    checker,
    brand,
    newId: () => (++n).toString(16).padStart(32, "0"),
  });
  return { service, storage };
}
const req = { html, subject, preheader, profile: "sfmc" as const, llm: false };

type RunRequest = {
  html: string;
  subject?: string;
  preheader?: string;
  profile: "sfmc";
  llm: boolean;
};
async function run(checker?: LinkChecker, r: RunRequest = req) {
  const { service } = make(checker);
  const { id, done } = await service.create(r);
  await done;
  const events = (await service.events(id, 0)).map((e) => e.event);
  return { service, id, events, analysis: await service.get(id) };
}

const types = (events: StreamEvent[]) => events.map((e) => e.type);
const failure = async (p: Promise<unknown>): Promise<ServiceError> => {
  try {
    await p;
  } catch (e) {
    return e as ServiceError;
  }
  throw new Error("expected a ServiceError");
};

describe("analysis pipeline and events", () => {
  it("runs parse, static, links, advisory and verdict, then completes", async () => {
    const { events, analysis } = await run();
    expect(events[0]).toMatchObject({ type: "stage", data: { name: "parse", state: "running" } });
    expect(events.at(-1)?.type).toBe("complete");
    const stageDone = events.flatMap((e) =>
      e.type === "stage" && e.data.state === "done" ? [e.data.name] : [],
    );
    expect(stageDone).toEqual(expect.arrayContaining(["parse", "static", "links", "verdict"]));
    expect(analysis!.stages.llm.state).toBe("skipped");
    expect(analysis!.stages.verdict.state).toBe("done");
  });

  it("sends static findings before any link result, and a verdict event with them", async () => {
    const { events } = await run();
    const t = types(events);
    expect(t.indexOf("findings")).toBeGreaterThan(-1);
    expect(t.indexOf("findings")).toBeLessThan(t.indexOf("link"));
    expect(t.indexOf("verdict")).toBeLessThan(t.indexOf("link"));
  });

  it("reports link progress as done of total and one link event per result", async () => {
    const { events } = await run();
    const progress = events.flatMap((e) =>
      e.type === "stage" && e.data.name === "links" && e.data.progress ? [e.data.progress] : [],
    );
    expect(progress.length).toBeGreaterThan(0);
    const last = progress.at(-1)!;
    expect(last.done).toBe(last.total);
    expect(events.filter((e) => e.type === "link").length).toBe(last.total);
  });

  it("with link checking off, the links stage is skipped and no link event is sent", async () => {
    const { events, analysis } = await run(createOffChecker());
    expect(analysis!.stages.links.state).toBe("skipped");
    expect(types(events)).not.toContain("link");
    expect(events.at(-1)?.type).toBe("complete");
  });

  it("gives the same findings and verdict as handing the recorded results straight to analyze() (AC-3)", async () => {
    const { analysis } = await run();
    const direct = analyze({ html, subject, preheader, brand, links: recorded });
    // findings that stopped applying once link results arrived are kept, marked "resolved"
    const live = analysis!.findings.filter((f) => f.status !== "resolved");
    expect(live.map((f) => f.id).sort()).toEqual(direct.findings.map((f) => f.id).sort());
    expect(analysis!.verdict).toEqual(direct.verdict);
    expect(analysis!.verdict.result).toBe("no-go");
  });

  it("is deterministic: two runs on the same input give the same analysis apart from id and time", async () => {
    const a = (await run()).analysis!;
    const b = (await run()).analysis!;
    const strip = (x: typeof a) => ({ ...x, id: "", createdAt: "", stages: {} });
    expect(strip(a)).toEqual(strip(b));
  });

  it("a failing link checker marks the links stage failed but still completes with the static verdict", async () => {
    const broken: LinkChecker = {
      mode: "live",
      check: async () => {
        throw new Error("boom");
      },
    };
    const { events, analysis } = await run(broken);
    expect(analysis!.stages.links.state).toBe("failed");
    expect(events.at(-1)?.type).toBe("complete");
    expect(analysis!.verdict.result).toBe("no-go");
  });

  it("never lets a clean email reach a blocker, and returns GO for it", async () => {
    const { analysis } = await run(createOffChecker(), {
      ...req,
      html: cleanHtml,
      subject: read("fixtures/emails/clean-01-www-links.subject.txt").trim(),
      preheader: read("fixtures/emails/clean-01-www-links.preheader.txt").trim(),
    });
    expect(analysis!.verdict.result).toBe("go");
  });

  it("replays events from any point and notifies subscribers of new ones", async () => {
    const { service } = make();
    const calls: number[] = [];
    const { id, done } = await service.create(req);
    const off = service.subscribe(id, () => calls.push(1));
    await done;
    off();
    expect(calls.length).toBeGreaterThan(0);
    const all = await service.events(id, 0);
    const tail = await service.events(id, all.length - 1);
    expect(tail.map((e) => e.event.type)).toEqual(["complete"]);
    expect(service.isRunning(id)).toBe(false);
  });

  it("reports an unknown analysis as not_found", async () => {
    const { service } = make();
    const e = await failure(service.get("f".repeat(32)));
    expect(e).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect((await failure(service.get("../x"))).status).toBe(404);
  });
});

describe("what the screens read", () => {
  it("lists open blockers in ranked order with a rank and a reason for each", async () => {
    const { analysis } = await run(createOffChecker());
    const a = analysis!;
    expect(a.ranking.map((r) => r.findingId)).toEqual(a.verdict.openBlockers);
    expect(a.ranking.map((r) => r.rank)).toEqual(a.ranking.map((_, i) => i + 1));
    for (const r of a.ranking) expect(r.reason.length).toBeGreaterThan(0);
  });

  it("keeps the ranking in step with overrides", async () => {
    const { service, id, analysis } = await run(createOffChecker());
    const first = analysis!.ranking[0]!.findingId;
    await service.setOverride(id, first, "ok");
    const after = await service.get(id);
    expect(after.ranking.map((r) => r.findingId)).not.toContain(first);
    expect(after.ranking.map((r) => r.findingId)).toEqual(after.verdict.openBlockers);
  });

  it("reports applied fixes in the order they were applied", async () => {
    const { service, id } = await run();
    const [a, b, c] = await service.listPatches(id, "proposed");
    await service.applyPatches(id, [c!.id]);
    await service.applyPatches(id, [a!.id]);
    await service.applyPatches(id, [b!.id]);
    expect((await service.get(id)).appliedOrder).toEqual([c!.id, a!.id, b!.id]);
  });
});

describe("the plain-English summary", () => {
  it("is written from the deterministic findings and follows the verdict as it changes", async () => {
    const { service, id, analysis } = await run(createOffChecker());
    const n = analysis!.verdict.openBlockers.length;
    expect(analysis!.summary.headline).toBe(
      `${n} blockers must be fixed or marked OK before this email can go.`,
    );
    expect(analysis!.summary.points[0]).toMatch(/^Most important: /);
    for (const b of [...analysis!.verdict.openBlockers]) await service.setOverride(id, b, "ok");
    const after = await service.get(id);
    expect(after.summary.headline).toMatch(/^No blockers remain, so this email can go\./);
    expect(after.summary.points.join(" ")).toContain(`${n} findings were marked OK by a person.`);
  });

  it("is the same for the same input (AC-3)", async () => {
    const a = (await run(createOffChecker())).analysis!;
    const b = (await run(createOffChecker())).analysis!;
    expect(a.summary).toEqual(b.summary);
  });

  it("says subject and preheader were skipped when they are not given", async () => {
    const { analysis } = await run(createOffChecker(), { html, profile: "sfmc", llm: false });
    expect(analysis!.summary.points.join(" ")).toContain("No subject or preheader was given");
  });
});

describe("overrides (Mark as OK)", () => {
  it("flips the verdict when the last open blocker is marked OK, and clearing it flips it back (AC-7)", async () => {
    const { service, id, analysis } = await run(createOffChecker());
    const blockers = [...analysis!.verdict.openBlockers];
    expect(blockers.length).toBeGreaterThan(0);
    let last: Awaited<ReturnType<typeof service.setOverride>> | undefined;
    for (const b of blockers) last = await service.setOverride(id, b, "reviewed by owner");
    expect(last!.verdict.result).toBe("go");
    expect(last!.finding.status).toBe("overridden");
    const after = await service.get(id);
    expect(after!.overrides.length).toBe(blockers.length);

    const cleared = await service.clearOverride(id, blockers[0] as string);
    expect(cleared.verdict.result).toBe("no-go");
    expect(cleared.finding.status).toBe("open");
  });

  it("rejects an unknown finding (404) and an empty note (400)", async () => {
    const { service, id, analysis } = await run(createOffChecker());
    expect(await failure(service.setOverride(id, "nope", "x"))).toMatchObject({
      status: 404,
      body: { error: "not_found" },
    });
    expect(
      await failure(service.setOverride(id, analysis!.verdict.openBlockers[0] as string, "  ")),
    ).toMatchObject({ status: 400, body: { error: "invalid_input" } });
  });
});

describe("fix queue", () => {
  it("lists patches with before and after preview text and filters by state", async () => {
    const { service, id } = await run();
    const all = await service.listPatches(id);
    expect(all.length).toBeGreaterThan(0);
    for (const p of all) expect(p.preview).toEqual({ before: p.expected, after: p.replacement });
    expect((await service.listPatches(id, "applied")).length).toBe(0);
    expect((await service.listPatches(id, "proposed")).length).toBe(all.length);
  });

  it("applies every proposed fix and leaves protected regions byte-identical (AC-4)", async () => {
    const { service, id } = await run();
    const ids = (await service.listPatches(id, "proposed")).map((p) => p.id);
    const result = await service.applyPatches(id, ids);
    expect(result.applied.length).toBeGreaterThan(0);
    expect(result.currentHtml).not.toBe(html);
    // every AMPscript block, inline AMPscript, system string and Outlook block still occurs exactly
    // as often as before (an inline %%Name%% token may be replaced by the fix that targets it)
    const protectedText = [
      ...html.matchAll(
        /%%\[[\s\S]*?\]%%|%%=[\s\S]*?=%%|%%view_email_url%%|<!--\[if mso\]>[\s\S]*?<!\[endif\]-->/g,
      ),
    ].map((m) => m[0]);
    expect(protectedText.length).toBeGreaterThan(3);
    for (const t of new Set(protectedText)) {
      expect(result.currentHtml.split(t).length - 1, t).toBe(html.split(t).length - 1);
    }
    // the parser still sees the same Outlook blocks
    const mso = (h: string) =>
      parse(h, sfmcProfile)
        .regions.map((r) => h.slice(r.start, r.end))
        .filter((t) => t.startsWith("<!--[if"));
    expect(mso(result.currentHtml)).toEqual(mso(html));
    expect((await service.get(id))!.currentHtml).toBe(result.currentHtml);
  });

  it("re-runs the checks after applying: fixed findings stop being open", async () => {
    const { service, id, analysis } = await run();
    const open = (a: typeof analysis) => a!.findings.filter((f) => f.status === "open").length;
    const ids = (await service.listPatches(id, "proposed")).map((p) => p.id);
    await service.applyPatches(id, ids);
    expect(open(await service.get(id))).toBeLessThan(open(analysis));
  });

  it("answers 404 for an unknown patch and 409 when nothing could be applied", async () => {
    const { service, id } = await run();
    expect(await failure(service.applyPatches(id, ["nope"]))).toMatchObject({
      status: 404,
      body: { error: "not_found" },
    });
    const [first] = await service.listPatches(id, "proposed");
    await service.applyPatches(id, [first!.id]);
    const again = await failure(service.applyPatches(id, [first!.id]));
    expect(again).toMatchObject({ status: 409, body: { error: "patch_conflict" } });
    expect(again.body.rejected?.[0]).toMatchObject({ patchId: first!.id });
  });

  it("dismisses a patch without changing the HTML, and refuses to dismiss it twice", async () => {
    const { service, id } = await run();
    const [first] = await service.listPatches(id, "proposed");
    const dismissed = await service.dismissPatch(id, first!.id);
    expect(dismissed.state).toBe("dismissed");
    expect((await service.get(id))!.currentHtml).toBe(html);
    expect(await failure(service.dismissPatch(id, first!.id))).toMatchObject({ status: 409 });
    expect(await failure(service.dismissPatch(id, "nope"))).toMatchObject({ status: 404 });
  });

  it("a dismissed patch stays dismissed after other fixes are applied", async () => {
    const { service, id } = await run();
    const patches = await service.listPatches(id, "proposed");
    await service.dismissPatch(id, patches[0]!.id);
    await service.applyPatches(
      id,
      patches.slice(1).map((p) => p.id),
    );
    const after = await service.listPatches(id);
    expect(after.find((p) => p.id === patches[0]!.id)!.state).toBe("dismissed");
  });
});

describe("requests the pipeline makes", () => {
  it("asks the checker for exactly the URLs linkRequestsFor lists", async () => {
    const asked: string[] = [];
    const spy: LinkChecker = {
      mode: "recorded",
      check: async (requests) => {
        asked.push(...requests.map((r) => r.url));
        return [];
      },
    };
    await run(spy);
    expect(asked).toEqual(linkRequestsFor({ html, subject, preheader, brand }).map((r) => r.url));
  });
});
