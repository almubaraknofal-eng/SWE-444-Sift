"use server";
import { AuthError, CredentialsSignin } from "next-auth";
import { prisma } from "@sift/db";
import { signIn } from "@/lib/auth/server";
import { verifyPassword } from "@/lib/auth/password";
import type { FormState } from "@/lib/auth/register";
import { isLocale, type Locale } from "@/lib/locale";

/**
 * Administrator sign-in. Only accounts whose role is `admin` may sign in here; anyone else gets
 * the same "Email or password is incorrect" as a wrong password, so this page never reveals
 * which emails belong to administrators. The admin pages still re-check the role on the server.
 */
export async function adminLoginAction(
  locale: Locale,
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  if (!isLocale(locale)) return { error: "unavailable" };
  const email = form.get("email");
  const password = form.get("password");
  if (typeof email !== "string" || typeof password !== "string" || email.length > 254)
    return { error: "invalidCredentials" };

  const user = await prisma.user.findUnique({
    where: { email: email.trim().toLowerCase() },
    select: { role: true, passwordHash: true },
  });
  // Always run the password check, so an unknown or non-admin email takes as long as an admin's.
  const passwordMatches = await verifyPassword(password, user?.passwordHash ?? null);
  if (!passwordMatches || user?.role !== "admin") return { error: "invalidCredentials" };

  try {
    await signIn("credentials", { email, password, redirectTo: `/${locale}/admin` });
  } catch (error) {
    if (error instanceof CredentialsSignin) return { error: "invalidCredentials" };
    if (error instanceof AuthError) return { error: "unavailable" };
    throw error;
  }
  return { error: null };
}
