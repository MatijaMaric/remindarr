import {
  eq,
  and,
  or,
  sql,
  gte,
  lte,
  lt,
  desc,
  asc,
  exists,
  notExists,
  inArray,
  like,
} from "drizzle-orm";
import { getDb } from "../schema";
import {
  titles,
  providers,
  offers,
  scores,
  tracked,
  titleGenres,
  watchedTitles,
  ownedMedia,
} from "../schema";
import type {
  ParsedTitle,
  ParsedOffer,
  ParsedProvider,
  ParsedScores,
} from "../../tmdb/parser";
import { extractProviders } from "../../tmdb/parser";
import { traceDbQuery } from "../../tracing";
import { getOffersForTitles, getOffersWithPlex } from "./offers";
import { getOwnedFormats } from "./owned-media";
import { toCanonicalGenre } from "../../genres";
import { canonicalProviderId } from "../../streaming-availability/provider-map";
import type { DrizzleDb } from "../../platform/types";

// ─── Filter caches (genres & languages change only on sync) ──────────────────

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

interface FilterCache<T> {
  value: T;
  expiresAt: number;
}

let genresCache: FilterCache<string[]> | null = null;
let languagesCache: FilterCache<string[]> | null = null;

export function invalidateFilterCaches(): void {
  genresCache = null;
  languagesCache = null;
}

// ─── Title / Offer / Score upserts ───────────────────────────────────────────

// Rows per statement: D1 caps bound parameters at 100. Drizzle also binds a
// value for each omitted column that has a constant default.
const TITLE_ID_LOOKUP_CHUNK = 90;
const TITLE_INSERT_CHUNK = 5; // 15 values + 2 defaults per title row
const PROVIDER_INSERT_CHUNK = 20; // 4 columns per provider row
const GENRE_INSERT_CHUNK = 45; // title_id + genre
const SCORE_INSERT_CHUNK = 20; // 4 columns per score row
const OFFER_INSERT_CHUNK = 11; // 9 columns per offer row

/**
 * Upsert provider rows. Idempotent — any conflict on `id` updates the
 * descriptive fields. Used as the first step of `upsertTitles` so that
 * subsequent offer rows can satisfy their FK to `providers`.
 */
export async function upsertProviderRows(
  providerList: ParsedProvider[],
  tx: DrizzleDb,
): Promise<void> {
  for (let i = 0; i < providerList.length; i += PROVIDER_INSERT_CHUNK) {
    await tx
      .insert(providers)
      .values(providerList.slice(i, i + PROVIDER_INSERT_CHUNK))
      .onConflictDoUpdate({
        target: providers.id,
        set: {
          name: sql`excluded.name`,
          technicalName: sql`excluded.technical_name`,
          iconUrl: sql`excluded.icon_url`,
        },
      })
      .run();
  }
}

function titleRowValues(t: ParsedTitle) {
  return {
    id: t.id,
    objectType: t.objectType,
    title: t.title,
    originalTitle: t.originalTitle,
    releaseYear: t.releaseYear,
    releaseDate: t.releaseDate,
    runtimeMinutes: t.runtimeMinutes,
    shortDescription: t.shortDescription,
    originalLanguage: t.originalLanguage,
    imdbId: t.imdbId,
    tmdbId: t.tmdbId,
    posterUrl: t.posterUrl,
    backdropUrl: t.backdropUrl,
    ageCertification: t.ageCertification,
    tmdbUrl: t.tmdbUrl,
    updatedAt: sql`datetime('now')`,
  };
}

/**
 * Split titles into batches of at most TITLE_INSERT_CHUNK in which no id
 * repeats, so a title listed twice is still written twice, in order.
 */
function batchTitles(parsedTitles: ParsedTitle[]): ParsedTitle[][] {
  const batches: ParsedTitle[][] = [];
  let ids = new Set<string>();
  for (const t of parsedTitles) {
    if (ids.size === 0 || ids.size === TITLE_INSERT_CHUNK || ids.has(t.id)) {
      batches.push([]);
      ids = new Set();
    }
    batches[batches.length - 1].push(t);
    ids.add(t.id);
  }
  return batches;
}

/**
 * Group titles whose child rows fit in one insert together. A title with more
 * rows than that gets its own group. Replacing rows group by group means the
 * insert directly follows the delete, so no title waits for another's rows.
 */
function groupByRowCount<T>(
  items: T[],
  rowCount: (item: T) => number,
  limit: number,
): T[][] {
  const groups: T[][] = [];
  let used = 0;
  for (const item of items) {
    const count = rowCount(item);
    if (groups.length === 0 || used + count > limit) {
      groups.push([]);
      used = 0;
    }
    groups[groups.length - 1].push(item);
    used += count;
  }
  return groups;
}

