/**
 * @sift/schema — shared domain definitions.
 *
 * Anything both the web app and the ingestion worker need to agree on lives here,
 * defined once. The extraction schema (Zod, S-44 / K-12) is in extraction.ts.
 */

/** The two locales Sift ships in. Arabic is listed first: it is not a translation of English. */
export const LOCALES = ["ar", "en"] as const;

export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "ar";

/** Text direction for a locale — used to set `dir` on <html>. */
export function directionOf(locale: Locale): "rtl" | "ltr" {
  return locale === "ar" ? "rtl" : "ltr";
}

export function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value);
}

export { httpSourceHost, isOfficialSourceUrl, normalizeSourceUrl } from "./source.js";
export { canonicalCardUrl, normaliseCardName } from "./card-identity.js";
export * from "./card-form.js";
export * from "./bank-form.js";
export * from "./extraction.js";
export * from "./pending-request.js";
export * from "./withdrawal-request.js";
export * from "./diff.js";
export * from "./change-review.js";
export * from "./page-key.js";
