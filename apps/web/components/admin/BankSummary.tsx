import type { Locale } from "@/lib/locale";
import type { Messages } from "@/lib/i18n";
import type { AdminBankView } from "@/lib/admin/banks";
import { formatDate } from "@/lib/format";

/** A bank's registered sites, crawl cadence and last successful crawl (SFT-48). */
export function BankSummary({
  bank,
  locale,
  copy,
}: {
  bank: AdminBankView;
  locale: Locale;
  copy: Messages["admin"]["banks"];
}) {
  return (
    <dl className="grid gap-4 sm:grid-cols-3">
      <div className="flex min-w-0 flex-col gap-1">
        <dt className="text-label text-platinum-deep">{copy.sites}</dt>
        {bank.sites.map((site) => (
          <dd key={site.url} className="flex min-w-0 flex-col">
            <span className="text-label">{copy.siteLang[site.locale ?? "none"]}</span>
            <bdi dir="ltr" className="break-all text-start font-medium">
              {site.url}
            </bdi>
          </dd>
        ))}
      </div>
      <div className="flex flex-col gap-1">
        <dt className="text-label text-platinum-deep">{copy.cadence}</dt>
        <dd className="font-medium">
          {copy.cadenceValue.replace("{days}", String(bank.crawlCadenceDays))}
        </dd>
      </div>
      <div className="flex flex-col gap-1">
        <dt className="text-label text-platinum-deep">{copy.lastCrawl}</dt>
        <dd className="font-medium">
          {bank.lastSuccessfulCrawl
            ? formatDate(bank.lastSuccessfulCrawl, locale)
            : copy.neverCrawled}
        </dd>
      </div>
    </dl>
  );
}
