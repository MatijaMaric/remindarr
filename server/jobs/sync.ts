import { logger } from "../logger";
import { registerHandler } from "./worker";
import {
  getEnabledIntegrationsByProvider,
  getUsersWithJellyfinUsername,
} from "../db/repository";
import { syncPlexWatched } from "../plex/sync";
import { syncPlexLibrary } from "../plex/library-sync";
import { checkStreamingAlerts } from "./check-streaming-alerts";
import { checkStreamingDepartures } from "./check-streaming-departures";
import {
  dispatchPersonCreditChecks,
  handleCheckPersonCredits,
} from "./person-credits";
import { syncFailureTotal } from "../metrics";

const log = logger.child({ module: "sync" });
import {
  registerCron,
  unregisterCron,
  enqueueJob,
  hasActiveJob,
  type JobHandler,
} from "./queue";
import { CONFIG } from "../config";
import { fetchNewReleases } from "../tmdb/sync-titles";
import {
  upsertTitles,
  getEpisodeIdsBySE,
  watchEpisodesBulk,
} from "../db/repository";
import {
  syncEpisodesForShow,
  listTrackedShowsForEpisodeSync,
} from "../tmdb/sync";
import { enqueueAdhoc } from "./backend";
import { fetchMovieDetails, fetchTvDetails } from "../tmdb/client";
import { parseMovieDetails, parseTvDetails } from "../tmdb/parser";
import { migrateTitles } from "./migrate-titles";
import { migrateBackdrops } from "./migrate-backdrops";
import { migrateOffers } from "./migrate-offers";
import { enrichTitleDeepLinks } from "../streaming-availability/enrich";
import { RateLimitError } from "../streaming-availability/types";
import { BreakerOpenError } from "../lib/circuit-breaker";
import { getTitlesNeedingSaEnrichment } from "../db/repository";
import { syncEachWithDelay } from "../tmdb/sync-utils";
import { handleReleaseReminder } from "./release-reminders";
import { getCache } from "../cache";
import { buildTrendingSnapshot, trendingCacheKey } from "../routes/trending";
import { getJellyfinConnection } from "../jellyfin/config";
import { syncJellyfinFavorites } from "../jellyfin/sync";

const DEEP_LINK_BATCH_SIZE = 20;

function registerTmdbHandler(name: string, handler: JobHandler) {
  registerHandler(name, handler, () => Boolean(CONFIG.TMDB_API_KEY));
}

