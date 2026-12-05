"use client";
import Link from "next/link";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import {
  CAP_PERIODS,
  CARD_NETWORKS,
  CARD_REWARD_TYPES,
  CARD_TEXT_FIELDS,
  FEE_FIELDS,
  RATE_UNITS,
  SHARIA_CHOICES,
  SPENDING_CATEGORIES,
  emptyTier,
  type CardFormErrors,
  type CardFormInput,
} from "@sift/schema";
import type { Locale } from "@/lib/locale";
import type { Messages } from "@/lib/i18n";
import type { CardFormState } from "@/app/[locale]/admin/(area)/cards/actions";
import { inputStyle, primaryButton, secondaryButton, textLink } from "@/components/auth/styles";

type Props = {
  locale: Locale;
  copy: Messages["admin"]["cards"]["form"];
  tierCopy: Messages["rewardTiers"];
  banks: { id: string; name: string }[];
  initial: CardFormInput;
  action: (previous: CardFormState, form: FormData) => Promise<CardFormState>;
};

type Tier = CardFormInput["tiers"][number];
const number = (template: string, n: number) => template.replace("{number}", String(n));

/**
 * The bilingual card form (SFT-45). The whole card travels as one JSON payload; the server
 * validates it with the shared schema (@sift/schema) and answers with one error per field.
 */
