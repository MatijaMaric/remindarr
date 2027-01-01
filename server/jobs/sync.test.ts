import { describe, it, expect, beforeEach, afterAll, spyOn } from "bun:test";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import {
  enqueueJob,
  registerCron,
  getCronJobs,
  claimNextJob,
  getJobStats,
} from "./queue";
import { processJobs, stopWorker } from "./worker";

// ─── Mocks ───────────────────────────────────────────────────────────────────

// Mock Sentry to avoid side effects
import Sentry from "../sentry";
const withMonitorSpy = spyOn(Sentry, "withMonitor").mockImplementation(((
  _slug: string,
  fn: () => unknown,
) => fn()) as typeof Sentry.withMonitor);
const captureExceptionSpy = spyOn(Sentry, "captureException").mockReturnValue(
  "test-event-id",
);

// Mock TMDB sync-titles — use spyOn to avoid clobbering the module
import * as syncTitlesModule from "../tmdb/sync-titles";
const mockFetchNewReleases = spyOn(
  syncTitlesModule,
  "fetchNewReleases",
).mockResolvedValue([]);

// Mock upsertTitles via spyOn to avoid clobbering the entire repository module
import * as repository from "../db/repository";
const mockUpsertTitles = spyOn(repository, "upsertTitles").mockResolvedValue(0);

// Mock tmdb/sync syncEpisodes and syncEpisodesForShow — use spyOn
import * as syncModule from "../tmdb/sync";
const mockSyncEpisodes = spyOn(syncModule, "syncEpisodes").mockResolvedValue({
  synced: 0,
  shows: 0,
});
const mockSyncEpisodesForShow = spyOn(
  syncModule,
  "syncEpisodesForShow",
).mockResolvedValue(0);
const mockListTrackedShows = spyOn(
  syncModule,
  "listTrackedShowsForEpisodeSync",
).mockResolvedValue([]);

// Mock enqueueAdhoc so the sync-episodes fan-out can be asserted without
// executing per-show work in the same polling pass.
import * as backendModule from "./backend";
const mockEnqueueAdhoc = spyOn(backendModule, "enqueueAdhoc").mockResolvedValue(
  undefined,
);

// Mock TMDB client for backfill-title-offers
import * as tmdbClient from "../tmdb/client";
const mockFetchMovieDetails = spyOn(
  tmdbClient,
  "fetchMovieDetails",
).mockResolvedValue({} as any);
const mockFetchTvDetails = spyOn(
  tmdbClient,
  "fetchTvDetails",
).mockResolvedValue({} as any);

// Mock TMDB trending fetchers for the sync-trending handler
const emptyTrendingPage = {
  results: [],
  total_pages: 1,
  total_results: 0,
  page: 1,
};
const mockFetchTrendingMovies = spyOn(
  tmdbClient,
  "fetchTrendingMovies",
).mockResolvedValue(emptyTrendingPage as any);
const mockFetchTrendingTv = spyOn(
  tmdbClient,
  "fetchTrendingTv",
).mockResolvedValue(emptyTrendingPage as any);
const mockFetchTrendingPeople = spyOn(
  tmdbClient,
  "fetchTrendingPeople",
).mockResolvedValue(emptyTrendingPage as any);

// Mock parser
import * as parser from "../tmdb/parser";
const mockParseMovieDetails = spyOn(
  parser,
  "parseMovieDetails",
).mockReturnValue({
  id: "movie-1",
  title: "Test",
  offers: [],
  scores: { imdbScore: null, imdbVotes: null, tmdbScore: null },
} as any);
const mockParseTvDetails = spyOn(parser, "parseTvDetails").mockReturnValue({
  id: "tv-1",
  title: "Test",
  offers: [],
  scores: { imdbScore: null, imdbVotes: null, tmdbScore: null },
} as any);

// Mock episode repository functions for watched episode restoration
const mockGetEpisodeIdsBySE = spyOn(
  repository,
  "getEpisodeIdsBySE",
).mockResolvedValue([]);
const mockWatchEpisodesBulk = spyOn(
  repository,
  "watchEpisodesBulk",
).mockResolvedValue(undefined);

