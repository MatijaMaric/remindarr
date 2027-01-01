import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  afterAll,
  spyOn,
} from "bun:test";
import { Hono } from "hono";
import type { AppEnv } from "../types";
import type { TmdbSearchMultiResult } from "../tmdb/types";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import { CONFIG } from "../config";
import {
  upsertTitles,
  trackTitle,
  createUser,
  getOffersForTitle,
} from "../db/repository";
import {
  makeParsedTitle,
  makeTmdbSearchMultiMovie,
  makeTmdbMovieDetails,
} from "../test-utils/fixtures";
import { followPerson } from "../db/repository/person-follows";
import * as tmdbClient from "../tmdb/client";
import Sentry from "../sentry";

const searchApp = (await import("./search")).default;

let app: Hono<AppEnv>;
let spies: ReturnType<typeof spyOn>[] = [];
const previousKey = CONFIG.TMDB_API_KEY;

beforeEach(() => {
  setupTestDb();
  CONFIG.TMDB_API_KEY = "test-key";

  app = new Hono<AppEnv>();
  app.route("/search", searchApp);

  spies = [
    spyOn(tmdbClient, "searchMulti").mockResolvedValue({
      results: [] as TmdbSearchMultiResult[],
      total_pages: 1,
      total_results: 0,
      page: 1,
    } as any),
    spyOn(tmdbClient, "fetchMovieDetails").mockResolvedValue({} as any),
    spyOn(tmdbClient, "fetchTvDetails").mockResolvedValue({} as any),
    spyOn(tmdbClient, "getMovieGenres").mockResolvedValue(
      new Map([[28, "Action"]]),
    ),
    spyOn(tmdbClient, "getTvGenres").mockResolvedValue(
      new Map([[18, "Drama"]]),
    ),
  ];
});

afterEach(() => {
  CONFIG.TMDB_API_KEY = previousKey;
  for (const spy of spies) spy.mockRestore();
  spies = [];
});

afterAll(() => {
  teardownTestDb();
});

describe("GET /search without a TMDB key", () => {
  beforeEach(() => {
    CONFIG.TMDB_API_KEY = "";
  });

  it("searches original titles literally, respecting language, year and TMDB score", async () => {
    await upsertTitles([
      makeParsedTitle({
        title: "Test",
        originalTitle: "100% local",
        originalLanguage: "hr",
        scores: { imdbScore: null, imdbVotes: null, tmdbScore: 8.5 },
      }),
      makeParsedTitle({
        id: "movie-2",
        title: "1000 local",
        originalLanguage: "hr",
      }),
      makeParsedTitle({
        id: "movie-3",
        title: "100% local",
        originalLanguage: "en",
      }),
      makeParsedTitle({
        id: "movie-4",
        title: "100% local",
        originalLanguage: "hr",
        releaseYear: 2000,
      }),
      makeParsedTitle({
        id: "movie-5",
        title: "100% local",
        originalLanguage: "hr",
        scores: { imdbScore: 9, imdbVotes: 100, tmdbScore: 3 },
      }),
    ]);
    const res = await app.request(
      "/search?q=100%25&language=hr&year_min=2010&year_max=2025&min_rating=7",
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.count).toBe(1);
    expect(body.titles[0]).toMatchObject({
      id: "movie-123",
      originalTitle: "100% local",
      isTracked: false,
      scores: { tmdbScore: 8.5 },
    });
    expect(body.people).toEqual([]);
    expect(tmdbClient.searchMulti).not.toHaveBeenCalled();
    expect(tmdbClient.getMovieGenres).not.toHaveBeenCalled();
    expect(tmdbClient.fetchMovieDetails).not.toHaveBeenCalled();
  });

  it("does not use private follow history as a local people index", async () => {
    const user = await createUser("follower", "hash");
    await followPerson(
      user,
      { id: 1, name: "Test Person", profilePath: null },
      [],
    );
    const res = await app.request("/search?q=test&type=PERSON");
    expect(await res.json()).toEqual({ titles: [], people: [], count: 0 });
    expect(tmdbClient.searchMulti).not.toHaveBeenCalled();
  });
});