export function registerSyncJobs() {
  // ─── Handlers ───────────────────────────────────────────────────────────

  registerHandler("release-reminder", async (job) => {
    const payload = job.data
      ? (JSON.parse(job.data) as Record<string, unknown>)
      : {};
    await handleReleaseReminder(payload);
  });

  registerTmdbHandler("sync-titles", async () => {
    const titles = await fetchNewReleases({
      daysBack: CONFIG.DEFAULT_DAYS_BACK,
      continueOnError: true,
    });
    const titleIds = titles.map((t) => t.id);
    const count = await upsertTitles(titles);
    log.info("Synced titles from TMDB", { count });
    // Isolate post-upsert notification checks: titles are already committed, so
    // a notification failure must not re-trigger a full TMDB re-fetch + re-upsert.
    try {
      await checkStreamingAlerts(titleIds);
    } catch (err) {
      log.error("checkStreamingAlerts failed", { err });
      syncFailureTotal.inc({ source: "streaming-alerts" });
    }
    try {
      await checkStreamingDepartures(titleIds);
    } catch (err) {
      log.error("checkStreamingDepartures failed", { err });
      syncFailureTotal.inc({ source: "streaming-departures" });
    }
  });

  registerTmdbHandler("sync-episodes", async () => {
    // Queue shows separately so a failure retries only the affected show.
    const shows = await listTrackedShowsForEpisodeSync();
    let dispatched = 0;
    for (const show of shows) {
      try {
        await enqueueAdhoc("sync-show-episodes", {
          titleId: show.id,
          tmdbId: show.tmdb_id,
          title: show.title,
        });
        dispatched++;
      } catch (err) {
        log.warn("Failed to enqueue show episode sync", {
          titleId: show.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (shows.length > 0 && dispatched === 0) {
      throw new Error("Failed to enqueue any sync-show-episodes jobs");
    }
    log.info("Dispatched per-show episode sync jobs", {
      shows: shows.length,
      dispatched,
    });
    // Reuse the daily episode schedule for followed people.
    try {
      await dispatchPersonCreditChecks();
    } catch (err) {
      log.error("dispatchPersonCreditChecks failed", { err });
    }
  });

  registerTmdbHandler("check-person-credits", (job) =>
    handleCheckPersonCredits(job.data ?? null),
  );

  registerTmdbHandler("sync-trending", async () => {
    const timeWindow = CONFIG.TRENDING_TIME_WINDOW;
    // buildTrendingSnapshot throws on upstream failure, so the cache write below
    // is skipped — the previously cached (stale) snapshot survives the outage.
    const snapshot = await buildTrendingSnapshot(timeWindow);
    await getCache().set(
      trendingCacheKey(timeWindow),
      snapshot,
      CONFIG.CACHE_TTL_TRENDING,
    );
    log.info("Refreshed trending snapshot", {
      movies: snapshot.movies.length,
      shows: snapshot.shows.length,
      people: snapshot.people.length,
    });
  });

  registerTmdbHandler("sync-show-episodes", async (job) => {
    const data = job.data ? JSON.parse(job.data) : null;
    if (!data?.titleId || !data?.tmdbId || !data?.title) {
      throw new Error("sync-show-episodes job missing required data fields");
    }
    const count = await syncEpisodesForShow(
      data.titleId,
      data.tmdbId,
      data.title,
    );
    log.info("Synced show episodes via job", {
      title: data.title,
      episodes: count,
    });

    // Restore watched episodes if provided (from watchlist import)
    if (
      Array.isArray(data.watchedEpisodes) &&
      data.watchedEpisodes.length > 0 &&
      data.userId
    ) {
      const episodeIds = await getEpisodeIdsBySE(
        data.titleId,
        data.watchedEpisodes,
      );
      if (episodeIds.length > 0) {
        await watchEpisodesBulk(episodeIds, data.userId);
        log.info("Restored watched episodes from import", {
          title: data.title,
          watched: episodeIds.length,
          requested: data.watchedEpisodes.length,
        });
      }
    }
  });

  registerTmdbHandler("backfill-title-offers", async (job) => {
    const data = job.data ? JSON.parse(job.data) : null;
    if (!data?.tmdbId || !data?.objectType) {
      throw new Error("backfill-title-offers job missing required data fields");
    }
    const tmdbId = Number(data.tmdbId);
    const title =
      data.objectType === "MOVIE"
        ? parseMovieDetails(await fetchMovieDetails(tmdbId))
        : parseTvDetails(await fetchTvDetails(tmdbId));
    if (title.offers.length > 0) {
      await upsertTitles([title]);
      log.info("Backfilled offers for title", {
        title: title.title,
        offers: title.offers.length,
      });
    } else {
      log.info("No offers found for title", { title: title.title });
    }
  });

  // Persist the next page before completing this job. A large restored
  // catalogue must not hold up reminders for the duration of a full backfill.
  registerTmdbHandler("migrate-titles", async (job) => {
    const cursor = job.data ? JSON.parse(job.data)?.cursor : undefined;
    const { nextCursor } = await migrateTitles(cursor);
    if (nextCursor) {
      enqueueJob(job.name, { cursor: nextCursor }, { maxAttempts: 1 });
    }
  });

  for (const [name, migrate] of [
    ["migrate-backdrops", migrateBackdrops],
    ["migrate-offers", migrateOffers],
  ] as const) {
    registerTmdbHandler(name, async () => {
      if ((await migrate()).hasMore) {
        enqueueJob(name, undefined, { maxAttempts: 1 });
      }
    });
  }

  registerHandler(
    "sync-deep-links",
    async () => {
      const titleRows =
        await getTitlesNeedingSaEnrichment(DEEP_LINK_BATCH_SIZE);
      if (titleRows.length === 0) {
        log.info("No titles need deep link enrichment");
        return;
      }
      log.info("Starting deep link sync", { count: titleRows.length });
      let enriched = 0;
      let processed = 0;
      const { failures } = await syncEachWithDelay(titleRows, {
        delayMs: 500,
        label: "sync-deep-links",
        log,
        onItem: async (t) => {
          const count = await enrichTitleDeepLinks(
            t.id,
            Number(t.tmdbId),
            t.objectType as "MOVIE" | "SHOW",
          );
          enriched += count;
          processed++;
        },
        onError: (err, t) => {
          if (err instanceof RateLimitError) {
            log.warn("SA rate limit hit, stopping early", {
              processed,
              enriched,
            });
            return "stop";
          }
          if (err instanceof BreakerOpenError) {
            log.warn("SA breaker open, stopping early", {
              processed,
              enriched,
            });
            return "stop";
          }
          log.error("SA enrichment failed", { titleId: t.id, err });
        },
      });
      // A rate limit or open circuit stops before the batch is exhausted.
      // Avoid re-queuing the same page forever when every lookup failed.
      if (
        processed > 0 &&
        processed + failures.length === DEEP_LINK_BATCH_SIZE
      ) {
        enqueueJob("sync-deep-links", undefined, { maxAttempts: 1 });
      }
      log.info("Deep link sync complete", { processed, enriched });
    },
    () => Boolean(CONFIG.STREAMING_AVAILABILITY_API_KEY),
  );

  registerHandler("sync-plex-watched", async () => {
    const integrations = await getEnabledIntegrationsByProvider("plex");
    if (integrations.length === 0) {
      log.info("No enabled Plex integrations, skipping sync");
      return;
    }
    log.info("Starting Plex watched sync", { count: integrations.length });
    let synced = 0;
    let failed = 0;
    for (const integration of integrations) {
      try {
        const result = await syncPlexWatched(integration as any);
        log.info("Plex sync done", {
          integrationId: integration.id,
          moviesMarked: result.moviesMarked,
          episodesMarked: result.episodesMarked,
          succeeded: result.succeeded,
          failedCount: result.failed.length,
        });
        synced++;
      } catch (err) {
        failed++;
        log.warn("Plex sync item failed", { err });
        syncFailureTotal.inc({ source: "plex" });
      }
    }
    log.info("Plex watched sync complete", { synced, failed });
  });

  registerHandler("sync-plex-library", async () => {
    const integrations = await getEnabledIntegrationsByProvider("plex");
    if (integrations.length === 0) {
      log.info("No enabled Plex integrations, skipping library sync");
      return;
    }
    log.info("Starting Plex library sync", { count: integrations.length });
    let synced = 0;
    let failed = 0;
    for (const integration of integrations) {
      try {
        const result = await syncPlexLibrary(integration as any);
        log.info("Plex library sync done", {
          integrationId: integration.id,
          moviesAdded: result.moviesAdded,
          showsAdded: result.showsAdded,
          itemsRemoved: result.itemsRemoved,
        });
        synced++;
      } catch (err) {
        failed++;
        log.warn("Plex sync item failed", { err });
        syncFailureTotal.inc({ source: "plex" });
      }
    }
    log.info("Plex library sync complete", { synced, failed });
  });

  registerHandler("sync-jellyfin-favorites", async (job) => {
    const connection = await getJellyfinConnection();
    if (!connection) return;

    let targetUserId: string | undefined;
    if (job.data) {
      const data: unknown = JSON.parse(job.data);
      if (
        typeof data === "object" &&
        data !== null &&
        "userId" in data &&
        typeof data.userId === "string"
      ) {
        targetUserId = data.userId;
      }
    }

    const configuredUsers = await getUsersWithJellyfinUsername();
    const targets = targetUserId
      ? configuredUsers.filter((user) => user.id === targetUserId)
      : configuredUsers;
    for (const user of targets) {
      try {
        const result = await syncJellyfinFavorites(
          user.id,
          user.jellyfinUsername,
          connection,
        );
        log.info("Jellyfin favorites sync complete", {
          userId: user.id,
          ...result,
        });
      } catch (error) {
        log.warn("Jellyfin favorites sync failed", {
          userId: user.id,
          errorType: error instanceof Error ? error.name : "Unknown error",
        });
        syncFailureTotal.inc({ source: "jellyfin" });
      }
    }
  });

  // ─── Cron Schedules ────────────────────────────────────────────────────

  if (CONFIG.TMDB_API_KEY) {
    registerCron("sync-titles", CONFIG.SYNC_TITLES_CRON);
    registerCron("sync-episodes", CONFIG.SYNC_EPISODES_CRON);
    registerCron("sync-trending", CONFIG.SYNC_TRENDING_CRON);

    // Don't complete a one-time migration with no data source configured.
    for (const name of [
      "migrate-titles",
      "migrate-backdrops",
      "migrate-offers",
    ]) {
      if (!hasActiveJob(name)) enqueueJob(name, undefined, { maxAttempts: 1 });
    }
  } else {
    for (const name of ["sync-titles", "sync-episodes", "sync-trending"]) {
      unregisterCron(name);
    }
  }

  registerCron("sync-plex-watched", CONFIG.SYNC_PLEX_CRON);
  registerCron("sync-plex-library", CONFIG.SYNC_PLEX_LIBRARY_CRON);
  registerCron("sync-jellyfin-favorites", "* * * * *");

  if (CONFIG.STREAMING_AVAILABILITY_API_KEY) {
    registerCron("sync-deep-links", CONFIG.SYNC_DEEP_LINKS_CRON);
    if (!hasActiveJob("sync-deep-links")) {
      enqueueJob("sync-deep-links", undefined, { maxAttempts: 1 });
    }
  } else {
    unregisterCron("sync-deep-links");
  }
}
