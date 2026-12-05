import "server-only";
import {
  findPendingRequest,
  listPendingRequests,
  markPendingRequestApproved,
  prisma,
  rejectPendingRequest,
  saveReviewProgress,
  type ExtractionRequestDetail,
  type PendingRequestDetail,
  type QueueOrder,
} from "@sift/db";
import {
  EXTRACTED_SCALAR_FIELDS,
  parseReviewState,
  reviewedCardFormInput,
  type CardFormInput,
  type CardFormValues,
  type Locale,
  type ReviewState,
} from "@sift/schema";
import { saveCard, type SaveCardResult } from "./cards";

export { findPendingRequest, rejectPendingRequest, saveReviewProgress };

/** The queue, newest or oldest first, optionally for one bank (S-46). */
export function loadQueue(bankId: string | undefined, order: QueueOrder, locale: Locale) {
  return listPendingRequests({ bankId, order, locale });
}

export function listBanksWithRequests() {
  return prisma.bank.findMany({
    where: { pendingRequests: { some: { status: { in: ["pending", "failed_validation"] } } } },
    orderBy: { nameEn: "asc" },
    select: { id: true, nameAr: true, nameEn: true },
  });
}

/**
 * Read the review form: for each field, `decision:<key>` (accept | edit | reject) and, when
 * editing, `value:<key>`. Fields left without a decision stay undecided. Anything that does not
 * name a known field is refused rather than ignored.
 */
export function reviewFromForm(form: FormData): ReviewState | null {
  const entries: Record<string, unknown> = {};
  for (const [name, value] of form.entries()) {
    if (!name.startsWith("decision:") || typeof value !== "string" || value === "") continue;
    const key = name.slice("decision:".length);
    entries[key] =
      value === "edit"
        ? { decision: "edit", value: String(form.get(`value:${key}`) ?? "").trim() }
        : { decision: value };
  }
  const parsed = parseReviewState(entries);
  return parsed.ok ? parsed.review : null;
}

/**
 * The card form for a request: the reviewed draft (S-30), or for a failed extraction whatever
 * was salvaged from it (S-32). Its source link is always the request's own page.
 */
export function cardFormForRequest(request: ExtractionRequestDetail): CardFormInput {
  const { payload } = request;
  const context = { bankId: request.bankId, sourceUrl: request.source.url };
  if (payload.draft) return reviewedCardFormInput(payload.draft, payload.review ?? {}, context);
  // A failed extraction has no field review: everything salvaged pre-fills the form, for the
  // administrator to check against the page snapshot beside it.
  const salvaged = payload.salvaged ?? { language: payload.language, fees: {} };
  const acceptAll: ReviewState = {};
  for (const key of EXTRACTED_SCALAR_FIELDS) acceptAll[key] = { decision: "accept" };
  (salvaged.rewardTiers ?? []).forEach((_, i) => {
    acceptAll[`rewardTiers.${i}`] = { decision: "accept" };
  });
  const input = reviewedCardFormInput(salvaged, acceptAll, context);
  if (!salvaged.rewardType) input.rewardType = "" as CardFormInput["rewardType"];
  return input;
}

export type ApproveResult = SaveCardResult | { ok: false; refused: "closed" | "noSource" };

/**
 * Approve a request: create its card from the administrator's finished form, carrying the
 * request's source (S-31). With `publish`, the card goes live now and its verification date is
 * the approval time. Refused without a source URL, or when the request is no longer open.
 */
export async function approvePendingRequest(
  request: PendingRequestDetail,
  values: CardFormValues,
  reviewer: { userId: string },
  publish: boolean,
): Promise<ApproveResult> {
  // SFT-72 will review and apply field changes to the linked card.
  if (request.kind !== "new_card") return { ok: false, refused: "closed" };
  const sourceUrl = request.source?.url?.trim();
  if (!sourceUrl) return { ok: false, refused: "noSource" };
  if (request.status !== "pending" && request.status !== "failed_validation")
    return { ok: false, refused: "closed" };
  try {
    return await saveCard(
      null,
      // The source is the page the pipeline read, whatever the form says.
      { ...values, bankId: request.bankId, sourceUrl },
      publish,
      {
        sourceId: request.source.id,
        onSaved: (tx, cardId, now) =>
          markPendingRequestApproved(tx, request.id, { userId: reviewer.userId, cardId, now }),
      },
    );
  } catch (error) {
    if (error instanceof Error && error.name === "PendingRequestClosed")
      return { ok: false, refused: "closed" };
    throw error;
  }
}
