/**
 * @sift/db — database access shared by the web app and the ingestion worker.
 *
 * Exports one PrismaClient per process, the shared queries, and every generated model type and
 * enum. Schema notes: packages/db/SCHEMA.md. Seed scripts: packages/db/SEED.md.
 */
export { prisma } from "./client.js";
export { confirmCardUrlMatch, listCardUrlMatches } from "./card-identity.js";
export {
  countPublishedCards,
  findPublishedCardById,
  findPublishedCardNames,
  findPublishedCardsByIds,
  findPublishedCardsForList,
  findPublishedCardSummaries,
  type PublishedCardDetailRow,
  type PublishedCardRow,
  type PublishedCardSummaryRow,
} from "./catalogue.js";
export {
  findDiscoveryCandidates,
  saveDiscoveryCandidates,
  type DiscoveryCandidateInput,
  type DiscoveryCandidateRow,
} from "./discovery.js";
export {
  addToShortlist,
  findShortlist,
  findShortlistCardIds,
  removeFromShortlist,
  type ShortlistRow,
} from "./shortlist.js";

export * from "@prisma/client";
