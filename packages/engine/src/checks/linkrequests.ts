import type { LinkCheckRequest } from "../schema/index.js";
import { decodeEntities, linkInfos } from "./linkinfo.js";
import { isInternal, suspiciousReasons } from "./links.js";
import type { CheckContext } from "./types.js";
import { isApexHost } from "./url.js";

/**
 * Which URLs the link checker should be asked about. Pure: it only reads the email and the brand.
 * Exempt links, placeholders, internal hosts and links with a token it cannot resolve are left out
 * (the static rules already cover them). The url is the entity-decoded, sample-resolved form that
 * `LinkResult.url` is keyed by. Apex links also ask for the www probe, and an http link also asks
 * for its https version, so the matching fixes can be offered only when they are known to work.
 */
export function collectLinkRequests(ctx: CheckContext): LinkCheckRequest[] {
  const wanted = new Map<string, boolean>();
  for (const i of linkInfos(ctx)) {
    if (i.kind !== "http" || !i.url || i.unresolved || i.hostUnknown || isInternal(ctx, i))
      continue;
    const url = decodeEntities(i.effective);
    const apex = isApexHost(i.url.host) && suspiciousReasons(ctx, i).length === 0;
    wanted.set(url, (wanted.get(url) ?? false) || apex);
    if (i.url.scheme === "http") {
      const twin = `https${url.slice(4)}`;
      if (!wanted.has(twin)) wanted.set(twin, false);
    }
  }
  return [...wanted].map(([url, checkWww]) => ({ url, checkWww }));
}
