import { describe, expect, it } from "vitest";
import { ApiError, createApi, type OpenStream } from "./api.js";

type Call = { url: string; init: RequestInit };

function fakeFetch(answers: Array<{ status: number; body: unknown }>) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    const a = answers.shift() ?? { status: 200, body: {} };
    return {
      ok: a.status >= 200 && a.status < 300,
      status: a.status,
      json: async () => {
        if (a.body === "not-json") throw new SyntaxError("x");
        return a.body;
      },
    } as Response;
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const noStream: OpenStream = () => () => undefined;

describe("createApi", () => {
  it("talks only to relative paths on its own server", async () => {
    const { calls, fetchImpl } = fakeFetch(
      Array.from({ length: 9 }, () => ({ status: 200, body: {} })),
    );
    const api = createApi({ fetch: fetchImpl, stream: noStream });
    const id = "a".repeat(32);
    await api.create({ html: "<p>x</p>" });
    await api.get(id);
    await api.patches(id);
    await api.setOverride(id, "f/1", "note");
    await api.clearOverride(id, "f/1");
    await api.apply(id, ["p1"]);
    await api.dismiss(id, "p:1");
    await api.health();
    await api.sample();
    for (const c of calls) expect(c.url.startsWith("/"), c.url).toBe(true);
    expect(api.exportUrl(id)).toBe(`/api/analyses/${id}/export.html`);
    expect(api.streamUrl(id)).toBe(`/api/analyses/${id}/events`);
  });

  it("sends JSON bodies with the right methods and encodes ids in paths", async () => {
    const { calls, fetchImpl } = fakeFetch([]);
    const api = createApi({ fetch: fetchImpl, stream: noStream });
    const id = "b".repeat(32);
    await api.create({ html: "<p>x</p>", subject: "s" });
    await api.setOverride(id, "a/b c", "ok");
    await api.clearOverride(id, "a/b c");
    await api.apply(id, ["p1", "p2"]);
    await api.dismiss(id, "p:1");
    const [create, put, del, apply, dismiss] = calls;
    expect(create!.init.method).toBe("POST");
    expect(JSON.parse(create!.init.body as string)).toEqual({ html: "<p>x</p>", subject: "s" });
    expect((create!.init.headers as Record<string, string>)["content-type"]).toBe(
      "application/json",
    );
    expect(put!.url).toBe(`/api/analyses/${id}/overrides/a%2Fb%20c`);
    expect([put!.init.method, JSON.parse(put!.init.body as string)]).toEqual([
      "PUT",
      { note: "ok" },
    ]);
    expect(del!.init.method).toBe("DELETE");
    expect(JSON.parse(apply!.init.body as string)).toEqual({ patchIds: ["p1", "p2"] });
    expect(dismiss!.url).toBe(`/api/analyses/${id}/patches/p%3A1/dismiss`);
    expect(dismiss!.init.method).toBe("POST");
  });

  it("turns each error answer into a plain-English ApiError", async () => {
    const cases: Array<[number, unknown, RegExp]> = [
      [400, { error: "invalid_input", fields: ["html"] }, /Paste the email HTML/],
      [413, { error: "too_large", limitBytes: 1 }, /2 MB/],
      [404, { error: "not_found" }, /no longer exists/],
      [409, { error: "patch_conflict" }, /could not be applied/],
      [403, { error: "forbidden" }, /refused/],
      [500, "not-json", /unexpected error \(500\)/],
    ];
    for (const [status, body, message] of cases) {
      const { fetchImpl } = fakeFetch([{ status, body }]);
      const api = createApi({ fetch: fetchImpl, stream: noStream });
      const err = await api.get("c".repeat(32)).catch((e: unknown) => e);
      expect(err, String(status)).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(status);
      expect((err as ApiError).message).toMatch(message);
    }
  });
});
