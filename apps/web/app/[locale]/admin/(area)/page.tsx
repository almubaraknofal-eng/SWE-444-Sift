import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/admin/access";
import { getMessages, isLocale } from "@/lib/i18n";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The admin dashboard: the landing page after an administrator signs in. */
export default async function AdminDashboardPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const copy = getMessages(locale).admin;
  return (
    <section aria-labelledby="admin-heading" className="flex flex-col gap-3">
      <p className="text-label font-medium text-platinum-deep">{copy.eyebrow}</p>
      <h1 id="admin-heading" className="text-title font-bold text-start">
        {copy.dashboardTitle}
      </h1>
      <p className="max-w-2xl text-start text-platinum-deep">{copy.dashboardDescription}</p>
    </section>
  );
}
