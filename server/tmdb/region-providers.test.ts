import { describe, it, expect, afterEach, spyOn } from "bun:test";
import * as tmdbClient from "./client";
import { getRegionProviders } from "./region-providers";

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

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  spies = [];
});

describe("getRegionProviders", () => {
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
