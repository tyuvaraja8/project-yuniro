import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  AppConfigSchema,
  BrandConfigSchema,
  BrandIdSchema,
  PlatformProfileSchema,
  type PlatformProfile,
  type BrandConfig,
  ModelsConfigSchema,
  type AppConfig,
} from "@yuniro/engine";
import { createDemoGate, type AdvisoryProvider } from "@yuniro/engine";
import { createHostedDemoProvider, createLinkChecker } from "@yuniro/engine/network";
import { loadDemoSamples } from "./demo.js";
import { createApp, type App } from "./http.js";
import { createAnalysisService, type AnalysisService, type CompletionSummary } from "./service.js";
import { createLiveStaticFiles, loadStaticFiles } from "./static.js";
import { createFileStorage } from "./storage/file.js";
import { createMemoryStorage } from "./storage/memory.js";
import type { Storage } from "./storage/types.js";

export interface StartOptions {
  /** The project root that holds `config/`. */
  root: string;
  /** The settings file, relative to `root` (default `config/app.json`; the demo uses another). */
  appConfig?: string;
  /** The provider settings file, relative to `root` (default `config/models.json`; the demo uses `config/models.demo.json`). */
  modelsConfig?: string;
  /** Where the synthetic demo samples live (default `fixtures/demo`). Only used in demo mode. */
  demoSamplesDir?: string;
  /** Environment to read the demo key from (tests pass their own; default is the process). */
  env?: Record<string, string | undefined>;
  /** Re-read the web build on every request (for working on the screens). */
  liveWeb?: boolean;
  /** The built web app (default `dist/web` under `root`). */
  webDir?: string;
  /** Settings to override after the file is read (tests use `{ server: { port: 0 } }`). */
  overrides?: Partial<{ server: Partial<AppConfig["server"]> }>;
  log?: (entry: Record<string, unknown>) => void;
}

export interface Running {
  app: App;
  service: AnalysisService;
  storage: Storage;
  config: AppConfig;
  port: number;
  close(): Promise<void>;
}

