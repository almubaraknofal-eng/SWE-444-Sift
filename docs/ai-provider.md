# SFT-61 (T-12): AI provider for card extraction

**Decision (5 Dec 2026):** an **open-weight model** behind any **OpenAI-compatible** Chat Completions endpoint with `response_format: json_schema`. The default is **Qwen3-235B-A22B-Instruct-2507 through OpenRouter**. The team asked for an open-source model. Qwen3 reads and writes Arabic well, and OpenRouter documents JSON-schema structured output for it.

| Question             | Answer                                                                                                                                                                                                                                                                                                                                  |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which provider       | Any OpenAI-compatible server. Default: OpenRouter, model `qwen/qwen3-235b-a22b-2507`. Alternatives with no code change: Together, DeepInfra, Groq (Qwen3.8-27B preview), or a local Ollama/vLLM (`http://localhost:11434/v1`, no key, needs a GPU machine; not Railway).                                                                |
| Structured output    | Required. The worker sends the Zod-generated JSON Schema with `strict: true` and validates every answer against the same Zod schema (`packages/schema/src/extraction.ts`). A model that ignores the schema produces failed drafts, never wrong ones.                                                                                    |
| Who supplies the key | The product owner (Abdullah) creates the provider account and key. Nobody else holds it.                                                                                                                                                                                                                                                |
| Where the key lives  | Railway → `ingest-worker` → Variables → `EXTRACTOR_API_KEY`, **sealed**. With it: `EXTRACTOR_BASE_URL=https://openrouter.ai/api/v1`, `EXTRACTOR_MODEL=qwen/qwen3-235b-a22b-2507`. Never in the repo, never in Vercel (the web app never calls the model). Rotate: create a new key, replace the variable, redeploy, delete the old key. |
| Budget               | A **USD 5 credit limit** on the key (OpenRouter → Keys → credit limit). That is more than 30 times the expected spend below.                                                                                                                                                                                                            |

## What one extraction and one re-check cycle cost

Prices checked on 5 Dec 2026 on OpenRouter's model page. Snapshots vary between providers, so the higher ones are used: **$0.09 per million input tokens, $0.55 per million output tokens.**

- **One extraction.** The system prompt and JSON Schema are about 1,500 tokens. A card page reduced to text by `pageText()` is about 2,000–8,000 tokens, so allow **10,000 input tokens**. A draft is about **1,000 output tokens**. Cost: 10,000 × 0.09/10⁶ + 1,000 × 0.55/10⁶ ≈ **$0.0015**.
- **One full re-check cycle across three banks.** Assume about 15 card pages per bank in two languages: 3 × 15 × 2 = 90 extractions ≈ **$0.14**. Weekly re-checks (S-48) come to about **$0.60 a month**.
- **Development.** A few hundred test extractions cost well under $1.

If the budget is ever hit, extraction fails with `HTTP 402/429`. The worker records that as an error on the crawl run, and no draft is guessed.

## Swapping the provider

- Same API shape: change the three environment variables. No code change.
- Different API shape: replace `apps/ingest/src/extract/openai-compatible.ts`, which implements `ModelClient`. The pipeline only calls `createExtractor(client)` and never imports a provider (S-44).
