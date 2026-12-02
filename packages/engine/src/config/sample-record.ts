import type { BrandConfig } from "./brand.js";

/**
 * A sample record: stand-in values for the fields emails commonly use, so Auto fixes can give a
 * personalization a fallback ("Hi there" when a first name is missing) without anyone typing it. It is
 * a simulated subscriber record, not real data, and only fields with a natural stand-in are listed:
 * anything that must be real (an order number, a balance, a surname, a promo code) is left out on
 * purpose, so a missing one is reported and never papered over. A brand's own `tokenDefaults` take
 * priority over everything here.
 *
 * Keys are normalized: lower case, with spaces, underscores and hyphens removed.
 */
export const SAMPLE_RECORD: Readonly<Record<string, string>> = {
  firstname: "Jake",
  fname: "Jake",
  givenname: "Jake",
  subscriberfirstname: "Jake",
  fullname: "Jake Smith",
  customername: "Jake Smith",
  subscribername: "Jake Smith",
  contactname: "Jake Smith",
  tier: "Gold",
  loyaltytier: "Gold",
  membertier: "Gold",
  membershiplevel: "Gold",
  memberlevel: "Gold",
  city: "Chicago",
  town: "Chicago",
  state: "Illinois",
  country: "United States",
  company: "Acme Corp",
  companyname: "Acme Corp",
  organization: "Acme Corp",
  organisation: "Acme Corp",
  store: "Downtown Store",
  storename: "Downtown Store",
  location: "Chicago",
  email: "jake@example.com",
  emailaddress: "jake@example.com",
};

export interface RecordEntry {
  name: string;
  value: string;
}

/**
 * Words that mark a field as real data a stand-in would misstate (an order number, a balance, a
 * surname, a promo code, a date, a link). Such a field is never filled in automatically: a person
 * types the value.
 */
const MUST_BE_REAL = new Set([
  "id",
  "number",
  "num",
  "no",
  "order",
  "balance",
  "amount",
  "total",
  "subtotal",
  "price",
  "cost",
  "points",
  "code",
  "promo",
  "coupon",
  "voucher",
  "discount",
  "surname",
  "last",
  "url",
  "link",
  "date",
  "expiry",
  "expires",
  "expiration",
  "account",
  "tracking",
  "phone",
  "mobile",
  "address",
  "street",
  "zip",
  "postcode",
  "invoice",
  "payment",
  "card",
  "password",
  "token",
  "otp",
  "pin",
  "key",
  "refund",
  "saving",
  "savings",
  "name",
]);

/** The words of a field name (camelCase, snake_case, spaces or hyphens), lower case. */
function wordsOf(name: string): string[] | undefined {
  if (!/^[A-Za-z0-9_\s-]+$/.test(name)) return undefined;
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter((w) => w !== "")
    .map((w) => w.toLowerCase());
}

/**
 * A stand-in for a field the record does not list: "your" and the field's own words
 * (`FavoriteTeam` becomes "your favorite team"). Nothing for a field that must be real data.
 */
function generatedFor(name: string): string | undefined {
  const words = wordsOf(name);
  if (!words || words.length === 0 || words.some((w) => MUST_BE_REAL.has(w))) return undefined;
  const out = `your ${words.join(" ")}`;
  return isSafeFallback(out) ? out : undefined;
}

/** The form a field name is compared in: lower case, no spaces, underscores or hyphens. */
export const normalizeName = (name: string): string => name.toLowerCase().replace(/[\s_-]/g, "");

/**
 * A fallback goes inside an AMPscript string, so it must be a short plain one-liner: no quotes,
 * backslashes, angle brackets, control characters or personalization code.
 */
export function isSafeFallback(value: string): boolean {
  if (value === "" || value.length > 100) return false;
  if (/["'<>&\\]/.test(value) || value.includes("%%")) return false;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
    // invisible and direction-changing characters
    if ((c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e)) return false;
    if ((c >= 0x2066 && c <= 0x2069) || c === 0xfeff) return false;
  }
  return true;
}

/** The brand's own entries by normalized name. The FIRST entry for a name wins, everywhere. */
function brandEntries(brand: Pick<BrandConfig, "tokenDefaults">): Map<string, RecordEntry> {
  const own = new Map<string, RecordEntry>();
  for (const [name, value] of Object.entries(brand.tokenDefaults)) {
    const key = normalizeName(name);
    if (!own.has(key)) own.set(key, { name, value });
  }
  return own;
}

/** True when the brand's own settings (not the built-in record) name this field. */
export function brandNames(brand: Pick<BrandConfig, "tokenDefaults">, name: string): boolean {
  return brandEntries(brand).has(normalizeName(name));
}

/**
 * The fallback to use for a field: the brand's own value if it names the field (an unusable one means
 * no fallback, never a silent substitute), otherwise the sample record's, otherwise one made from the
 * field's own name, and nothing at all for a field that must be real data.
 */
export function defaultFor(
  brand: Pick<BrandConfig, "tokenDefaults">,
  name: string,
): string | undefined {
  const key = normalizeName(name);
  const own = brandEntries(brand).get(key);
  if (own) return isSafeFallback(own.value) ? own.value : undefined;
  return SAMPLE_RECORD[key] ?? generatedFor(name);
}

/** The record in effect for a brand: the built-in fields, with the brand's own values over them. */
export function effectiveSampleRecord(brand: Pick<BrandConfig, "tokenDefaults">): RecordEntry[] {
  const merged = new Map<string, RecordEntry>();
  for (const [name, value] of Object.entries(SAMPLE_RECORD)) merged.set(name, { name, value });
  for (const [key, entry] of brandEntries(brand)) {
    if (isSafeFallback(entry.value)) merged.set(key, entry);
    else merged.delete(key);
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}
