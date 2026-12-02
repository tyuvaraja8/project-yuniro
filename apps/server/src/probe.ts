import { readFile } from "node:fs/promises";
import { ModelsConfigSchema } from "@yuniro/engine";
import { probeHostedModels, type ProbeResult } from "@yuniro/engine/network";

/**
 * `npm run demo:probe`: ask each demo model one trivial question ("reply with OK") and print how long
 * it took and what happened, so a slow or dead model can be told apart from a bug. No email content
 * is sent, only a fixed one-line prompt, and the key is read from the environment and never printed.
 */

export interface ProbeCommand {
  /** The provider settings file (the demo one). */
  modelsFile: string;
  env: Record<string, string | undefined>;
  write: (line: string) => void;
  /** Per model, in milliseconds (default 60 s). */
  timeoutMs?: number;
}

const pad = (s: string, n: number): string => (s.length >= n ? s : s + " ".repeat(n - s.length));

function describe(r: ProbeResult): string {
  if (r.ok) {
    const bits = [`${r.ms} ms`];
    if (r.tokens !== undefined) bits.push(`${r.tokens} tokens`);
    if (r.finish) bits.push(`stopped: ${r.finish}`);
    return `OK      ${bits.join(", ")}`;
  }
  const why =
    r.reason === "status"
      ? `status ${r.status}`
      : r.reason === "timeout"
        ? `no answer within ${r.ms} ms`
        : r.reason === "bad-reply"
          ? r.thought
            ? "it only sent its thinking, no answer (try a larger token limit)"
            : "the reply had no usable text"
          : (r.reason ?? "failed");
  return `FAILED  ${why}${r.finish ? ` (stopped: ${r.finish})` : ""}`;
}

/** Returns the exit code: 0 when at least one model answered, 1 otherwise. */
export async function runProbe(cmd: ProbeCommand): Promise<number> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(cmd.modelsFile, "utf8"));
  } catch {
    cmd.write(`Could not read ${cmd.modelsFile}.`);
    return 1;
  }
  const parsed = ModelsConfigSchema.safeParse(raw);
  if (!parsed.success) {
    cmd.write(
      `${cmd.modelsFile} is not valid: ${parsed.error.issues[0]?.message ?? "unknown problem"}.`,
    );
    return 1;
  }
  const demo = parsed.data.activeProvider === "hosted-demo" ? parsed.data.hostedDemo : undefined;
  if (!demo) {
    cmd.write(
      "The probe needs the hosted demo settings (config/models.demo.json) with activeProvider hosted-demo.",
    );
    return 1;
  }
  const key = cmd.env.OPENROUTER_API_KEY?.trim();
  if (!key) {
    cmd.write(
      "The probe needs the OPENROUTER_API_KEY environment variable (it is read from the environment only and never printed).",
    );
    return 1;
  }
  cmd.write(
    `Probing ${demo.models.length} model(s) with a one-word question. Each may take up to ${(cmd.timeoutMs ?? 60_000) / 1000} s.`,
  );
  let results: ProbeResult[];
  try {
    results = await probeHostedModels({
      baseUrl: demo.baseUrl,
      models: demo.models,
      apiKey: key,
      ...(cmd.timeoutMs !== undefined ? { timeoutMs: cmd.timeoutMs } : {}),
    });
  } catch (e) {
    cmd.write(e instanceof Error ? e.message : "The probe could not run.");
    return 1;
  }
  const width = Math.max(...results.map((r) => r.model.length)) + 2;
  for (const r of results) cmd.write(`${pad(r.model, width)}${describe(r)}`);
  const good = results.filter((r) => r.ok);
  cmd.write(`${good.length} of ${results.length} models answered.`);
  if (good.length > 0) {
    const slowest = Math.max(...good.map((r) => r.ms));
    cmd.write(
      `The slowest answer took ${slowest} ms for a one-word reply. The demo gives each model ${demo.modelTimeoutMs} ms for a longer task.`,
    );
  }
  return good.length > 0 ? 0 : 1;
}
