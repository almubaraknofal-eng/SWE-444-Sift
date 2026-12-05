"use server";
import { safeReturnTo } from "@/lib/auth/return-to";
import { AuthError } from "next-auth";
import { prisma } from "@sift/db";
import { isLocale, type Locale } from "@/lib/locale";
import { registerAccount, type FormState } from "@/lib/auth/register";
import { signIn } from "@/lib/auth/server";
import { getMailer, siteUrl } from "@/lib/email/mailer";
import { issueVerification } from "@/lib/email/verification";

/**
 * Email the confirmation link (S-53). A failure here must not undo the registration: the
 * account exists, and the account page offers "Send the confirmation email again".
 */
async function sendFirstVerification(email: string): Promise<void> {
  try {
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (user) await issueVerification(prisma, getMailer(), { userId: user.id, baseUrl: siteUrl() });
  } catch (error) {
    console.error(
      "[email] verification email failed:",
      error instanceof Error ? error.message : error,
    );
  }
}

export async function registerAction(
  locale: Locale,
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  if (!isLocale(locale)) return { error: "unavailable" };
  const result = await registerAccount(prisma, {
    email: form.get("email"),
    password: form.get("password"),
    locale,
  });
  if (!result.ok) return { error: result.error };
  await sendFirstVerification(result.email);
  try {
    await signIn("credentials", {
      email: result.email,
      password: form.get("password"),
      redirectTo: safeReturnTo(form.get("returnTo"), locale),
    });
  } catch (error) {
    if (error instanceof AuthError) return { error: "createdLoginFailed" };
    throw error; // Next.js redirects are successful control flow, not form errors.
  }
  return { error: null };
}
