-- SFT-47: the catalogue filters, searches, sorts and pages in the database. Additive only:
-- one extension, one function, two collations and one index. No table or row changes.
-- Prisma cannot describe any of these, so they live here and in SCHEMA.md, not schema.prisma
-- (`prisma migrate diff` reports no drift with them in place).

-- Trigram index support for the bilingual name search (LIKE '%term%'). Ships with PostgreSQL's
-- contrib modules: available on Neon, on the postgres:16 CI image and in PGlite.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- The search normalisation of apps/web lib/search.ts `normalizeSearch`, in SQL, so stored names
-- are normalised by the database instead of being loaded into the app: NFC, then drop the
-- combining marks of the Arabic script (harakat, Quranic annotation marks, the extended
-- Arabic-A/B marks), then lower case. The character class is every code point that is both
-- \p{Mark} and \p{Script_Extensions=Arabic} in Unicode 17 (U+10EFA-B are new in 17); the web DB test checks it still
-- agrees with JavaScript. The search needle is normalised by `normalizeSearch` itself.
CREATE FUNCTION public.sift_search_normalize(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN pg_catalog.lower(pg_catalog.regexp_replace(
  pg_catalog.normalize(value, 'NFC'),
  U&'[\0610-\061A\064B-\065F\0670\06D6-\06DC\06DF-\06E4\06E7-\06E8\06EA-\06ED\0897-\089F\08CA-\08E1\08E3-\08FF\+0102E0\+010EFA-\+010EFF]',
  '',
  'g'
));

-- Card names in either language, searched with sift_search_normalize(name) LIKE '%term%'.
-- A B-tree cannot serve a leading wildcard; a trigram GIN index can. (Bank names are searched
-- the same way, but the bank table has one row per bank, so it is never worth an index.)
CREATE INDEX "card_translation_name_search_idx" ON "card_translation"
  USING gin (public.sift_search_normalize("name") gin_trgm_ops);

-- The catalogue's alphabetical order (bank name, then card name) in SQL, matching
-- `Intl.Collator(locale, { sensitivity: "base", numeric: true })` in apps/web lib/sort.ts:
-- ICU, primary strength (ks-level1: case and accents tie) and numeric digits (kn-true).
-- Non-deterministic so base-equal names tie and fall through to the next sort key.
CREATE COLLATION public.sift_sort_ar (provider = icu, locale = 'ar-u-kn-true-ks-level1', deterministic = false);
CREATE COLLATION public.sift_sort_en (provider = icu, locale = 'en-u-kn-true-ks-level1', deterministic = false);
