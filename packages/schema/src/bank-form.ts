import { z } from "zod";
import { normalizeSourceUrl } from "./source.js";

/**
 * Registering a bank by its official Arabic and English site URLs (SFT-28 / S-28).
 * Errors are codes; the web app shows them in the administrator's language.
 */
export const BANK_FORM_ERROR_CODES = [
  "required",
  "tooLong",
  "invalidUrl",
  "httpsOnly",
  "oneSiteRequired",
  "invalidCadence",
  "duplicateDomain",
] as const;
export type BankFormErrorCode = (typeof BANK_FORM_ERROR_CODES)[number];

export const DEFAULT_CRAWL_CADENCE_DAYS = 7;
export const MIN_CRAWL_CADENCE_DAYS = 1;
export const MAX_CRAWL_CADENCE_DAYS = 90;

/**
 * Validate and normalise an official site URL before it is stored: HTTPS only, lowercase host,
 * no default port, no credentials, no query or fragment, and no trailing slash after a path.
 * Returns null when the URL is not acceptable. (SFT-21's rules on what an official origin is
 * still apply: `normalizeSourceUrl` does the parsing.)
 */
export function normaliseBankSiteUrl(candidate: string): string | null {
  const parsed = normalizeSourceUrl(candidate.trim());
  if (!parsed) return null;
  const url = new URL(parsed);
  if (url.protocol !== "https:") return null;
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : "/";
  return `${url.origin}${path}`;
}

/** The domain two registrations are compared on: the host without a leading "www.". */
export function bankDomainOf(siteUrl: string): string {
  return new URL(siteUrl).hostname.replace(/^www\./, "");
}

const siteUrl = z
  .string()
  .trim()
  .max(2048, { error: "tooLong" })
  .transform((value, ctx) => {
    if (value === "") return null;
    if (/^http:\/\//i.test(value)) {
      ctx.addIssue({ code: "custom", message: "httpsOnly" });
      return z.NEVER;
    }
    const normalised = normaliseBankSiteUrl(value);
    if (!normalised) {
      ctx.addIssue({ code: "custom", message: "invalidUrl" });
      return z.NEVER;
    }
    return normalised;
  });

export const bankFormSchema = z
  .object({
    nameAr: z.string().trim().min(1, { error: "required" }).max(200, { error: "tooLong" }),
    nameEn: z.string().trim().min(1, { error: "required" }).max(200, { error: "tooLong" }),
    siteUrlAr: siteUrl,
    siteUrlEn: siteUrl,
    crawlCadenceDays: z
      .string()
      .trim()
      .transform((value, ctx) => {
        const days = Number(value);
        if (
          !Number.isInteger(days) ||
          days < MIN_CRAWL_CADENCE_DAYS ||
          days > MAX_CRAWL_CADENCE_DAYS
        ) {
          ctx.addIssue({ code: "custom", message: "invalidCadence" });
          return z.NEVER;
        }
        return days;
      }),
  })
  .superRefine((value, ctx) => {
    // Either URL may be left empty, but not both: the crawler needs somewhere to start.
    if (value.siteUrlAr === null && value.siteUrlEn === null) {
      ctx.addIssue({ code: "custom", path: ["siteUrlAr"], message: "oneSiteRequired" });
      ctx.addIssue({ code: "custom", path: ["siteUrlEn"], message: "oneSiteRequired" });
    }
  });

export type BankFormInput = z.input<typeof bankFormSchema>;
export type BankFormValues = z.output<typeof bankFormSchema>;
export type BankFormErrors = Partial<Record<keyof BankFormInput, BankFormErrorCode>>;

function isErrorCode(value: string): value is BankFormErrorCode {
  return (BANK_FORM_ERROR_CODES as readonly string[]).includes(value);
}

export function parseBankForm(
  input: unknown,
): { ok: true; values: BankFormValues } | { ok: false; errors: BankFormErrors } {
  const result = bankFormSchema.safeParse(input);
  if (result.success) return { ok: true, values: result.data };
  const errors: BankFormErrors = {};
  for (const issue of result.error.issues) {
    const field = issue.path[0] as keyof BankFormInput;
    if (errors[field]) continue;
    errors[field] = isErrorCode(issue.message) ? issue.message : "required";
  }
  return { ok: false, errors };
}
