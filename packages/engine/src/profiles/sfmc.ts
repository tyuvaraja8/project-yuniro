import type { PlatformProfile } from "./types.js";

/**
 * Starter lists from SPEC Appendix C (written from general SFMC knowledge, not copied from SFMC
 * documentation; validate against real templates and record corrections in docs/decisions.md).
 * Names are matched case-insensitively and stored lowercase.
 */
export const sfmcProfile: PlatformProfile = {
  id: "sfmc",
  systemStrings: [
    "unsub_center_url",
    "view_email_url",
    "profile_center_url",
    "subscription_center_url",
    "_subscriberkey",
    "emailname_",
    "xtmonth",
    "xtday",
    "xtyear",
    "member_busname",
    "member_addr",
    "member_city",
    "member_state",
    "member_postalcode",
    "member_country",
  ],
  shorteners: [
    "bit.ly",
    "t.co",
    "tinyurl.com",
    "goo.gl",
    "ow.ly",
    "buff.ly",
    "is.gd",
    "rebrand.ly",
    "cutt.ly",
  ],
  placeholderHrefs: ["tbd", "[link]", "your-link-here", "example.com"],
  stagingLabels: ["staging", "stage", "dev", "test", "qa"],
  exemptSchemes: ["mailto", "tel", "sms"],
  redirectFunctions: ["redirectto", "cloudpagesurl", "micrositeurl"],
};
