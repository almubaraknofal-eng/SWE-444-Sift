import type { DiscoveryCandidateInput } from "../../src/discovery.js";

export const sitemapCandidate = {
  url: "https://bank.example/cards/gold",
  stage: "sitemap",
  decision: "candidate",
  reason: "Card URL listed in the sitemap",
  foundOn: "https://bank.example/sitemap.xml",
} satisfies DiscoveryCandidateInput;

export const zeroConfidenceLink = {
  url: "https://bank.example/offers/travel",
  stage: "ai",
  decision: "pending",
  reason: "Insufficient evidence",
  confidence: 0,
  classifier: "fixture-classifier",
  foundOn: "https://bank.example/offers",
} satisfies DiscoveryCandidateInput;
