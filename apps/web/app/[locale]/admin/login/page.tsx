import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth/server";
import { getMessages, isLocale } from "@/lib/i18n";
import { authHref } from "@/lib/auth/return-to";
import { AuthShell } from "@/components/auth/AuthShell";
import { textLink } from "@/components/auth/styles";
import { LoginForm } from "@/components/LoginForm";
import { adminLoginAction } from "./actions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The administrator sign-in, separate from the public one (/login). An administrator who is
 * already signed in goes straight to the admin area.
 */
export default async function AdminLoginPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const session = await auth();
  if (session?.user?.role === "admin") redirect(`/${locale}/admin`);
  const messages = getMessages(locale);
  const copy = { ...messages.auth, eyebrow: messages.admin.eyebrow };
  return (
    <AuthShell
      locale={locale}
      copy={copy}
      title={messages.admin.loginTitle}
      description={messages.admin.loginDescription}
      showCatalogueLink={false}
    >
      <LoginForm
        action={adminLoginAction.bind(null, locale)}
        copy={copy}
        returnTo={`/${locale}/admin`}
      />
      <p className="mt-6 text-center text-sm">
        <Link className={textLink} href={authHref("login", `/${locale}/account`, locale)}>
          {messages.admin.publicSignIn}
        </Link>
      </p>
    </AuthShell>
  );
}
