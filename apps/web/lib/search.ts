/**
 * Strip Arabic vowel/recitation marks, preserving letters (including hamza and alef). Used for the
 * search query; stored names get the same treatment in SQL from `public.sift_search_normalize`
 * (migration 20261129000000_catalogue_performance), which lib/catalogue-db.test.ts keeps in step.
 */
export function normalizeSearch(value: string): string {
  return value
    .normalize("NFC")
    .replace(/\p{Mark}/gu, (mark) => (/\p{Script_Extensions=Arabic}/u.test(mark) ? "" : mark))
    .trim()
    .toLowerCase();
}
