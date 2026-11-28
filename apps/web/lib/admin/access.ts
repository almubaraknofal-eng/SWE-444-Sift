import "server-only";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import { AccessDenied, requireAdmin, type Identity } from "@/lib/auth/guards";
import type { Locale } from "@/lib/locale";

/** Where the separate administrator entry lives (SFT-44). */
export function adminLoginPath(locale: Locale) {
  return `/${locale}/admin/login`;
}

/**
 * Guard for every admin PAGE. Call it in the admin layout AND in each admin page and server
 * action: a layout alone is not enough, because it does not re-run on every navigation.
 *
 * - Not signed in: redirect to the admin sign-in.
 * - Signed in as an ordinary user: 404, so the admin area is not even confirmed to exist.
 * - Administrator: returns the identity, re-read from the database session on this request.
 */
export async function requireAdminPage(locale: Locale): Promise<Identity> {
  try {
    return await requireAdmin();
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error;
    const session = await auth();
    if (!session?.user?.id) redirect(adminLoginPath(locale));
    notFound();
  }
}
