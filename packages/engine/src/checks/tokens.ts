import { brandNames, defaultFor } from "../config/sample-record.js";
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
  /** True for code inside an Outlook conditional (it can be read but not edited). */
  hidden?: boolean;
  /** Text between `%%[` and `]%%`. */
  inner: string;
}

function blocksOf(ctx: Pick<CheckContext, "doc">): Block[] {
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

const indexes = new WeakMap<object, BlockIndex>();
function indexFor(doc: CheckContext["doc"]): BlockIndex {
  let index = indexes.get(doc);
  if (!index) {
    index = new BlockIndex(blocksOf({ doc }));
    indexes.set(doc, index);
  }
  return index;
}

/** True when the parenthesis that opens at `open` is closed by the LAST character (ignoring quoted text). */
function closesAtEnd(expr: string, open: number): boolean {
  let depth = 0;
  let quote = "";
  for (let i = open; i < expr.length; i++) {
    const c = expr[i] as string;
    if (quote) {
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth += 1;
    else if (c === ")") {
      depth -= 1;
      if (depth === 0) return i === expr.length - 1;
    }
  }
  return false;
}

export interface FallbackWrapper {
  /** The field the output reads (a variable name without @, a data column, an attribute name). */
  key: string;
  /** The output wrapped so an empty value shows `fallback` instead. */
  wrap(fallback: string): string;
}

/**
 * Like `ampscriptFallbackFor`, but a variable is keyed by the data it was last set from (so
 * `SET @location = AttributeValue("ShippingAddress")` is a shipping address, not a store), and is not
 * wrapped at all when that source can not be read.
 */
export function ampscriptFallbackAt(
  doc: CheckContext["doc"],
  position: number,
  raw: string,
): FallbackWrapper | undefined {
  const shape = ampscriptFallbackFor(raw);
  const variable = /^(?:v\s*\(\s*(@\w+)\s*\)|(@\w+))$/i.exec(raw.trim());
  if (!shape || !variable) return shape;
  const name = (variable[1] ?? variable[2]) as string;
  const rhs = indexFor(doc).lastAssignment(position, name);
  if (rhs === undefined || /^\s*(?:v\s*\(\s*)?@/i.test(rhs)) return undefined;
  const source = ampscriptFallbackFor(rhs.trim());
  return source ? { key: source.key, wrap: shape.wrap } : undefined;
}

/**
 * Recognize a single value an AMPscript output shows (a variable, an attribute, a lookup or a field
 * of a row) and say how to wrap it in IIF(Empty(...)). Anything else (a function that builds text, a
 * calculation, two things in a row) is not wrapped: it is reported, and a person decides.
 */
export function ampscriptFallbackFor(raw: string): FallbackWrapper | undefined {
  const expr = raw.trim();
  const variable = /^(?:v\s*\(\s*(@\w+)\s*\)|(@\w+))$/i.exec(expr);
  const wrapAround = (key: string, value: string): FallbackWrapper => ({
    key,
    wrap: (fallback) => `IIF(Empty(${value}), "${fallback}", ${value})`,
  });
  if (variable) {
    const name = (variable[1] ?? variable[2]) as string;
    return wrapAround(name.slice(1), name);
  }
  const attribute = /^AttributeValue\s*\(\s*(["'])([^"']+)\1\s*\)$/i.exec(expr);
  if (attribute) return wrapAround(attribute[2] as string, expr);
  const open = expr.indexOf("(");
  if (open < 0 || !closesAtEnd(expr, open)) return undefined;
  const lookup = /^Lookup\s*\(\s*(["'])[^"']+\1\s*,\s*(["'])([^"']+)\2\s*,/i.exec(expr);
  if (lookup) return wrapAround(lookup[3] as string, expr);
  const field = /^Field\s*\(\s*[^,()]+,\s*(["'])([^"']+)\1\s*\)$/i.exec(expr);
  if (field) return wrapAround(field[2] as string, expr);
  return undefined;
}

function fallbackFix(ctx: CheckContext, region: ProtectedRegion): Proposal["fixes"] {
  if (region.kind === "token") {
    const name = region.name;
    if (!name) return undefined;
    const fallback = defaultFor(ctx.brand, name);
    if (fallback === undefined) return undefined;
    return [
      {
        start: region.start,
        end: region.end,
        replacement: `%%=IIF(Empty(AttributeValue("${name}")), "${fallback}", AttributeValue("${name}"))=%%`,
        reason: `Show "${fallback}" when ${name} is empty.`,
        risk: brandNames(ctx.brand, name) ? "low" : "medium",
      },
    ];
  }
  if (region.kind === "inlineAmp" && region.closed) {
    const wrapper = ampscriptFallbackAt(
      ctx.doc,
      region.start,
      ctx.doc.html.slice(region.start + 3, region.end - 3),
    );
    if (!wrapper) return undefined;
    const fallback = defaultFor(ctx.brand, wrapper.key);
    if (fallback === undefined) return undefined;
    return [
      {
        start: region.start,
        end: region.end,
        replacement: `%%=${wrapper.wrap(fallback)}=%%`,
        reason: `Show "${fallback}" when ${wrapper.key} is empty.`,
        risk: brandNames(ctx.brand, wrapper.key) ? "low" : "medium",
      },
    ];
  }
  return undefined;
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
    const blocks = indexFor(ctx.doc);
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

/**
 * The text of an AMPscript block with string contents and comments removed, so a word such as NEXT
 * inside "next best offer" or a comment is never mistaken for code. Strings are read first (a `//`
 * inside one is not a comment) and a comment hides an apostrophe in it.
 */
function scanCode(src: string): { code: string; ok: boolean } {
  let out = "";
  let ok = true;
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    if (c === '"' || c === "'") {
      const close = src.indexOf(c, i + 1);
      if (close === -1) ok = false;
      out += '""';
      i = close === -1 ? src.length : close + 1;
    } else if (c === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2);
      if (close === -1) ok = false;
      out += " ";
      i = close === -1 ? src.length : close + 2;
    } else if (c === "/" && src[i + 1] === "/") {
      const close = src.indexOf("\n", i + 2);
      out += " ";
      i = close === -1 ? src.length : close;
    } else {
      out += c;
      i += 1;
    }
  }
  return { code: out, ok };
}

/**
 * Every AMPscript block that runs, in order: the ones in the page, and the ones inside an Outlook
 * conditional comment (SFMC runs AMPscript before the email is sent, whatever the HTML says).
 */
function balanceBlocks(ctx: CheckContext): Block[] {
  const blocks = blocksOf(ctx);
  for (const r of ctx.doc.regions) {
    if (r.kind !== "mso" || !r.closed) continue;
    const text = ctx.doc.html.slice(r.start, r.end);
    for (const m of text.matchAll(/%%\[([\s\S]*?)\]%%/g)) {
      const start = r.start + (m.index ?? 0);
      blocks.push({
        region: { kind: "ampBlock", start, end: start + m[0].length, closed: true },
        inner: m[1] ?? "",
        hidden: true,
      });
    }
  }
  return blocks.sort((a, b) => a.region.start - b.region.start);
}

interface Open {
  kind: "IF" | "FOR";
  block: Block;
  /** Where the opener sits in the block's code (strings and comments removed). */
  at: number;
  code: string;
}
interface Unbalanced {
  block: Block;
  word: string;
  open?: Open;
  /** For a closer: nothing at all was open when it was met (not merely the wrong kind of opener). */
  emptyStack?: boolean;
}
interface Trust {
  /** No AMPscript block is left unclosed, so the pairing of openers and closers can be read. */
  pairing: boolean;
  /** Code inside an Outlook conditional uses IF/FOR/ENDIF/NEXT, which can pair with code outside. */
  hiddenKeywords: boolean;
}

type Fix = NonNullable<Proposal["fixes"]>[number];

/**
 * A fix for one unbalanced IF/FOR/ENDIF/NEXT, only where the answer is not a guess: a stray closer
 * that is alone in its block and met an empty stack is removed, and a missing closer is added at the
 * end of the block when the opener's body (the code after THEN or DO) is written in the same block.
 * When the body is HTML after the block, where the closer goes is the person's call, so there is no
 * fix. Nothing is offered while a block is unclosed, when a string or comment is never closed, or
 * for code inside an Outlook conditional (the parser protects it).
 */
function unbalancedFix(html: string, u: Unbalanced, all: Unbalanced[], trust: Trust): Fix[] {
  const region = u.block.region;
  if (!trust.pairing || u.block.hidden || !scanCode(u.block.inner).ok) return [];
  if (all.filter((x) => x.block === u.block).length !== 1) return [];
  const text = html.slice(region.start, region.end);
  if (!u.open) {
    if (!u.emptyStack || trust.hiddenKeywords) return [];
    if (!/^(?:ENDIF|NEXT(?:\s+@\w+)?)$/i.test(scanCode(u.block.inner).code.trim())) return [];
    return [
      {
        start: region.start,
        end: region.end,
        replacement: "",
        reason: `Remove the stray ${u.word} (it closes nothing).`,
        risk: "medium",
      },
    ];
  }
  const { code, at, kind } = u.open;
  const after = code.slice(at + kind.length);
  const keyword =
    kind === "IF" ? /(?<![\w@])THEN(?![\w])([\s\S]*)$/i : /(?<![\w@])DO(?![\w])([\s\S]*)$/i;
  const body = keyword.exec(after)?.[1];
  if (body === undefined || body.trim() === "") return [];
  const variable = kind === "FOR" ? /^\s*(@\w+)/.exec(after)?.[1] : undefined;
  if (kind === "FOR" && !variable) return [];
  const closer = kind === "IF" ? "ENDIF" : `NEXT ${variable}`;
  // a line comment at the end would swallow the closer if it stayed on the same line
  const gap = /\/\//.test(u.block.inner) ? "\n" : " ";
  return [
    {
      start: region.start,
      end: region.end,
      replacement: `${text.slice(0, text.length - 3).trimEnd()}${gap}${closer} ]%%`,
      reason: `Close the ${kind} with ${closer} at the end of this block (its body is the code after ${kind === "IF" ? "THEN" : "DO"}). Check that is where it should end.`,
      risk: "medium",
    },
  ];
}

/**
 * Close an AMPscript output that lost its end (`%%=v(@name` then a tag): the missing parentheses
 * and `=%%` are added. Only when the code stops exactly where a tag begins (`<` then a letter, `/`
 * or `!`), or at the end of the line or file; it sits outside any tag; the quotes balance; it is a
 * single call or variable (no loose words after it); and it does not end in a comma or an operator.
 */
function closeOutputFix(ctx: CheckContext, r: ProtectedRegion): Fix[] {
  const html = ctx.doc.html;
  const next = html[r.end];
  const endsAtTag = next === "<" && /^<[A-Za-z/!]/.test(html.slice(r.end, r.end + 2));
  if (next !== undefined && next !== "\r" && next !== "\n" && !endsAtTag) return [];
  if (ctx.doc.tags.some((t) => r.start > t.start && r.start < t.end)) return [];
  const raw = html.slice(r.start + 3, r.end);
  const expr = raw.trimEnd();
  const trailing = raw.slice(expr.length);
  if (expr.trim() === "" || expr.includes("%%")) return [];
  const scan = scanCode(expr);
  if (!scan.ok) return [];
  const blanked = scan.code.trim();
  if (/[,(=+\-*/<>&|!]$/.test(blanked)) return [];
  if (/[\w@")]\s+[\w@"]/.test(blanked)) return [];
  let depth = 0;
  for (const c of blanked) {
    if (c === "(") depth += 1;
    else if (c === ")") depth -= 1;
  }
  if (depth < 0) return [];
  return [
    {
      start: r.start,
      end: r.end,
      replacement: `%%=${expr}${")".repeat(depth)}=%%${trailing}`,
      reason: "Close this output so it ends where the code ends.",
      risk: "medium",
    },
  ];
}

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
          {
            evidence: { text: html.slice(r.start, r.end), reason: "unclosed" },
            fixes: r.kind === "inlineAmp" ? closeOutputFix(ctx, r) : [],
          },
        ),
      );
    }

    // IF/ENDIF and FOR/NEXT must balance across blocks (string contents ignored).
    const stack: Open[] = [];
    const unbalanced: Unbalanced[] = [];
    let hiddenKeywords = false;
    for (const b of balanceBlocks(ctx)) {
      const code = scanCode(b.inner).code;
      for (const m of code.matchAll(/(?<![\w@])(IF|ENDIF|FOR|NEXT)(?![\w])/gi)) {
        if (b.hidden) hiddenKeywords = true;
        const word = (m[1] as string).toUpperCase();
        if (word === "IF" || word === "FOR") {
          stack.push({ kind: word, block: b, at: m.index ?? 0, code });
        } else {
          const want = word === "ENDIF" ? "IF" : "FOR";
          const top = stack[stack.length - 1];
          if (top && top.kind === want) stack.pop();
          else unbalanced.push({ block: b, word, emptyStack: stack.length === 0 });
        }
      }
    }
    for (const s of stack) unbalanced.push({ block: s.block, word: s.kind, open: s });
    const trust: Trust = {
      pairing: !ctx.doc.regions.some((r) => !r.closed && r.kind === "ampBlock"),
      hiddenKeywords,
    };
    const reported = new Set<string>();
    for (const u of unbalanced) {
      const key = `${u.block.region.start}:${u.word}`;
      if (reported.has(key)) continue;
      reported.add(key);
      const opener = u.word === "IF" || u.word === "FOR";
      const closer = u.word === "IF" ? "ENDIF" : u.word === "FOR" ? "NEXT" : u.word;
      out.push(
        propose(
          "TOK-002",
          { start: u.block.region.start, end: u.block.region.end },
          opener
            ? `This AMPscript block has an ${u.word} that is never closed with ${closer}.`
            : `This AMPscript block has an ${u.word} with no matching ${u.word === "ENDIF" ? "IF" : "FOR"}.`,
          {
            evidence: {
              text: html.slice(u.block.region.start, u.block.region.end),
              reason: "unbalanced",
              word: u.word,
            },
            fixes: unbalancedFix(html, u, unbalanced, trust),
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
