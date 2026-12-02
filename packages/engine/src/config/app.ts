import { z } from "zod";

/**
 * The offline switches (ADR-006, SPEC section 20). The shipped defaults make no network call:
 * link checking is off and state lives in memory only. Live link checking is network egress, so it
 * is refused unless the operator also acknowledges that URLs will be sent to the hosts named in
 * the email.
 */

const LinkCheckSchema = z
  .object({
    mode: z.enum(["off", "recorded", "live"]).default("off"),
    acknowledgeEgress: z.boolean().default(false),
    /** Recorded mode: a JSON list of link results to read (no request is made). */
    recordedFile: z.string().min(1).optional(),
  })
  .refine((c) => c.mode !== "recorded" || c.recordedFile !== undefined, {
    message: 'recorded link checking needs a "recordedFile"',
    path: ["recordedFile"],
  })
  .refine((c) => c.mode !== "live" || c.acknowledgeEgress, {
    message:
      'live link checking needs "acknowledgeEgress": true (it sends URLs to the hosts in the email)',
    path: ["acknowledgeEgress"],
  });

const StorageSchema = z
  .object({
    mode: z.enum(["memory", "file"]).default("memory"),
    /** Seconds an analysis is kept: positive, at most one day. */
    ttlSeconds: z.number().int().positive().max(86400).default(3600),
    dataDir: z.string().min(1).optional(),
  })
  .refine((s) => s.mode !== "file" || s.dataDir !== undefined, {
    message: "the file store needs a dataDir",
    path: ["dataDir"],
  });

const ServerSchema = z.object({
  /** Loopback by default: the product is reachable from this machine only. */
  host: z.string().min(1).default("127.0.0.1"),
  /** 0 means "any free port" (tests). */
  port: z.number().int().min(0).max(65535).default(3000),
});

/** Folder names a drop folder must never use: project folders, and names Windows treats as devices. */
const RESERVED_FOLDERS = new Set([
  "config",
  "src",
  "dist",
  "docs",
  "apps",
  "packages",
  "scripts",
  "fixtures",
  "web",
  "node_modules",
  "con",
  "prn",
  "aux",
  "nul",
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
]);

/** Optional hooks. Off unless configured, and they only ever carry ids and counts, never content. */
const HooksSchema = z
  .object({
    /** A plain folder name under the project root; one small JSON file is written per finished analysis. */
    dropFolder: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, "dropFolder is a plain folder name, not a path")
      .refine((n) => !RESERVED_FOLDERS.has(n.toLowerCase()), {
        message:
          "dropFolder can not be a project folder or a device name; pick a new name such as hook-drop",
      })
      .optional(),
  })
  .default({});

/** A relative folder under the project root (no leading slash, no `..`), for the demo samples. */
const RelativeFolder = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$/, "a plain relative folder such as demo-samples")
  .refine((p) => !p.split("/").includes(".."), { message: "a folder can not climb out with .." });

export const AppConfigSchema = z.object({
  /** File name (no path) of a brand ruleset in config/brands/. */
  brand: z
    .string()
    .min(1)
    .refine((b) => !/[\\/]/.test(b), { message: "a brand is a file name, not a path" })
    .default("example-brand"),
  server: ServerSchema.default({ host: "127.0.0.1", port: 3000 }),
  linkCheck: LinkCheckSchema.default({ mode: "off", acknowledgeEgress: false }),
  storage: StorageSchema.default({ mode: "memory", ttlSeconds: 3600 }),
  hooks: HooksSchema,
  /** A folder of synthetic demo emails offered on the Analyze page (the demo settings name one). */
  demoSamplesDir: RelativeFolder.optional(),
});
export type AppConfig = z.infer<typeof AppConfigSchema>;