// The four helpers below take one batch from `batchTitles`: unique ids, at most
// TITLE_INSERT_CHUNK titles.

/**
 * Upsert title rows, refreshing all mutable fields and bumping
 * `updated_at`. Existing rows are matched by primary key.
 */
export async function upsertTitleRows(
  batch: ParsedTitle[],
  tx: DrizzleDb,
): Promise<void> {
  await tx
    .insert(titles)
    .values(batch.map(titleRowValues))
    .onConflictDoUpdate({
      target: titles.id,
      set: {
        title: sql`excluded.title`,
        originalTitle: sql`excluded.original_title`,
        releaseYear: sql`excluded.release_year`,
        releaseDate: sql`excluded.release_date`,
        runtimeMinutes: sql`excluded.runtime_minutes`,
        shortDescription: sql`excluded.short_description`,
        originalLanguage: sql`excluded.original_language`,
        imdbId: sql`excluded.imdb_id`,
        tmdbId: sql`excluded.tmdb_id`,
        posterUrl: sql`excluded.poster_url`,
        backdropUrl: sql`excluded.backdrop_url`,
        ageCertification: sql`excluded.age_certification`,
        tmdbUrl: sql`excluded.tmdb_url`,
        updatedAt: sql`datetime('now')`,
      },
    })
    .run();
}

/**
 * Replace each title's genre membership with the provided list. The
 * existing rows are deleted first so the set ends up exactly equal to
 * `genres` (deduplicated via `onConflictDoNothing` on the composite key).
 */
export async function upsertTitleGenres(
  batch: { id: string; genres?: string[] }[],
  tx: DrizzleDb,
): Promise<void> {
  const groups = groupByRowCount(
    batch,
    (t) => t.genres?.length ?? 0,
    GENRE_INSERT_CHUNK,
  );
  for (const group of groups) {
    const ids = group.map((t) => t.id);
    await tx.delete(titleGenres).where(inArray(titleGenres.titleId, ids)).run();
    const rows = group.flatMap((t) =>
      (t.genres ?? []).map((genre) => ({ titleId: t.id, genre })),
    );
    for (let i = 0; i < rows.length; i += GENRE_INSERT_CHUNK) {
      await tx
        .insert(titleGenres)
        .values(rows.slice(i, i + GENRE_INSERT_CHUNK))
        .onConflictDoNothing()
        .run();
    }
  }
}

/**
 * Replace each title's offers, preserving previously stored deep links
 * keyed by (titleId, providerId, monetizationType). When a duplicate provider
 * ID has been remapped to a canonical ID, the canonical key is also indexed
 * so the deep link survives the remap.
 *
 * Titles with no offers are skipped unless `offersFetched` is set — that case
 * is treated as "no new offer data" and we deliberately leave existing
 * offers untouched (prevents sync fallbacks from wiping availability).
 */
export async function mergeOffers(
  batch: Pick<ParsedTitle, "id" | "offers" | "offersFetched">[],
  tx: DrizzleDb,
): Promise<void> {
  const groups = groupByRowCount(
    batch.filter((t) => t.offers.length > 0 || t.offersFetched),
    (t) => t.offers.length,
    OFFER_INSERT_CHUNK,
  );
  for (const group of groups) {
    const ids = group.map((t) => t.id);

    // Preserve deep links: map (titleId, providerId, monetizationType) → deepLink
    const existingOffers = await tx
      .select({
        titleId: offers.titleId,
        providerId: offers.providerId,
        monetizationType: offers.monetizationType,
        deepLink: offers.deepLink,
      })
      .from(offers)
      .where(inArray(offers.titleId, ids))
      .all();
    const deepLinkMap = new Map<string, string>();
    for (const o of existingOffers) {
      if (o.deepLink && o.providerId != null) {
        deepLinkMap.set(
          `${o.titleId}:${o.providerId}:${o.monetizationType}`,
          o.deepLink,
        );
        // Also index by canonical ID so remapped duplicate providers keep their deep links
        const canonical = canonicalProviderId(o.providerId);
        if (canonical !== o.providerId) {
          deepLinkMap.set(
            `${o.titleId}:${canonical}:${o.monetizationType}`,
            o.deepLink,
          );
        }
      }
    }

    await tx.delete(offers).where(inArray(offers.titleId, ids)).run();
    const rows = group.flatMap((t) =>
      t.offers.map((o) => ({
        titleId: o.titleId,
        providerId: o.providerId,
        monetizationType: o.monetizationType,
        presentationType: o.presentationType,
        priceValue: o.priceValue,
        priceCurrency: o.priceCurrency,
        url: o.url,
        deepLink:
          deepLinkMap.get(`${t.id}:${o.providerId}:${o.monetizationType}`) ??
          null,
        availableTo: o.availableTo,
      })),
    );
    for (let i = 0; i < rows.length; i += OFFER_INSERT_CHUNK) {
      await tx
        .insert(offers)
        .values(rows.slice(i, i + OFFER_INSERT_CHUNK))
        .run();
    }
  }
}

