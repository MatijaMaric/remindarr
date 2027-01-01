import { inArray } from "drizzle-orm";
import {
  getDb,
  providers,
  titleGenres,
  titles,
  type OwnedFormat,
} from "../schema";
import { nativeQuery } from "../../native";
import { toCanonicalGenre } from "../../genres";
import type { DrizzleDb } from "../../platform/types";
import { DUPLICATE_TO_CANONICAL_PROVIDER } from "../../streaming-availability/provider-map";
import type { ParsedTitle, ParsedProvider } from "../../tmdb/parser";
import { traceDbQuery } from "../../tracing";
import type { getOffersForTitle } from "./offers";
import { sqliteBatches, sqliteIds } from "./sqlite";

// ─── Filter caches (genres & languages change only on sync) ──────────────────

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

type FilterQuery = "getGenres" | "getLanguages";
const filterCache = new Map<
  FilterQuery,
  { result: Promise<string[]>; expiresAt: number }
>();

function cachedFilter(name: FilterQuery, load: () => Promise<string[]>) {
  const now = Date.now();
  const cached = filterCache.get(name);
  if (cached && cached.expiresAt > now) return cached.result;

  // Store the in-flight query before awaiting it. A concurrent sync can then
  // evict the old snapshot even if that read finishes after the commit.
  const result = traceDbQuery(name, load);
  filterCache.set(name, { result, expiresAt: now + CACHE_TTL_MS });
  void result.catch(() => {
    if (filterCache.get(name)?.result === result) filterCache.delete(name);
  });
  return result;
}

export function invalidateFilterCaches(): void {
  filterCache.clear();
}

// ─── Catalog writes ──────────────────────────────────────────────────────────

async function writeTitles(
  operation: "sync.upsert" | "sync.insert",
  titles: ParsedTitle[],
): Promise<number> {
  if (titles.length === 0) return 0;
  const count = await nativeQuery<number>(operation, {
    titles,
    canonicalProviders: DUPLICATE_TO_CANONICAL_PROVIDER,
  });
  // Only invalidate after the engine has committed the entire transaction.
  if (count > 0) invalidateFilterCaches();
  return count;
}

/** Refresh metadata, scores, genres and availability from a trusted sync. */
export function upsertTitles(titles: ParsedTitle[]): Promise<number> {
  return traceDbQuery("upsertTitles", () => writeTitles("sync.upsert", titles));
}

/** User imports may add titles but must never overwrite the shared catalog. */
export function insertTitlesIfAbsent(titles: ParsedTitle[]): Promise<number> {
  return traceDbQuery("insertTitlesIfAbsent", () =>
    writeTitles("sync.insert", titles),
  );
}

/** Allow subscribing to a region provider before any title carries its offers. */
export async function insertProvidersIfAbsent(
  providerList: ParsedProvider[],
  tx: DrizzleDb = getDb(),
): Promise<void> {
  for (const batch of sqliteBatches(providerList)) {
    await tx.insert(providers).values(batch).onConflictDoNothing().run();
  }
}

export async function getGenresForTitles(
  titleIds: string[],
): Promise<Map<string, string[]>> {
  if (titleIds.length === 0) return new Map();
  const rows = await getDb()
    .select({ titleId: titleGenres.titleId, genre: titleGenres.genre })
    .from(titleGenres)
    .where(inArray(titleGenres.titleId, sqliteIds(titleIds)))
    .all();
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const list = map.get(row.titleId) ?? [];
    list.push(row.genre);
    map.set(row.titleId, list);
  }
  return map;
}

// Legacy title endpoints use snake_case, while discovery returns ParsedTitle.
// Both shapes are produced from the same SQLite snapshot by the native engine.
interface CatalogTitle {
  id: string;
  object_type: string;
  title: string;
  original_title: string | null;
  release_year: number | null;
  release_date: string | null;
  runtime_minutes: number | null;
  short_description: string | null;
  imdb_id: string | null;
  tmdb_id: string | null;
  poster_url: string | null;
  age_certification: string | null;
  original_language: string | null;
  tmdb_url: string | null;
  updated_at: string | null;
  imdb_score: number | null;
  imdb_votes: number | null;
  tmdb_score: number | null;
  is_tracked: boolean;
  is_watched: boolean;
  genres: string[];
  offers: Awaited<ReturnType<typeof getOffersForTitle>>;
}

interface CatalogDetail extends CatalogTitle {
  notes: string | null;
  is_public?: boolean;
  owned_formats: OwnedFormat[];
}

export function getTitleById(titleId: string, userId?: string) {
  return traceDbQuery("getTitleById", () =>
    nativeQuery<CatalogDetail | null>("catalog.detail", { titleId, userId }),
  );
}

export async function getExistingTitleIds(
  titleIds: string[],
): Promise<Set<string>> {
  return traceDbQuery("getExistingTitleIds", async () => {
    if (titleIds.length === 0) return new Set();
    const rows = await getDb()
      .select({ id: titles.id })
      .from(titles)
      .where(inArray(titles.id, sqliteIds(titleIds)))
      .all();
    return new Set(rows.map((row) => row.id));
  });
}

type TitleLabel = { title: string; poster_url: string | null };

/** Title copy used by streaming alerts. Unknown ids are omitted. */
export async function getTitleLabels(
  titleIds: string[],
): Promise<Map<string, TitleLabel>> {
  if (!titleIds.length) return new Map();
  return traceDbQuery(
    "getTitleLabels",
    async () =>
      new Map(
        await nativeQuery<[string, TitleLabel][]>("catalog.labels", {
          titleIds,
        }),
      ),
  );
}