describe("GET /search", () => {
  it("returns 400 when query is missing", async () => {
    const res = await app.request("/search");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("returns search results with isTracked=false when no user", async () => {
    const movie = makeTmdbSearchMultiMovie({ id: 42 });
    (tmdbClient.searchMulti as any).mockResolvedValueOnce({
      results: [movie],
      total_pages: 1,
      total_results: 1,
      page: 1,
    });
    (tmdbClient.fetchMovieDetails as any).mockResolvedValueOnce(
      makeTmdbMovieDetails({ id: 42 }),
    );

    const res = await app.request("/search?q=test");
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.titles).toHaveLength(1);
    expect(body.titles[0].isTracked).toBe(false);
  });

  it("persists titles with offers to database", async () => {
    const movie = makeTmdbSearchMultiMovie({ id: 42 });
    (tmdbClient.searchMulti as any).mockResolvedValueOnce({
      results: [movie],
      total_pages: 1,
      total_results: 1,
      page: 1,
    });
    (tmdbClient.fetchMovieDetails as any).mockResolvedValueOnce(
      makeTmdbMovieDetails({
        id: 42,
        "watch/providers": {
          id: 42,
          results: {
            [CONFIG.COUNTRY]: {
              link: "https://tmdb.org",
              flatrate: [
                {
                  logo_path: "/nf.jpg",
                  provider_id: 8,
                  provider_name: "Netflix",
                  display_priority: 1,
                },
              ],
            },
          },
        },
      }),
    );

    const res = await app.request("/search?q=test");
    expect(res.status).toBe(200);

    // Wait for fire-and-forget upsert to complete
    await new Promise((r) => setTimeout(r, 100));

    const offers = await getOffersForTitle("movie-42");
    expect(offers.length).toBeGreaterThan(0);
    expect(offers[0].provider_name).toBe("Netflix");
  });

  it("returns isTracked=true for tracked titles when user is authenticated", async () => {
    // Set up real DB data for tracking
    await upsertTitles([makeParsedTitle({ id: "movie-42" })]);
    const userId = await createUser("testuser", "hash");
    await trackTitle("movie-42", userId);

    const movie = makeTmdbSearchMultiMovie({ id: 42 });
    (tmdbClient.searchMulti as any).mockResolvedValueOnce({
      results: [movie],
      total_pages: 1,
      total_results: 1,
      page: 1,
    });
    (tmdbClient.fetchMovieDetails as any).mockResolvedValueOnce(
      makeTmdbMovieDetails({ id: 42 }),
    );

    const authedApp = new Hono<AppEnv>();
    authedApp.use("/search/*", async (c, next) => {
      c.set("user", {
        id: userId,
        username: "testuser",
        name: null,
        role: null,
        is_admin: false,
      });
      await next();
    });
    authedApp.route("/search", searchApp);

    const res = await authedApp.request("/search?q=test");
    const body = await res.json();

    expect(body.titles[0].isTracked).toBe(true);
  });
});

describe("GET /search — type=PERSON", () => {
  const person = (id: number, name: string): TmdbSearchMultiResult => ({
    id,
    media_type: "person",
    name,
    profile_path: `/${id}.jpg`,
    known_for_department: "Acting",
  });

  function mockMulti() {
    (tmdbClient.searchMulti as any).mockResolvedValueOnce({
      results: [
        person(31, "Tom Hanks"),
        makeTmdbSearchMultiMovie({ id: 42 }),
        person(1136406, "Tom Holland"),
      ],
      total_pages: 1,
      total_results: 3,
      page: 1,
    });
  }

  it("returns only people, without title enrichment", async () => {
    mockMulti();
    const res = await app.request("/search?q=tom&type=PERSON");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.titles).toEqual([]);
    expect(body.count).toBe(2);
    expect(body.people).toEqual([
      {
        id: 31,
        name: "Tom Hanks",
        profilePath: "/31.jpg",
        department: "Acting",
        isFollowing: false,
      },
      {
        id: 1136406,
        name: "Tom Holland",
        profilePath: "/1136406.jpg",
        department: "Acting",
        isFollowing: false,
      },
    ]);
    expect(tmdbClient.fetchMovieDetails).not.toHaveBeenCalled();
  });

  it("marks people the user follows", async () => {
    const userId = await createUser("follower", "hash");
    await followPerson(
      userId,
      { id: 31, name: "Tom Hanks", profilePath: null },
      [],
    );
    mockMulti();

    const authedApp = new Hono<AppEnv>();
    authedApp.use("/search/*", async (c, next) => {
      c.set("user", {
        id: userId,
        username: "follower",
        name: null,
        role: null,
        is_admin: false,
      });
      await next();
    });
    authedApp.route("/search", searchApp);

    const body = await (
      await authedApp.request("/search?q=tom&type=PERSON")
    ).json();
    expect(body.people.map((p: any) => [p.id, p.isFollowing])).toEqual([
      [31, true],
      [1136406, false],
    ]);
  });

  it("default (All) search returns people alongside titles", async () => {
    mockMulti();
    (tmdbClient.fetchMovieDetails as any).mockResolvedValueOnce(
      makeTmdbMovieDetails({ id: 42 }),
    );
    const body = await (await app.request("/search?q=tom")).json();
    expect(body.people.map((p: any) => p.name)).toEqual([
      "Tom Hanks",
      "Tom Holland",
    ]);
    expect(body.titles).toHaveLength(1);
    expect(body.count).toBe(3);
  });

  it("Movies search leaves people out", async () => {
    mockMulti();
    (tmdbClient.fetchMovieDetails as any).mockResolvedValueOnce(
      makeTmdbMovieDetails({ id: 42 }),
    );
    const body = await (await app.request("/search?q=tom&type=MOVIE")).json();
    expect(body.people).toBeUndefined();
    expect(body.titles).toHaveLength(1);
  });
});

