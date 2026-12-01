import { propose } from "./helpers.js";
import { linkInfos, type LinkInfo } from "./linkinfo.js";
import type { Check, CheckContext, FixDraft, Proposal } from "./types.js";
import {
  editDistance,
  isApexHost,
  isIpv4,
  isPrivateOrInternalHost,
  parseHttpUrl,
  registrableDomain,
} from "./url.js";

/**
 * Link rules LINK-001 to LINK-012. Static rules need no network; the live rules (001, 002, 004
 * fix, 009 to 012) read link results supplied in `ctx.links` (stubbed until M3). A link that
 * cannot be verified is "unverified" and never a blocker (SPEC section 9, NFR-06).
 */

const REDIRECT_LIMIT = 5;

const UNVERIFIED_MESSAGES: Record<string, string> = {
  "bot-protection":
    "This site blocks automated checks, so we could not verify the link. It is probably fine; please open it once to be sure.",
  timeout:
    "This link did not answer in time, so we could not verify it. It is shown as unverified, not broken.",
  "no-connection":
    "We could not reach this site from here (no connection, a network error or a certificate problem), so the link is unverified, not broken.",
  blocked:
    "This address was not checked because it is not a normal public web address. It is shown as unverified.",
};
const MIN_LOOKALIKE_LENGTH = 7;

const valueSpan = (i: LinkInfo) => ({ start: i.start, end: i.end });

/**
 * Staging-style names count only on subdomain labels (`qa.example.com`), never on the registrable
 * domain or the TLD, so real sites like dev.to, brandco.dev or qa.com are not blocked. The word
 * "staging" anywhere in a name below the TLD is still caught (`www.staging-example.com`).
 */
function isStagingHost(host: string, labelsToMatch: readonly string[]): boolean {
  const labels = host.split(".");
  const registrable = registrableDomain(host).split(".").length;
  const subdomains = labels.slice(0, Math.max(0, labels.length - registrable));
  if (subdomains.some((l) => labelsToMatch.includes(l))) return true;
  return labels.slice(0, -1).some((l) => l.includes("staging"));
}

export function isInternal(ctx: CheckContext, i: LinkInfo): boolean {
  if (!i.url || i.hostUnknown) return false;
  return (
    isPrivateOrInternalHost(i.url.host) || isStagingHost(i.url.host, ctx.profile.stagingLabels)
  );
}

/** Reasons a link looks suspicious (LINK-007). */
export function suspiciousReasons(ctx: CheckContext, i: LinkInfo): string[] {
  const u = i.url;
  if (!u || i.hostUnknown) return [];
  const reasons: string[] = [];
  if (isIpv4(u.host) || u.host.startsWith("[")) reasons.push("it points to a raw IP address");
  const bare = u.host.replace(/^www\./, "");
  if (ctx.profile.shorteners.includes(bare)) reasons.push("it uses a link shortener");
  if (u.host.split(".").some((l) => l.startsWith("xn--")))
    reasons.push("its domain uses punycode (disguised characters)");
  for (const label of u.host.split(".")) {
    if (/[a-z]/.test(label) && /[Ͱ-ϿЀ-ӿ]/.test(label)) reasons.push("its domain mixes alphabets");
  }
  if (u.userinfo !== null) reasons.push(`the text before @ hides the real destination (${u.host})`);
  const reg = registrableDomain(u.host);
  for (const own of ctx.brand.ownDomains.map((d) => d.toLowerCase())) {
    if (own.length < MIN_LOOKALIKE_LENGTH) continue;
    if (reg === own) continue;
    const d = editDistance(reg, registrableDomain(own));
    if (d > 0 && d <= 2) reasons.push(`its domain looks like ${own}`);
  }
  return reasons;
}

function eachHttp(ctx: CheckContext, fn: (i: LinkInfo) => Proposal[]): Proposal[] {
  return linkInfos(ctx)
    .filter((i) => i.kind === "http" && i.url !== null)
    .flatMap(fn);
}

export const whitespaceCheck: Check = {
  name: "link-whitespace",
  run(ctx) {
    return linkInfos(ctx)
      .filter((i) => i.kind !== "exempt" && i.trimmed !== "" && (i.lead > 0 || i.trail > 0))
      .map((i) => {
        const fixes: FixDraft[] = [];
        const vs = i.link.href.valueStart;
        const ve = i.link.href.valueEnd;
        if (i.lead > 0)
          fixes.push({
            start: vs,
            end: vs + i.lead,
            replacement: "",
            reason: "Remove the space before the link.",
            risk: "low",
          });
        if (i.trail > 0)
          fixes.push({
            start: ve - i.trail,
            end: ve,
            replacement: "",
            reason: "Remove the space after the link.",
            risk: "low",
          });
        return propose(
          "LINK-006",
          { start: vs, end: ve },
          "This link has a stray space or line break around it, which can break the link in some email apps.",
          { evidence: { text: JSON.stringify(i.raw) }, fixes },
        );
      });
  },
};

