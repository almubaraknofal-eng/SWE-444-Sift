import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { AdminShell } from "@/components/admin/AdminShell";
import { requireAdminPage } from "@/lib/admin/access";
import { getMessages, isLocale } from "@/lib/i18n";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Every page in the admin area. The role is checked here AND again in each page and action. */
export default async function AdminAreaLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const identity = await requireAdminPage(locale);
  const messages = getMessages(locale);
  return (
    <AdminShell
      locale={locale}
      copy={messages.admin}
      email={identity.email}
      siteName={messages.meta.siteName}
      switchLabel={messages.localeSwitch.label}
      switchAria={messages.localeSwitch.ariaLabel}
    >
      {children}
    </AdminShell>
  );
}
