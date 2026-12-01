import type { LinkCheckRequest, LinkResult } from "../schema/index.js";

export type LinkCheckMode = "off" | "recorded" | "live";

export interface CheckOptions {
  /** Called as each result becomes available (the API streams these to the browser). */
  onResult?: (result: LinkResult) => void;
  signal?: AbortSignal;
}

/**
 * The link-checker port (SPEC section 9). The API layer asks it for results and passes them to
 * `analyze()`; the engine itself never fetches anything. A URL with no result is "not checked".
 */
export interface LinkChecker {
  readonly mode: LinkCheckMode;
  check(requests: readonly LinkCheckRequest[], options?: CheckOptions): Promise<LinkResult[]>;
}
