/**
 * Unit tests in this package never reach the network: extraction, normalisation and diffing are
 * tested on stored fixtures (SFT-76), never on a live model or a live bank page. Any `fetch`
 * fails the test that made it, with a message saying where the fixtures are.
 */
import { afterAll, beforeAll } from "vitest";

const realFetch = globalThis.fetch;

beforeAll(() => {
  globalThis.fetch = (input: string | URL | Request) =>
    Promise.reject(
      new Error(
        `Network access in a unit test (${String(input instanceof Request ? input.url : input)}). ` +
          "Use a stored fixture from packages/schema/test/fixtures/extractions instead.",
      ),
    );
});

afterAll(() => {
  globalThis.fetch = realFetch;
});