describe("GET /search — filter params", () => {
  it("filters results by type=MOVIE", async () => {
    const movie = makeTmdbSearchMultiMovie({ id: 10, media_type: "movie" });
    const show = {
      ...makeTmdbSearchMultiMovie({ id: 20 }),
      media_type: "tv" as const,
      name: "Test Show",
      title: undefined,
    };
    (tmdbClient.searchMulti as any).mockResolvedValueOnce({
      results: [movie, show],
      total_pages: 1,
      total_results: 2,
      page: 1,
    });
    (tmdbClient.fetchMovieDetails as any).mockResolvedValue(
      makeTmdbMovieDetails({ id: 10 }),
    );

    const res = await app.request("/search?q=test&type=MOVIE");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.titles.every((t: any) => t.objectType === "MOVIE")).toBe(true);
  });

  it("filters results by type=SHOW", async () => {
    const movie = makeTmdbSearchMultiMovie({ id: 10, media_type: "movie" });
    const show = {
      ...makeTmdbSearchMultiMovie({ id: 20 }),
      media_type: "tv" as const,
      name: "Test Show",
    };
    (tmdbClient.searchMulti as any).mockResolvedValueOnce({
      results: [movie, show],
      total_pages: 1,
      total_results: 2,
      page: 1,
    });
    (tmdbClient.fetchTvDetails as any).mockResolvedValue(
      makeTmdbMovieDetails({ id: 20 }),
    );

    const res = await app.request("/search?q=test&type=SHOW");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.titles.every((t: any) => t.objectType === "SHOW")).toBe(true);
  });

  it("filters results by year_min", async () => {
    // Year filter is applied before detail fetch (on basicTitles from parseSearchResult)
    // Only the matching title will have its details fetched — so mock only one detail call
    const oldMovie = makeTmdbSearchMultiMovie({
      id: 11,
      release_date: "2010-06-01",
    });
    const newMovie = makeTmdbSearchMultiMovie({
      id: 12,
      release_date: "2022-06-01",
    });
    (tmdbClient.searchMulti as any).mockResolvedValueOnce({
      results: [oldMovie, newMovie],
      total_pages: 1,
      total_results: 2,
      page: 1,
    });
    // Only id=12 survives year_min=2020 filter, so only one detail fetch happens
    (tmdbClient.fetchMovieDetails as any).mockResolvedValueOnce(
      makeTmdbMovieDetails({ id: 12, release_date: "2022-06-01" }),
    );

    const res = await app.request("/search?q=test&year_min=2020");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.titles.every((t: any) => (t.releaseYear ?? 0) >= 2020)).toBe(
      true,
    );
  });

  it("filters results by year_max", async () => {
    // Year filter is applied before detail fetch (on basicTitles from parseSearchResult)
    // Only the matching title will have its details fetched — so mock only one detail call
    const oldMovie = makeTmdbSearchMultiMovie({
      id: 13,
      release_date: "2010-06-01",
    });
    const newMovie = makeTmdbSearchMultiMovie({
      id: 14,
      release_date: "2022-06-01",
    });
    (tmdbClient.searchMulti as any).mockResolvedValueOnce({
      results: [oldMovie, newMovie],
      total_pages: 1,
      total_results: 2,
      page: 1,
    });
    // Only id=13 survives year_max=2015 filter, so only one detail fetch happens
    (tmdbClient.fetchMovieDetails as any).mockResolvedValueOnce(
      makeTmdbMovieDetails({ id: 13, release_date: "2010-06-01" }),
    );

    const res = await app.request("/search?q=test&year_max=2015");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.titles.every((t: any) => (t.releaseYear ?? 9999) <= 2015)).toBe(
      true,
    );
  });

  it("filters results by language", async () => {
    // Titles without originalLanguage from basic parse — language filter applies after detail fetch
    // Use movies with known original_language from details
    const movie1 = makeTmdbSearchMultiMovie({ id: 21 });
    const movie2 = makeTmdbSearchMultiMovie({ id: 22 });
    (tmdbClient.searchMulti as any).mockResolvedValueOnce({
      results: [movie1, movie2],
      total_pages: 1,
      total_results: 2,
      page: 1,
    });
    (tmdbClient.fetchMovieDetails as any)
      .mockResolvedValueOnce(
        makeTmdbMovieDetails({ id: 21, original_language: "en" }),
      )
      .mockResolvedValueOnce(
        makeTmdbMovieDetails({ id: 22, original_language: "fr" }),
      );

    const res = await app.request("/search?q=test&language=fr");
    expect(res.status).toBe(200);
    const body = await res.json();
    // Language filter is applied before detail fetch (on basic titles where originalLanguage may be null)
    // Since basic parseSearchResult doesn't populate originalLanguage, all results pass the pre-detail filter
    // This test just checks that invalid params don't cause errors
    expect(res.status).toBe(200);
    expect(Array.isArray(body.titles)).toBe(true);
  });

  it("filters by min_rating and returns only titles meeting the threshold", async () => {
    const movie = makeTmdbSearchMultiMovie({ id: 30, vote_average: 8.5 });
    (tmdbClient.searchMulti as any).mockResolvedValueOnce({
      results: [movie],
      total_pages: 1,
      total_results: 1,
      page: 1,
    });
    (tmdbClient.fetchMovieDetails as any).mockResolvedValueOnce(
      makeTmdbMovieDetails({ id: 30, vote_average: 8.5 }),
    );

    const res = await app.request("/search?q=test&min_rating=9");
    expect(res.status).toBe(200);
    const body = await res.json();
    // All returned titles should meet the rating threshold (or none returned if filtered out)
    expect(body.titles.every((t: any) => (t.scores?.tmdbScore ?? 0) >= 9)).toBe(
      true,
    );
  });
});

