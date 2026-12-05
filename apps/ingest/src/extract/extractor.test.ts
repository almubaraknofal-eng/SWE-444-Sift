import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  EXTRACTION_SCHEMA_NAME,
  buildExtractionRequest,
  createExtractor,
  detectLanguage,
  pageText,
  type ModelClient,
  type ModelRequest,
} from "./extractor.js";
import { createOpenAICompatibleClient, modelClientFromEnv } from "./openai-compatible.js";

// dist/extract/*.test.js → apps/ingest/fixtures, packages/schema/test/fixtures
const here = dirname(fileURLToPath(import.meta.url));
const pageFixture = (name: string) =>
  readFile(resolve(here, "../../fixtures/synthetic", name), "utf8");
const storedResponse = (name: string) =>
  readFile(resolve(here, "../../../../packages/schema/test/fixtures/extractions", name), "utf8");

function fakeClient(answer: string, seen: ModelRequest[] = []): ModelClient {
  return {
    id: "fake:model",
    async complete(request) {
      seen.push(request);
      return answer;
    },
  };
}

test("page text keeps fee tables as rows and drops scripts", async () => {
  const text = pageText(await pageFixture("card-page-ar.html"));
  assert.match(text, /^الرسوم السنوية \| 350 ريال$/m);
  assert.doesNotMatch(text, /not page text/);
});

test("the page's language comes from <html lang>, else from its script", () => {
  assert.equal(detectLanguage('<html lang="ar-SA"><p>Card</p></html>'), "ar");
  assert.equal(detectLanguage("<p>بطاقة الاسترداد النقدي</p>"), "ar");
  assert.equal(detectLanguage("<p>Cashback card</p>"), "en");
});

test("the model is prompted with the shared schema and told not to translate", async () => {
  const page = {
    url: "https://bank.example/ar/gold",
    html: await pageFixture("card-page-ar.html"),
  };
  const { request, language } = buildExtractionRequest(page);
  assert.equal(language, "ar");
  assert.equal(request.schemaName, EXTRACTION_SCHEMA_NAME);
  assert.deepEqual((request.schema as { required: string[] }).required.slice(0, 2), [
    "language",
    "isCardPage",
  ]);
  assert.match(request.system, /Do NOT translate/);
  assert.match(request.user, /Page language: ar/);
  assert.match(request.user, /الرسوم السنوية \| 350 ريال/);
});

test("an Arabic page yields the Arabic draft, validated against the shared schema", async () => {
  const extractor = createExtractor(fakeClient(await storedResponse("ar-gold-card.json")));
  const result = await extractor.extract({
    url: "https://bank.example/ar/gold",
    html: await pageFixture("card-page-ar.html"),
  });
  assert.equal(result.extractor, "fake:model");
  assert.ok(result.validation.ok);
  assert.equal(result.validation.draft.language, "ar");
  assert.equal(result.validation.draft.fees.annualFee, 350);
  assert.match(result.validation.draft.name ?? "", /بطاقة/);
});

test("a draft translated into English from an Arabic page is a failed draft", async () => {
  const extractor = createExtractor(fakeClient(await storedResponse("en-gold-card.json")));
  const result = await extractor.extract({
    url: "https://bank.example/ar/gold",
    html: await pageFixture("card-page-ar.html"),
  });
  assert.equal(result.validation.ok, false);
  assert.match(result.raw, /Example Gold Cashback Card/, "the raw response is kept");
});

test("the OpenAI-compatible client sends a strict json_schema request", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const client = createOpenAICompatibleClient({
    baseUrl: "https://models.example/v1/",
    model: "qwen/qwen3-test",
    apiKey: "test-key",
    fetch: async (url, init) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"a":1}' } }] }));
    },
  });
  const raw = await client.complete({
    system: "s",
    user: "u",
    schema: { type: "object" },
    schemaName: "x",
  });
  assert.equal(raw, '{"a":1}');
  assert.equal(calls[0]?.url, "https://models.example/v1/chat/completions");
  assert.equal((calls[0]?.init.headers as Record<string, string>).authorization, "Bearer test-key");
  const body = JSON.parse(String(calls[0]?.init.body));
  assert.equal(body.model, "qwen/qwen3-test");
  assert.equal(body.temperature, 0);
  assert.deepEqual(body.response_format, {
    type: "json_schema",
    json_schema: { name: "x", strict: true, schema: { type: "object" } },
  });
  assert.equal(client.id, "openai-compatible:qwen/qwen3-test");
});

test("a provider error is thrown with its status, not turned into a draft", async () => {
  const client = createOpenAICompatibleClient({
    baseUrl: "http://localhost:11434/v1",
    model: "qwen3",
    fetch: async () => new Response("rate limited", { status: 429 }),
  });
  await assert.rejects(
    client.complete({ system: "", user: "", schema: {}, schemaName: "x" }),
    (error: Error & { status?: number }) => error.status === 429 && /HTTP 429/.test(error.message),
  );
});

test("extraction is off until the worker's environment names a model", () => {
  assert.equal(modelClientFromEnv({}), null);
  const client = modelClientFromEnv({
    EXTRACTOR_BASE_URL: "http://localhost:11434/v1",
    EXTRACTOR_MODEL: "qwen3:14b",
  });
  assert.equal(client?.id, "openai-compatible:qwen3:14b");
});