/**
 * Upsert score rows. Conflict on `title_id` updates all three score columns
 * from the incoming payload.
 */
export async function upsertScores(
  batch: { id: string; scores: ParsedScores }[],
  tx: DrizzleDb,
): Promise<void> {
  await tx
    .insert(scores)
    .values(
      batch.map((t) => ({
        titleId: t.id,
        imdbScore: t.scores.imdbScore,
        imdbVotes: t.scores.imdbVotes,
        tmdbScore: t.scores.tmdbScore,
      })),
    )
    .onConflictDoUpdate({
      target: scores.titleId,
      set: {
        imdbScore: sql`excluded.imdb_score`,
        imdbVotes: sql`excluded.imdb_votes`,
        tmdbScore: sql`excluded.tmdb_score`,
      },
    })
    .run();
}

/**
 * Top-level orchestrator: upserts providers (FK targets), then for each small
 * batch of titles upserts the title rows, replaces genre membership, merges
 * offers (preserving deep links), and upserts scores. Batches stay small so a
 * failed write leaves at most one batch half-written. The filter caches are
 * invalidated once at the end.
 */
export async function upsertTitles(parsedTitles: ParsedTitle[]) {
  return traceDbQuery("upsertTitles", async () => {
    const db = getDb();

    // Extract and upsert providers first so offer FKs are satisfied
    const providerList = extractProviders(parsedTitles);
    await upsertProviderRows(providerList, db);

    for (const batch of batchTitles(parsedTitles)) {
      await upsertTitleRows(batch, db);
      await upsertTitleGenres(batch, db);
      await mergeOffers(batch, db);
      await upsertScores(batch, db);
    }

    invalidateFilterCaches();
    return parsedTitles.length;
  });
}

/**
 * Insert provider rows that don't exist yet, leaving existing rows untouched
 * (names/logos learned from synced offers stay authoritative). Also used to
 * make a region provider subscribable before any synced title carries its
 * offer. Chunked to stay under D1's bound-parameter cap.
 */
export async function insertProvidersIfAbsent(
  providerList: ParsedProvider[],
  tx: DrizzleDb = getDb(),
): Promise<void> {
  for (let i = 0; i < providerList.length; i += PROVIDER_INSERT_CHUNK) {
    const chunk = providerList.slice(i, i + PROVIDER_INSERT_CHUNK);
    await tx
      .insert(providers)
      .values(
        chunk.map((p) => ({
          id: p.id,
          name: p.name,
          technicalName: p.technicalName,
          iconUrl: p.iconUrl,
        })),
      )
      .onConflictDoNothing()
      .run();
  }
}

/**
 * Insert catalog rows that are not already present. Existing titles, genres,
 * scores, and offers are left untouched — user-supplied track/import data
 * must not overwrite metadata other users already see. TMDB sync owns updates.
 * Returns the number of title rows actually inserted.
 */
export async function insertTitlesIfAbsent(
  parsedTitles: ParsedTitle[],
): Promise<number> {
  return traceDbQuery("insertTitlesIfAbsent", async () => {
    if (parsedTitles.length === 0) return 0;
    const db = getDb();

    const byId = new Map<string, ParsedTitle>();
    for (const title of parsedTitles) byId.set(title.id, title);
    const unique = [...byId.values()];

    const existing = new Set<string>();
    const ids = unique.map((title) => title.id);
    for (let i = 0; i < ids.length; i += TITLE_ID_LOOKUP_CHUNK) {
      const chunk = ids.slice(i, i + TITLE_ID_LOOKUP_CHUNK);
      const rows = await db
        .select({ id: titles.id })
        .from(titles)
        .where(inArray(titles.id, chunk))
        .all();
      for (const row of rows) existing.add(row.id);
    }

    const fresh = unique.filter((title) => !existing.has(title.id));
    if (fresh.length === 0) return 0;

    await insertProvidersIfAbsent(extractProviders(fresh), db);

    const insertedIds: string[] = [];
    for (let i = 0; i < fresh.length; i += TITLE_INSERT_CHUNK) {
      const chunk = fresh.slice(i, i + TITLE_INSERT_CHUNK);
      const rows = await db
        .insert(titles)
        .values(chunk.map(titleRowValues))
        .onConflictDoNothing()
        .returning({ id: titles.id });
      for (const row of rows) insertedIds.push(row.id);
    }
    if (insertedIds.length === 0) return 0;

    const inserted = new Set(insertedIds);
    const genreRows: { titleId: string; genre: string }[] = [];
    const scoreRows: {
      titleId: string;
      imdbScore: number | null;
      imdbVotes: number | null;
      tmdbScore: number | null;
    }[] = [];
    for (const title of fresh) {
      if (!inserted.has(title.id)) continue;
      const seenGenres = new Set<string>();
      for (const genre of title.genres ?? []) {
        if (seenGenres.has(genre)) continue;
        seenGenres.add(genre);
        genreRows.push({ titleId: title.id, genre });
      }
      scoreRows.push({
        titleId: title.id,
        imdbScore: title.scores.imdbScore,
        imdbVotes: title.scores.imdbVotes,
        tmdbScore: title.scores.tmdbScore,
      });
    }

    for (let i = 0; i < genreRows.length; i += GENRE_INSERT_CHUNK) {
      const chunk = genreRows.slice(i, i + GENRE_INSERT_CHUNK);
      await db.insert(titleGenres).values(chunk).onConflictDoNothing().run();
    }
    for (let i = 0; i < scoreRows.length; i += SCORE_INSERT_CHUNK) {
      const chunk = scoreRows.slice(i, i + SCORE_INSERT_CHUNK);
      await db.insert(scores).values(chunk).onConflictDoNothing().run();
    }
    for (const title of fresh) {
      if (!inserted.has(title.id) || title.offers.length === 0) continue;
      await mergeOffers([title], db);
    }

    invalidateFilterCaches();
    return insertedIds.length;
  });
}

