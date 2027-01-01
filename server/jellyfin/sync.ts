import { CONFIG } from "../config";
import {
  getExistingTitleIds,
  getTrackedStatusForIds,
  trackTitleFromIntegration,
  upsertTitles,
} from "../db/repository";
import { logger } from "../logger";
import { fetchJellyfinFavorites } from "./client";
import type { JellyfinConnection } from "./config";
import { fetchMovieDetails, fetchTvDetails } from "../tmdb/client";
import { parseMovieDetails, parseTvDetails } from "../tmdb/parser";

const log = logger.child({ module: "jellyfin-sync" });

export interface JellyfinSyncResult {
  synced: number;
  skipped: number;
}

export async function syncJellyfinFavorites(
  userId: string,
  profileName: string,
  connection: JellyfinConnection,
): Promise<JellyfinSyncResult> {
  const favorites = await fetchJellyfinFavorites(
    connection.serverUrl,
    connection.apiKey,
    profileName,
  );
  const uniqueFavorites = new Map(
    favorites.map((favorite) => [
      `${favorite.objectType}:${favorite.tmdbId}`,
      favorite,
    ]),
  );
  const entries = [...uniqueFavorites.values()].map((favorite) => ({
    ...favorite,
    titleId:
      favorite.objectType === "MOVIE"
        ? `movie-${favorite.tmdbId}`
        : `tv-${favorite.tmdbId}`,
  }));
  const [existingTitleIds, trackedTitleIds] = await Promise.all([
    getExistingTitleIds(entries.map((entry) => entry.titleId)),
    getTrackedStatusForIds(
      userId,
      entries.map((entry) => entry.titleId),
    ),
  ]);

  let synced = 0;
  let skipped = 0;
  for (const entry of entries) {
    if (!existingTitleIds.has(entry.titleId)) {
      if (!CONFIG.TMDB_API_KEY) {
        skipped++;
        continue;
      }
      try {
        const title =
          entry.objectType === "MOVIE"
            ? parseMovieDetails(await fetchMovieDetails(entry.tmdbId))
            : parseTvDetails(await fetchTvDetails(entry.tmdbId));
        await upsertTitles([title]);
        existingTitleIds.add(entry.titleId);
      } catch (error) {
        skipped++;
        log.warn("Failed to load Jellyfin favorite metadata", {
          userId,
          titleId: entry.titleId,
          errorType: error instanceof Error ? error.name : "Unknown error",
        });
        continue;
      }
    }

    if (trackedTitleIds.has(entry.titleId)) continue;
    await trackTitleFromIntegration(entry.titleId, userId, true);
    trackedTitleIds.add(entry.titleId);
    synced++;
  }
  return { synced, skipped };
}
