"use server";
import { revalidatePath } from "next/cache";
import { AccessDenied, requireAdmin } from "@/lib/auth/guards";
import { decideChanges, loadChangeReview, type ChangeResult } from "@/lib/admin/change-review";
import { isLocale, type Locale } from "@/lib/locale";
export type ChangeState = {
  result: ChangeResult | "forbidden" | "unavailable" | null;
  version: number;
  token?: string;
};
export async function changeAction(
  locale: Locale,
  id: string,
  previous: ChangeState,
  form: FormData,
): Promise<ChangeState> {
  let reviewer;
  try {
    reviewer = await requireAdmin();
  } catch (error) {
    if (error instanceof AccessDenied) return { ...previous, result: "forbidden" };
    throw error;
  }
  const invalid = { ...previous, result: "invalid" as const };
  const intent = form.get("intent");
  const version = Number(form.get("version"));
  const token = String(form.get("token") ?? "");
  if (
    !isLocale(locale) ||
    (intent !== "save" && intent !== "apply") ||
    !Number.isSafeInteger(version) ||
    version < 0 ||
    !/^[a-f0-9]{64}$/.test(token) ||
    String(form.get("draft") ?? "").length > 250000
  )
    return invalid;
  let draft: unknown;
  try {
    draft = JSON.parse(String(form.get("draft") ?? "{}"));
  } catch {
    return invalid;
  }
  try {
    const result = await decideChanges(id, token, version, draft, intent, reviewer.id);
    if (["saved", "applied", "rejected"].includes(result)) {
      for (const language of ["ar", "en"]) {
        revalidatePath(`/${language}/admin/changes`);
        revalidatePath(`/${language}/admin/changes/${id}`);
        if (result === "applied") {
          revalidatePath(`/${language}`);
          revalidatePath(`/${language}/cards`);
          revalidatePath(`/${language}/cards/[cardId]`, "page");
          revalidatePath(`/${language}/compare`);
          revalidatePath(`/${language}/shortlist`);
          revalidatePath(`/${language}/admin/cards`);
        }
      }
      return {
        result,
        version: version + 1,
        ...(result === "saved" ? { token: (await loadChangeReview(id))?.token } : {}),
      };
    }
    return { ...previous, result };
  } catch {
    return { ...previous, result: "unavailable" };
  }
}