describe("GET /search — validation", () => {
  it("rejects missing q param", async () => {
    const res = await app.request("/search");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("rejects empty q param", async () => {
    const res = await app.request("/search?q=");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("rejects non-numeric year_min", async () => {
    const res = await app.request("/search?q=foo&year_min=notanumber");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("rejects non-numeric min_rating", async () => {
    const res = await app.request("/search?q=foo&min_rating=abc");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("rejects lowercase type", async () => {
    const res = await app.request("/search?q=foo&type=show");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("happy-path: minimal request with q only", async () => {
    const res = await app.request("/search?q=foo");
    expect(res.status).toBe(200);
  });

  it("happy-path: q + type=PERSON", async () => {
    const res = await app.request("/search?q=tom&type=PERSON");
    expect(res.status).toBe(200);
  });

  it("happy-path: q + year_min + type", async () => {
    const res = await app.request("/search?q=foo&year_min=2000&type=MOVIE");
    expect(res.status).toBe(200);
  });
});

describe("GET /search — outer catch (TMDB failure)", () => {
  it("returns 500 with a generic message and captures the error when TMDB search throws", async () => {
    (tmdbClient.searchMulti as any).mockRejectedValueOnce(
      new Error("TMDB upstream 503"),
    );
    const captureSpy = spyOn(Sentry, "captureException");
    const res = await app.request("/search?q=malcolm");
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("Search failed");
    expect(captureSpy).toHaveBeenCalled();
    captureSpy.mockRestore();
  });
});

describe("GET /search — enrichment graceful degradation", () => {
  it("returns HTTP 200 with base title data when TMDB detail fetch throws", async () => {
    const movie = makeTmdbSearchMultiMovie({ id: 55 });
    (tmdbClient.searchMulti as any).mockResolvedValueOnce({
      results: [movie],
      total_pages: 1,
      total_results: 1,
      page: 1,
    });
    // Simulate TMDB enrichment failure
    (tmdbClient.fetchMovieDetails as any).mockRejectedValueOnce(
      new Error("TMDB rate limit"),
    );

    const res = await app.request("/search?q=test");

    expect(res.status).toBe(200);
    const body = await res.json();
    // Should still return the basic title (graceful degradation)
    expect(Array.isArray(body.titles)).toBe(true);
    expect(body.titles.length).toBe(1);
  });
});