// Mock migrate-titles — use spyOn
import * as migrateTitlesModule from "./migrate-titles";
const mockMigrateTitles = spyOn(
  migrateTitlesModule,
  "migrateTitles",
).mockResolvedValue({ updated: 0, failed: 0 });

// Mock migrate-offers — use spyOn
import * as migrateOffersModule from "./migrate-offers";
const mockMigrateOffers = spyOn(
  migrateOffersModule,
  "migrateOffers",
).mockResolvedValue({ updated: 0, skipped: 0, failed: 0, hasMore: false });

// Mock Plex sync modules
import * as plexSync from "../plex/sync";
import * as plexLibrarySync from "../plex/library-sync";
const mockSyncPlexWatched = spyOn(plexSync, "syncPlexWatched");
const mockSyncPlexLibrary = spyOn(plexLibrarySync, "syncPlexLibrary");

// Mock streaming check jobs so post-upsert checks don't hit the DB in sync-titles tests
import * as checkAlertsModule from "./check-streaming-alerts";
const mockCheckStreamingAlerts = spyOn(
  checkAlertsModule,
  "checkStreamingAlerts",
).mockResolvedValue(undefined);

import * as checkDeparturesModule from "./check-streaming-departures";
const mockCheckStreamingDepartures = spyOn(
  checkDeparturesModule,
  "checkStreamingDepartures",
).mockResolvedValue(undefined);

// Mock getEnabledIntegrationsByProvider for Plex tests
const mockGetEnabledIntegrations = spyOn(
  repository,
  "getEnabledIntegrationsByProvider",
);

import { CONFIG } from "../config";
import { initCache, getCache } from "../cache";
import { MemoryCache } from "../cache/memory";
import { trendingCacheKey } from "../routes/trending";
import { makeTmdbDiscoverMovie } from "../test-utils/fixtures";

// Trending sync writes to the distributed cache — initialize an in-memory one.
initCache(new MemoryCache(100));

// Import after mocks are set up
import { registerSyncJobs } from "./sync";

// ─── Setup ───────────────────────────────────────────────────────────────────

const originalTMDB = CONFIG.TMDB_API_KEY;
const originalSA = CONFIG.STREAMING_AVAILABILITY_API_KEY;

beforeEach(() => {
  CONFIG.TMDB_API_KEY = "test-key";
  CONFIG.STREAMING_AVAILABILITY_API_KEY = "";
  setupTestDb();
  mockFetchNewReleases.mockClear();
  mockUpsertTitles.mockClear();
  mockSyncEpisodes.mockClear();
  mockSyncEpisodesForShow.mockClear();
  mockListTrackedShows.mockClear();
  mockEnqueueAdhoc.mockClear();
  mockGetEpisodeIdsBySE.mockClear();
  mockWatchEpisodesBulk.mockClear();
  mockMigrateTitles.mockClear();
  mockMigrateOffers.mockClear();
  mockFetchMovieDetails.mockClear();
  mockFetchTvDetails.mockClear();
  mockFetchTrendingMovies.mockClear();
  mockFetchTrendingTv.mockClear();
  mockFetchTrendingPeople.mockClear();
  mockParseMovieDetails.mockClear();
  mockParseTvDetails.mockClear();
  captureExceptionSpy.mockClear();
  mockSyncPlexWatched.mockClear();
  mockSyncPlexLibrary.mockClear();
  mockGetEnabledIntegrations.mockClear();
  mockCheckStreamingAlerts.mockClear();
  mockCheckStreamingDepartures.mockClear();
});

afterAll(async () => {
  CONFIG.TMDB_API_KEY = originalTMDB;
  CONFIG.STREAMING_AVAILABILITY_API_KEY = originalSA;
  await stopWorker();
  withMonitorSpy.mockRestore();
  captureExceptionSpy.mockRestore();
  teardownTestDb();
  // Restore all spies so they don't leak into other test files
  mockFetchNewReleases.mockRestore();
  mockUpsertTitles.mockRestore();
  mockSyncEpisodes.mockRestore();
  mockSyncEpisodesForShow.mockRestore();
  mockListTrackedShows.mockRestore();
  mockEnqueueAdhoc.mockRestore();
  mockGetEpisodeIdsBySE.mockRestore();
  mockWatchEpisodesBulk.mockRestore();
  mockMigrateTitles.mockRestore();
  mockMigrateOffers.mockRestore();
  mockFetchMovieDetails.mockRestore();
  mockFetchTvDetails.mockRestore();
  mockFetchTrendingMovies.mockRestore();
  mockFetchTrendingTv.mockRestore();
  mockFetchTrendingPeople.mockRestore();
  mockParseMovieDetails.mockRestore();
  mockParseTvDetails.mockRestore();
  mockSyncPlexWatched.mockRestore();
  mockSyncPlexLibrary.mockRestore();
  mockGetEnabledIntegrations.mockRestore();
  mockCheckStreamingAlerts.mockRestore();
  mockCheckStreamingDepartures.mockRestore();
});

