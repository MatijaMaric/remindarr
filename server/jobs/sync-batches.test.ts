import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { CONFIG } from "../config";
import * as repository from "../db/repository";
import * as http from "../lib/http";
import * as enrich from "../streaming-availability/enrich";
import { RateLimitError } from "../streaming-availability/types";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import { withConfigGuard } from "../test-utils/config";
import { makeParsedTitle } from "../test-utils/fixtures";
import { getJobStats, getRecentJobs } from "./queue";
import { registerSyncJobs } from "./sync";
import { processJobs } from "./worker";

withConfigGuard();
const spies: { mockRestore(): void }[] = [];

beforeEach(() => {
  setupTestDb();
  CONFIG.TMDB_API_KEY = "";
  CONFIG.STREAMING_AVAILABILITY_API_KEY = "";
  spies.push(spyOn(http, "sleep").mockResolvedValue(undefined));
});

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  teardownTestDb();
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
