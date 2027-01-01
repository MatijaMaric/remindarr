import { getRawDb } from "../db/bun-db";
import { logger } from "../logger";

const log = logger.child({ module: "migrate-titles" });
import { fetchMovieDetails, fetchTvDetails } from "../tmdb/client";
import { CONFIG } from "../config";
import { sleep } from "../lib/http";

const DELAY_MS = 500;

/**
 * One-time migration: fetches English titles and original titles from TMDB
 * for all existing titles that don't have original_title set yet.
 */
export async function migrateTitles(
  afterId = "",
  batchSize = 20,
): Promise<{
  updated: number;
  failed: number;
  nextCursor?: string;
}> {
  if (!CONFIG.TMDB_API_KEY) {
    log.info("Skipping migration", { reason: "TMDB_API_KEY not configured" });
    return { updated: 0, failed: 0 };
  }

  const db = getRawDb();
  // Seek past each processed ID, including failed lookups. A missing title
  // must not pin the worker to the same failing page forever.
  const rows = db
    .query(
      `SELECT id, object_type, tmdb_id FROM titles
       WHERE original_title IS NULL AND tmdb_id IS NOT NULL AND id > ?
       ORDER BY id LIMIT ?`,
    )
    .all(afterId, batchSize + 1) as {
    id: string;
    object_type: string;
    tmdb_id: string;
  }[];

  if (rows.length === 0) {
    log.info("No titles need migration");
    return { updated: 0, failed: 0 };
  }

  const hasMore = rows.length > batchSize;
  if (hasMore) rows.pop();
  log.info("Migrating titles", { count: rows.length });
  let updated = 0;
  let failed = 0;

  for (const row of rows) {
    try {
      const tmdbId = parseInt(row.tmdb_id, 10);
      let englishTitle: string;
      let originalTitle: string;

      if (row.object_type === "MOVIE" || row.id.startsWith("movie-")) {
        const details = await fetchMovieDetails(tmdbId);
        englishTitle = details.title;
        originalTitle = details.original_title;
      } else {
        const details = await fetchTvDetails(tmdbId);
        englishTitle = details.name;
        originalTitle = details.original_name;
      }

      db.query(
        "UPDATE titles SET title = ?, original_title = ? WHERE id = ?",
      ).run(englishTitle, originalTitle, row.id);
      updated++;
    } catch (err) {
      log.error("Failed to migrate title", { titleId: row.id, err });
      failed++;
    }

    await sleep(DELAY_MS);
  }

  log.info("Migration complete", { updated, failed });
  return hasMore
    ? { updated, failed, nextCursor: rows.at(-1)!.id }
    : { updated, failed };
}
