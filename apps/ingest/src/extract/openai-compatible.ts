/**
 * The model provider for extraction (SFT-61 T-12): any server that speaks the OpenAI-compatible
 * Chat Completions API with `response_format: { type: "json_schema" }`. That covers open-weight
 * models served by OpenRouter, Together, DeepInfra or Groq, and a local Ollama or vLLM
 * (`http://localhost:11434/v1`). Swapping provider = changing these three environment variables:
 *
 *   EXTRACTOR_BASE_URL   e.g. https://openrouter.ai/api/v1  (no trailing /chat/completions)
 *   EXTRACTOR_MODEL      e.g. qwen/qwen3-235b-a22b-2507
 *   EXTRACTOR_API_KEY    the provider's key; may be empty for a local server
 *
 * Swapping to a provider with a different API = replacing THIS file only (it implements
 * `ModelClient`); the pipeline never imports it directly.
 */
import type { ModelClient, ModelRequest } from "./extractor.js";

export interface OpenAICompatibleOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  /** Per request, including the model's thinking time. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export const DEFAULT_EXTRACTOR_TIMEOUT_MS = 120_000;

export class ModelRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ModelRequestError";
  }
}

export function createOpenAICompatibleClient(options: OpenAICompatibleOptions): ModelClient {
  const endpoint = options.baseUrl.replace(/\/+$/, "") + "/chat/completions";
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_EXTRACTOR_TIMEOUT_MS;
  return {
    id: `openai-compatible:${options.model}`,
    async complete(request: ModelRequest, { signal } = {}) {
      const timeout = AbortSignal.timeout(timeoutMs);
      const response = await doFetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: options.model,
          temperature: 0,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.user },
          ],
          response_format: {
            type: "json_schema",
            json_schema: { name: request.schemaName, strict: true, schema: request.schema },
          },
        }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const body = await response.text();
      if (!response.ok) {
        // Never echo the request (it carries the key in a header, not the body, but be safe).
        throw new ModelRequestError(
          `Model request failed: HTTP ${response.status} ${body.slice(0, 300)}`,
          response.status,
        );
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        throw new ModelRequestError("Model response was not JSON: " + body.slice(0, 300));
      }
      const content = (parsed as { choices?: Array<{ message?: { content?: unknown } }> })
        .choices?.[0]?.message?.content;
      if (typeof content !== "string") {
        throw new ModelRequestError("Model response had no message content");
      }
      return content;
    },
  };
}

/** The extractor client from the worker's environment, or null when extraction is not set up. */
export function modelClientFromEnv(env: NodeJS.ProcessEnv = process.env): ModelClient | null {
  const baseUrl = env.EXTRACTOR_BASE_URL?.trim();
  const model = env.EXTRACTOR_MODEL?.trim();
  if (!baseUrl || !model) return null;
  return createOpenAICompatibleClient({
    baseUrl,
    model,
    apiKey: env.EXTRACTOR_API_KEY?.trim() || undefined,
  });
}