// ─── Genre helpers ───────────────────────────────────────────────────────────

// D1 caps bound parameters at 100 per statement; this query binds only titleIds.
const GENRES_TITLEIDS_CHUNK_SIZE = 100;

export async function getGenresForTitles(
  titleIds: string[],
): Promise<Map<string, string[]>> {
  if (titleIds.length === 0) return new Map();
  const db = getDb();
  const map = new Map<string, string[]>();
  for (let i = 0; i < titleIds.length; i += GENRES_TITLEIDS_CHUNK_SIZE) {
    const chunk = titleIds.slice(i, i + GENRES_TITLEIDS_CHUNK_SIZE);
    const rows = await db
      .select({ titleId: titleGenres.titleId, genre: titleGenres.genre })
      .from(titleGenres)
      .where(inArray(titleGenres.titleId, chunk))
      .all();
    for (const row of rows) {
      const list = map.get(row.titleId) ?? [];
      list.push(row.genre);
      map.set(row.titleId, list);
    }
  }
  return map;
}

// ─── Single title lookup ─────────────────────────────────────────────────────

export async function getTitleById(titleId: string, userId?: string) {
  return traceDbQuery("getTitleById", async () => {
    const db = getDb();

    const queryBuilder = db
      .select({
        id: titles.id,
        object_type: titles.objectType,
        title: titles.title,
        original_title: titles.originalTitle,
        release_year: titles.releaseYear,
        release_date: titles.releaseDate,
        runtime_minutes: titles.runtimeMinutes,
        short_description: titles.shortDescription,
        imdb_id: titles.imdbId,
        tmdb_id: titles.tmdbId,
        poster_url: titles.posterUrl,
        age_certification: titles.ageCertification,
        original_language: titles.originalLanguage,
        tmdb_url: titles.tmdbUrl,
        updated_at: titles.updatedAt,
        imdb_score: scores.imdbScore,
        imdb_votes: scores.imdbVotes,
        tmdb_score: scores.tmdbScore,
        is_tracked: userId
          ? sql<number>`CASE WHEN ${tracked.titleId} IS NOT NULL THEN 1 ELSE 0 END`
          : sql<number>`0`,
        is_public: userId ? tracked.public : sql<number | null>`NULL`,
        notes: userId ? tracked.notes : sql<string | null>`NULL`,
        is_watched: userId
          ? sql<number>`EXISTS(SELECT 1 FROM watched_titles wt WHERE wt.title_id = ${titles.id} AND wt.user_id = ${userId})`
          : sql<number>`0`,
      })
      .from(titles)
      .leftJoin(scores, eq(scores.titleId, titles.id))
      .$dynamic();

    const row = await (
      userId
        ? queryBuilder.leftJoin(
            tracked,
            and(eq(tracked.titleId, titles.id), eq(tracked.userId, userId)),
          )
        : queryBuilder
    )
      .where(eq(titles.id, titleId))
      .get();

    if (!row) return null;

    const [genreMap, offersMap, ownedFormats] = await Promise.all([
      getGenresForTitles([row.id]),
      getOffersWithPlex([row.id], userId),
      userId ? getOwnedFormats(userId, row.id) : [],
    ]);
    return {
      ...row,
      genres: genreMap.get(row.id) ?? [],
      is_tracked: Boolean(row.is_tracked),
      is_public: row.is_public != null ? Boolean(row.is_public) : undefined,
      is_watched: Boolean(row.is_watched),
      offers: offersMap.get(row.id) ?? [],
      owned_formats: ownedFormats,
    };
  });
}