async function readJson(path: string, what: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new Error(`Cannot read ${what} at ${path}.`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what} at ${path} is not valid JSON.`);
  }
}

function explain(
  what: string,
  error: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> },
): Error {
  const first = error.issues[0];
  const where = first && first.path.length > 0 ? ` (${first.path.map(String).join(".")})` : "";
  return new Error(`${what} is not valid${where}: ${first?.message ?? "unknown problem"}.`);
}

/** Read the configuration, build the offline pieces and start listening. */
export async function startServer(options: StartOptions): Promise<Running> {
  const configDir = join(options.root, "config");
  const resolvePath = (p: string): string => (isAbsolute(p) ? p : join(options.root, p));
  const log = options.log ?? ((entry) => void process.stderr.write(JSON.stringify(entry) + "\n"));

  const appFile = options.appConfig ?? "config/app.json";
  const appRaw = await readJson(resolvePath(appFile), appFile);
  const appParsed = AppConfigSchema.safeParse(appRaw);
  if (!appParsed.success) throw explain(appFile, appParsed.error);
  const config: AppConfig = {
    ...appParsed.data,
    server: { ...appParsed.data.server, ...(options.overrides?.server ?? {}) },
  };

  // the provider guard: refuses any provider that is not stub, local or the demo-only hosted one
  const modelsFile = options.modelsConfig ?? "config/models.json";
  const modelsParsed = ModelsConfigSchema.safeParse(
    await readJson(resolvePath(modelsFile), modelsFile),
  );
  if (!modelsParsed.success) throw explain(modelsFile, modelsParsed.error);
  const models = modelsParsed.data;

  // Demo mode (ADR-006, amended): a hosted model that may be sent ONLY the shipped synthetic samples.
  let advisory: AdvisoryProvider | undefined;
  let advisoryTimeoutMs: number | undefined;
  let advisoryTasks: Array<"rundown" | "review" | "explain"> | undefined;
  let demoSamples: Awaited<ReturnType<typeof loadDemoSamples>> = [];
  if (models.activeProvider === "hosted-demo" && models.hostedDemo) {
    const key = (options.env ?? process.env).OPENROUTER_API_KEY;
    if (key === undefined || key.trim() === "") {
      throw new Error(
        "Demo mode needs the OPENROUTER_API_KEY environment variable (a free OpenRouter key). It is read from the environment only and is never stored.",
      );
    }
    demoSamples = await loadDemoSamples(
      resolvePath(options.demoSamplesDir ?? config.demoSamplesDir ?? join("fixtures", "demo")),
    );
    if (demoSamples.length === 0) {
      throw new Error("Demo mode needs at least one synthetic sample in the demo samples folder.");
    }
    advisory = createHostedDemoProvider({
      config: models.hostedDemo,
      apiKey: key.trim(),
      gate: createDemoGate(demoSamples),
      onAttempt: (a) => log({ event: "model_attempt", ...a }),
      ...(models.hostedDemo.logReplies
        ? {
            onReply: (r: { model: string; chars: number; preview: string; finish?: string }) =>
              log({ event: "model_reply", ...r }),
          }
        : {}),
    });
    advisoryTimeoutMs = models.hostedDemo.timeoutMs;
    advisoryTasks = models.hostedDemo.tasks;
  }

  // The demo samples are also offered without the AI when the settings name a folder (npm run demo).
  const samplesFolder = options.demoSamplesDir ?? config.demoSamplesDir;
  if (!advisory && samplesFolder) {
    try {
      demoSamples = await loadDemoSamples(resolvePath(samplesFolder));
    } catch {
      log({
        event: "warning",
        message: `The demo samples folder "${samplesFolder}" could not be read, so no demo samples are offered.`,
      });
    }
  }

  // every brand file in config/brands is a selectable ruleset; its id is the file name
  const brands = new Map<string, BrandConfig>();
  const brandDir = join(configDir, "brands");
  let brandFiles: string[];
  try {
    brandFiles = (await readdir(brandDir, { withFileTypes: true }))
      .filter((e) => e.isFile() && e.name.endsWith(".json"))
      .map((e) => e.name)
      .sort();
  } catch {
    throw new Error(`Cannot read the brands folder at ${brandDir}.`);
  }
  for (const file of brandFiles) {
    const id = file.slice(0, -".json".length);
    if (!BrandIdSchema.safeParse(id).success) continue; // not a usable id: not a brand file
    const parsed = BrandConfigSchema.safeParse(
      await readJson(join(brandDir, file), `brand file ${file}`),
    );
    if (!parsed.success) throw explain(`brand file ${file}`, parsed.error);
    brands.set(id, parsed.data);
  }
  if (!brands.has(config.brand)) {
    throw new Error(
      `The default brand "${config.brand}" has no file in config/brands (it needs ${config.brand}.json).`,
    );
  }

  // every file in config/profiles is a platform profile; its id is the file name (sfmc is built in)
  const extraProfiles: Record<string, PlatformProfile> = {};
  const profileDir = join(configDir, "profiles");
  let profileFiles: string[] = [];
  try {
    profileFiles = (await readdir(profileDir, { withFileTypes: true }))
      .filter((e) => e.isFile() && e.name.endsWith(".json"))
      .map((e) => e.name)
      .sort();
  } catch {
    /* no profiles folder: only the built-in SFMC profile */
  }
  for (const file of profileFiles) {
    const id = file.slice(0, -".json".length);
    if (id === "sfmc") {
      throw new Error(`Profile file ${file} can not be used: sfmc is built in and reserved.`);
    }
    const parsed = PlatformProfileSchema.safeParse(
      await readJson(join(profileDir, file), `profile file ${file}`),
    );
    if (!parsed.success) throw explain(`profile file ${file}`, parsed.error);
    if (parsed.data.id !== id) {
      throw new Error(
        `Profile file ${file}: its id "${parsed.data.id}" must match the file name (${id}).`,
      );
    }
    extraProfiles[id] = parsed.data;
  }

  const resolve = (p: string): string => (isAbsolute(p) ? p : join(options.root, p));

  let recorded: unknown;
  if (config.linkCheck.mode === "recorded") {
    recorded = await readJson(
      resolve(config.linkCheck.recordedFile as string),
      "the recorded link results",
    );
  }
  const checker = createLinkChecker(config.linkCheck, recorded !== undefined ? { recorded } : {});

  const ttlMs = config.storage.ttlSeconds * 1000;
  const storage =
    config.storage.mode === "file"
      ? await createFileStorage({ dir: resolve(config.storage.dataDir as string), ttlMs })
      : createMemoryStorage({ ttlMs });

  const service = createAnalysisService({
    storage,
    checker,
    brands: Object.fromEntries(brands),
    defaultBrand: config.brand,
    ...(advisory ? { advisory } : {}),
    ...(advisoryTimeoutMs !== undefined ? { advisoryTimeoutMs } : {}),
    ...(advisoryTasks ? { advisoryTasks } : {}),
    demoSamples,
    profiles: extraProfiles,
    ...(config.hooks.dropFolder
      ? {
          onComplete: async (summary: CompletionSummary) => {
            // one small file per finished analysis: ids and counts, never the email
            const dir = resolvePath(config.hooks.dropFolder as string);
            await mkdir(dir, { recursive: true });
            await writeFile(
              join(dir, `${summary.id}.json`),
              JSON.stringify(summary, null, 2) + "\n",
            );
          },
        }
      : {}),
    log,
  });
  const webDir = options.webDir ?? join(options.root, "dist", "web");
  const staticFiles = options.liveWeb
    ? createLiveStaticFiles(webDir)
    : await loadStaticFiles(webDir);
  const app = createApp({
    service,
    host: config.server.host,
    port: config.server.port,
    staticFiles,
    log,
  });
  const { port } = await app.listen();

  const sweep = setInterval(() => void storage.purgeExpired().catch(() => undefined), 60_000);
  sweep.unref();

  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(config.server.host)) {
    log({
      event: "warning",
      message:
        "server.host is not a loopback address: other machines on the network can reach this server.",
    });
  }
  if (advisory) {
    log({
      event: "warning",
      message: `Demo mode is ON: the ${demoSamples.length} shipped synthetic sample(s), and nothing else, may be sent to a hosted model (${models.hostedDemo?.models.join(", then ")}). Pasted or edited email is never sent.`,
    });
  }
  log({
    event: "started",
    port,
    linkCheckMode: checker.mode,
    storageMode: storage.mode,
    llm: advisory ? "hosted-demo" : "off",
  });
  return {
    app,
    service,
    storage,
    config,
    port,
    close: async () => {
      clearInterval(sweep);
      await app.close();
    },
  };
}
