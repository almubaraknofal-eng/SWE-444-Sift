"use client";
import Link from "next/link";
import { useActionState, useEffect } from "react";
import {
  DEFAULT_CRAWL_CADENCE_DAYS,
  MAX_CRAWL_CADENCE_DAYS,
  MIN_CRAWL_CADENCE_DAYS,
  type BankFormInput,
} from "@sift/schema";
import type { Locale } from "@/lib/locale";
import type { Messages } from "@/lib/i18n";
import type { BankFormState } from "@/app/[locale]/admin/(area)/banks/actions";
import { inputStyle, primaryButton, textLink } from "@/components/auth/styles";

type Props = {
  locale: Locale;
  copy: Messages["admin"]["banks"]["form"];
  action: (previous: BankFormState, form: FormData) => Promise<BankFormState>;
};

type Field = keyof BankFormInput;

/** Register a bank by its official Arabic and English sites (SFT-48). */
export function BankForm({ locale, copy, action }: Props) {
  const [state, submit, pending] = useActionState(action, {
    values: null,
    errors: {},
    formError: null,
    existing: null,
  });
  useEffect(() => {
    document.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [state]);

  const input = (
    field: Field,
    label: string,
    opts: { dir: "rtl" | "ltr"; type?: string; hint?: string },
  ) => {
    const code = state.errors[field];
    const hintId = opts.hint ? `${field}-hint` : undefined;
    const errorId = code ? `${field}-error` : undefined;
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <label htmlFor={field} className="text-start font-medium">
          {label}
        </label>
        <input
          id={field}
          name={field}
          type={opts.type ?? "text"}
          dir={opts.dir}
          className={inputStyle}
          defaultValue={
            state.values?.[field] ??
            (field === "crawlCadenceDays" ? String(DEFAULT_CRAWL_CADENCE_DAYS) : "")
          }
          aria-invalid={Boolean(code)}
          aria-describedby={[hintId, errorId].filter(Boolean).join(" ") || undefined}
          {...(field === "crawlCadenceDays"
            ? {
                inputMode: "numeric" as const,
                min: MIN_CRAWL_CADENCE_DAYS,
                max: MAX_CRAWL_CADENCE_DAYS,
              }
            : {})}
        />
        {opts.hint && (
          <p id={hintId} className="text-start text-label text-platinum-deep">
            {opts.hint}
          </p>
        )}
        {code && (
          <p id={errorId} className="text-start text-label font-semibold text-graphite">
            {copy.errors[code]}
          </p>
        )}
      </div>
    );
  };

  return (
    <form
      // Remount after each response so the fields show what was submitted.
      key={JSON.stringify(state.values)}
      action={submit}
      aria-busy={pending}
      noValidate
      className="flex flex-col gap-6 rounded-lg border border-line bg-white p-5 sm:p-6"
    >
      <p className="text-start text-platinum-deep">{copy.hint}</p>
      {state.formError && (
        <div role="alert" className="flex flex-col gap-2 rounded-md border border-graphite p-4">
          <p className="text-start font-medium">{copy.formErrors[state.formError]}</p>
          {state.existing && (
            <Link className={textLink} href={`/${locale}/admin/banks/${state.existing.id}`}>
              {copy.existing.replace("{bank}", state.existing.name)}
            </Link>
          )}
        </div>
      )}
      <div className="grid gap-5 sm:grid-cols-2">
        {input("nameAr", copy.nameAr, { dir: "rtl" })}
        {input("nameEn", copy.nameEn, { dir: "ltr" })}
        {input("siteUrlAr", copy.siteUrlAr, { dir: "ltr", type: "url", hint: copy.siteHint })}
        {input("siteUrlEn", copy.siteUrlEn, { dir: "ltr", type: "url", hint: copy.siteHint })}
      </div>
      <div className="max-w-xs">
        {input("crawlCadenceDays", copy.cadence, {
          dir: "ltr",
          type: "number",
          hint: copy.cadenceHint,
        })}
      </div>
      <div className="flex flex-wrap items-center gap-4 border-t border-line pt-5">
        <button type="submit" className={primaryButton} disabled={pending}>
          {pending ? copy.pending : copy.submit}
        </button>
        <Link className={textLink} href={`/${locale}/admin/banks`}>
          {copy.back}
        </Link>
      </div>
    </form>
  );
}
