import Link from "next/link";
import type { ReactNode } from "react";
import type { Locale } from "@/lib/locale";
import type { Messages } from "@/lib/i18n";
import { authHref } from "@/lib/auth/return-to";
import { LocaleSwitch } from "@/components/LocaleSwitch";

/** The admin area's sections, in navigation order. Later admin features add entries here. */
export const ADMIN_SECTIONS = [
  { key: "dashboard", path: "" },
  { key: "cardsNav", path: "/cards" },
  { key: "requestsNav", path: "/requests" },
  { key: "changesNav", path: "/changes" },
  { key: "banksNav", path: "/banks" },
  { key: "crawlRunsNav", path: "/crawl-runs" },
  { key: "identityNav", path: "/cards/identity" },
] as const;

type Props = {
  locale: Locale;
  copy: Messages["admin"];
  email: string | null;
  siteName: string;
  switchLabel: string;
  switchAria: string;
  children: ReactNode;
};

/**
 * The admin area's frame. A dark "Administration" bar sets it apart from the public site, so an
 * administrator always knows which side they are on.
 */
export function AdminShell({
  locale,
  copy,
  email,
  siteName,
  switchLabel,
  switchAria,
  children,
}: Props) {
  return (
    <div className="flex flex-1 flex-col">
      <a
        href="#admin-content"
        className="sr-only rounded-md bg-white p-3 font-medium focus:not-sr-only focus:m-4"
      >
        {copy.skipContent}
      </a>
      <header className="bg-graphite text-mist">
        <div className="mx-auto flex w-full max-w-page flex-wrap items-center justify-between gap-4 px-6 py-4">
          <Link
            href={`/${locale}/admin`}
            className="flex min-h-11 items-center gap-3 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
          >
            <span className="text-title font-bold text-white">{siteName}</span>
            <span className="rounded-sm border border-line-dark px-2 py-1 text-label font-semibold text-platinum">
              {copy.areaLabel}
            </span>
          </Link>
          <div className="flex flex-wrap items-center gap-4 text-label">
            {email && (
              <span className="text-platinum">
                {copy.signedInAs} <bdi dir="ltr">{email}</bdi>
              </span>
            )}
            <LocaleSwitch locale={locale} label={switchLabel} ariaLabel={switchAria} />
          </div>
        </div>
        <nav
          aria-label={copy.navigation}
          className="mx-auto flex w-full max-w-page flex-wrap items-center gap-x-6 gap-y-2 px-6 pb-3 text-label"
        >
          {ADMIN_SECTIONS.map((section) => (
            <Link
              key={section.key}
              href={`/${locale}/admin${section.path}`}
              className="inline-flex min-h-11 items-center font-medium text-white underline-offset-4 hover:underline"
            >
              {copy[section.key]}
            </Link>
          ))}
          <span className="flex-1" />
          <Link
            href={`/${locale}`}
            className="inline-flex min-h-11 items-center text-platinum underline-offset-4 hover:underline"
          >
            {copy.viewSite}
          </Link>
          <Link
            href={authHref("logout", `/${locale}`, locale)}
            className="inline-flex min-h-11 items-center text-platinum underline-offset-4 hover:underline"
          >
            {copy.signOut}
          </Link>
        </nav>
      </header>
      <main
        id="admin-content"
        tabIndex={-1}
        className="mx-auto flex w-full max-w-page flex-1 flex-col gap-6 px-6 py-8 outline-none"
      >
        {children}
      </main>
    </div>
  );
}