/** Provider-filter value matching titles the user owns a copy of. */
export const OWNED_PROVIDER_FILTER = "owned";

function providerFilters(values: string[] = []) {
  const providerIds: number[] = [];
  const providerNames: string[] = [];
  let owned = false;
  for (const value of values) {
    if (value === OWNED_PROVIDER_FILTER) owned = true;
    else if (Number.isFinite(Number(value))) providerIds.push(Number(value));
    else providerNames.push(value);
  }
  return { providerIds, providerNames, owned };
}

export interface TitleFilters {
  daysBack?: number;
  objectTypes?: string[];
  providers?: string[];
  genres?: string[];
  languages?: string[];
  excludeTracked?: boolean;
  limit?: number;
  offset?: number;
}

export function getRecentTitles(filters: TitleFilters = {}, userId?: string) {
  const { daysBack = 30, providers, limit = 100, ...rest } = filters;
  // Respect the server's local day boundary when subtracting days across DST.
  const today = new Date();
  const cutoff = new Date(today);
  cutoff.setDate(today.getDate() - daysBack);
  return traceDbQuery("getRecentTitles", () =>
    nativeQuery<CatalogTitle[]>("catalog.recent", {
      ...rest,
      ...providerFilters(providers),
      start: daysBack ? cutoff.toISOString().slice(0, 10) : undefined,
      end: today.toISOString().slice(0, 10),
      limit,
      userId,
    }),
  );
}

export interface LocalSearchFilters {
  yearMin?: number;
  yearMax?: number;
  minRating?: number;
  objectType?: string;
  language?: string;
}

function searchFilters(filters: LocalSearchFilters) {
  const { objectType, language, ...rest } = filters;
  return {
    ...rest,
    objectTypes: objectType ? [objectType] : [],
    languages: language ? [language] : [],
  };
}

export function searchLocalTitles(
  query: string,
  limit = 50,
  userId?: string,
  filters: LocalSearchFilters = {},
) {
  return traceDbQuery("searchLocalTitles", () =>
    nativeQuery<CatalogTitle[]>("catalog.search", {
      query,
      limit,
      userId,
      ...searchFilters(filters),
    }),
  );
}

export interface MonthFilters {
  month: string; // YYYY-MM
  objectType?: string;
  provider?: string;
}

export async function getTitlesByMonth(filters: MonthFilters, userId?: string) {
  if (!userId) return [];
  const { month, objectType, provider } = filters;
  const [year, mon] = month.split("-").map(Number);
  return traceDbQuery("getTitlesByMonth", () =>
    nativeQuery<CatalogTitle[]>("catalog.month", {
      userId,
      start: `${year}-${String(mon).padStart(2, "0")}-01`,
      end:
        mon === 12
          ? `${year + 1}-01-01`
          : `${year}-${String(mon + 1).padStart(2, "0")}-01`,
      objectTypes: objectType ? [objectType] : [],
      ...providerFilters(provider ? [provider] : []),
    }),
  );
}

/** User-agnostic rows for the shared browse cache. Unknown IDs are omitted. */
export async function getTitlesByTmdbIds(
  items: { tmdbId: number; objectType: "MOVIE" | "SHOW" }[],
): Promise<ParsedTitle[]> {
  if (!items.length) return [];
  return traceDbQuery("getTitlesByTmdbIds", () =>
    nativeQuery<ParsedTitle[]>("catalog.tmdb", {
      titleIds: items.map(({ tmdbId, objectType }) =>
        objectType === "MOVIE" ? `movie-${tmdbId}` : `tv-${tmdbId}`,
      ),
    }),
  );
}

type DiscoveryTitle = ParsedTitle & { isTracked: boolean };

/** When no API key is configured, allow searching the restored library. */
export function findCatalogTitles(
  query: string,
  filters: LocalSearchFilters,
  userId?: string,
) {
  return traceDbQuery("findCatalogTitles", () =>
    nativeQuery<DiscoveryTitle[]>("catalog.find", {
      query,
      limit: 20,
      userId,
      ...searchFilters(filters),
    }),
  );
}

export function browseCatalog(
  filters: {
    category: "popular" | "upcoming" | "top_rated";
    objectType: "MOVIE" | "SHOW";
    providers: string[];
    genres: string[];
    languages: string[];
    start?: string;
    end: string;
    yearMin?: number;
    yearMax?: number;
    minRating?: number;
    offset: number;
    limit: number;
  },
  userId?: string,
) {
  const { objectType, providers, ...rest } = filters;
  return traceDbQuery("browseCatalog", () =>
    nativeQuery<{ titles: DiscoveryTitle[]; totalResults: number }>(
      "catalog.browse",
      {
        ...rest,
        userId,
        objectTypes: [objectType],
        ...providerFilters(providers),
      },
    ),
  );
}

interface ProviderRow {
  id: number;
  name: string;
  technical_name: string | null;
  icon_url: string | null;
}

export function getProviders() {
  return traceDbQuery("getProviders", () =>
    nativeQuery<ProviderRow[]>("catalog.providers", {}),
  );
}

export function getGenres(): Promise<string[]> {
  return cachedFilter("getGenres", async () => {
    const rawGenres = await nativeQuery<string[]>("catalog.genres", {});
    return [...new Set(rawGenres.map(toCanonicalGenre))].sort();
  });
}

export function getLanguages(): Promise<string[]> {
  return cachedFilter("getLanguages", () =>
    nativeQuery<string[]>("catalog.languages", {}),
  );
}
