import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { CONFIG } from "../config";
import * as repository from "../db/repository";
import * as jellyfinClient from "./client";
import * as tmdbClient from "../tmdb/client";
import * as tmdbParser from "../tmdb/parser";
import { syncJellyfinFavorites } from "./sync";

const spies: ReturnType<typeof spyOn>[] = [];
const originalTmdbKey = CONFIG.TMDB_API_KEY;

beforeEach(() => {
  CONFIG.TMDB_API_KEY = "test-key";
});

afterEach(() => {
  CONFIG.TMDB_API_KEY = originalTmdbKey;
  for (const spy of spies) spy.mockRestore();
  spies.length = 0;
});

describe("syncJellyfinFavorites", () => {
  it("tracks new catalog favorites with release reminders and leaves existing tracking alone", async () => {
    const favorites = spyOn(
      jellyfinClient,
      "fetchJellyfinFavorites",
    ).mockResolvedValue([
      { objectType: "MOVIE", tmdbId: 11 },
      { objectType: "SHOW", tmdbId: 22 },
      { objectType: "MOVIE", tmdbId: 11 },
    ]);
    const existing = spyOn(repository, "getExistingTitleIds").mockResolvedValue(
      new Set(["movie-11", "tv-22"]),
    );
    const tracked = spyOn(
      repository,
      "getTrackedStatusForIds",
    ).mockResolvedValue(new Set(["tv-22"]));
    const addTracked = spyOn(
      repository,
      "trackTitleFromIntegration",
    ).mockResolvedValue(undefined);
    spies.push(favorites, existing, tracked, addTracked);

    const result = await syncJellyfinFavorites("user-1", "Alice", {
      serverUrl: "http://jellyfin:8096",
      apiKey: "key",
    });

    expect(result).toEqual({ synced: 1, skipped: 0 });
    expect(favorites).toHaveBeenCalledWith(
      "http://jellyfin:8096",
      "key",
      "Alice",
    );
    expect(addTracked).toHaveBeenCalledTimes(1);
    expect(addTracked).toHaveBeenCalledWith("movie-11", "user-1", true);
  });

  it("loads missing catalog metadata before tracking, or skips it without a TMDB key", async () => {
    const favorites = spyOn(
      jellyfinClient,
      "fetchJellyfinFavorites",
    ).mockResolvedValue([{ objectType: "MOVIE", tmdbId: 33 }]);
    const existing = spyOn(repository, "getExistingTitleIds").mockResolvedValue(
      new Set(),
    );
    const tracked = spyOn(
      repository,
      "getTrackedStatusForIds",
    ).mockResolvedValue(new Set());
    const details = spyOn(tmdbClient, "fetchMovieDetails").mockResolvedValue(
      {} as any,
    );
    const parsed = spyOn(tmdbParser, "parseMovieDetails").mockReturnValue({
      id: "movie-33",
    } as any);
    const upsert = spyOn(repository, "upsertTitles").mockResolvedValue(1);
    const addTracked = spyOn(
      repository,
      "trackTitleFromIntegration",
    ).mockResolvedValue(undefined);
    spies.push(
      favorites,
      existing,
      tracked,
      details,
      parsed,
      upsert,
      addTracked,
    );

    expect(
      await syncJellyfinFavorites("user-1", "Alice", {
        serverUrl: "http://jellyfin:8096",
        apiKey: "key",
      }),
    ).toEqual({ synced: 1, skipped: 0 });
    expect(details).toHaveBeenCalledWith(33);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(addTracked).toHaveBeenCalledWith("movie-33", "user-1", true);

    addTracked.mockClear();
    CONFIG.TMDB_API_KEY = "";
    existing.mockResolvedValue(new Set());
    expect(
      await syncJellyfinFavorites("user-1", "Alice", {
        serverUrl: "http://jellyfin:8096",
        apiKey: "key",
      }),
    ).toEqual({ synced: 0, skipped: 1 });
    expect(addTracked).not.toHaveBeenCalled();
  });
});