// D1 caps bound parameters at 100 per statement; this query binds only title ids.
const TITLE_LABELS_CHUNK_SIZE = 100;

/** Title copy used by streaming alerts. Unknown ids are omitted. */
export async function getTitleLabels(
  titleIds: string[],
): Promise<Map<string, { title: string; poster_url: string | null }>> {
  return traceDbQuery("getTitleLabels", async () => {
    const map = new Map<string, { title: string; poster_url: string | null }>();
    if (titleIds.length === 0) return map;
    const db = getDb();
    for (let i = 0; i < titleIds.length; i += TITLE_LABELS_CHUNK_SIZE) {
      const chunk = titleIds.slice(i, i + TITLE_LABELS_CHUNK_SIZE);
      const rows = await db
        .select({
          id: titles.id,
          title: titles.title,
          poster_url: titles.posterUrl,
        })
        .from(titles)
        .where(inArray(titles.id, chunk))
        .all();
      for (const row of rows) {
        map.set(row.id, { title: row.title, poster_url: row.poster_url });
      }
    }
    return map;
  });
}

// ─── Queries ─────────────────────────────────────────────────────────────────

/** Provider-filter value matching titles the user owns a copy of. */
export const OWNED_PROVIDER_FILTER = "owned";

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

export async function getRecentTitles(
  filters: TitleFilters = {},
  userId?: string,
) {
  return traceDbQuery("getRecentTitles", async () => {
    const db = getDb();
    const {
      daysBack = 30,
      objectTypes,
      providers: filterProviders,
      genres,
      languages,
      excludeTracked,
      limit = 100,
      offset = 0,
    } = filters;

    const conditions: ReturnType<typeof eq>[] = [];

    const todayStr = new Date().toISOString().slice(0, 10);
    conditions.push(lte(titles.releaseDate, todayStr));
    if (daysBack) {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - daysBack);
      const cutoffStr = cutoff.toISOString().slice(0, 10);
      conditions.push(gte(titles.releaseDate, cutoffStr));
    }
    if (objectTypes && objectTypes.length > 0) {
      conditions.push(inArray(titles.objectType, objectTypes));
    }
    if (filterProviders && filterProviders.length > 0) {
      const providerConditions = filterProviders.map((p) => {
        if (p === OWNED_PROVIDER_FILTER) {
          if (!userId) return sql`0`;
          return exists(
            db
              .select({ one: sql`1` })
              .from(ownedMedia)
              .where(
                and(
                  eq(ownedMedia.titleId, titles.id),
                  eq(ownedMedia.userId, userId),
                ),
              ),
          );
        }
        const providerId = Number(p);
        if (!isNaN(providerId)) {
          return exists(
            db
              .select({ one: sql`1` })
              .from(offers)
              .where(
                and(
                  eq(offers.titleId, titles.id),
                  eq(offers.providerId, providerId),
                ),
              ),
          );
        } else {
          return exists(
            db
              .select({ one: sql`1` })
              .from(offers)
              .innerJoin(providers, eq(offers.providerId, providers.id))
              .where(
                and(
                  eq(offers.titleId, titles.id),
                  eq(providers.technicalName, p),
                ),
              ),
          );
        }
      });
      conditions.push(
        providerConditions.length === 1
          ? providerConditions[0]
          : or(...providerConditions)!,
      );
    }
    if (genres && genres.length > 0) {
      const genreConditions = genres.map((g) =>
        exists(
          db
            .select({ one: sql`1` })
            .from(titleGenres)
            .where(
              and(eq(titleGenres.titleId, titles.id), eq(titleGenres.genre, g)),
            ),
        ),
      );
      conditions.push(
        genreConditions.length === 1
          ? genreConditions[0]
          : or(...genreConditions)!,
      );
    }
    if (languages && languages.length > 0) {
      conditions.push(inArray(titles.originalLanguage, languages));
    }
    if (excludeTracked && userId) {
      conditions.push(
        notExists(
          db
            .select({ one: sql`1` })
            .from(tracked)
            .where(
              and(eq(tracked.titleId, titles.id), eq(tracked.userId, userId)),
            ),
        ),
      );
    }

    const queryBuilder = db
      .select({
        id: titles.id,
        object_type: titles.objectType,
        title: titles.title,
        original_title: titles.originalTitle,
        release_year: titles.releaseYear,
        release_date: titles.releaseDate,
        runtime_minutes: titles.runtimeMinutes,
        short_description: titles.shortDescription,
        imdb_id: titles.imdbId,
        tmdb_id: titles.tmdbId,
        poster_url: titles.posterUrl,
        age_certification: titles.ageCertification,
        original_language: titles.originalLanguage,
        tmdb_url: titles.tmdbUrl,
        updated_at: titles.updatedAt,
        imdb_score: scores.imdbScore,
        imdb_votes: scores.imdbVotes,
        tmdb_score: scores.tmdbScore,
        is_tracked: userId
          ? sql<number>`CASE WHEN ${tracked.titleId} IS NOT NULL THEN 1 ELSE 0 END`
          : sql<number>`0`,
        is_watched: userId
          ? sql<number>`EXISTS(SELECT 1 FROM watched_titles wt WHERE wt.title_id = ${titles.id} AND wt.user_id = ${userId})`
          : sql<number>`0`,
      })
      .from(titles)
      .leftJoin(scores, eq(scores.titleId, titles.id))
      .$dynamic();

    const rows = await (
      userId
        ? queryBuilder.leftJoin(
            tracked,
            and(eq(tracked.titleId, titles.id), eq(tracked.userId, userId)),
          )
        : queryBuilder
    )
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(titles.releaseDate))
      .limit(limit)
      .offset(offset)
      .all();

    const titleIds = rows.map((r) => r.id);
    const [offersByTitle, genresByTitle] = await Promise.all([
      getOffersWithPlex(titleIds, userId),
      getGenresForTitles(titleIds),
    ]);
    return rows.map((row) => ({
      ...row,
      genres: genresByTitle.get(row.id) ?? [],
      is_tracked: Boolean(row.is_tracked),
      is_watched: Boolean(row.is_watched),
      offers: offersByTitle.get(row.id) ?? [],
    }));
  });
}