// ─── registerSyncJobs ────────────────────────────────────────────────────────

describe("registerSyncJobs", () => {
  it("leaves restored work queued until its integration is configured", async () => {
    CONFIG.TMDB_API_KEY = "";
    registerSyncJobs();
    enqueueJob("sync-show-episodes", {
      titleId: "tv-9",
      tmdbId: "9",
      title: "Pending",
      userId: "user-9",
      watchedEpisodes: [{ season: 1, episode: 1 }],
    });
    enqueueJob("migrate-offers");
    await processJobs();
    expect(getJobStats()["sync-show-episodes"].pending).toBe(1);
    expect(getJobStats()["migrate-offers"].pending).toBe(1);
    expect(mockSyncEpisodesForShow).not.toHaveBeenCalled();
    expect(mockMigrateOffers).not.toHaveBeenCalled();

    CONFIG.TMDB_API_KEY = "test-key";
    registerSyncJobs();
    await processJobs();
    expect(mockSyncEpisodesForShow).toHaveBeenCalledTimes(1);
    expect(mockGetEpisodeIdsBySE).toHaveBeenCalledWith("tv-9", [
      { season: 1, episode: 1 },
    ]);
    expect(mockMigrateOffers).toHaveBeenCalledTimes(1);
    expect(getJobStats()["sync-show-episodes"].completed).toBe(1);
  });

  it("omits unconfigured schedules and defers one-time backfills until a key exists", () => {
    CONFIG.TMDB_API_KEY = "";
    registerCron("sync-trending", "0 1 * * *");
    registerCron("sync-deep-links", "0 1 * * *");
    registerSyncJobs();
    expect(getCronJobs().map((cron) => cron.name)).toEqual([
      "sync-jellyfin-favorites",
      "sync-plex-library",
      "sync-plex-watched",
    ]);
    expect(
      getCronJobs().find((cron) => cron.name === "sync-jellyfin-favorites")
        ?.cron,
    ).toBe("* * * * *");
    expect(Object.keys(getJobStats())).toHaveLength(0);
    CONFIG.TMDB_API_KEY = "configured";
    registerSyncJobs();
    expect(getJobStats()["migrate-titles"].pending).toBe(1);
    expect(getJobStats()["migrate-backdrops"].pending).toBe(1);
    expect(getJobStats()["migrate-offers"].pending).toBe(1);
  });

  it("registers cron schedules for sync-titles and sync-episodes", () => {
    registerSyncJobs();

    const crons = getCronJobs();
    const names = crons.map((c) => c.name);

    expect(names).toContain("sync-titles");
    expect(names).toContain("sync-episodes");
    expect(names).toContain("sync-trending");
  });

  it("uses CONFIG cron expressions for sync-titles, sync-episodes, and sync-trending", () => {
    registerSyncJobs();

    const crons = getCronJobs();
    const syncTitles = crons.find((c) => c.name === "sync-titles");
    const syncEpisodes = crons.find((c) => c.name === "sync-episodes");
    const syncTrending = crons.find((c) => c.name === "sync-trending");

    expect(syncTitles?.cron).toBe(CONFIG.SYNC_TITLES_CRON);
    expect(syncEpisodes?.cron).toBe(CONFIG.SYNC_EPISODES_CRON);
    expect(syncTrending?.cron).toBe(CONFIG.SYNC_TRENDING_CRON);
  });

  it("enqueues a one-time migrate-titles job on registration", () => {
    registerSyncJobs();

    // registerSyncJobs should enqueue a migrate-titles job automatically
    const job = claimNextJob("migrate-titles");
    expect(job).not.toBeNull();
    expect(job!.name).toBe("migrate-titles");
  });

  it("enqueues a one-time migrate-offers job on registration", () => {
    registerSyncJobs();

    const job = claimNextJob("migrate-offers");
    expect(job).not.toBeNull();
    expect(job!.name).toBe("migrate-offers");
  });

  it("does not create duplicate migrate-titles jobs when registerSyncJobs is called twice", () => {
    registerSyncJobs();
    registerSyncJobs();

    const stats = getJobStats();
    const migrateTitlesStats = stats["migrate-titles"];
    // Should have exactly 1 job total (pending + running + completed = 1)
    const total =
      (migrateTitlesStats?.pending ?? 0) +
      (migrateTitlesStats?.running ?? 0) +
      (migrateTitlesStats?.completed ?? 0) +
      (migrateTitlesStats?.failed ?? 0);
    expect(total).toBe(1);
  });

  it("does not create duplicate migrate-backdrops jobs when registerSyncJobs is called twice", () => {
    registerSyncJobs();
    registerSyncJobs();

    const stats = getJobStats();
    const migrateBackdropsStats = stats["migrate-backdrops"];
    const total =
      (migrateBackdropsStats?.pending ?? 0) +
      (migrateBackdropsStats?.running ?? 0) +
      (migrateBackdropsStats?.completed ?? 0) +
      (migrateBackdropsStats?.failed ?? 0);
    expect(total).toBe(1);
  });

  it("does not create duplicate migrate-offers jobs when registerSyncJobs is called twice", () => {
    registerSyncJobs();
    registerSyncJobs();

    const stats = getJobStats();
    const migrateOffersStats = stats["migrate-offers"];
    const total =
      (migrateOffersStats?.pending ?? 0) +
      (migrateOffersStats?.running ?? 0) +
      (migrateOffersStats?.completed ?? 0) +
      (migrateOffersStats?.failed ?? 0);
    expect(total).toBe(1);
  });
});

