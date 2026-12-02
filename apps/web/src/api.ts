import type { Analysis, ApiError as ApiErrorBody, Finding, Patch, Verdict } from "@yuniro/engine";

/**
 * The only code in the web app that talks to the server, and only to its own origin. The screens
 * render what these calls return; nothing here recomputes a finding, a ranking or a verdict.
 */

export interface PatchView extends Patch {
  preview: { before: string; after: string };
}

export interface ApplyOutcome {
  applied: Patch[];
  rejected: Array<{ patchId: string; reason: string }>;
  currentHtml: string;
  patches: Patch[];
  findings: Finding[];
  verdict: Verdict;
}

export interface Health {
  version: string;
  linkCheckMode: "off" | "recorded" | "live";
  storageMode: "memory" | "file";
  /** True when the hosted-model demo is switched on (demo samples may then be read by the AI). */
  aiDemo: boolean;
}

export interface Sample {
  html: string;
  subject?: string;
  preheader?: string;
}

export interface BrandInfo {
  id: string;
  isDefault: boolean;
}

/** A shipped synthetic sample, offered only when the server runs in AI demo mode. */
export interface DemoSample {
  id: string;
  title: string;
  html: string;
  subject?: string;
  preheader?: string;
}

/** What the Auto fixes button got back: edits proposed (not applied), and what it left for a person. */
export interface AutoFixOutcome {
  proposed: PatchView[];
  skipped: Array<{ findingId: string; ruleId: string; reason: string }>;
  /** The sample record used for default values; absent from an older server. */
  record?: Array<{ name: string; value: string }>;
}

export interface ProfileInfo {
  id: string;
  isDefault: boolean;
}

export interface CreateInput {
  html: string;
  brand?: string;
  profile?: string;
  subject?: string;
  preheader?: string;
}

export interface StreamMessage {
  id: number;
  type: string;
  data: unknown;
}

/** Opens the event stream of one analysis and returns a function that closes it. */
export type OpenStream = (
  url: string,
  onMessage: (m: StreamMessage) => void,
  onError: () => void,
) => () => void;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: Partial<ApiErrorBody> | undefined,
  ) {
    super(describe(status, body));
    this.name = "ApiError";
  }
}

function describe(status: number, body: Partial<ApiErrorBody> | undefined): string {
  // a typed value that was refused comes with its own plain reason
  if (body?.error === "invalid_input" && body.message) return body.message;
  switch (body?.error) {
    case "invalid_input":
      return body.fields?.includes("html") || body.fields?.includes("body")
        ? "Paste the email HTML to check."
        : `The request was not valid (${(body.fields ?? []).join(", ") || "check the input"}).`;
    case "too_large":
      return "That HTML is larger than 2 MB, which is the most this tool checks.";
    case "not_found":
      return "That analysis or fix no longer exists. It may have expired; run the check again.";
    case "patch_conflict":
      return "That fix could not be applied because the email changed or another fix overlaps it.";
    case "forbidden":
      return "The server refused this request because it did not come from this page.";
    default:
      return `The server answered with an unexpected error (${status}).`;
  }
}

export interface Api {
  create(input: CreateInput): Promise<{ id: string }>;
  get(id: string): Promise<Analysis>;
  patches(id: string): Promise<PatchView[]>;
  setOverride(id: string, findingId: string, note: string): Promise<{ verdict: Verdict }>;
  clearOverride(id: string, findingId: string): Promise<{ verdict: Verdict }>;
  apply(id: string, patchIds: string[]): Promise<ApplyOutcome>;
  dismiss(id: string, patchId: string): Promise<Patch>;
  health(): Promise<Health>;
  brands(): Promise<BrandInfo[]>;
  profiles(): Promise<ProfileInfo[]>;
  demoSamples(): Promise<DemoSample[]>;
  /** Turn a typed value into a proposed fix (not applied). */
  guidedFix(id: string, findingId: string, value: string): Promise<PatchView>;
  /** Replace the subject line (recorded; the checks run again). */
  changeSubject(id: string, value: string): Promise<{ verdict: Verdict }>;
  /** Replace the preheader (recorded; the checks run again). */
  changePreheader(id: string, value: string): Promise<{ verdict: Verdict }>;
  /** Propose a suggested value for every finding that has one (nothing is applied). */
  autoFixes(id: string): Promise<AutoFixOutcome>;
  sample(): Promise<Sample>;
  stream: OpenStream;
  streamUrl(id: string): string;
  exportUrl(id: string): string;
}

export interface ApiEnv {
  fetch: typeof fetch;
  stream: OpenStream;
}

export function createApi(env: ApiEnv): Api {
  async function call<T>(path: string, init: RequestInit = {}, body?: unknown): Promise<T> {
    const response = await env.fetch(path, {
      ...init,
      ...(body !== undefined
        ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
        : {}),
    });
    if (!response.ok) {
      let parsed: Partial<ApiErrorBody> | undefined;
      try {
        parsed = (await response.json()) as Partial<ApiErrorBody>;
      } catch {
        parsed = undefined;
      }
      throw new ApiError(response.status, parsed);
    }
    return (await response.json()) as T;
  }

  const enc = encodeURIComponent;
  return {
    create: (input) => call("/api/analyses", { method: "POST" }, input),
    get: (id) => call(`/api/analyses/${id}`),
    patches: (id) => call(`/api/analyses/${id}/patches`),
    setOverride: (id, findingId, note) =>
      call(`/api/analyses/${id}/overrides/${enc(findingId)}`, { method: "PUT" }, { note }),
    clearOverride: (id, findingId) =>
      call(`/api/analyses/${id}/overrides/${enc(findingId)}`, { method: "DELETE" }),
    apply: (id, patchIds) =>
      call(`/api/analyses/${id}/patches/apply`, { method: "POST" }, { patchIds }),
    dismiss: (id, patchId) =>
      call(`/api/analyses/${id}/patches/${enc(patchId)}/dismiss`, { method: "POST" }),
    health: () => call("/api/health"),
    brands: () => call("/api/brands"),
    profiles: () => call("/api/profiles"),
    demoSamples: () => call("/api/demo-samples"),
    autoFixes: (id) => call(`/api/analyses/${id}/auto-fixes`, { method: "POST" }, {}),
    changePreheader: (id, value) =>
      call(`/api/analyses/${id}/preheader`, { method: "PUT" }, { value }),
    changeSubject: (id, value) => call(`/api/analyses/${id}/subject`, { method: "PUT" }, { value }),
    guidedFix: (id, findingId, value) =>
      call(
        `/api/analyses/${id}/findings/${enc(findingId)}/guided-fix`,
        { method: "POST" },
        { value },
      ),
    sample: () => call("/sample.json"),
    stream: env.stream,
    streamUrl: (id) => `/api/analyses/${id}/events`,
    exportUrl: (id) => `/api/analyses/${id}/export.html`,
  };
}

/** The browser's own event stream, wrapped in the OpenStream shape. */
export const browserStream: OpenStream = (url, onMessage, onError) => {
  const source = new EventSource(url);
  for (const type of [
    "stage",
    "findings",
    "explanations",
    "rundown",
    "link",
    "verdict",
    "complete",
  ]) {
    source.addEventListener(type, (e) => {
      const m = e as MessageEvent<string>;
      let data: unknown = null;
      try {
        data = JSON.parse(m.data);
      } catch {
        /* a malformed event is ignored; the next refresh reads the truth from the API */
      }
      onMessage({ id: Number(m.lastEventId) || 0, type, data });
    });
  }
  source.onerror = onError;
  return () => source.close();
};
