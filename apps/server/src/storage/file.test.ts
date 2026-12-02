import { describe, expect, it } from "vitest";
import { renameWithRetry } from "./file.js";

describe("renameWithRetry (Windows can briefly lock a file that antivirus or the indexer is reading)", () => {
  const busy = (code: string) => Object.assign(new Error(code), { code });

  it("tries again after a short lock error and then succeeds", async () => {
    let calls = 0;
    const rename = async (): Promise<void> => {
      calls += 1;
      if (calls < 3) throw busy("EPERM");
    };
    await expect(
      renameWithRetry(rename, "a", "b", { wait: () => Promise.resolve() }),
    ).resolves.toBeUndefined();
    expect(calls).toBe(3);
  });

  it("gives up after a few tries and reports the real error", async () => {
    let calls = 0;
    const rename = async (): Promise<void> => {
      calls += 1;
      throw busy("EBUSY");
    };
    await expect(
      renameWithRetry(rename, "a", "b", { wait: () => Promise.resolve() }),
    ).rejects.toMatchObject({ code: "EBUSY" });
    expect(calls).toBe(6); // the first try plus five more
  });

  it("does not retry an error that waiting can not fix", async () => {
    let calls = 0;
    const rename = async (): Promise<void> => {
      calls += 1;
      throw busy("ENOENT");
    };
    await expect(
      renameWithRetry(rename, "a", "b", { wait: () => Promise.resolve() }),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(calls).toBe(1);
  });
});
