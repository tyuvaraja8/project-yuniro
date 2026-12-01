import { BrandConfigSchema, defaultBrand, type BrandConfig } from "../config/brand.js";
import { parse } from "../parser/parse.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import type { Finding, LinkResult } from "../schema/index.js";
import { allChecks } from "./index.js";
import { runChecks, type RunResult } from "./run.js";
import type { Check } from "./types.js";

interface TestInput {
  subject?: string;
  preheader?: string;
  brand?: Partial<BrandConfig> & { brand?: string };
  links?: LinkResult[];
  checks?: readonly Check[];
}

/** Run checks over inline HTML for unit tests. */
export function analyzeForTest(html: string, input: TestInput = {}): RunResult {
  const brand = input.brand
    ? BrandConfigSchema.parse({ ...defaultBrand, ...input.brand })
    : defaultBrand;
  const links = new Map((input.links ?? []).map((l) => [l.url, l]));
  return runChecks(
    {
      doc: parse(html, sfmcProfile),
      profile: sfmcProfile,
      brand,
      ...(input.subject !== undefined ? { subject: input.subject } : {}),
      ...(input.preheader !== undefined ? { preheader: input.preheader } : {}),
      links,
    },
    input.checks ?? allChecks,
  );
}

export const withRule = (findings: readonly Finding[], ruleId: string): Finding[] =>
  findings.filter((f) => f.ruleId === ruleId);

export const textOf = (html: string, f: Finding): string => html.slice(f.span.start, f.span.end);
