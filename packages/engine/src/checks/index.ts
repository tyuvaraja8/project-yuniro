import { imageChecks } from "./images.js";
import { preheaderCheck, subjectCheck } from "./subject.js";
import { tokenFallbackCheck, tokenSyntaxCheck } from "./tokens.js";
import type { Check } from "./types.js";

export * from "./catalog.js";
export * from "./helpers.js";
export * from "./run.js";
export type * from "./types.js";

/** Every deterministic check, in a fixed order. */
export const allChecks: readonly Check[] = [
  tokenFallbackCheck,
  tokenSyntaxCheck,
  subjectCheck,
  preheaderCheck,
  imageChecks,
];
