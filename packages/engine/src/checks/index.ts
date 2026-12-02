import {
  headingOrderCheck,
  languageCheck,
  layoutTableCheck,
  linkTextCheck,
  textLegibilityCheck,
} from "./a11y.js";
import { addressCheck, unsubscribeCheck } from "./compliance.js";
import { offerConsistencyCheck, weekdayDateCheck } from "./consistency.js";
import { imageChecks } from "./images.js";
import { linkChecks } from "./links.js";
import { sizeCheck, spamSignalsCheck } from "./spam.js";
import { preheaderCheck, subjectCheck } from "./subject.js";
import { leftoverTextCheck } from "./text.js";
import { tokenFallbackCheck, tokenSyntaxCheck } from "./tokens.js";
import { utmChecks } from "./utm.js";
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
  unsubscribeCheck,
  addressCheck,
  leftoverTextCheck,
  offerConsistencyCheck,
  weekdayDateCheck,
  languageCheck,
  linkTextCheck,
  headingOrderCheck,
  layoutTableCheck,
  textLegibilityCheck,
  spamSignalsCheck,
  sizeCheck,
  ...linkChecks,
  ...utmChecks,
];
