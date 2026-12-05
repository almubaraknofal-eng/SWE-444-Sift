import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  changeDecisionsSchema,
  diffDrafts,
  extractedCardSchema,
  isOfficialSourceUrl,
  newChangeReview,
  normaliseCardName,
  normaliseDraft,
  readChangeReview,
  readPendingPayload,
  tierKey,
  stableChangeValue,
  type ChangeReviewState,
  type ExtractedCard,
  type ExtractedTier,
} from "@sift/schema";
import { prisma } from "./client.js";
import { readPublishedDraft } from "./published-draft.js";

const include = {
  fee: true,
  translations: true,
  rewardTiers: { orderBy: { sortOrder: "asc" as const }, include: { translations: true } },
} satisfies Prisma.CardInclude;
type Card = Prisma.CardGetPayload<{ include: typeof include }>;
type Target = {
  table: "card" | "fee" | "text" | "tier" | "tierText" | "tierStructure";
  key: string;
  tierId?: string;
  sortOrder?: number;
  labelParts: string[];
};
export type ChangeRow = {
  key: string;
  locale: "ar" | "en" | null;
  current: unknown;
  proposed: unknown;
  target: Target;
};
export type ChangeResult =
  | "saved"
  | "applied"
  | "rejected"
  | "conflict"
  | "invalid"
  | "incomplete"
  | "invalidValues"
  | "closed";