export interface LocalSearchFilters {
  yearMin?: number;
  yearMax?: number;
  minRating?: number;
  objectType?: string;
  language?: string;
}

export async function searchLocalTitles(
  query: string,
  limit = 50,
  userId?: string,
  filters: LocalSearchFilters = {},
) {
  return traceDbQuery("searchLocalTitles", async () => {
    const db = getDb();

    const queryBuilder = db
      .select({
        id: titles.id,
        object_type: titles.objectType,
        title: titles.title,
        original_title: titles.originalTitle,
        release_year: titles.releaseYear,
        release_date: titles.releaseDate,
        runtime_minutes: titles.runtimeMinutes,
        short_description: titles.shortDescription,
        imdb_id: titles.imdbId,
        tmdb_id: titles.tmdbId,
        poster_url: titles.posterUrl,
        age_certification: titles.ageCertification,
        original_language: titles.originalLanguage,
        tmdb_url: titles.tmdbUrl,
        updated_at: titles.updatedAt,
        imdb_score: scores.imdbScore,
        imdb_votes: scores.imdbVotes,
        tmdb_score: scores.tmdbScore,
        is_tracked: userId
          ? sql<number>`CASE WHEN ${tracked.titleId} IS NOT NULL THEN 1 ELSE 0 END`
          : sql<number>`0`,
        is_watched: userId
          ? sql<number>`EXISTS(SELECT 1 FROM watched_titles wt WHERE wt.title_id = ${titles.id} AND wt.user_id = ${userId})`
          : sql<number>`0`,
      })
      .from(titles)
      .leftJoin(scores, eq(scores.titleId, titles.id))
      .$dynamic();

    const conditions: ReturnType<typeof eq>[] = [
      like(titles.title, `%${query}%`),
    ];

    if (filters.yearMin != null) {
      conditions.push(gte(titles.releaseYear, filters.yearMin));
    }
    if (filters.yearMax != null) {
      // Use sql<number> cast to silence type mismatch between number and number | null column
      conditions.push(
        sql`${titles.releaseYear} <= ${filters.yearMax}` as ReturnType<
          typeof eq
        >,
      );
    }
    if (filters.minRating != null) {
      conditions.push(gte(scores.imdbScore, filters.minRating));
    }
    if (filters.objectType) {
      conditions.push(eq(titles.objectType, filters.objectType));
    }
    if (filters.language) {
      conditions.push(eq(titles.originalLanguage, filters.language));
    }

    const rows = await (
      userId
        ? queryBuilder.leftJoin(
            tracked,
            and(eq(tracked.titleId, titles.id), eq(tracked.userId, userId)),
          )
        : queryBuilder
    )
      .where(and(...conditions))
      .orderBy(desc(titles.releaseDate))
      .limit(limit)
      .all();

    const titleIds = rows.map((r) => r.id);
    const [offersByTitle, genresByTitle] = await Promise.all([
      getOffersWithPlex(titleIds, userId),
      getGenresForTitles(titleIds),
    ]);
    return rows.map((row) => ({
      ...row,
      genres: genresByTitle.get(row.id) ?? [],
      is_tracked: Boolean(row.is_tracked),
      is_watched: Boolean(row.is_watched),
      offers: offersByTitle.get(row.id) ?? [],
    }));
  });
}