export const placeholderCheck: Check = {
  name: "link-placeholder",
  run(ctx) {
    return linkInfos(ctx)
      .filter((i) => i.kind === "placeholder")
      .map((i) =>
        propose(
          "LINK-003",
          { start: i.link.href.start, end: i.link.href.end },
          "This link is empty or a placeholder, so it goes nowhere. Add the real destination.",
          { evidence: { text: i.raw } },
        ),
      );
  },
};

export const schemeCheck: Check = {
  name: "link-scheme",
  run(ctx) {
    return eachHttp(ctx, (i) => {
      const u = i.url!;
      if (u.scheme !== "http" || isInternal(ctx, i)) return [];
      const twin = `https${i.effective.slice(4)}`;
      const twinOk = ctx.links.get(twin)?.state;
      const offset = i.originalOffset(4);
      const fixes: FixDraft[] =
        (twinOk === "ok" || twinOk === "ok-redirect") && offset !== null
          ? [
              {
                start: offset,
                end: offset,
                replacement: "s",
                reason: "Use https: the secure version of this page works.",
                risk: "low",
              },
            ]
          : [];
      return [
        propose(
          "LINK-004",
          valueSpan(i),
          "This link uses http instead of https. Some email apps warn about insecure links.",
          { fixes },
        ),
      ];
    });
  },
};

export const internalHostCheck: Check = {
  name: "link-internal-host",
  run(ctx) {
    return eachHttp(ctx, (i) =>
      isInternal(ctx, i)
        ? [
            propose(
              "LINK-005",
              valueSpan(i),
              "This link points to a local, test or staging address that subscribers cannot open.",
              { evidence: { host: i.url!.host } },
            ),
          ]
        : [],
    );
  },
};

export const suspiciousCheck: Check = {
  name: "link-suspicious",
  run(ctx) {
    return eachHttp(ctx, (i) => {
      const reasons = suspiciousReasons(ctx, i);
      if (reasons.length === 0) return [];
      return [
        propose(
          "LINK-007",
          valueSpan(i),
          `This link looks suspicious: ${reasons.join("; ")}. Check it is the address you intend.`,
          { evidence: { reasons, host: i.url!.host } },
        ),
      ];
    });
  },
};

