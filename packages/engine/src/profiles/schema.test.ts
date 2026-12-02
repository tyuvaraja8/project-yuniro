import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyze } from "../analyze.js";
import { PlatformProfileSchema, ProfileIdSchema } from "./schema.js";
import { sfmcProfile } from "./sfmc.js";

const generic = () =>
  PlatformProfileSchema.parse(
    JSON.parse(
      readFileSync(new URL("../../../../config/profiles/generic.json", import.meta.url), "utf8"),
    ),
  );

const valid = {
  id: "other",
  systemStrings: ["unsub"],
  shorteners: ["bit.ly"],
  placeholderHrefs: ["tbd"],
  stagingLabels: ["dev"],
  exemptSchemes: ["mailto"],
  redirectFunctions: [],
};

describe("PlatformProfileSchema: a platform is data, not code", () => {
  it("accepts the built-in SFMC profile as it is", () => {
    expect(PlatformProfileSchema.parse(sfmcProfile)).toEqual(sfmcProfile);
  });

  it("accepts a plain object of lists", () => {
    expect(PlatformProfileSchema.parse(valid)).toEqual(valid);
  });

  it("needs a short plain id", () => {
    for (const id of ["", "Has Space", "UPPER", "a/b", "../x", "x".repeat(40), "1abc"]) {
      expect(PlatformProfileSchema.safeParse({ ...valid, id }).success, id).toBe(false);
      expect(ProfileIdSchema.safeParse(id).success, id).toBe(false);
    }
    expect(ProfileIdSchema.safeParse("sfmc").success).toBe(true);
    expect(ProfileIdSchema.safeParse("braze-eu").success).toBe(true);
  });

  it("keeps every list lowercase and free of blanks, as the checks compare them", () => {
    for (const field of [
      "systemStrings",
      "shorteners",
      "placeholderHrefs",
      "stagingLabels",
      "exemptSchemes",
      "redirectFunctions",
    ]) {
      expect(PlatformProfileSchema.safeParse({ ...valid, [field]: ["Mixed"] }).success, field).toBe(
        false,
      );
      expect(PlatformProfileSchema.safeParse({ ...valid, [field]: [""] }).success, field).toBe(
        false,
      );
    }
  });

  it("limits how long a list can be, and refuses unknown fields and missing lists", () => {
    expect(
      PlatformProfileSchema.safeParse({
        ...valid,
        shorteners: Array.from({ length: 300 }, (_, i) => `a${i}.com`),
      }).success,
    ).toBe(false);
    expect(PlatformProfileSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    const missing: Record<string, unknown> = { ...valid };
    delete missing.shorteners;
    expect(PlatformProfileSchema.safeParse(missing).success).toBe(false);
  });

  it("refuses an exempt scheme that could hide a real link", () => {
    for (const bad of ["http", "https", "javascript", "data"]) {
      expect(PlatformProfileSchema.safeParse({ ...valid, exemptSchemes: [bad] }).success, bad).toBe(
        false,
      );
    }
  });
});

describe("the generic profile: a second platform loaded from a file, with no engine change", () => {
  const html =
    '<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>' +
    '<p>Hello</p><p>Manage your account: %%profile_center_url%%</p><p><a href="https://www.example.com/a">Shop</a></p>' +
    '<p><a href="%%unsub_center_url%%">Unsubscribe</a> 1 Sample Street, Springfield 12345</p></body></html>';

  it("loads and has its own id", () => {
    expect(generic().id).toBe("generic");
  });

  it("changes behavior with no code change: SFMC system strings are only exempt under the SFMC profile", () => {
    const tokens = (profile?: ReturnType<typeof generic>) =>
      analyze({ html, links: [], ...(profile ? { profile } : {}) }).findings.filter(
        (f) => f.ruleId === "TOK-001" && f.status === "open",
      );
    expect(tokens()).toEqual([]); // SFMC: %%unsub_center_url%% is a system string
    expect(tokens(generic()).length).toBeGreaterThan(0); // generic does not know it
  });

  it("still runs the platform-neutral checks the same way", () => {
    const bad = html.replace('href="https://www.example.com/a"', 'href=""');
    const rules = (p?: ReturnType<typeof generic>) =>
      analyze({ html: bad, links: [], ...(p ? { profile: p } : {}) })
        .findings.filter((f) => f.status === "open" && f.ruleId.startsWith("LINK"))
        .map((f) => f.ruleId);
    expect(rules(generic())).toContain("LINK-003");
    expect(rules(generic())).toEqual(rules());
  });
});