const prose = new Set([
  "name",
  "benefitsDescription",
  "rewardConditions",
  "eligibility",
  "feeWaiverCondition",
]);
function projectTier(tier: Card["rewardTiers"][number], language: "ar" | "en"): ExtractedTier {
  return {
    spendingCategory: tier.spendingCategory,
    rewardType: tier.rewardType,
    rate: tier.rate.toNumber(),
    rateUnit: tier.rateUnit,
    cap: tier.cap?.toNumber() ?? null,
    capPeriod: tier.capPeriod,
    minSpend: tier.minSpend?.toNumber() ?? null,
    condition: tier.translations.find((t) => t.locale === language)?.condition ?? null,
  };
}
function tierEqual(a: ExtractedTier, b: ExtractedTier) {
  return Object.keys(a).every(
    (key) => a[key as keyof ExtractedTier] === b[key as keyof ExtractedTier],
  );
}
function rowsFor(state: ChangeReviewState, card: Card, language: "ar" | "en"): ChangeRow[] {
  const canonical = normaliseDraft(state.baseline);
  return state.changes.map((change) => {
    const field = change.field;
    let target: Target;
    let locale: "ar" | "en" | null = null;
    const tier = /^rewardTiers\[([^\]]+?)(?:#(\d+))?\](?:\.(\w+))?$/.exec(field);
    if (tier) {
      const original = canonical.rewardTiers.filter((t) => tierKey(t) === tier[1])[
        Number(tier[2] ?? 1) - 1
      ];
      const matches = original
        ? card.rewardTiers.filter((t) => {
            const normalized = normaliseDraft({
              ...state.baseline,
              rewardTiers: [projectTier(t, language)],
            }).rewardTiers[0];
            return normalized && tierEqual(normalized, original);
          })
        : [];
      // Identical duplicate bands are interchangeable semantically; give each its own row id.
      const equalBefore = original
        ? canonical.rewardTiers
            .filter((t) => tierKey(t) === tier[1])
            .slice(0, Number(tier[2] ?? 1) - 1)
            .filter((t) => tierEqual(t, original)).length
        : 0;
      const row = matches[equalBefore];
      if (change.oldValue !== null && !row) throw new Error("stale tier");
      const property = tier[3];
      if (property && !["rate", "cap", "capPeriod", "minSpend", "condition"].includes(property))
        throw new Error("unknown tier field");
      if (property === "condition") locale = language;
      target = {
        table: property ? (property === "condition" ? "tierText" : "tier") : "tierStructure",
        key: property ?? "rewardTiers",
        tierId: row?.id,
        sortOrder: row?.sortOrder,
        labelParts: [field],
      };
    } else if (field.startsWith("fees.")) {
      target = { table: "fee", key: field.slice(5), labelParts: [field] };
    } else if (prose.has(field)) {
      locale = language;
      target = { table: "text", key: field, labelParts: [field, language] };
    } else {
      target = { table: "card", key: field, labelParts: [field] };
    }
    return { key: field, locale, current: change.oldValue, proposed: change.newValue, target };
  });
}

export async function loadChangeReview(id: string, db: Prisma.TransactionClient = prisma) {
  const request = await db.pendingRequest.findUnique({
    where: { id },
    include: {
      source: true,
      bank: { include: { entryUrls: true } },
      card: { include },
    },
  });
  if (!request || request.kind !== "field_change") return null;
  const payload = readPendingPayload(request.payload);
  const parsed = extractedCardSchema.safeParse(payload?.draft);
  const card = request.card;
  const current =
    card && parsed.success ? await readPublishedDraft(db, card.id, parsed.data.language) : null;
  const state =
    parsed.success && current
      ? payload?.changeReview === undefined
        ? newChangeReview(current, parsed.data)
        : readChangeReview(payload.changeReview)
      : null;
  let valid =
    !!state && !!card && card.bankId === request.bankId && request.source.bankId === request.bankId;
  let fields: ChangeRow[] = [];
  let stale = card?.status !== "published";
  if (state && card && current) {
    stale ||= diffDrafts(state.baseline, current).length > 0;
    // Stored paths must be a subset of the canonical extractor diff, never client-authored paths.
    const available = newChangeReview(
      state.baseline,
      parsed.success ? parsed.data : current,
    ).changes;
    const same = stableChangeValue;
    valid &&= state.changes.every((c) => available.some((a) => same(a) === same(c)));
    try {
      fields = rowsFor(state, card, current.language);
    } catch {
      stale = true;
    }
  }
  const token = createHash("sha256")
    .update(JSON.stringify({ request, card, fields }))
    .digest("hex");
  return {
    request: {
      ...request,
      reviewVersion: state?.version ?? 0,
      reviewDraft: state?.decisions ?? {},
    },
    payload,
    state,
    card,
    fields,
    valid,
    stale,
    token,
  };
}
export async function listChangeReviews(db: PrismaClient = prisma) {
  const requests = await db.pendingRequest.findMany({
    where: { kind: "field_change", status: "pending" },
    select: { id: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const rows = await Promise.all(requests.map((r) => loadChangeReview(r.id, db)));
  return rows.filter((r): r is NonNullable<typeof r> => r !== null);
}
class Conflict extends Error {}
/** Review keys use SFT-71 paths; audit/provenance retain the existing database contract. */
function storedField(field: ChangeRow, order?: number): string {
  const snake = (key: string) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
  const { table, key } = field.target;
  if (table === "fee") return `fee.${snake(key)}`;
  if (table === "card") return `card.${snake(key)}`;
  if (table === "text") return `card_translation.${field.locale}.${snake(key)}`;
  const root = `reward_tier.${order ?? field.target.sortOrder}`;
  return table === "tierStructure"
    ? root
    : table === "tierText"
      ? `${root}.condition.${field.locale}`
      : `${root}.${snake(key)}`;
}
function checkPrecision(draft: ExtractedCard): boolean {
  const fits = (v: number | null, scale: number, limit: number) =>
    v === null || (v < limit && new Prisma.Decimal(v).toDecimalPlaces(scale).equals(v));
  return (
    !!draft.name &&
    !!draft.rewardType &&
    extractedCardSchema.safeParse(draft).success &&
    fits(draft.minMonthlyIncome, 2, 1e10) &&
    Object.entries(draft.fees).every(([k, v]) =>
      fits(v, k === "fxMarkupPct" ? 3 : 2, k === "fxMarkupPct" ? 1000 : 1e10),
    ) &&
    draft.rewardTiers.every(
      (t) => fits(t.rate, 4, 1e6) && fits(t.cap, 2, 1e10) && fits(t.minSpend, 2, 1e10),
    )
  );
}

export async function decideChanges(
  id: string,
  token: string,
  version: number,
  draft: unknown,
  intent: "save" | "apply",
  reviewerId: string,
  db: PrismaClient = prisma,
): Promise<ChangeResult> {
  try {
    return await db.$transaction(
      async (tx): Promise<ChangeResult> => {
        const data = await loadChangeReview(id, tx);
        if (!data || data.request.status !== "pending") return "closed";
        if (data.token !== token || data.request.reviewVersion !== version || data.stale)
          return "conflict";
        if (!data.valid || !data.card || !data.state || !data.payload || !data.fields.length)
          return "invalid";
        const parsed = changeDecisionsSchema.safeParse(draft);
        if (
          !parsed.success ||
          Object.keys(parsed.data).some((key) => !data.fields.some((f) => f.key === key))
        )
          return "invalid";
        if (
          intent === "apply" &&
          data.fields.some(
            (f) => !parsed.data[f.key] || parsed.data[f.key]?.decision === "unreviewed",
          )
        )
          return "incomplete";
        const accepted = data.fields.filter((f) => parsed.data[f.key]?.decision === "accepted");
        const language = data.state.baseline.language;
        const next = structuredClone(await readPublishedDraft(tx, data.card.id, language));
        const tierDrafts = data.card.rewardTiers.map((t) => ({
          id: t.id,
          value: projectTier(t, language),
        }));
        for (const field of accepted) {
          const { table, key, tierId } = field.target;
          if (table === "fee") Object.assign(next.fees, { [key]: field.proposed });
          if (table === "card" || table === "text") Object.assign(next, { [key]: field.proposed });
          const index = tierDrafts.findIndex((t) => t.id === tierId);
          if (table === "tierStructure") {
            if (field.proposed === null) tierDrafts.splice(index, 1);
            else tierDrafts.push({ id: "", value: field.proposed as ExtractedTier });
          } else if (table === "tier" || table === "tierText") {
            if (!tierDrafts[index]) throw new Conflict();
            Object.assign(tierDrafts[index].value, { [key]: field.proposed });
          }
        }
        next.rewardTiers = tierDrafts.map((t) => t.value);
        if (
          intent === "apply" &&
          accepted.length &&
          (!checkPrecision(next) ||
            !isOfficialSourceUrl(
              data.request.source.url,
              data.request.bank.entryUrls.map((e) => e.url),
            ))
        )
          return "invalidValues";
        const now = new Date();
        const state = { ...data.state, decisions: parsed.data, version: version + 1 };
        const claimed = await tx.pendingRequest.updateMany({
          where: {
            id,
            status: "pending",
            payload: { equals: data.request.payload as Prisma.InputJsonValue },
          },
          data: {
            payload: { ...data.payload, changeReview: state } as unknown as Prisma.InputJsonValue,
            ...(intent === "apply"
              ? {
                  status: accepted.length ? "approved" : "rejected",
                  reviewedAt: now,
                  reviewedById: reviewerId,
                }
              : {}),
          },
        });
        if (claimed.count !== 1) throw new Conflict();
        if (intent === "save") return "saved";
        if (!accepted.length) return "rejected"; // No card/child writes, including updatedAt.
        const updated = await tx.card.updateMany({
          where: { id: data.card.id, status: "published", updatedAt: data.card.updatedAt },
          data: {
            verifiedAt: now,
            ...Object.fromEntries(
              accepted
                .filter((f) => f.target.table === "card")
                .map((f) => [f.target.key, f.proposed]),
            ),
            ...(accepted.some((f) => f.key === "name")
              ? { normalisedName: normaliseCardName(next.name ?? "") }
              : {}),
          },
        });
        if (updated.count !== 1) throw new Conflict();
        const fees = Object.fromEntries(
          accepted.filter((f) => f.target.table === "fee").map((f) => [f.target.key, f.proposed]),
        );
        if (Object.keys(fees).length)
          await tx.fee.upsert({
            where: { cardId: data.card.id },
            create: { cardId: data.card.id, ...fees },
            update: fees,
          });
        const texts = Object.fromEntries(
          accepted.filter((f) => f.target.table === "text").map((f) => [f.target.key, f.proposed]),
        );
        if (Object.keys(texts).length)
          await tx.cardTranslation.upsert({
            where: { cardId_locale: { cardId: data.card.id, locale: language } },
            create: { cardId: data.card.id, locale: language, name: next.name ?? "", ...texts },
            update: texts,
          });
        let order = Math.max(-1, ...data.card.rewardTiers.map((t) => t.sortOrder));
        for (const field of accepted) {
          const { table, key, tierId } = field.target;
          let tierOrder = field.target.sortOrder;
          if (table === "tierStructure") {
            if (field.proposed === null) await tx.rewardTier.delete({ where: { id: tierId } });
            else {
              const { condition, ...tier } = field.proposed as ExtractedTier;
              tierOrder = ++order;
              await tx.rewardTier.create({
                data: {
                  cardId: data.card.id,
                  ...tier,
                  sortOrder: tierOrder,
                  ...(condition === null
                    ? {}
                    : { translations: { create: { locale: language, condition } } }),
                },
              });
            }
          } else if (table === "tier")
            await tx.rewardTier.update({ where: { id: tierId }, data: { [key]: field.proposed } });
          else if (table === "tierText" && tierId) {
            if (field.proposed === null)
              await tx.rewardTierTranslation.deleteMany({
                where: { rewardTierId: tierId, locale: language },
              });
            else
              await tx.rewardTierTranslation.upsert({
                where: { rewardTierId_locale: { rewardTierId: tierId, locale: language } },
                create: {
                  rewardTierId: tierId,
                  locale: language,
                  condition: String(field.proposed),
                },
                update: { condition: String(field.proposed) },
              });
          }
          const fieldName = storedField(field, tierOrder);
          await tx.cardChange.create({
            data: {
              cardId: data.card.id,
              pendingRequestId: id,
              fieldName,
              locale: field.locale,
              oldValue:
                field.current === null ? Prisma.JsonNull : (field.current as Prisma.InputJsonValue),
              newValue:
                field.proposed === null
                  ? Prisma.JsonNull
                  : (field.proposed as Prisma.InputJsonValue),
              approvedAt: now,
            },
          });
          await tx.cardFieldSource.upsert({
            where: { cardId_fieldName: { cardId: data.card.id, fieldName } },
            create: { cardId: data.card.id, fieldName, sourceId: data.request.sourceId },
            update: { sourceId: data.request.sourceId },
          });
        }
        return "applied";
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (
      error instanceof Conflict ||
      (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034")
    )
      return "conflict";
    throw error;
  }
}
