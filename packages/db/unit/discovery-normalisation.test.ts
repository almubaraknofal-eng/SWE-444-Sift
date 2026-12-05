import { expect, it, vi } from "vitest";
import { saveDiscoveryCandidates } from "../src/discovery.js";
import { sitemapCandidate, zeroConfidenceLink } from "./fixtures/discovery-candidates.js";

const { createMany } = vi.hoisted(() => ({ createMany: vi.fn() }));
vi.mock("../src/client.js", () => {
  const tx = {
    $queryRaw: async () => [{ bankId: "bank-1" }],
    card: { findMany: async () => [] },
    discoveryCandidate: { deleteMany: async () => ({ count: 0 }), createMany },
  };
  return { prisma: { $transaction: (write: (client: typeof tx) => Promise<number>) => write(tx) } };
});

it("stores missing classifier confidence as null and preserves an explicit zero", async () => {
  createMany.mockResolvedValue({ count: 2 });

  await saveDiscoveryCandidates("crawl-1", [sitemapCandidate, zeroConfidenceLink]);

  expect(createMany).toHaveBeenCalledWith({
    data: expect.arrayContaining([
      expect.objectContaining({ url: sitemapCandidate.url, confidence: null }),
      expect.objectContaining({ url: zeroConfidenceLink.url, confidence: 0 }),
    ]),
  });
});
