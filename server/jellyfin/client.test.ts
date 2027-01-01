import { afterEach, describe, expect, it, spyOn } from "bun:test";
import * as jellyfinApi from "@jellyfin/sdk/lib/utils/api";
import { fetchJellyfinFavorites } from "./client";

const spies: ReturnType<typeof spyOn>[] = [];

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  spies.length = 0;
});

describe("fetchJellyfinFavorites", () => {
  it("matches the configured profile and paginates favorite movies and series", async () => {
    const requestedStartIndexes: number[] = [];
    const getUsers = spyOn(jellyfinApi, "getUserApi").mockReturnValue({
      getUsers: async () => ({
        data: [
          { Id: "other-id", Name: "Other" },
          { Id: "target-id", Name: "  Alice  " },
        ],
      }),
    } as any);
    const getItems = spyOn(jellyfinApi, "getLibraryApi").mockReturnValue({
      getItems: async ({ startIndex }: { startIndex?: number }) => {
        requestedStartIndexes.push(startIndex ?? 0);
        return {
          data:
            startIndex === 0
              ? {
                  Items: Array.from({ length: 200 }, (_, i) => ({
                    Type: "Movie",
                    ProviderIds: { Tmdb: String(i + 1) },
                  })),
                  TotalRecordCount: 201,
                }
              : {
                  Items: [
                    { Type: "Series", ProviderIds: { Tmdb: "9001" } },
                    { Type: "Movie", ProviderIds: { Tmdb: "not-a-number" } },
                  ],
                  TotalRecordCount: 201,
                },
        };
      },
    } as any);
    spies.push(getUsers, getItems);

    const favorites = await fetchJellyfinFavorites(
      "http://jellyfin:8096",
      "synthetic-api-key",
      "alice",
    );

    expect(favorites).toHaveLength(201);
    expect(favorites[0]).toEqual({ objectType: "MOVIE", tmdbId: 1 });
    expect(favorites[200]).toEqual({ objectType: "SHOW", tmdbId: 9001 });
    expect(requestedStartIndexes).toEqual([0, 200]);
  });

  it("rejects a missing or ambiguous profile instead of syncing another account", async () => {
    const getUsers = spyOn(jellyfinApi, "getUserApi").mockReturnValue({
      getUsers: async () => ({
        data: [
          { Id: "one", Name: "Alice" },
          { Id: "two", Name: "ALICE" },
        ],
      }),
    } as any);
    spies.push(getUsers);

    await expect(
      fetchJellyfinFavorites("http://jellyfin:8096", "key", "Bob"),
    ).rejects.toThrow("was not found");
    await expect(
      fetchJellyfinFavorites("http://jellyfin:8096", "key", "alice"),
    ).rejects.toThrow("is ambiguous");
  });
});