// ─── sync-titles handler ─────────────────────────────────────────────────────

describe("sync-titles handler", () => {
  beforeEach(() => {
    // Ensure the TMDB_API_KEY guard doesn't skip the handler in CI (no env set)
    CONFIG.TMDB_API_KEY = "test-key";
    registerSyncJobs();
    // Drain the auto-enqueued migrate-titles job to avoid interfering with assertions
    claimNextJob("migrate-titles");
    claimNextJob("migrate-backdrops");
    claimNextJob("migrate-offers");
  });

  it("fetches new releases and upserts them", async () => {
    const fakeTitles = [{ id: "movie-1", title: "Test Movie" }] as any[];
    mockFetchNewReleases.mockResolvedValueOnce(fakeTitles);
    mockUpsertTitles.mockResolvedValueOnce(1);

    enqueueJob("sync-titles");
    await processJobs();

    expect(mockFetchNewReleases).toHaveBeenCalledTimes(1);
    expect(mockFetchNewReleases).toHaveBeenCalledWith({
      daysBack: CONFIG.DEFAULT_DAYS_BACK,
      continueOnError: true,
    });
    expect(mockUpsertTitles).toHaveBeenCalledWith(fakeTitles);
  });

  it("calls upsertTitles with empty array when no new releases found", async () => {
    mockFetchNewReleases.mockResolvedValueOnce([]);
    mockUpsertTitles.mockResolvedValueOnce(0);

    enqueueJob("sync-titles");
    await processJobs();

    expect(mockUpsertTitles).toHaveBeenCalledWith([]);
  });

  it("handles fetchNewReleases failure gracefully (job fails)", async () => {
    const error = new Error("TMDB API timeout");
    mockFetchNewReleases.mockRejectedValueOnce(error);

    enqueueJob("sync-titles");
    await processJobs();

    expect(captureExceptionSpy).toHaveBeenCalledWith(error);
  });

  it("handles upsertTitles failure gracefully (job fails)", async () => {
    mockFetchNewReleases.mockResolvedValueOnce([{ id: "movie-1" }] as any[]);
    const error = new Error("DB write error");
    mockUpsertTitles.mockRejectedValueOnce(error);

    enqueueJob("sync-titles");
    await processJobs();

    expect(captureExceptionSpy).toHaveBeenCalledWith(error);
  });

  it("skips sync when TMDB_API_KEY is not set", async () => {
    const originalKey = CONFIG.TMDB_API_KEY;
    CONFIG.TMDB_API_KEY = "";

    enqueueJob("sync-titles");
    await processJobs();

    expect(mockFetchNewReleases).not.toHaveBeenCalled();
    CONFIG.TMDB_API_KEY = originalKey;
  });

  it("continues after checkStreamingAlerts throws — job completes, departures check still runs", async () => {
    mockFetchNewReleases.mockResolvedValueOnce([{ id: "title-1" }] as any[]);
    mockUpsertTitles.mockResolvedValueOnce(1);
    mockCheckStreamingAlerts.mockRejectedValueOnce(
      new Error("alerts DB error"),
    );

    enqueueJob("sync-titles");
    await processJobs();

    // Job should complete without retrying the entire sync.
    expect(captureExceptionSpy).not.toHaveBeenCalled();
    // Departures check still runs despite alerts failure
    expect(mockCheckStreamingDepartures).toHaveBeenCalledWith(["title-1"]);
  });

  it("continues after checkStreamingDepartures throws — job completes", async () => {
    mockFetchNewReleases.mockResolvedValueOnce([{ id: "title-2" }] as any[]);
    mockUpsertTitles.mockResolvedValueOnce(1);
    mockCheckStreamingDepartures.mockRejectedValueOnce(
      new Error("departures DB error"),
    );

    enqueueJob("sync-titles");
    await processJobs();

    expect(captureExceptionSpy).not.toHaveBeenCalled();
  });
});

