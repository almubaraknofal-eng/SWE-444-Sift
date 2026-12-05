/**
 * @sift/ingest — the ingestion worker.
 *
 * Runs as its own long-lived service, separate from the web app, because a bank crawl takes
 * minutes and serverless request timeouts would kill it mid-run. The worker reads and writes the
 * shared database; it never serves a page. Process entry point: main.ts. Deployment: docs/deploy.md.
 */
export { checkBrowser, launchBrowser, type BrowserCheckResult } from "./browser.js";
export { readConfig, type WorkerConfig } from "./config.js";
export {
  collapseCandidates,
  createBankCrawler,
  pageKey,
  type BankCrawlerDeps,
  type BankToCrawl,
  type CrawlContext,
  type CrawlForBank,
  type CrawlOutcome,
} from "./crawl.js";
export { createCrawlJob, isBankDue, loadActiveBanks, type DueDecision } from "./crawl-job.js";
export { createLogger, type Logger } from "./log.js";
export {
  createJobRunner,
  type Job,
  type JobContext,
  type JobRunner,
  type TickResult,
} from "./runner.js";
export { installShutdown } from "./shutdown.js";
export { runSmoke } from "./smoke.js";
