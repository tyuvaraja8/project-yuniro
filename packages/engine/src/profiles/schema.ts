import { z } from "zod";
import type { PlatformProfile } from "./types.js";

/**
 * A platform profile is plain data: lists of names the checks compare against. Writing a new one means
 * writing a JSON file in `config/profiles/`; nothing in the engine changes. The lists are lowercase
 * because the checks compare them lowercase.
 */

export const ProfileIdSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9-]{0,31}$/,
    "a profile id is a short lowercase name such as sfmc or braze-eu",
  );

const names = z
  .array(
    z
      .string()
      .min(1)
      .max(120)
      .refine((s) => s === s.toLowerCase(), "names are lowercase"),
  )
  .max(200);

/** Schemes that must never be exempted: they would hide a real destination from the link checks. */
const NEVER_EXEMPT = new Set(["http", "https", "javascript", "data", "vbscript", "file"]);

export const PlatformProfileSchema = z
  .object({
    id: ProfileIdSchema,
    systemStrings: names,
    shorteners: names,
    placeholderHrefs: names,
    stagingLabels: names,
    exemptSchemes: names.refine((l) => !l.some((s) => NEVER_EXEMPT.has(s)), {
      message: "http, https, javascript and similar schemes can not be exempt from link checks",
    }),
    redirectFunctions: names,
  })
  .strict() satisfies z.ZodType<PlatformProfile>;