// ─── sync-episodes handler ───────────────────────────────────────────────────

describe("sync-episodes handler", () => {
  const originalApiKey = CONFIG.TMDB_API_KEY;

  beforeEach(() => {
    registerSyncJobs();
    claimNextJob("migrate-titles");
    claimNextJob("migrate-backdrops");
    claimNextJob("migrate-offers");
  });

  afterAll(() => {
    CONFIG.TMDB_API_KEY = originalApiKey;
  });

  it("fans out one sync-show-episodes adhoc job per tracked show", async () => {
    CONFIG.TMDB_API_KEY = "test-api-key";
    mockListTrackedShows.mockResolvedValueOnce([
      { id: "tv-1", tmdb_id: "1", title: "Show One" },
      { id: "tv-2", tmdb_id: "2", title: "Show Two" },
    ]);

    enqueueJob("sync-episodes");
    await processJobs();

    expect(mockEnqueueAdhoc).toHaveBeenCalledTimes(2);
    expect(mockEnqueueAdhoc).toHaveBeenCalledWith("sync-show-episodes", {
      titleId: "tv-1",
      tmdbId: "1",
      title: "Show One",
    });
    expect(mockEnqueueAdhoc).toHaveBeenCalledWith("sync-show-episodes", {
      titleId: "tv-2",
      tmdbId: "2",
      title: "Show Two",
    });
    // Fan-out only — no inline per-show sync in the cron handler.
    expect(mockSyncEpisodesForShow).not.toHaveBeenCalled();
    expect(mockSyncEpisodes).not.toHaveBeenCalled();
  });

  it("skips episode sync when TMDB_API_KEY is not set", async () => {
    CONFIG.TMDB_API_KEY = "";

    enqueueJob("sync-episodes");
    await processJobs();

    expect(mockListTrackedShows).not.toHaveBeenCalled();
    expect(mockEnqueueAdhoc).not.toHaveBeenCalled();
  });

  it("continues after one failed enqueue but retries when all shows fail", async () => {
    const shows = [
      { id: "tv-1", tmdb_id: "1", title: "Show One" },
      { id: "tv-2", tmdb_id: "2", title: "Show Two" },
    ];
    mockListTrackedShows
      .mockResolvedValueOnce(shows)
      .mockResolvedValueOnce(shows);
    mockEnqueueAdhoc.mockRejectedValueOnce(new Error("first failed"));
    enqueueJob("sync-episodes");
    await processJobs();
    expect(mockEnqueueAdhoc).toHaveBeenCalledTimes(2);
    expect(getJobStats()["sync-episodes"].completed).toBe(1);
    mockEnqueueAdhoc
      .mockRejectedValueOnce(new Error("first failed"))
      .mockRejectedValueOnce(new Error("second failed"));
    enqueueJob("sync-episodes");
    await processJobs();
    expect(mockEnqueueAdhoc).toHaveBeenCalledTimes(4);
    expect(getJobStats()["sync-episodes"].pending).toBe(1);
  });

  it("handles fan-out failure gracefully (job fails)", async () => {
    CONFIG.TMDB_API_KEY = "test-api-key";
    const error = new Error("Episode fan-out failed");
    mockListTrackedShows.mockRejectedValueOnce(error);

    enqueueJob("sync-episodes");
    await processJobs();

    expect(captureExceptionSpy).toHaveBeenCalledWith(error);
  });
});

