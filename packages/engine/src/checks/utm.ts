import { propose } from "./helpers.js";
import { linkInfos, type LinkInfo } from "./linkinfo.js";
import type { Check, CheckContext, FixDraft, Proposal } from "./types.js";
import { isInternal, suspiciousReasons } from "./links.js";
import { isIpv4, isPrivateOrInternalHost, registrableDomain } from "./url.js";

/**
 * UTM rules UTM-001 to UTM-003. They apply to links on the brand's own domains (every web link
 * when the brand lists none), never to mailto/tel/anchors, system strings, ESP-wrapped tracking
 * links, unsubscribe links or allowlisted links. Values containing a token are never judged or
 * edited.
 */

const UNRESOLVED = "\u0000";

interface Param {
  name: string;
  value: string;
  /** Offsets of the value inside `effective`. */
  valueStart: number;
  valueEnd: number;
}

const SEPARATOR = /&(?:amp;)?/gi;

/** Query parameters with offsets inside `effective`; both `&` and `&amp;` separate pairs. */
function paramsOf(i: LinkInfo): Param[] {
  const u = i.url;
  if (!u || u.query === null) return [];
  const out: Param[] = [];
  const bounds: Array<[number, number]> = [];
  let last = 0;
  for (const m of u.query.matchAll(SEPARATOR)) {
    bounds.push([last, m.index ?? 0]);
    last = (m.index ?? 0) + m[0].length;
  }
  bounds.push([last, u.query.length]);
  for (const [s, e] of bounds) {
    const pair = u.query.slice(s, e);
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    out.push({
      name: pair.slice(0, eq).toLowerCase(),
      value: pair.slice(eq + 1),
      valueStart: u.queryStart + s + eq + 1,
      valueEnd: u.queryStart + e,
    });
  }
  return out;
}

function applicable(ctx: CheckContext): LinkInfo[] {
  const own = ctx.brand.ownDomains.map((d) => registrableDomain(d.toLowerCase()));
  return linkInfos(ctx).filter((i) => {
    if (i.kind !== "http" || !i.url || i.hostUnknown) return false;
    const host = i.url.host;
    if (isInternal(ctx, i) || isPrivateOrInternalHost(host) || isIpv4(host)) return false;
    if (ctx.profile.shorteners.includes(host.replace(/^www\./, ""))) return false;
    if (/unsubscribe/i.test(i.link.text)) return false;
    if (ctx.brand.utm.allowlist.some((e) => i.trimmed === e || i.trimmed.startsWith(e)))
      return false;
    if (own.length > 0 && !own.includes(registrableDomain(host))) return false;
    // suspicious hosts (lookalike, punycode, raw IP, shortener) belong to LINK-007
    if (suspiciousReasons(ctx, i).length > 0) return false;
    return true;
  });
}

const comparedKeys = (ctx: CheckContext): string[] =>
  ctx.brand.utm.required.length > 0
    ? ctx.brand.utm.required.map((k) => k.toLowerCase())
    : ["utm_source", "utm_medium", "utm_campaign"];

/**
 * The value each key should have: the most common value, counting values that differ only in
 * case together, as lowercase (UTM values are conventionally lowercase). Ties go to the first seen.
 */
function majorities(links: LinkInfo[], keys: string[]): Map<string, string> {
  const result = new Map<string, string>();
  for (const key of keys) {
    const counts = new Map<string, number>();
    for (const l of links) {
      for (const p of paramsOf(l)) {
        if (p.name === key && p.value !== "" && !p.value.includes(UNRESOLVED)) {
          const group = p.value.toLowerCase();
          counts.set(group, (counts.get(group) ?? 0) + 1);
        }
      }
    }
    let best: string | undefined;
    let bestN = 0;
    for (const [v, n] of counts) {
      if (n > bestN) {
        best = v;
        bestN = n;
      }
    }
    if (best !== undefined) result.set(key, best);
  }
  return result;
}