const URL_LIKE_TEXT =
  /^(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})(?:[/?#]\S*)?$/i;

export const textMismatchCheck: Check = {
  name: "link-text-mismatch",
  run(ctx) {
    return eachHttp(ctx, (i) => {
      if (i.hostUnknown) return [];
      const m = URL_LIKE_TEXT.exec(i.link.text.trim());
      if (!m) return [];
      const shown = registrableDomain((m[1] as string).toLowerCase());
      const actual = registrableDomain(i.url!.host);
      if (shown === actual) return [];
      return [
        propose(
          "LINK-008",
          { start: i.link.start, end: i.link.end },
          `The link text shows ${shown} but the link goes to ${actual}. Subscribers (and spam filters) may see this as misleading.`,
          { evidence: { shown, actual } },
        ),
      ];
    });
  },
};

export const wwwRuleCheck: Check = {
  name: "link-www",
  run(ctx) {
    return eachHttp(ctx, (i) => {
      const u = i.url!;
      if (i.hostUnknown || i.unresolved || isInternal(ctx, i)) return [];
      if (!isApexHost(u.host) || suspiciousReasons(ctx, i).length > 0) return [];
      const r = i.result;
      const offset = i.originalOffset(u.hostStart);
      const fixes: FixDraft[] =
        r?.wwwHostResolves === true && offset !== null
          ? [
              {
                start: offset,
                end: offset,
                replacement: "www.",
                reason: "Use the www address: it is confirmed to work.",
                risk: "low",
              },
            ]
          : [];
      if (r?.state === "broken") {
        return [
          propose(
            "LINK-001",
            valueSpan(i),
            `This link uses ${u.host} without www and the page does not load. Use the https://www. address.`,
            {
              // a link checked with a generated sample value is at most a warning
              severity: i.tokenized ? "warning" : "blocker",
              evidence: { host: u.host, status: r.status ?? null, sampled: i.tokenized },
              fixes,
            },
          ),
        ];
      }
      const note =
        r === undefined
          ? "We have not checked whether it loads."
          : r.state === "unverified"
            ? "We could not check whether it loads."
            : "The page does load.";
      return [
        propose(
          "LINK-002",
          valueSpan(i),
          `Review: this link uses ${u.host} without www. ${note} Prefer the https://www. address.`,
          {
            evidence: {
              host: u.host,
              live: r === undefined ? "unchecked" : r.state,
              ...(r?.unverifiedReason ? { unverifiedReason: r.unverifiedReason } : {}),
            },
            fixes,
          },
        ),
      ];
    });
  },
};

export const liveResultCheck: Check = {
  name: "link-live-results",
  run(ctx) {
    return eachHttp(ctx, (i) => {
      if (isInternal(ctx, i)) return [];
      const out: Proposal[] = [];
      const u = i.url!;
      if (i.unresolved || i.hostUnknown) {
        out.push(
          propose(
            "LINK-012",
            valueSpan(i),
            "This link contains personalization, so it cannot be checked as written. It is shown as unverified.",
            { evidence: { reason: "tokenized" } },
          ),
        );
        return out;
      }
      const r = i.result;
      if (!r) return out;
      const apex = isApexHost(u.host) && suspiciousReasons(ctx, i).length === 0;

      if (r.state === "broken" && !apex) {
        out.push(
          propose(
            "LINK-009",
            valueSpan(i),
            `This link is broken (${r.status ? `error ${r.status}` : "the site could not be reached"}). Subscribers will land on an error page.`,
            {
              // a link checked with a generated sample value is at most a warning
              severity: i.tokenized ? "warning" : "blocker",
              evidence: { status: r.status ?? null, sampled: i.tokenized },
            },
          ),
        );
      }
      if (r.state === "unverified" && !apex) {
        const reason = r.unverifiedReason ?? "timeout";
        out.push(
          propose(
            "LINK-012",
            valueSpan(i),
            UNVERIFIED_MESSAGES[reason] ?? UNVERIFIED_MESSAGES["timeout"]!,
            { evidence: { reason } },
          ),
        );
      }
      if (r.state === "ok-redirect") {
        const reasons: string[] = [];
        if (r.chain.length > REDIRECT_LIMIT)
          reasons.push(`it passes through ${r.chain.length} redirects`);
        if (r.domainChanged) reasons.push("it ends up on a different domain");
        if (r.httpsDowngrade) reasons.push("it ends on an insecure http page");
        if (reasons.length > 0) {
          const u2 = r.resolvedUrl ? parseHttpUrl(r.resolvedUrl) : null;
          const uo = i.url!;
          const keep =
            uo.query !== null || uo.hash !== null
              ? i.effective.slice(uo.query !== null ? uo.queryStart - 1 : uo.hashStart - 1)
              : "";
          const rebuilt =
            u2 && r.resolvedUrl ? r.resolvedUrl.replace(/[?#][\s\S]*$/, "") + keep : undefined;
          const safe =
            !r.domainChanged &&
            !r.httpsDowngrade &&
            u2 !== null &&
            u2.scheme === "https" &&
            !i.tokenized &&
            rebuilt !== undefined &&
            !/["'<>\s]/.test(rebuilt);
          const fixes: FixDraft[] = safe
            ? [
                {
                  start: i.start,
                  end: i.end,
                  replacement: rebuilt as string,
                  reason: "Link straight to the final page (your tracking parameters are kept).",
                  risk: "medium",
                },
              ]
            : [];
          out.push(
            propose("LINK-010", valueSpan(i), `This link redirects: ${reasons.join(", ")}.`, {
              evidence: {
                chain: r.chain,
                domainChanged: r.domainChanged,
                httpsDowngrade: r.httpsDowngrade,
              },
              fixes,
            }),
          );
        }
      }
      if (r.landing?.soft404 === true) {
        out.push(
          propose(
            "LINK-011",
            valueSpan(i),
            "The page this link opens looks like a 'not found' page even though the site says it loaded.",
            { evidence: { title: r.landing.title ?? null } },
          ),
        );
      }
      return out;
    });
  },
};

export const linkChecks: readonly Check[] = [
  whitespaceCheck,
  placeholderCheck,
  schemeCheck,
  internalHostCheck,
  suspiciousCheck,
  textMismatchCheck,
  wwwRuleCheck,
  liveResultCheck,
];