// ─── sync-trending handler ───────────────────────────────────────────────────

describe("sync-trending handler", () => {
  const originalApiKey = CONFIG.TMDB_API_KEY;

  beforeEach(() => {
    // Fresh cache per test so pre-seeded snapshots don't leak between cases.
    initCache(new MemoryCache(100));
    CONFIG.TMDB_API_KEY = "test-key";
    registerSyncJobs();
    claimNextJob("migrate-titles");
    claimNextJob("migrate-backdrops");
    claimNextJob("migrate-offers");
  });

  afterAll(() => {
    CONFIG.TMDB_API_KEY = originalApiKey;
  });

  it("builds the snapshot and populates the cache", async () => {
    mockFetchTrendingMovies.mockResolvedValueOnce({
      results: [makeTmdbDiscoverMovie({ id: 1 })],
      total_pages: 1,
      total_results: 1,
      page: 1,
    } as any);

    enqueueJob("sync-trending");
    await processJobs();

    expect(mockFetchTrendingMovies).toHaveBeenCalledTimes(1);
    const cached = (await getCache().get(trendingCacheKey("week"))) as any;
    expect(cached).not.toBeNull();
    expect(cached.movies).toHaveLength(1);
    expect(cached.movies[0].id).toBe("movie-1");
  });

  it("skips when TMDB_API_KEY is not set", async () => {
    CONFIG.TMDB_API_KEY = "";

    enqueueJob("sync-trending");
    await processJobs();

    expect(mockFetchTrendingMovies).not.toHaveBeenCalled();
    expect(await getCache().get(trendingCacheKey("week"))).toBeNull();
  });

  it("does not overwrite a warm cache when the TMDB build fails (stale survives)", async () => {
    const stale = {
      movies: [
        {
          id: "movie-9",
          objectType: "MOVIE",
          title: "Stale",
          posterUrl: null,
          releaseDate: null,
        },
      ],
      shows: [],
      people: [],
      refreshedAt: "2026-01-01T00:00:00.000Z",
    };
    await getCache().set(trendingCacheKey("week"), stale, 86400);
    mockFetchTrendingMovies.mockRejectedValueOnce(new Error("TMDB down"));

    enqueueJob("sync-trending");
    await processJobs();

    const cached = await getCache().get(trendingCacheKey("week"));
    expect(cached).toEqual(stale);
  });
});

// ─── migrate-titles handler ──────────────────────────────────────────────────

describe("migrate-titles handler", () => {
  beforeEach(() => {
    // registerSyncJobs() auto-enqueues a migrate-titles job — use that directly
    registerSyncJobs();
  });

  it("calls migrateTitles when job is processed", async () => {
    mockMigrateTitles.mockResolvedValueOnce({ updated: 3, failed: 0 });

    // The migrate-titles job was already enqueued by registerSyncJobs()
    await processJobs();

    expect(mockMigrateTitles).toHaveBeenCalledTimes(1);
  });

  it("handles migrateTitles failure gracefully (job fails)", async () => {
    const error = new Error("Migration error");
    mockMigrateTitles.mockRejectedValueOnce(error);

    await processJobs();

    expect(captureExceptionSpy).toHaveBeenCalledWith(error);
  });
});

// ─── sync-show-episodes handler ─────────────────────────────────────────────

