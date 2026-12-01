import type { AppConfig } from "../config/app.js";
import { createLiveChecker, type LiveCheckerOptions } from "./live.js";
import { createOffChecker, createRecordedChecker, parseRecordedResults } from "./recorded.js";
import type { LinkChecker } from "./types.js";

export * from "./cache.js";
export * from "./classify.js";
export * from "./fetch.js";
export * from "./landing.js";
export * from "./limiter.js";
export * from "./live.js";
export * from "./recorded.js";
export * from "./ssrf.js";
export * from "./transport.js";
export * from "./types.js";

export interface LinkCheckerDeps extends LiveCheckerOptions {
  /** Recorded mode: the parsed contents of a recorded results file. */
  recorded?: unknown;
}

/**
 * Build the link checker the configuration asks for. `off` (the default) and `recorded` never open
 * a socket; `live` needs the explicit egress acknowledgement, which the configuration schema
 * already requires and this function checks again.
 */
export function createLinkChecker(
  config: AppConfig["linkCheck"],
  deps: LinkCheckerDeps = {},
): LinkChecker {
  switch (config.mode) {
    case "off":
      return createOffChecker();
    case "recorded": {
      if (deps.recorded === undefined) {
        throw new Error("Recorded link checking needs a recorded results file.");
      }
      return createRecordedChecker(parseRecordedResults(deps.recorded));
    }
    case "live": {
      if (!config.acknowledgeEgress) {
        throw new Error(
          'Live link checking sends requests to the hosts named in the email. Set "acknowledgeEgress": true to acknowledge that.',
        );
      }
      const { recorded: _unused, ...live } = deps;
      void _unused;
      return createLiveChecker(live);
    }
  }
}