export const utmMissingCheck: Check = {
  name: "utm-missing",
  run(ctx) {
    const required = ctx.brand.utm.required.map((k) => k.toLowerCase());
    if (required.length === 0) return [];
    const links = applicable(ctx);
    const majority = majorities(links, required);
    const out: Proposal[] = [];
    for (const i of links) {
      const have = new Set(paramsOf(i).map((p) => p.name));
      const missing = required.filter((k) => !have.has(k));
      if (missing.length === 0) continue;
      const u = i.url!;
      const sep = /&amp;/i.test(i.trimmed) ? "&amp;" : "&";
      const additions = missing
        .filter((k) => majority.has(k))
        .map((k) => `${k}=${majority.get(k)}`);
      const offset = i.originalOffset(u.endOfQuery);
      const fixes: FixDraft[] =
        additions.length > 0 && offset !== null && additions.length === missing.length
          ? [
              {
                start: offset,
                end: offset,
                replacement:
                  (u.query === null ? "?" : u.query === "" ? "" : sep) + additions.join(sep),
                reason: `Add ${missing.join(", ")} to match the other links.`,
                risk: "low",
              },
            ]
          : [];
      out.push(
        propose(
          "UTM-001",
          { start: i.start, end: i.end },
          `This link is missing tracking parameters (${missing.join(", ")}), so its clicks will not be attributed correctly.`,
          { evidence: { missing }, fixes },
        ),
      );
    }
    return out;
  },
};

export const utmConsistencyCheck: Check = {
  name: "utm-consistency",
  run(ctx) {
    const keys = comparedKeys(ctx);
    const links = applicable(ctx);
    const majority = majorities(links, keys);
    const out: Proposal[] = [];
    for (const key of keys) {
      const best = majority.get(key);
      if (best === undefined) continue;
      const distinct = new Set<string>();
      for (const l of links)
        for (const p of paramsOf(l))
          if (p.name === key && p.value !== "" && !p.value.includes(UNRESOLVED))
            distinct.add(p.value);
      if (distinct.size < 2) continue;
      for (const i of links) {
        for (const p of paramsOf(i)) {
          if (p.name !== key || p.value === "" || p.value.includes(UNRESOLVED) || p.value === best)
            continue;
          const s = i.originalOffset(p.valueStart);
          const e = i.originalOffset(p.valueEnd);
          out.push(
            propose(
              "UTM-002",
              s !== null && e !== null ? { start: s, end: e } : { start: i.start, end: i.end },
              `${key} is "${p.value}" here but "${best}" on most other links. Use one value so reports add up.`,
              {
                evidence: { param: key, value: p.value, majority: best },
                fixes:
                  s !== null && e !== null
                    ? [
                        {
                          start: s,
                          end: e,
                          replacement: best,
                          reason: `Use "${best}" like the other links.`,
                          risk: "low",
                        },
                      ]
                    : [],
              },
            ),
          );
        }
      }
    }
    return out;
  },
};

export const utmCaseCheck: Check = {
  name: "utm-casing",
  run(ctx) {
    const out: Proposal[] = [];
    const pattern = ctx.brand.utm.campaignPattern
      ? new RegExp(ctx.brand.utm.campaignPattern)
      : null;
    for (const i of applicable(ctx)) {
      for (const p of paramsOf(i)) {
        if (!p.name.startsWith("utm_") || p.value.includes(UNRESOLVED)) continue;
        const s = i.originalOffset(p.valueStart);
        const e = i.originalOffset(p.valueEnd);
        if (s === null || e === null) {
          // the value touches a token: report only, never edit
          if (p.value !== p.value.toLowerCase()) {
            out.push(
              propose(
                "UTM-003",
                { start: i.start, end: i.end },
                `${p.name} uses capital letters; UTM values are normally lowercase.`,
                {
                  evidence: { param: p.name, value: p.value, kind: "casing" },
                },
              ),
            );
          }
          continue;
        }
        if (p.value !== p.value.toLowerCase()) {
          out.push(
            propose(
              "UTM-003",
              { start: s, end: e },
              `${p.name} "${p.value}" uses capital letters. UTM values are normally lowercase so they group together in reports.`,
              {
                evidence: { param: p.name, value: p.value, kind: "casing" },
                fixes: [
                  {
                    start: s,
                    end: e,
                    replacement: p.value.toLowerCase(),
                    reason: "Lowercase the value.",
                    risk: "low",
                  },
                ],
              },
            ),
          );
        } else if (pattern && p.name === "utm_campaign" && !pattern.test(p.value)) {
          out.push(
            propose(
              "UTM-003",
              { start: s, end: e },
              `utm_campaign "${p.value}" does not follow the brand's naming pattern.`,
              { evidence: { param: p.name, value: p.value, kind: "pattern" } },
            ),
          );
        }
      }
    }
    return out;
  },
};

export const utmChecks: readonly Check[] = [utmMissingCheck, utmConsistencyCheck, utmCaseCheck];
