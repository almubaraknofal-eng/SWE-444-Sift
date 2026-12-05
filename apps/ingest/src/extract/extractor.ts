/**
 * Card-page extraction (SFT-56, S-44): the provider-neutral part.
 *
 * The pipeline depends only on the `Extractor` interface below. A provider implementation (one
 * file, e.g. openai-compatible.ts) turns a prompt into the model's raw text; everything else —
 * preparing the page, the prompt, validation against the shared Zod schema — lives here and in
 * @sift/schema, so swapping the provider never touches pipeline code.
 */
import {
  extractionJsonSchema,
  validateExtraction,
  type ExtractionLanguage,
  type ExtractionValidation,
} from "@sift/schema";

/** One card page, as the crawler fetched (and if needed rendered) it. */
export interface CardPage {
  url: string;
  html: string;
}

export interface ExtractionResult {
  /** Which extractor produced this, recorded with the draft, e.g. "openai-compatible:qwen3". */
  extractor: string;
  language: ExtractionLanguage;
  /** The model's response exactly as received. Always kept, so a failure can be diagnosed. */
  raw: string;
  /** The response checked against the shared schema (S-45). */
  validation: ExtractionValidation;
}

/** The swappable seam. Implementations must not validate or repair: `extractWith` does that. */
export interface ModelClient {
  readonly id: string;
  /** Ask the model; resolve with its raw text response. */
  complete(request: ModelRequest, options?: { signal?: AbortSignal }): Promise<string>;
}

export interface ModelRequest {
  system: string;
  user: string;
  /** The JSON Schema the response must follow (structured output). */
  schema: Record<string, unknown>;
  schemaName: string;
}

export interface Extractor {
  readonly id: string;
  extract(page: CardPage, options?: { signal?: AbortSignal }): Promise<ExtractionResult>;
}

// ─── Preparing the page ─────────────────────────────────────────────────────

/** A card page's text is a few thousand characters; this keeps a pathological page bounded. */
export const MAX_PAGE_TEXT_CHARS = 60_000;

const ARABIC_LETTER = /[؀-ۿݐ-ݿࢠ-ࣿ]/g;
const LATIN_LETTER = /[A-Za-z]/g;

/**
 * The page's language: its `<html lang>` when it says ar or en, otherwise whichever script most
 * of its visible letters are in.
 */
export function detectLanguage(html: string, text = pageText(html)): ExtractionLanguage {
  const lang = /<html\b[^>]*\blang\s*=\s*["']?([a-z]{2})/i.exec(html)?.[1]?.toLowerCase();
  if (lang === "ar" || lang === "en") return lang;
  const arabic = text.match(ARABIC_LETTER)?.length ?? 0;
  const latin = text.match(LATIN_LETTER)?.length ?? 0;
  return arabic > latin ? "ar" : "en";
}

function decode(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)));
}

/**
 * The page as plain text the model can read: scripts, styles and markup removed, but tables kept
 * as rows ("cell | cell") and blocks kept on their own lines, because fee tables carry most of
 * the figures. No translation, no rewording.
 */
export function pageText(html: string): string {
  const text = html
    .replace(/<(script|style|noscript|template|svg|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    // The source's own line breaks are layout, not structure: a table row is often written
    // across several lines. Lines come only from the block tags below.
    .replace(/\s+/g, " ")
    .replace(/<\/(td|th)\s*>/gi, " | ")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(
      /<\/?(tr|p|div|li|ul|ol|h[1-6]|section|article|table|header|footer|main|dt|dd)\b[^>]*>/gi,
      "\n",
    )
    .replace(/<[^>]+>/g, " ");
  return decode(text)
    .split("\n")
    .map((line) =>
      line
        .replace(/[ \t\f\v]+/g, " ")
        .replace(/(\s*\|\s*)+$/, "")
        .trim(),
    )
    .filter((line) => line !== "")
    .join("\n")
    .slice(0, MAX_PAGE_TEXT_CHARS);
}

// ─── The prompt ─────────────────────────────────────────────────────────────

export const EXTRACTION_SCHEMA_NAME = "sift_card_draft";

const SYSTEM_PROMPT = `You extract one Saudi credit card's published terms from the text of the bank's own web page.
Answer with JSON that matches the given schema exactly. Rules:
- Copy only what the page states. If the page does not state a value, use null. Never guess, never use 0 for "not stated". 0 means the page says it is free.
- Amounts are numbers in Saudi riyals (SAR) without currency symbols or thousands separators. Percentages are numbers: "2.75%" is 2.75.
- A reward rate must be a number. If the page gives no number for a reward, leave that tier out.
- Write every text field in the language of the page, word for word where possible. Do NOT translate. If the page is in Arabic, the text fields are in Arabic.
- "language" is the language of the page: "ar" or "en".
- If the page does not describe exactly one credit card, set "isCardPage" to false.
- shariaCompliant is true only if the page says the card is Sharia-compliant (متوافقة مع أحكام الشريعة), false only if it says it is not, otherwise null.`;

export function buildExtractionRequest(page: CardPage): {
  request: ModelRequest;
  language: ExtractionLanguage;
} {
  const text = pageText(page.html);
  const language = detectLanguage(page.html, text);
  return {
    language,
    request: {
      system: SYSTEM_PROMPT,
      user: `Page URL: ${page.url}\nPage language: ${language}\n\nPage text:\n${text}`,
      schema: extractionJsonSchema(),
      schemaName: EXTRACTION_SCHEMA_NAME,
    },
  };
}

/** Wrap any model client as an Extractor: prompt from the shared schema, validate with it. */
export function createExtractor(client: ModelClient): Extractor {
  return {
    id: client.id,
    async extract(page, options) {
      const { request, language } = buildExtractionRequest(page);
      const raw = await client.complete(request, options);
      const validation = validateExtraction(raw);
      // The model's own answer must match the page; a translated draft is a failed draft.
      if (validation.ok && validation.draft.language !== language) {
        return {
          extractor: client.id,
          language,
          raw,
          validation: {
            ok: false,
            errors: [
              `language: the page is "${language}" but the draft says "${validation.draft.language}"`,
            ],
          },
        };
      }
      return { extractor: client.id, language, raw, validation };
    },
  };
}
