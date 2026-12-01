/** Platform definition. Everything platform-specific lives here, never in checks or the parser. */
export interface PlatformProfile {
  id: string;
  /** Lowercase personalization names that are system strings (exempt from the fallback rule). */
  systemStrings: readonly string[];
  /** Lowercase URL shortener hosts (LINK-007). */
  shorteners: readonly string[];
  /** Lowercase hrefs that are placeholders (LINK-003), compared after trimming. */
  placeholderHrefs: readonly string[];
  /** Hostnames that mark a non-production host when one of their dot-separated labels matches. */
  stagingLabels: readonly string[];
  /** Link schemes that are exempt from link checks (no fetching, no www rule). */
  exemptSchemes: readonly string[];
  /** Lowercase AMPscript functions that wrap a whole URL and make a link exempt (ESP tracking). */
  redirectFunctions: readonly string[];
}
