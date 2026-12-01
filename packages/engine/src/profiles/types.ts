/** Platform definition. Everything platform-specific lives here, never in checks or the parser. */
export interface PlatformProfile {
  id: string;
  /** Lowercase personalization names that are system strings (exempt from the fallback rule). */
  systemStrings: readonly string[];
}