describe("sync-show-episodes handler", () => {
  const originalApiKey = CONFIG.TMDB_API_KEY;

  beforeEach(() => {
    registerSyncJobs();
    claimNextJob("migrate-titles");
    claimNextJob("migrate-backdrops");
    claimNextJob("migrate-offers");
    CONFIG.TMDB_API_KEY = "test-api-key";
  });

  afterAll(() => {
    CONFIG.TMDB_API_KEY = originalApiKey;
  });

  it("restores watched episodes after syncing when watchedEpisodes and userId are in job data", async () => {
    mockSyncEpisodesForShow.mockResolvedValueOnce(10);
    mockGetEpisodeIdsBySE.mockResolvedValueOnce([1, 2, 3]);

    enqueueJob("sync-show-episodes", {
      titleId: "tv-100",
      tmdbId: "100",
      title: "Test Show",
      watchedEpisodes: [
        { season: 1, episode: 1 },
        { season: 1, episode: 2 },
        { season: 1, episode: 3 },
      ],
      userId: "user-abc",
    });
    await processJobs();

    expect(mockSyncEpisodesForShow).toHaveBeenCalledWith(
      "tv-100",
      "100",
      "Test Show",
    );
    expect(mockGetEpisodeIdsBySE).toHaveBeenCalledWith("tv-100", [
      { season: 1, episode: 1 },
      { season: 1, episode: 2 },
      { season: 1, episode: 3 },
    ]);
    expect(mockWatchEpisodesBulk).toHaveBeenCalledWith([1, 2, 3], "user-abc");
  });

  it("does not attempt watched restoration when watchedEpisodes is not in job data", async () => {
    mockSyncEpisodesForShow.mockResolvedValueOnce(5);

    enqueueJob("sync-show-episodes", {
      titleId: "tv-200",
      tmdbId: "200",
      title: "Another Show",
    });
    await processJobs();

    expect(mockSyncEpisodesForShow).toHaveBeenCalledWith(
      "tv-200",
      "200",
      "Another Show",
    );
    expect(mockGetEpisodeIdsBySE).not.toHaveBeenCalled();
    expect(mockWatchEpisodesBulk).not.toHaveBeenCalled();
  });

  it("does not call watchEpisodesBulk when no episode IDs are resolved", async () => {
    mockSyncEpisodesForShow.mockResolvedValueOnce(10);
    mockGetEpisodeIdsBySE.mockResolvedValueOnce([]);

    enqueueJob("sync-show-episodes", {
      titleId: "tv-300",
      tmdbId: "300",
      title: "No Match Show",
      watchedEpisodes: [{ season: 99, episode: 99 }],
      userId: "user-xyz",
    });
    await processJobs();

    expect(mockGetEpisodeIdsBySE).toHaveBeenCalled();
    expect(mockWatchEpisodesBulk).not.toHaveBeenCalled();
  });

  it("skips sync when TMDB_API_KEY is not set", async () => {
    CONFIG.TMDB_API_KEY = "";

    enqueueJob("sync-show-episodes", {
      titleId: "tv-400",
      tmdbId: "400",
      title: "Skip Show",
    });
    await processJobs();

    expect(mockSyncEpisodesForShow).not.toHaveBeenCalled();
  });
});

// ─── backfill-title-offers handler ──────────────────────────────────────────

