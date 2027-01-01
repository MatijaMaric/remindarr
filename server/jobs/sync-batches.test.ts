import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { CONFIG } from "../config";
import * as repository from "../db/repository";
import * as http from "../lib/http";
import * as enrich from "../streaming-availability/enrich";
import { RateLimitError } from "../streaming-availability/types";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import { makeParsedTitle } from "../test-utils/fixtures";
import * as backdrops from "./migrate-backdrops";
import * as offers from "./migrate-offers";
import * as titles from "./migrate-titles";
import { getJobStats, getRecentJobs } from "./queue";
import { registerSyncJobs } from "./sync";
import { processJobs } from "./worker";

const originalTMDB = CONFIG.TMDB_API_KEY;
const originalSA = CONFIG.STREAMING_AVAILABILITY_API_KEY;
const spies: { mockRestore(): void }[] = [];

beforeEach(() => {
  setupTestDb();
  CONFIG.TMDB_API_KEY = "";
  CONFIG.STREAMING_AVAILABILITY_API_KEY = "";
  spies.push(spyOn(http, "sleep").mockResolvedValue(undefined));
});

afterEach(() => {
  CONFIG.TMDB_API_KEY = originalTMDB;
  CONFIG.STREAMING_AVAILABILITY_API_KEY = originalSA;
  for (const spy of spies.splice(0)) spy.mockRestore();
  teardownTestDb();
});

describe("catalogue backfill jobs", () => {
  it("persists a continuation per full page and stops on the final page", async () => {
    CONFIG.TMDB_API_KEY = "test-key";
    const batch = { updated: 1, skipped: 0, failed: 0 };
    const titlesSpy = spyOn(titles, "migrateTitles")
      .mockResolvedValueOnce({ updated: 20, failed: 0, nextCursor: "movie-20" })
      .mockResolvedValue({ updated: 3, failed: 0 });
    const backdropsSpy = spyOn(backdrops, "migrateBackdrops")
      .mockResolvedValueOnce({ ...batch, hasMore: true })
      .mockResolvedValue({ ...batch, hasMore: false });
    const offersSpy = spyOn(offers, "migrateOffers")
      .mockResolvedValueOnce({ ...batch, hasMore: true })
      .mockResolvedValue({ ...batch, hasMore: false });
    spies.push(titlesSpy, backdropsSpy, offersSpy);
    registerSyncJobs();
    await processJobs();
    expect(titlesSpy.mock.calls.map((args) => args[0])).toEqual([
      undefined,
      "movie-20",
    ]);
    for (const name of [
      "migrate-titles",
      "migrate-backdrops",
      "migrate-offers",
    ]) {
      expect(getJobStats()[name]).toEqual({
        pending: 0,
        running: 0,
        completed: 2,
        failed: 0,
      });
    }
    expect(getRecentJobs().every((job) => job.max_attempts === 1)).toBe(true);
    registerSyncJobs();
    expect(getRecentJobs()).toHaveLength(6);
  });
});

describe("deep-link enrichment", () => {
  const page = Array.from({ length: 20 }, (_, i) => ({
    id: `movie-${i}`,
    tmdbId: String(i),
    objectType: "MOVIE",
  }));
  beforeEach(() => {
    CONFIG.STREAMING_AVAILABILITY_API_KEY = "test-key";
  });

  it("retrieves a shared title once and keeps tracked titles ahead of newer untracked titles", async () => {
    await repository.upsertTitles([
      makeParsedTitle({ id: "movie-123", releaseDate: "2024-01-01" }),
      makeParsedTitle({
        id: "movie-456",
        tmdbId: "456",
        releaseDate: "2025-01-01",
      }),
    ]);
    for (const name of ["first", "second"]) {
      const user = await repository.createUser(name, "hash");
      await repository.trackTitle("movie-123", user);
    }
    const lookup = spyOn(enrich, "enrichTitleDeepLinks").mockResolvedValue(0);
    spies.push(lookup);
    registerSyncJobs();
    await processJobs();
    expect(lookup.mock.calls.map(([id]) => id)).toEqual([
      "movie-123",
      "movie-456",
    ]);
  });

  it("yields between pages when there is more work", async () => {
    const get = spyOn(repository, "getTitlesNeedingSaEnrichment")
      .mockResolvedValueOnce(page)
      .mockResolvedValue([]);
    const lookup = spyOn(enrich, "enrichTitleDeepLinks").mockResolvedValue(0);
    spies.push(get, lookup);
    registerSyncJobs();
    await processJobs();
    expect(get).toHaveBeenCalledWith(20);
    expect(lookup).toHaveBeenCalledTimes(20);
    expect(getJobStats()["sync-deep-links"].completed).toBe(2);
  });

  it("stops a partial batch on a rate limit and waits for the next cron", async () => {
    const get = spyOn(
      repository,
      "getTitlesNeedingSaEnrichment",
    ).mockResolvedValue(page);
    const lookup = spyOn(enrich, "enrichTitleDeepLinks")
      .mockResolvedValueOnce(1)
      .mockRejectedValue(new RateLimitError());
    spies.push(get, lookup);
    registerSyncJobs();
    await processJobs();
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(getRecentJobs()).toHaveLength(1);
    expect(getJobStats()["sync-deep-links"].completed).toBe(1);
  });

  it("does not spin on an entire page of failed lookups", async () => {
    const get = spyOn(repository, "getTitlesNeedingSaEnrichment")
      .mockResolvedValueOnce(page)
      .mockResolvedValue([]);
    const lookup = spyOn(enrich, "enrichTitleDeepLinks").mockRejectedValue(
      new Error("unavailable"),
    );
    spies.push(get, lookup);
    registerSyncJobs();
    await processJobs();
    expect(lookup).toHaveBeenCalledTimes(20);
    expect(get).toHaveBeenCalledTimes(1);
    expect(getRecentJobs()).toHaveLength(1);
  });
});
