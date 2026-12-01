import type { ProtectedRegion } from "../parser/protected.js";
import { insideAny, propose } from "./helpers.js";
import type { Check, CheckContext, Proposal } from "./types.js";

/**
 * Token checks (TOK-001, TOK-002). "Has a fallback" (SPEC Appendix C) means the output cannot be
 * empty. Recognized patterns, all conservative:
 *   1. IIF(Empty(...), default, value) around the output.
 *   2. An earlier AMPscript block that guards the variable with Empty(@var), or
 *   3. assigns it through IIF(Empty(...), ...).
 * Anything the engine cannot classify is "cannot determine" at info level, never a blocker.
 */

const NON_DATA_FUNCTIONS =
  /^(RedirectTo|CloudPagesURL|MicrositeURL|Concat|Now|FormatDate|Format|FormatNumber|URLEncode|HTMLEncode|Base64Encode|GUID|Date|DateAdd|DatePart|SystemDateToLocalDate|Random)\s*\(/i;
const DATA_SOURCE = /\b(AttributeValue|Lookup|LookupRows|LookupOrderedRows|Field)\s*\(/i;
const VARIABLE_OUTPUT = /^(?:v\s*\(\s*(@\w+)\s*\)|(@\w+))$/i;

interface Block {
  region: ProtectedRegion;
  /** Text between `%%[` and `]%%`. */
  inner: string;
}

function blocksOf(ctx: CheckContext): Block[] {
  return ctx.doc.regions
    .filter((r) => r.kind === "ampBlock" && r.closed)
    .map((region) => ({
      region,
      inner: ctx.doc.html.slice(region.start + 3, region.end - 3),
    }));
}

const URL_ATTRIBUTES = new Set(["href", "src", "action", "background", "poster"]);

/** Where link and image URL values sit, in order. Tokens inside them are by design (ids, keys); links handle them as "tokenized". */
function urlAttributeSpans(ctx: CheckContext): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  for (const t of ctx.doc.tags) {
    for (const a of t.attrs) {
      if (
        URL_ATTRIBUTES.has(a.name) &&
        Number.isFinite(a.valueStart) &&
        Number.isFinite(a.valueEnd)
      ) {
        spans.push({ start: a.valueStart, end: a.valueEnd });
      }
    }
  }
  return spans;
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Answers "is this variable guarded / what was it last set to before this point" for many outputs
 * without rescanning every block each time: the answer for a variable is worked out once.
 */
class BlockIndex {
  private readonly firstGuard = new Map<string, number>();
  private readonly assignments = new Map<string, Array<{ end: number; rhs: string }>>();
  constructor(private readonly blocks: Block[]) {}

  /** True when an earlier block guards `variable` with Empty() or assigns it through IIF(Empty(...)). */
  guarded(position: number, variable: string): boolean {
    const key = variable.toLowerCase();
    let end = this.firstGuard.get(key);
    if (end === undefined) {
      const v = esc(variable);
      const guard = new RegExp(`Empty\\s*\\(\\s*${v}\\s*\\)`, "i");
      const iifAssign = new RegExp(`SET\\s+${v}\\s*=\\s*IIF\\s*\\(\\s*Empty`, "i");
      end = Infinity;
      for (const b of this.blocks) {
        if (guard.test(b.inner) || iifAssign.test(b.inner)) {
          end = b.region.end;
          break; // blocks are in order, so the first one ends first
        }
      }
      this.firstGuard.set(key, end);
    }
    return end <= position;
  }

  /** The right-hand side of the last `SET @var = ...` before `position`, or undefined. */
  lastAssignment(position: number, variable: string): string | undefined {
    const key = variable.toLowerCase();
    let list = this.assignments.get(key);
    if (list === undefined) {
      const re = new RegExp(`SET\\s+${esc(variable)}\\s*=\\s*([^\\n]*)`, "gi");
      list = [];
      for (const b of this.blocks) {
        let last: string | undefined;
        for (const m of b.inner.matchAll(re)) last = m[1];
        if (last !== undefined) list.push({ end: b.region.end, rhs: last });
      }
      this.assignments.set(key, list);
    }
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((list[mid] as { end: number }).end <= position) lo = mid + 1;
      else hi = mid;
    }
    return lo === 0 ? undefined : (list[lo - 1] as { rhs: string }).rhs;
  }
}

function fallbackFix(ctx: CheckContext, region: ProtectedRegion): Proposal["fixes"] {
  const name = region.name;
  if (!name) return undefined;
  const entry = Object.entries(ctx.brand.tokenDefaults).find(
    ([k]) => k === name || k.toLowerCase() === name.toLowerCase(),
  );
  if (!entry) return undefined;
  const fallback = entry[1];
  if (fallback.includes('"') || fallback.includes("\n")) return undefined;
  return [
    {
      start: region.start,
      end: region.end,
      replacement: `%%=IIF(Empty(AttributeValue("${name}")), "${fallback}", AttributeValue("${name}"))=%%`,
      reason: `Show "${fallback}" when ${name} is empty.`,
      risk: "low",
    },
  ];
}

function cannotDetermine(ctx: CheckContext, region: ProtectedRegion): Proposal {
  const text = ctx.doc.html.slice(region.start, region.end);
  return propose(
    "TOK-001",
    { start: region.start, end: region.end },
    `We could not tell whether ${text} has a fallback for empty values. Please check it by hand.`,
    { severity: "info", evidence: { reason: "cannot-determine", text } },
  );
}

function missingFallback(ctx: CheckContext, region: ProtectedRegion, label: string): Proposal {
  const text = ctx.doc.html.slice(region.start, region.end);
  return propose(
    "TOK-001",
    { start: region.start, end: region.end },
    `${label} has no fallback, so subscribers with no value on file will see a gap.`,
    { evidence: { text }, fixes: fallbackFix(ctx, region) ?? [] },
  );
}

export const tokenFallbackCheck: Check = {
  name: "token-fallback",
  run(ctx) {
    const out: Proposal[] = [];
    const blocks = new BlockIndex(blocksOf(ctx));
    const urlSpans = urlAttributeSpans(ctx);
    for (const region of ctx.doc.regions) {
      if (insideAny(ctx.doc.comments, region.start, region.end)) continue;
      if (insideAny(urlSpans, region.start, region.end)) continue;
      if (region.kind === "token") {
        out.push(
          missingFallback(
            ctx,
            region,
            `The personalization ${ctx.doc.html.slice(region.start, region.end)}`,
          ),
        );
        continue;
      }
      if (region.kind !== "inlineAmp" || !region.closed) continue;
      const expr = ctx.doc.html.slice(region.start + 3, region.end - 3).trim();
      if (NON_DATA_FUNCTIONS.test(expr)) continue;
      if (/^IIF\s*\(/i.test(expr) && /\bEmpty\s*\(/i.test(expr)) continue;
      const variable = VARIABLE_OUTPUT.exec(expr);
      if (variable) {
        const name = (variable[1] ?? variable[2]) as string;
        if (blocks.guarded(region.start, name)) continue;
        const rhs = blocks.lastAssignment(region.start, name);
        if (rhs === undefined) out.push(cannotDetermine(ctx, region));
        else if (DATA_SOURCE.test(rhs) && !/\bEmpty\s*\(/i.test(rhs))
          out.push(missingFallback(ctx, region, `The AMPscript output ${name}`));
        // assigned from a literal or non-data function: cannot be empty, nothing to report
        continue;
      }
      if (/\bEmpty\s*\(/i.test(expr)) continue;
      if (DATA_SOURCE.test(expr)) out.push(missingFallback(ctx, region, "This AMPscript output"));
      else out.push(cannotDetermine(ctx, region));
    }
    return out;
  },
};

const STRING_LITERAL = /"[^"]*"|'[^']*'/g;

export const tokenSyntaxCheck: Check = {
  name: "token-syntax",
  run(ctx) {
    const out: Proposal[] = [];
    const html = ctx.doc.html;

    for (const r of ctx.doc.regions) {
      if (r.closed || (r.kind !== "ampBlock" && r.kind !== "inlineAmp")) continue;
      const what = r.kind === "ampBlock" ? "AMPscript block" : "AMPscript output";
      out.push(
        propose(
          "TOK-002",
          { start: r.start, end: r.end },
          `This ${what} is opened but never closed, so the email may not send or may show code to subscribers.`,
          { evidence: { text: html.slice(r.start, r.end), reason: "unclosed" } },
        ),
      );
    }

    // IF/ENDIF and FOR/NEXT must balance across blocks (string contents ignored).
    const stack: Array<{ kind: "IF" | "FOR"; block: ProtectedRegion }> = [];
    const unbalanced: Array<{ block: ProtectedRegion; word: string }> = [];
    for (const b of blocksOf(ctx)) {
      const code = b.inner.replace(STRING_LITERAL, '""');
      for (const m of code.matchAll(/(?<![\w@])(IF|ENDIF|FOR|NEXT)(?![\w])/gi)) {
        const word = (m[1] as string).toUpperCase();
        if (word === "IF" || word === "FOR") stack.push({ kind: word, block: b.region });
        else {
          const want = word === "ENDIF" ? "IF" : "FOR";
          const top = stack[stack.length - 1];
          if (top && top.kind === want) stack.pop();
          else unbalanced.push({ block: b.region, word });
        }
      }
    }
    for (const s of stack) unbalanced.push({ block: s.block, word: s.kind });
    const reported = new Set<string>();
    for (const u of unbalanced) {
      const key = `${u.block.start}:${u.word}`;
      if (reported.has(key)) continue;
      reported.add(key);
      const opener = u.word === "IF" || u.word === "FOR";
      const closer = u.word === "IF" ? "ENDIF" : u.word === "FOR" ? "NEXT" : u.word;
      out.push(
        propose(
          "TOK-002",
          { start: u.block.start, end: u.block.end },
          opener
            ? `This AMPscript block has an ${u.word} that is never closed with ${closer}.`
            : `This AMPscript block has an ${u.word} with no matching ${u.word === "ENDIF" ? "IF" : "FOR"}.`,
          {
            evidence: {
              text: html.slice(u.block.start, u.block.end),
              reason: "unbalanced",
              word: u.word,
            },
          },
        ),
      );
    }

    // A personalization string that lost its closing %% (completed ones are masked out).
    for (const m of ctx.doc.masked.matchAll(/%%[A-Za-z_][A-Za-z0-9_]*/g)) {
      const start = m.index ?? 0;
      out.push(
        propose(
          "TOK-002",
          { start, end: start + m[0].length },
          `The personalization ${m[0]} is missing its closing %%, so subscribers will see it as plain text.`,
          { evidence: { text: m[0], reason: "missing-close" } },
        ),
      );
    }
    return out;
  },
};
