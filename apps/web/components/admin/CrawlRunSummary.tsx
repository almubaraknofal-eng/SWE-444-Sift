import type { CrawlRunSummary as Run } from "@sift/db";
import { formatDate, formatNumber } from "@/lib/format";
import type { Locale, Messages } from "@/lib/i18n";

export const runMetrics = [
  "pagesFetched",
  "candidatesFound",
  "requestsCreated",
  "errorCount",
] as const;
type Copy = Messages["admin"]["crawlRuns"];

export function RunTime({ date, locale }: { date: Date; locale: Locale }) {
  return (
    <time dateTime={date.toISOString()}>
      {formatDate(date, locale, { dateStyle: "medium", timeStyle: "short" })}
    </time>
  );
}

export function CrawlRunSummary({ run, locale, copy }: { run: Run; locale: Locale; copy: Copy }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-label sm:grid-cols-4">
      <div>
        <dt className="text-platinum-deep">{copy.started}</dt>
        <dd>
          <RunTime date={run.startedAt} locale={locale} />
        </dd>
      </div>
      <div>
        <dt className="text-platinum-deep">{copy.finished}</dt>
        <dd>
          {run.finishedAt ? <RunTime date={run.finishedAt} locale={locale} /> : copy.noFinish}
        </dd>
      </div>
      {runMetrics.map((key) => (
        <div key={key}>
          <dt className="text-platinum-deep">{copy.metrics[key]}</dt>
          <dd>{formatNumber(run[key], locale)}</dd>
        </div>
      ))}
    </dl>
  );
}
