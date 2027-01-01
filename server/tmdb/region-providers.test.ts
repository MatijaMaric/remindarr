import { describe, it, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { getCache, initCache } from "../cache";
import { MemoryCache } from "../cache/memory";
import { CONFIG } from "../config";
import * as tmdbClient from "./client";
import { getRegionProviders } from "./region-providers";

let originalKey: string;
let spies: ReturnType<typeof spyOn>[] = [];

function mockProviders(
  movie: { id: number; name: string; iconUrl: string }[],
  tv: { id: number; name: string; iconUrl: string }[],
) {
  spies = [
    spyOn(tmdbClient, "getMovieWatchProviders").mockResolvedValue(movie),
    spyOn(tmdbClient, "getTvWatchProviders").mockResolvedValue(tv),
  ];
}

beforeEach(() => {
  initCache(new MemoryCache(10));
  originalKey = CONFIG.TMDB_API_KEY;
  CONFIG.TMDB_API_KEY = "test-key";
});

afterEach(() => {
  CONFIG.TMDB_API_KEY = originalKey;
  for (const spy of spies) spy.mockRestore();
  spies = [];
});

describe("getRegionProviders", () => {
  it("returns an empty list without fetching on a keyless miss", async () => {
    CONFIG.TMDB_API_KEY = "";
    mockProviders([], []);
    expect(await getRegionProviders()).toEqual([]);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it("uses a cached TV list without fetching missing movie providers", async () => {
    CONFIG.TMDB_API_KEY = "";
    mockProviders([], []);
    const cache = getCache();
    const key = `tmdb:providers:tv:${CONFIG.COUNTRY}:${tmdbClient.tmdbLanguage()}`;
    const provider = { id: 119, name: "Prime Video", iconUrl: "pv.jpg" };
    await cache.set(key, [provider], 60);
    expect(await getRegionProviders()).toEqual([
      { ...provider, id: 9, technicalName: "prime_video" },
    ]);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it("merges movie and TV lists and dedupes by ID", async () => {
    mockProviders(
      [
        { id: 8, name: "Netflix", iconUrl: "nf.jpg" },
        { id: 350, name: "Apple TV", iconUrl: "atv.jpg" },
      ],
      [
        { id: 8, name: "Netflix", iconUrl: "nf.jpg" },
        { id: 337, name: "Disney Plus", iconUrl: "d.jpg" },
      ],
    );

    const result = await getRegionProviders();

    expect(result.map((p) => p.id).sort((a, b) => a - b)).toEqual([
      8, 337, 350,
    ]);
    expect(result.find((p) => p.id === 350)).toEqual({
      id: 350,
      name: "Apple TV",
      technicalName: "apple_tv",
      iconUrl: "atv.jpg",
    });
  });

  it("collapses duplicate TMDB IDs onto the canonical entry", async () => {
    // 119 (Amazon Prime Video) is a duplicate of 9 (Prime Video). The
    // duplicate appears first, but the canonical entry's name must win.
    mockProviders(
      [{ id: 119, name: "Amazon Prime Video", iconUrl: "apv.jpg" }],
      [{ id: 9, name: "Prime Video", iconUrl: "pv.jpg" }],
    );

    const result = await getRegionProviders();

    expect(result).toEqual([
      {
        id: 9,
        name: "Prime Video",
        technicalName: "prime_video",
        iconUrl: "pv.jpg",
      },
    ]);
  });

  it("maps a lone duplicate ID to its canonical ID", async () => {
    mockProviders(
      [{ id: 119, name: "Amazon Prime Video", iconUrl: "apv.jpg" }],
      [],
    );

    const result = await getRegionProviders();

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe(9);
  });
});
