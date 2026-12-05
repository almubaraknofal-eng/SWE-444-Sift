"use server";
import { redirect } from "next/navigation";
import { parseCardForm } from "@sift/schema";
import { AccessDenied, requireAdmin, type Identity } from "@/lib/auth/guards";
import { approveWithdrawal, rejectWithdrawal } from "@sift/db";
import {
  approvePendingRequest,
  findPendingRequest,
  rejectPendingRequest,
  reviewFromForm,
  saveReviewProgress,
} from "@/lib/admin/requests";
import { isLocale, type Locale } from "@/lib/locale";
import type { CardFormState } from "../cards/actions";

/** Every action re-checks the administrator role on the server, for this request. */
async function admin(locale: Locale): Promise<Identity> {
  try {
    return await requireAdmin();
  } catch (error) {
    if (error instanceof AccessDenied) redirect(`/${locale}/admin/login`);
    throw error;
  }
}

const back = (locale: Locale, id: string, query: string) =>
  `/${locale}/admin/requests/${encodeURIComponent(id)}?${query}`;

/** Save field decisions (S-30). "continue" also moves on to the card form. */
export async function saveReviewAction(locale: Locale, requestId: string, form: FormData) {
  if (!isLocale(locale)) return;
  await admin(locale);
  const review = reviewFromForm(form);
  if (!review) redirect(back(locale, requestId, "error=invalid"));
  const saved = await saveReviewProgress(requestId, review);
  if (!saved) redirect(back(locale, requestId, "error=closed"));
  if (form.get("intent") === "continue")
    redirect(`/${locale}/admin/requests/${encodeURIComponent(requestId)}/approve`);
  redirect(back(locale, requestId, "saved=1"));
}

/** Reject the whole request with a reason (S-30). */
export async function rejectRequestAction(locale: Locale, requestId: string, form: FormData) {
  if (!isLocale(locale)) return;
  const identity = await admin(locale);
  const reason = String(form.get("reason") ?? "");
  if (!reason.trim()) redirect(back(locale, requestId, "error=reason"));
  const done = await rejectPendingRequest(requestId, { userId: identity.id, reason });
  if (!done) redirect(back(locale, requestId, "error=closed"));
  redirect(`/${locale}/admin/requests?rejected=1`);
}

/** Submit the finished card form: approve the request, and publish if asked (S-31, S-32). */
export async function approveRequestAction(
  locale: Locale,
  requestId: string,
  _previous: CardFormState,
  form: FormData,
): Promise<CardFormState> {
  if (!isLocale(locale)) return { errors: {}, formError: "unavailable" };
  let identity: Identity;
  try {
    identity = await requireAdmin();
  } catch (error) {
    if (error instanceof AccessDenied) return { errors: {}, formError: "forbidden" };
    throw error;
  }
  const request = await findPendingRequest(requestId);
  if (!request) return { errors: {}, formError: "unavailable" };
  let payload: unknown;
  try {
    payload = JSON.parse(String(form.get("payload") ?? ""));
  } catch {
    return { errors: {}, formError: "unavailable" };
  }
  const parsed = parseCardForm(payload);
  if (!parsed.ok) return { errors: parsed.errors, formError: "invalid" };
  const publish = form.get("intent") === "publish";
  const result = await approvePendingRequest(
    request,
    parsed.values,
    { userId: identity.id },
    publish,
  );
  if ("refused" in result)
    return result.refused === "noSource"
      ? { errors: { sourceUrl: "required" }, formError: "invalid" }
      : { errors: {}, formError: "unavailable" };
  if (!result.ok) return { errors: result.errors, formError: result.formError ?? "invalid" };
  redirect(`/${locale}/admin/requests?approved=${publish ? "published" : "draft"}`);
}

/** Approve a withdrawal (S-36): the card is archived. */
export async function approveWithdrawalAction(locale: Locale, requestId: string) {
  if (!isLocale(locale)) return;
  const identity = await admin(locale);
  const done = await approveWithdrawal(requestId, { userId: identity.id });
  if (!done) redirect(back(locale, requestId, "error=closed"));
  redirect(`/${locale}/admin/requests?withdrawal=approved`);
}

/** Reject a withdrawal with a reason (S-36): the card stays published. */
export async function rejectWithdrawalAction(locale: Locale, requestId: string, form: FormData) {
  if (!isLocale(locale)) return;
  const identity = await admin(locale);
  const reason = String(form.get("reason") ?? "");
  if (!reason.trim()) redirect(back(locale, requestId, "error=reason"));
  const done = await rejectWithdrawal(requestId, { userId: identity.id, reason });
  if (!done) redirect(back(locale, requestId, "error=closed"));
  redirect(`/${locale}/admin/requests?withdrawal=rejected`);
}