export function CardForm({ locale, copy, tierCopy, banks, initial, action }: Props) {
  const [card, setCard] = useState<CardFormInput>(initial);
  const [state, submit, pending] = useActionState(action, { errors: {}, formError: null });
  const [errors, setErrors] = useState<CardFormErrors>({});
  useEffect(() => {
    setErrors(state.errors);
    // Move focus to the first field that needs attention, or to the summary.
    requestAnimationFrame(() => {
      const target =
        document.querySelector<HTMLElement>("[aria-invalid=true]") ??
        document.getElementById("card-form-summary");
      target?.focus();
    });
  }, [state]);

  const set = (patch: Partial<CardFormInput>) => setCard((c) => ({ ...c, ...patch }));
  const setTiers = (tiers: Tier[]) => {
    // Tier errors are keyed by position, so they no longer apply once tiers move.
    setErrors((e) =>
      Object.fromEntries(Object.entries(e).filter(([k]) => !k.startsWith("tiers."))),
    );
    set({ tiers });
  };
  const setTier = (index: number, patch: Partial<Tier>) =>
    set({ tiers: card.tiers.map((t, i) => (i === index ? { ...t, ...patch } : t)) });
  const move = (from: number, to: number) => {
    const tiers = [...card.tiers];
    const [tier] = tiers.splice(from, 1);
    if (tier) tiers.splice(to, 0, tier);
    setTiers(tiers);
  };
  const error = (path: string) => errors[path];
  const message = (path: string) => {
    const code = error(path);
    return code ? copy.errors[code] : null;
  };

  return (
    <form action={submit} aria-busy={pending} className="flex flex-col gap-8" noValidate>
      <input type="hidden" name="payload" value={JSON.stringify(card)} />
      {state.formError && (
        <p
          id="card-form-summary"
          tabIndex={-1}
          role="alert"
          className="rounded-md border border-graphite bg-white p-4 text-start font-medium outline-none"
        >
          {copy.formErrors[state.formError]}
        </p>
      )}

      <Section title={copy.basics}>
        <Field id="bankId" label={copy.bank} error={message("bankId")}>
          <select
            id="bankId"
            className={inputStyle}
            value={card.bankId}
            aria-invalid={Boolean(error("bankId"))}
            aria-describedby={error("bankId") ? "bankId-error" : undefined}
            onChange={(e) => set({ bankId: e.target.value })}
          >
            <option value="">{copy.chooseBank}</option>
            {banks.map((bank) => (
              <option key={bank.id} value={bank.id}>
                {bank.name}
              </option>
            ))}
          </select>
        </Field>
        <Field
          id="sourceUrl"
          label={copy.sourceUrl}
          hint={copy.sourceHint}
          error={message("sourceUrl")}
        >
          <TextInput
            id="sourceUrl"
            dir="ltr"
            type="url"
            value={card.sourceUrl}
            invalid={Boolean(error("sourceUrl"))}
            onChange={(sourceUrl) => set({ sourceUrl })}
          />
        </Field>
        <div className="grid gap-5 sm:grid-cols-3">
          <Field id="rewardType" label={copy.rewardType} error={message("rewardType")}>
            <Select
              id="rewardType"
              value={card.rewardType}
              options={[
                // Blank only when a reviewer rejected the extracted value: they must choose one.
                ...((card.rewardType as string) === ""
                  ? [["", copy.chooseRewardType] as const]
                  : []),
                ...CARD_REWARD_TYPES.map((v) => [v, tierCopy.reward[v]] as const),
              ]}
              onChange={(rewardType) => set({ rewardType: rewardType as Tier["rewardType"] })}
            />
          </Field>
          <Field id="network" label={copy.network} error={message("network")}>
            <Select
              id="network"
              value={card.network}
              options={[
                ["", copy.notPublished],
                ...CARD_NETWORKS.map((v) => [v, copy.networks[v]] as const),
              ]}
              onChange={(network) => set({ network: network as CardFormInput["network"] })}
            />
          </Field>
          <Field id="shariaCompliant" label={copy.sharia} error={message("shariaCompliant")}>
            <Select
              id="shariaCompliant"
              value={card.shariaCompliant}
              options={SHARIA_CHOICES.map((v) => [v, copy.shariaChoices[v]])}
              onChange={(v) => set({ shariaCompliant: v as CardFormInput["shariaCompliant"] })}
            />
          </Field>
        </div>
        <Field
          id="minMonthlyIncome"
          label={copy.minIncome}
          hint={copy.amountHint}
          error={message("minMonthlyIncome")}
        >
          <AmountInput
            id="minMonthlyIncome"
            value={card.minMonthlyIncome}
            invalid={Boolean(error("minMonthlyIncome"))}
            onChange={(minMonthlyIncome) => set({ minMonthlyIncome })}
          />
        </Field>
      </Section>

      <Section title={copy.fees} hint={copy.amountHint}>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {FEE_FIELDS.map((field) => (
            <Field
              key={field}
              id={`fees.${field}`}
              label={copy.fee[field]}
              error={message(`fees.${field}`)}
            >
              <AmountInput
                id={`fees.${field}`}
                value={card.fees[field]}
                invalid={Boolean(error(`fees.${field}`))}
                onChange={(value) => set({ fees: { ...card.fees, [field]: value } })}
              />
            </Field>
          ))}
        </div>
      </Section>

      <Section title={copy.text} hint={copy.textHint}>
        <div className="grid gap-6 lg:grid-cols-2">
          {(["ar", "en"] as const).map((lang) => (
            <fieldset
              key={lang}
              lang={lang}
              className="flex flex-col gap-4 rounded-md border border-line p-4"
            >
              <legend className="px-1 font-semibold">
                {lang === "ar" ? copy.langAr : copy.langEn}
              </legend>
              {CARD_TEXT_FIELDS.map((field) => {
                const path = `text.${lang}.${field}`;
                const value = card.text[lang][field];
                const update = (v: string) =>
                  set({ text: { ...card.text, [lang]: { ...card.text[lang], [field]: v } } });
                return (
                  <Field key={field} id={path} label={copy.fields[field]} error={message(path)}>
                    {field === "name" ? (
                      <TextInput
                        id={path}
                        dir={lang === "ar" ? "rtl" : "ltr"}
                        value={value}
                        invalid={Boolean(error(path))}
                        onChange={update}
                      />
                    ) : (
                      <textarea
                        id={path}
                        dir={lang === "ar" ? "rtl" : "ltr"}
                        rows={3}
                        className={inputStyle}
                        value={value}
                        aria-invalid={Boolean(error(path))}
                        aria-describedby={error(path) ? `${path}-error` : undefined}
                        onChange={(e) => update(e.target.value)}
                      />
                    )}
                  </Field>
                );
              })}
            </fieldset>
          ))}
        </div>
      </Section>

      <Section title={copy.tiers} hint={copy.tiersHint}>
        {card.tiers.length === 0 && <p className="text-start text-platinum-deep">{copy.noTiers}</p>}
        <ol className="flex flex-col gap-4">
          {card.tiers.map((tier, index) => {
            const p = (field: string) => `tiers.${index}.${field}`;
            const n = index + 1;
            return (
              <li key={index} className="flex flex-col gap-4 rounded-md border border-line p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold">{number(copy.tierLabel, n)}</h3>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className={secondaryButton}
                      disabled={index === 0}
                      aria-label={number(copy.moveUp, n)}
                      onClick={() => move(index, index - 1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className={secondaryButton}
                      disabled={index === card.tiers.length - 1}
                      aria-label={number(copy.moveDown, n)}
                      onClick={() => move(index, index + 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className={secondaryButton}
                      onClick={() => setTiers(card.tiers.filter((_, i) => i !== index))}
                    >
                      {number(copy.removeTier, n)}
                    </button>
                  </div>
                </div>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <Field
                    id={p("rewardType")}
                    label={tierCopy.type}
                    error={message(p("rewardType"))}
                  >
                    <Select
                      id={p("rewardType")}
                      value={tier.rewardType}
                      options={CARD_REWARD_TYPES.map((v) => [v, tierCopy.reward[v]])}
                      onChange={(v) => setTier(index, { rewardType: v as Tier["rewardType"] })}
                    />
                  </Field>
                  <Field
                    id={p("spendingCategory")}
                    label={tierCopy.categoryLabel}
                    error={message(p("spendingCategory"))}
                  >
                    <Select
                      id={p("spendingCategory")}
                      value={tier.spendingCategory}
                      options={SPENDING_CATEGORIES.map((v) => [v, tierCopy.category[v]])}
                      onChange={(v) =>
                        setTier(index, { spendingCategory: v as Tier["spendingCategory"] })
                      }
                    />
                  </Field>
                  <Field id={p("rate")} label={tierCopy.rate} error={message(p("rate"))}>
                    <AmountInput
                      id={p("rate")}
                      value={tier.rate}
                      invalid={Boolean(error(p("rate")))}
                      onChange={(rate) => setTier(index, { rate })}
                    />
                  </Field>
                  <Field id={p("rateUnit")} label={copy.rateUnit} error={message(p("rateUnit"))}>
                    <Select
                      id={p("rateUnit")}
                      value={tier.rateUnit}
                      options={RATE_UNITS.map((v) => [v, copy.rateUnits[v]])}
                      onChange={(v) => setTier(index, { rateUnit: v as Tier["rateUnit"] })}
                    />
                  </Field>
                  <Field id={p("cap")} label={tierCopy.cap} error={message(p("cap"))}>
                    <AmountInput
                      id={p("cap")}
                      value={tier.cap}
                      invalid={Boolean(error(p("cap")))}
                      onChange={(cap) => setTier(index, { cap })}
                    />
                  </Field>
                  <Field
                    id={p("capPeriod")}
                    label={tierCopy.periodLabel}
                    error={message(p("capPeriod"))}
                  >
                    <Select
                      id={p("capPeriod")}
                      value={tier.capPeriod}
                      invalid={Boolean(error(p("capPeriod")))}
                      options={[
                        ["", copy.noCapPeriod],
                        ...CAP_PERIODS.map((v) => [v, tierCopy.period[v]] as const),
                      ]}
                      onChange={(v) => setTier(index, { capPeriod: v as Tier["capPeriod"] })}
                    />
                  </Field>
                  <Field
                    id={p("minSpend")}
                    label={tierCopy.minimumSpend}
                    error={message(p("minSpend"))}
                  >
                    <AmountInput
                      id={p("minSpend")}
                      value={tier.minSpend}
                      invalid={Boolean(error(p("minSpend")))}
                      onChange={(minSpend) => setTier(index, { minSpend })}
                    />
                  </Field>
                </div>
                <div className="grid gap-4 lg:grid-cols-2">
                  {(["ar", "en"] as const).map((lang) => {
                    const path = p(`condition.${lang}`);
                    return (
                      <Field
                        key={lang}
                        id={path}
                        label={lang === "ar" ? copy.conditionAr : copy.conditionEn}
                        error={message(path)}
                      >
                        <TextInput
                          id={path}
                          lang={lang}
                          dir={lang === "ar" ? "rtl" : "ltr"}
                          value={tier.condition[lang]}
                          invalid={Boolean(error(path))}
                          onChange={(v) =>
                            setTier(index, { condition: { ...tier.condition, [lang]: v } })
                          }
                        />
                      </Field>
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ol>
        <div>
          <button
            type="button"
            className={secondaryButton}
            onClick={() => setTiers([...card.tiers, emptyTier()])}
          >
            {copy.addTier}
          </button>
        </div>
      </Section>

      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-6">
        <button
          type="submit"
          name="intent"
          value="draft"
          className={secondaryButton}
          disabled={pending}
        >
          {pending ? copy.saving : copy.saveDraft}
        </button>
        <button
          type="submit"
          name="intent"
          value="publish"
          className={primaryButton}
          disabled={pending}
        >
          {pending ? copy.saving : copy.savePublish}
        </button>
        <Link className={textLink} href={`/${locale}/admin/cards`}>
          {copy.back}
        </Link>
      </div>
    </form>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-5 rounded-lg border border-line bg-white p-5 sm:p-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-start text-h2 font-semibold">{title}</h2>
        {hint && <p className="text-start text-label text-platinum-deep">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function Field(props: {
  id: string;
  label: string;
  hint?: string;
  error: string | null | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <label htmlFor={props.id} className="text-start font-medium">
        {props.label}
      </label>
      {props.children}
      {props.hint && <p className="text-start text-label text-platinum-deep">{props.hint}</p>}
      {props.error && (
        <p id={`${props.id}-error`} className="text-start text-label font-semibold text-graphite">
          {props.error}
        </p>
      )}
    </div>
  );
}

function TextInput(props: {
  id: string;
  value: string;
  invalid: boolean;
  onChange: (value: string) => void;
  dir: "rtl" | "ltr";
  lang?: string;
  type?: string;
}) {
  return (
    <input
      id={props.id}
      type={props.type ?? "text"}
      dir={props.dir}
      lang={props.lang}
      className={inputStyle}
      value={props.value}
      aria-invalid={props.invalid}
      aria-describedby={props.invalid ? `${props.id}-error` : undefined}
      onChange={(e) => props.onChange(e.target.value)}
    />
  );
}

function AmountInput(props: {
  id: string;
  value: string;
  invalid: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <input
      id={props.id}
      type="text"
      inputMode="decimal"
      dir="ltr"
      className={inputStyle}
      value={props.value}
      aria-invalid={props.invalid}
      aria-describedby={props.invalid ? `${props.id}-error` : undefined}
      onChange={(e) => props.onChange(e.target.value)}
    />
  );
}

function Select(props: {
  id: string;
  value: string;
  options: readonly (readonly [string, string])[];
  onChange: (value: string) => void;
  invalid?: boolean;
}) {
  return (
    <select
      id={props.id}
      className={inputStyle}
      value={props.value}
      aria-invalid={props.invalid ?? false}
      aria-describedby={props.invalid ? `${props.id}-error` : undefined}
      onChange={(e) => props.onChange(e.target.value)}
    >
      {props.options.map(([value, label]) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );
}