// ─── Calendar ────────────────────────────────────────────────────────────────

export interface MonthFilters {
  month: string; // YYYY-MM
  objectType?: string;
  provider?: string;
}

export async function getTitlesByMonth(filters: MonthFilters, userId?: string) {
  return traceDbQuery("getTitlesByMonth", async () => {
    const db = getDb();
    const { month, objectType, provider } = filters;

    const [year, mon] = month.split("-").map(Number);
    const startDate = `${year}-${String(mon).padStart(2, "0")}-01`;
    const nextMonth =
      mon === 12
        ? `${year + 1}-01-01`
        : `${year}-${String(mon + 1).padStart(2, "0")}-01`;

    const conditions: ReturnType<typeof eq>[] = [
      gte(titles.releaseDate, startDate),
      lt(titles.releaseDate, nextMonth),
    ];

    // Only tracked titles for the given user
    if (userId) {
      conditions.push(
        exists(
          db
            .select({ one: sql`1` })
            .from(tracked)
            .where(
              and(eq(tracked.titleId, titles.id), eq(tracked.userId, userId)),
            ),
        ),
      );
    } else {
      // No user = no results (same behavior as before: conditions.push("0"))
      conditions.push(sql`0` as any);
    }

    if (objectType) {
      conditions.push(eq(titles.objectType, objectType));
    }
    if (provider) {
      const providerId = Number(provider);
      if (!isNaN(providerId)) {
        conditions.push(
          exists(
            db
              .select({ one: sql`1` })
              .from(offers)
              .where(
                and(
                  eq(offers.titleId, titles.id),
                  eq(offers.providerId, providerId),
                ),
              ),
          ),
        );
      } else {
        conditions.push(
          exists(
            db
              .select({ one: sql`1` })
              .from(offers)
              .innerJoin(providers, eq(offers.providerId, providers.id))
              .where(
                and(
                  eq(offers.titleId, titles.id),
                  eq(providers.technicalName, provider),
                ),
              ),
          ),
        );
      }
    }

    const rows = await db
      .select({
        id: titles.id,
        object_type: titles.objectType,
        title: titles.title,
        original_title: titles.originalTitle,
        release_year: titles.releaseYear,
        release_date: titles.releaseDate,
        runtime_minutes: titles.runtimeMinutes,
        short_description: titles.shortDescription,
        imdb_id: titles.imdbId,
        tmdb_id: titles.tmdbId,
        poster_url: titles.posterUrl,
        age_certification: titles.ageCertification,
        original_language: titles.originalLanguage,
        tmdb_url: titles.tmdbUrl,
        updated_at: titles.updatedAt,
        imdb_score: scores.imdbScore,
        imdb_votes: scores.imdbVotes,
        tmdb_score: scores.tmdbScore,
        is_tracked: sql<number>`1`,
        is_watched: userId
          ? sql<number>`EXISTS(SELECT 1 FROM watched_titles wt WHERE wt.title_id = ${titles.id} AND wt.user_id = ${userId})`
          : sql<number>`0`,
      })
      .from(titles)
      .leftJoin(scores, eq(scores.titleId, titles.id))
      .where(and(...conditions))
      .orderBy(asc(titles.releaseDate))
      .all();

    const titleIds = rows.map((r) => r.id);
    const [offersByTitle, genresByTitle] = await Promise.all([
      getOffersWithPlex(titleIds, userId),
      getGenresForTitles(titleIds),
    ]);
    return rows.map((row) => ({
      ...row,
      genres: genresByTitle.get(row.id) ?? [],
      is_tracked: Boolean(row.is_tracked),
      is_watched: Boolean(row.is_watched),
      offers: offersByTitle.get(row.id) ?? [],
    }));
  });
}

// ─── Batch title lookup by TMDB IDs ─────────────────────────────────────────

/**
 * Batch-read stored titles with their offers, genres, and scores by TMDB IDs.
 * Returns a ParsedTitle[] for each known title; unknown IDs are silently omitted.
 * Used by the browse fan-out to skip TMDB detail calls for already-stored titles.
 */
