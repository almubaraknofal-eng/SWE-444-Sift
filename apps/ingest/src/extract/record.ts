/**
 * Extraction → pending request (SFT-57 S-45, SFT-58 S-46). Every page the extractor reads ends
 * up waiting for an administrator: a valid draft as `pending`, anything else as
 * `failed_validation` with its raw response kept. Nothing here can publish a card.
 */
import {
  recordExtraction,
  type RecordExtractionInput,
  type RecordExtractionResult,
} from "@sift/db";
import { pendingPayload } from "@sift/schema";
import { pageText, type CardPage, type Extractor } from "./extractor.js";

export type Recorder = (input: RecordExtractionInput) => Promise<RecordExtractionResult>;

export interface ExtractAndRecordOptions {
  bankId: string;
  crawlRunId: string | null;
  signal?: AbortSignal;
  now?: () => Date;
  /** Injected in tests; defaults to the database. */
  record?: Recorder;
}

export async function extractAndRecord(
  page: CardPage & { duplicateUrls?: string[]; origin?: "first_crawl" | "recheck" },
  extractor: Extractor,
  options: ExtractAndRecordOptions,
): Promise<RecordExtractionResult> {
  const result = await extractor.extract(page, { signal: options.signal });
  const extractedAt = options.now?.() ?? new Date();
  const record = options.record ?? ((input) => recordExtraction(input));
  return record({
    bankId: options.bankId,
    crawlRunId: options.crawlRunId,
    url: page.url,
    pageContent: page.html,
    payload: pendingPayload({
      extractor: result.extractor,
      language: result.language,
      extractedAt,
      raw: result.raw,
      validation: result.validation,
      pageText: pageText(page.html),
      duplicateUrls: page.duplicateUrls,
      origin: page.origin,
    }),
    validationErrors: result.validation.ok ? null : result.validation.errors,
    now: extractedAt,
  });
}
