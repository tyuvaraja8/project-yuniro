def rw(path, pairs):
    s = open(path, encoding="utf8", newline="").read()
    for old, new in pairs:
        assert old in s, (path, old[:70])
        s = s.replace(old, new, 1)
    open(path, "w", encoding="utf8", newline="").write(s)

# ---- prompt
s = open("packages/engine/src/llm/demo.ts", encoding="utf8", newline="").read()
s += '''
/** One finding, cut down to what a rundown needs. Nothing else from the email is sent. */
export interface RundownItem {
  rule: string;
  severity: string;
  message: string;
  /** The few words the finding points at. */
  text: string;
}

export interface RundownVerdict {
  result: "go" | "no-go";
  blockers: number;
  warnings: number;
}

const MAX_RUNDOWN_ITEMS = 12;

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * The tight prompt: the automated check has already found the problems, so the model is only asked to
 * say them plainly. It sees the verdict and a short line per finding (at most a dozen), never the
 * email itself, so it can answer in a few seconds.
 */
export function buildRundownMessages(
  items: readonly RundownItem[],
  verdict: RundownVerdict,
): ChatMessage[] {
  const lines = items
    .slice(0, MAX_RUNDOWN_ITEMS)
    .map((i, n) => `${n + 1}. [${i.severity}] ${i.rule}: ${clip(i.message, 160)} (${clip(i.text, 80)})`);
  return [
    {
      role: "system",
      content:
        "You help a marketer read the result of an automated pre-send email check. " +
        "Use only the findings you are given. Do not invent problems or add advice about anything not listed. " +
        GROUND_RULES,
    },
    {
      role: "user",
      content:
        `Verdict: ${verdict.result === "go" ? "GO" : "NO-GO"} (${verdict.blockers} blockers, ${verdict.warnings} warnings).\\n` +
        `Findings, most important first:\\n${lines.join("\\n")}\\n\\n` +
        "Write a rundown for the marketer in at most four short sentences: what to fix first and why, then what is left. " +
        'Return a JSON array containing exactly one string, for example ["Fix the staging link first, then ..."].',
    },
  ];
}
'''
open("packages/engine/src/llm/demo.ts", "w", encoding="utf8", newline="").write(s)

# ---- advisory seam
rw("packages/engine/src/llm/advisory.ts", [
 ('import { NotDemoSampleError } from "./demo.js";', 'import { NotDemoSampleError, type RundownItem, type RundownVerdict } from "./demo.js";'),
 ('''  explain?(request: AdvisoryRequest, options: { signal: AbortSignal }): Promise<unknown>;
}''', '''  explain?(request: AdvisoryRequest, options: { signal: AbortSignal }): Promise<unknown>;
  /** Optional: a short plain-English rundown of the findings (raw; the caller validates it). */
  rundown?(request: RundownRequest, options: { signal: AbortSignal }): Promise<unknown>;
}

/** The email content (for the demo gate only) plus the findings digest the model actually sees. */
export interface RundownRequest extends AdvisoryRequest {
  items: readonly RundownItem[];
  verdict: RundownVerdict;
}'''),
 ('  | "invalid-response"\n  | "not-demo-sample";', '  | "invalid-response"\n  | "not-demo-sample"\n  | "nothing-to-say";'),
])
s = open("packages/engine/src/llm/advisory.ts", encoding="utf8", newline="").read()
s += '''
export interface RundownResult {
  state: "done" | "skipped";
  /** Plain text, at most 700 characters, with no markup characters. */
  text?: string;
  reason?: AdvisoryReason;
  status?: number;
}

const MAX_RUNDOWN_TEXT = 700;

/**
 * Ask for the short rundown of the findings and keep it only if it is plain text. It never throws and
 * never carries the provider's error text; anything else makes the stage "skipped". Nothing in it can
 * touch the verdict or the HTML.
 */
export async function runRundown(
  provider: AdvisoryProvider | undefined,
  content: AdvisoryRequest,
  items: readonly RundownItem[],
  verdict: RundownVerdict,
  options: AdvisoryOptions,
): Promise<RundownResult> {
  if (!provider || !provider.rundown) return { state: "skipped", reason: "no-provider" };
  if (items.length === 0) return { state: "skipped", reason: "nothing-to-say" };
  const rundown = provider.rundown.bind(provider);
  const called = await callWithDeadline(
    (signal) => rundown({ ...content, items, verdict }, { signal }),
    options,
  );
  if (called.failure) {
    return {
      state: "skipped",
      reason: called.failure,
      ...(called.status !== undefined ? { status: called.status } : {}),
    };
  }
  try {
    const first = Array.isArray(called.raw) ? called.raw[0] : undefined;
    if (typeof first !== "string") return { state: "skipped", reason: "invalid-response" };
    const text = first
      .replace(/[<>]/g, "")
      .replace(/\\s+/g, " ")
      .trim()
      .slice(0, MAX_RUNDOWN_TEXT)
      .trim();
    return text === "" ? { state: "skipped", reason: "invalid-response" } : { state: "done", text };
  } catch {
    return { state: "skipped", reason: "invalid-response" };
  }
}
'''
open("packages/engine/src/llm/advisory.ts", "w", encoding="utf8", newline="").write(s)

# ---- hosted client
rw("packages/engine/src/network/hosted.ts", [
 ('''    async explain(request, { signal }) {''', '''    async rundown(request, { signal }) {
      guard(request); // the content must be a shipped sample, even though only the findings are sent
      return askList(buildRundownMessages(request.items, request.verdict), signal);
    },

    async explain(request, { signal }) {'''),
 ("  buildReviewMessages,\n", "  buildReviewMessages,\n  buildRundownMessages,\n"),
])