export async function getTitlesByTmdbIds(
  items: { tmdbId: number; objectType: "MOVIE" | "SHOW" }[],
): Promise<ParsedTitle[]> {
  if (items.length === 0) return [];

  return traceDbQuery("getTitlesByTmdbIds", async () => {
    const db = getDb();

    // Reconstruct the stable title IDs: "movie-{tmdbId}" / "tv-{tmdbId}"
    const titleIds = items.map((item) =>
      item.objectType === "MOVIE"
        ? `movie-${item.tmdbId}`
        : `tv-${item.tmdbId}`,
    );

    const rows = await db
      .select({
        id: titles.id,
        objectType: titles.objectType,
        title: titles.title,
        originalTitle: titles.originalTitle,
        releaseYear: titles.releaseYear,
        releaseDate: titles.releaseDate,
        runtimeMinutes: titles.runtimeMinutes,
        shortDescription: titles.shortDescription,
        imdbId: titles.imdbId,
        tmdbId: titles.tmdbId,
        posterUrl: titles.posterUrl,
        backdropUrl: titles.backdropUrl,
        ageCertification: titles.ageCertification,
        originalLanguage: titles.originalLanguage,
        tmdbUrl: titles.tmdbUrl,
        imdbScore: scores.imdbScore,
        imdbVotes: scores.imdbVotes,
        tmdbScore: scores.tmdbScore,
      })
      .from(titles)
      .leftJoin(scores, eq(scores.titleId, titles.id))
      .where(inArray(titles.id, titleIds))
      .all();

    if (rows.length === 0) return [];

    const foundIds = rows.map((r) => r.id);
    const [offersByTitle, genresByTitle] = await Promise.all([
      getOffersForTitles(foundIds),
      getGenresForTitles(foundIds),
    ]);

    return rows.map((row) => {
      const rawOffers = offersByTitle.get(row.id) ?? [];
      const parsedOffers: ParsedOffer[] = rawOffers.map((o) => ({
        titleId: row.id,
        providerId: o.provider_id ?? 0,
        providerName: o.provider_name ?? "",
        providerTechnicalName: o.provider_technical_name ?? "",
        providerIconUrl: o.provider_icon_url ?? "",
        monetizationType: o.monetization_type ?? "",
        presentationType: o.presentation_type ?? "",
        priceValue: o.price_value,
        priceCurrency: o.price_currency,
        url: o.url ?? "",
        availableTo: o.available_to,
      }));

      return {
        id: row.id,
        objectType: row.objectType as "MOVIE" | "SHOW",
        title: row.title,
        originalTitle: row.originalTitle,
        releaseYear: row.releaseYear,
        releaseDate: row.releaseDate,
        runtimeMinutes: row.runtimeMinutes,
        shortDescription: row.shortDescription,
        genres: genresByTitle.get(row.id) ?? [],
        originalLanguage: row.originalLanguage,
        imdbId: row.imdbId,
        tmdbId: row.tmdbId,
        posterUrl: row.posterUrl,
        backdropUrl: row.backdropUrl,
        ageCertification: row.ageCertification,
        tmdbUrl: row.tmdbUrl,
        offers: parsedOffers,
        scores: {
          imdbScore: row.imdbScore,
          imdbVotes: row.imdbVotes,
          tmdbScore: row.tmdbScore,
        },
      } satisfies ParsedTitle;
    });
  });
}

export async function getProviders() {
  return traceDbQuery("getProviders", async () => {
    const db = getDb();
    return db
      .select({
        id: providers.id,
        name: providers.name,
        technical_name: providers.technicalName,
        icon_url: providers.iconUrl,
      })
      .from(providers)
      .orderBy(asc(providers.name))
      .all();
  });
}

export function getGenres(): Promise<string[]> {
  const now = Date.now();
  if (genresCache && now < genresCache.expiresAt) {
    return Promise.resolve(genresCache.value);
  }

  return traceDbQuery("getGenres", async () => {
    const db = getDb();
    const rows = await db
      .selectDistinct({ genre: titleGenres.genre })
      .from(titleGenres)
      .orderBy(asc(titleGenres.genre))
      .all();
    const rawGenres = rows.map((r) => r.genre);
    return [...new Set(rawGenres.map(toCanonicalGenre))].sort();
  }).then((result) => {
    genresCache = { value: result, expiresAt: Date.now() + CACHE_TTL_MS };
    return result;
  });
}

export function getLanguages(): Promise<string[]> {
  const now = Date.now();
  if (languagesCache && now < languagesCache.expiresAt) {
    return Promise.resolve(languagesCache.value);
  }

  return traceDbQuery("getLanguages", async () => {
    const db = getDb();
    const rows = await db
      .selectDistinct({ original_language: titles.originalLanguage })
      .from(titles)
      .where(sql`${titles.originalLanguage} IS NOT NULL`)
      .orderBy(asc(titles.originalLanguage))
      .all();
    return rows.map((r) => r.original_language!);
  }).then((result) => {
    languagesCache = { value: result, expiresAt: Date.now() + CACHE_TTL_MS };
    return result;
  });
}
