import { z } from "zod";
import { decodeEntities } from "../checks/linkinfo.js";
import { LinkResultSchema, type LinkResult } from "../schema/index.js";
import type { LinkChecker } from "./types.js";

/** Off mode (the shipped default): no request is made and no result exists. */
export function createOffChecker(): LinkChecker {
  return {
    mode: "off",
    check: async () => [],
  };
}

/**
 * Validate a recorded results file: a JSON list of `LinkResult`. Every url must be unique once
 * HTML entities are decoded, so a recording is unambiguous.
 */
export function parseRecordedResults(raw: unknown): LinkResult[] {
  const parsed = z.array(LinkResultSchema).safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? ` (at ${issue.path.join(".")})` : "";
    throw new Error(
      raw !== null && typeof raw === "object" && !Array.isArray(raw)
        ? "Recorded results must be a list of link results."
        : `A link result in the recorded results is not valid${where}: ${issue?.message ?? "unknown problem"}.`,
    );
  }
  const seen = new Set<string>();
  for (const r of parsed.data) {
    const key = decodeEntities(r.url);
    if (seen.has(key)) throw new Error(`Recorded results contain a duplicate url: ${key}`);
    seen.add(key);
  }
  return parsed.data;
}

/** Recorded mode: answers from a supplied list and never touches the network. */
export function createRecordedChecker(results: readonly LinkResult[]): LinkChecker {
  const byUrl = new Map(results.map((r) => [decodeEntities(r.url), r]));
  return {
    mode: "recorded",
    async check(requests, options) {
      const out: LinkResult[] = [];
      const done = new Set<string>();
      for (const req of requests) {
        const key = decodeEntities(req.url);
        if (done.has(key)) continue;
        done.add(key);
        const hit = byUrl.get(key);
        if (!hit) continue;
        out.push(hit);
        options?.onResult?.(hit);
      }
      return out;
    },
  };
}