describe("backfill-title-offers handler", () => {
  const originalApiKey = CONFIG.TMDB_API_KEY;

  beforeEach(() => {
    registerSyncJobs();
    claimNextJob("migrate-titles");
    claimNextJob("migrate-backdrops");
    claimNextJob("migrate-offers");
    CONFIG.TMDB_API_KEY = "test-api-key";
  });

  afterAll(() => {
    CONFIG.TMDB_API_KEY = originalApiKey;
  });

  it("fetches movie details and upserts when offers are found", async () => {
    const fakeTitle = {
      id: "movie-50",
      title: "Backfill Movie",
      offers: [{ providerId: 1 }],
    } as any;
    mockFetchMovieDetails.mockResolvedValueOnce({} as any);
    mockParseMovieDetails.mockReturnValueOnce(fakeTitle);
    mockUpsertTitles.mockResolvedValueOnce(1);

    enqueueJob("backfill-title-offers", { tmdbId: "50", objectType: "MOVIE" });
    await processJobs();

    expect(mockFetchMovieDetails).toHaveBeenCalledWith(50);
    expect(mockParseMovieDetails).toHaveBeenCalled();
    expect(mockUpsertTitles).toHaveBeenCalledWith([fakeTitle]);
  });

  it("fetches TV details for SHOW type", async () => {
    const fakeTitle = {
      id: "tv-60",
      title: "Backfill Show",
      offers: [{ providerId: 2 }],
    } as any;
    mockFetchTvDetails.mockResolvedValueOnce({} as any);
    mockParseTvDetails.mockReturnValueOnce(fakeTitle);
    mockUpsertTitles.mockResolvedValueOnce(1);

    enqueueJob("backfill-title-offers", { tmdbId: "60", objectType: "SHOW" });
    await processJobs();

    expect(mockFetchTvDetails).toHaveBeenCalledWith(60);
    expect(mockParseTvDetails).toHaveBeenCalled();
    expect(mockUpsertTitles).toHaveBeenCalledWith([fakeTitle]);
  });

  it("does not upsert when no offers are found", async () => {
    const fakeTitle = {
      id: "movie-70",
      title: "No Offers Movie",
      offers: [],
    } as any;
    mockFetchMovieDetails.mockResolvedValueOnce({} as any);
    mockParseMovieDetails.mockReturnValueOnce(fakeTitle);

    enqueueJob("backfill-title-offers", { tmdbId: "70", objectType: "MOVIE" });
    await processJobs();

    expect(mockFetchMovieDetails).toHaveBeenCalledWith(70);
    expect(mockUpsertTitles).not.toHaveBeenCalled();
  });

  it("skips when TMDB_API_KEY is not set", async () => {
    CONFIG.TMDB_API_KEY = "";

    enqueueJob("backfill-title-offers", { tmdbId: "80", objectType: "MOVIE" });
    await processJobs();

    expect(mockFetchMovieDetails).not.toHaveBeenCalled();
    expect(mockFetchTvDetails).not.toHaveBeenCalled();
  });
});

// ─── sync-plex-watched handler ───────────────────────────────────────────────

describe("sync-plex-watched handler — error handling", () => {
  const fakeIntegration = {
    id: "int-1",
    user_id: "user-1",
    provider: "plex",
    config: {},
  };

  beforeEach(() => {
    registerSyncJobs();
    claimNextJob("migrate-titles");
    claimNextJob("migrate-backdrops");
    claimNextJob("migrate-offers");
    // Default: return one integration
    mockGetEnabledIntegrations.mockResolvedValue([fakeIntegration as any]);
  });

  it("continues processing remaining integrations when one throws", async () => {
    const secondIntegration = {
      id: "int-2",
      user_id: "user-2",
      provider: "plex",
      config: {},
    };
    mockGetEnabledIntegrations.mockResolvedValue([
      fakeIntegration as any,
      secondIntegration as any,
    ]);

    const successResult = {
      moviesMarked: 1,
      episodesMarked: 0,
      succeeded: 1,
      failed: [],
    };
    mockSyncPlexWatched
      .mockRejectedValueOnce(new Error("Plex connection refused"))
      .mockResolvedValueOnce(successResult as any);

    enqueueJob("sync-plex-watched");
    await processJobs();

    expect(mockSyncPlexWatched).toHaveBeenCalledTimes(2);
  });

  it("does not throw when all integrations fail", async () => {
    mockSyncPlexWatched.mockRejectedValue(new Error("All Plex down"));

    enqueueJob("sync-plex-watched");
    // processJobs should not throw even when syncPlexWatched throws for every integration
    await expect(processJobs()).resolves.toBeUndefined();
  });

  it("surfaces succeeded/failed counts from syncPlexWatched result", async () => {
    const result = {
      moviesMarked: 3,
      episodesMarked: 2,
      succeeded: 3,
      failed: [{ id: "movie-x", error: "not found" }],
    };
    mockSyncPlexWatched.mockResolvedValue(result as any);

    enqueueJob("sync-plex-watched");
    await processJobs();

    // Job must complete — handler logs succeeded/failedCount from result
    expect(mockSyncPlexWatched).toHaveBeenCalledTimes(1);
  });
});
