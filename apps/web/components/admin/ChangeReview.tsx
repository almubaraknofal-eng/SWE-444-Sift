"use client";
import { useActionState, useState } from "react";
import type { ChangeDecisions } from "@sift/schema";
import type { ChangeRow } from "@/lib/admin/change-review";
import type { ChangeState } from "@/app/[locale]/admin/(area)/changes/actions";
import type { Messages } from "@/lib/i18n";
import { FieldDecisionControls } from "./FieldDecisionControls";
import { fieldLabel } from "@/lib/admin/field-label";
import { primaryButton, secondaryButton } from "@/components/auth/styles";

export function ChangeReview({
  fields,
  initial,
  version,
  token,
  copy,
  reviewCopy,
  tierCopy,
  action,
}: {
  fields: ChangeRow[];
  initial: ChangeDecisions;
  version: number;
  token: string;
  copy: Messages["admin"]["changeReview"];
  reviewCopy: Messages["admin"]["requests"]["review"];
  tierCopy: Messages["rewardTiers"];
  action: (state: ChangeState, form: FormData) => Promise<ChangeState>;
}) {
  const [draft, setDraft] = useState(initial);
  const [state, submit, pending] = useActionState(action, { result: null, version });
  const closed = state.result === "applied" || state.result === "rejected";
  const display = (value: ChangeRow["current"]) =>
    value === null ? (
      copy.unknown
    ) : typeof value === "boolean" ? (
      value ? (
        copy.yes
      ) : (
        copy.no
      )
    ) : typeof value === "object" ? (
      <dl className="flex flex-col gap-2">
        {Object.entries(value).map(([key, item]) => (
          <div key={key}>
            <dt className="text-label text-platinum-deep">
              {copy.tierFields[key as keyof typeof copy.tierFields] ?? key}
            </dt>
            <dd>
              {key === "spendingCategory"
                ? tierCopy.category[item as keyof typeof tierCopy.category]
                : key === "rewardType"
                  ? tierCopy.reward[item as keyof typeof tierCopy.reward]
                  : key === "rateUnit"
                    ? tierCopy.unit[item as keyof typeof tierCopy.unit]
                    : item === null
                      ? copy.unknown
                      : String(item)}
            </dd>
          </div>
        ))}
      </dl>
    ) : (
      String(value)
    );
  const label = (field: ChangeRow) => {
    const tier = /^rewardTiers\[([^/]+)\/([^/]+)\/([^\]#]+)(?:#(\d+))?\](?:\.(\w+))?$/.exec(
      field.key,
    );
    if (tier)
      return [
        tierCopy.tier.replace("{number}", tier[4] ?? "1"),
        tierCopy.category[tier[1] as keyof typeof tierCopy.category],
        tierCopy.reward[tier[2] as keyof typeof tierCopy.reward],
        tierCopy.unit[tier[3] as keyof typeof tierCopy.unit],
        tier[5] ? copy.tierFields[tier[5] as keyof typeof copy.tierFields] : "",
      ]
        .filter(Boolean)
        .join(" / ");
    return field.target.labelParts
      .map((part) =>
        part === "ar" || part === "en"
          ? reviewCopy.languages[part]
          : fieldLabel(reviewCopy.fields, part),
      )
      .join(" / ");
  };
  return (
    <form action={submit} aria-busy={pending} className="flex min-w-0 flex-col gap-5">
      <input type="hidden" name="draft" value={JSON.stringify(draft)} />
      <input type="hidden" name="version" value={state.version} />
      <input type="hidden" name="token" value={state.token ?? token} />
      {state.result && (
        <p role={["saved", "applied", "rejected"].includes(state.result) ? "status" : "alert"}>
          {copy.results[state.result]}
        </p>
      )}
      <fieldset
        disabled={pending || closed || state.result === "conflict"}
        className="flex min-w-0 flex-col gap-4"
      >
        <legend className="mb-3 text-h2 font-bold">{copy.fields}</legend>
        {fields.map((field, index) => (
          <fieldset
            key={field.key}
            data-field={field.key}
            className="min-w-0 rounded-md border border-line bg-white p-4"
          >
            <legend className="break-words px-1 font-semibold">{label(field)}</legend>
            <dl className="mb-4 grid grid-cols-2 gap-4">
              <div>
                <dt className="text-label text-platinum-deep">{copy.current}</dt>
                <dd data-value="current" className="whitespace-pre-wrap break-words" dir="auto">
                  {display(field.current)}
                </dd>
              </div>
              <div>
                <dt className="text-label text-platinum-deep">{copy.proposed}</dt>
                <dd data-value="proposed" className="whitespace-pre-wrap break-words" dir="auto">
                  {display(field.proposed)}
                </dd>
              </div>
            </dl>
            <FieldDecisionControls
              name={`change-${index}`}
              value={draft[field.key]?.decision ?? "unreviewed"}
              labels={{
                unreviewed: copy.unreviewed,
                accepted: reviewCopy.accept,
                rejected: reviewCopy.reject,
                edited: reviewCopy.edit,
              }}
              choices={["unreviewed", "accepted", "rejected"]}
              onChange={(decision) => {
                if (decision !== "edited") setDraft((d) => ({ ...d, [field.key]: { decision } }));
              }}
            />
          </fieldset>
        ))}
        <div className="flex flex-wrap gap-3">
          <button type="submit" name="intent" value="save" className={secondaryButton}>
            {reviewCopy.saveProgress}
          </button>
          <button type="submit" name="intent" value="apply" className={primaryButton}>
            {copy.apply}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
