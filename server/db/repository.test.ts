import { describe, it, expect, beforeEach, afterAll } from "bun:test";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import { getRawDb } from "./bun-db";
import { getCredentialPasswordHash } from "./repository/account-data";
import { makeParsedTitle, makeParsedOffer } from "../test-utils/fixtures";
import {
  upsertTitles,
  getTitleById,
  getRecentTitles,
  getOffersForTitle,
  getOffersForTitles,
  searchLocalTitles,
  trackTitle,
  untrackTitle,
  getTrackedTitles,
  getTrackedTitleIds,
  getProviders,
  getGenres,
  getLanguages,
  invalidateFilterCaches,
  upsertEpisodes,
  deleteEpisodesForTitle,
  watchEpisode,
  unwatchEpisode,
  watchEpisodesBulk,
  unwatchEpisodesBulk,
  createUser,
  getUserByUsername,
  getUserById,
  getUserByProviderSubject,
  getUserCount,
  updateUserPassword,
  updateUserAdmin,
  createSession,
  getSessionWithUser,
  deleteSession,
  getSetting,
  setSetting,
  deleteSetting,
  getSettingsByPrefix,
  getOidcConfig,
  isOidcConfigured,
  createNotifier,
  getNotifiersByUser,
  getNotifierById,
  getDueNotifiers,
} from "./repository";
import { CONFIG } from "../config";

beforeEach(() => {
  setupTestDb();
  invalidateFilterCaches();
});

afterAll(() => {
  teardownTestDb();
});

// ─── Title Upserts ──────────────────────────────────────────────────────────

describe("upsertTitles", () => {
  it("inserts titles into the database", async () => {
    const title = makeParsedTitle();
    const count = await upsertTitles([title]);
    expect(count).toBe(1);

    const result = await getTitleById("movie-123");
    expect(result).not.toBeNull();
    expect(result!.title).toBe("Test Movie");
    expect(result!.object_type).toBe("MOVIE");
  });

  it("upserts titles on conflict", async () => {
    await upsertTitles([makeParsedTitle({ title: "Original" })]);
    await upsertTitles([makeParsedTitle({ title: "Updated" })]);

    const result = await getTitleById("movie-123");
    expect(result!.title).toBe("Updated");
  });

  it("stores and retrieves original_title", async () => {
    await upsertTitles([makeParsedTitle({ originalTitle: "Film Original" })]);
    const result = await getTitleById("movie-123");
    expect(result!.original_title).toBe("Film Original");
  });

  it("stores null original_title when not provided", async () => {
    await upsertTitles([makeParsedTitle({ originalTitle: null })]);
    const result = await getTitleById("movie-123");
    expect(result!.original_title).toBeNull();
  });

  it("stores and retrieves original_language", async () => {
    await upsertTitles([makeParsedTitle({ originalLanguage: "ja" })]);
    const result = await getTitleById("movie-123");
    expect(result!.original_language).toBe("ja");
  });

  it("stores null original_language when not provided", async () => {
    await upsertTitles([makeParsedTitle({ originalLanguage: null })]);
    const result = await getTitleById("movie-123");
    expect(result!.original_language).toBeNull();
  });

  it("upserts providers and offers", async () => {
    const title = makeParsedTitle({
      offers: [makeParsedOffer({ providerId: 8, providerName: "Netflix" })],
    });
    await upsertTitles([title]);

    const offers = await getOffersForTitle("movie-123");
    expect(offers).toHaveLength(1);
    expect(offers[0].provider_name).toBe("Netflix");
  });

  it("batch-fetches offers for multiple titles", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-1",
        title: "Movie One",
        offers: [
          makeParsedOffer({
            titleId: "movie-1",
            providerId: 8,
            providerName: "Netflix",
          }),
        ],
      }),
      makeParsedTitle({
        id: "movie-2",
        title: "Movie Two",
        offers: [
          makeParsedOffer({
            titleId: "movie-2",
            providerId: 337,
            providerName: "Disney Plus",
          }),
        ],
      }),
      makeParsedTitle({
        id: "movie-3",
        title: "Movie Three",
        offers: [],
      }),
    ]);

    const offerMap = await getOffersForTitles([
      "movie-1",
      "movie-2",
      "movie-3",
    ]);
    expect(offerMap.get("movie-1")).toHaveLength(1);
    expect(offerMap.get("movie-1")![0].provider_name).toBe("Netflix");
    expect(offerMap.get("movie-2")).toHaveLength(1);
    expect(offerMap.get("movie-2")![0].provider_name).toBe("Disney Plus");
    expect(offerMap.get("movie-3")).toBeUndefined();
  });

  it("returns empty map for empty titleIds", async () => {
    const offerMap = await getOffersForTitles([]);
    expect(offerMap.size).toBe(0);
  });

  it("upserts scores", async () => {
    await upsertTitles([
      makeParsedTitle({
        scores: { imdbScore: 8.0, imdbVotes: 5000, tmdbScore: 7.5 },
      }),
    ]);
    const result = await getTitleById("movie-123");
    expect(result!.imdb_score).toBe(8.0);
    expect(result!.tmdb_score).toBe(7.5);
  });

  it("replaces offers on re-upsert", async () => {
    await upsertTitles([
      makeParsedTitle({ offers: [makeParsedOffer({ providerId: 8 })] }),
    ]);
    await upsertTitles([
      makeParsedTitle({
        offers: [makeParsedOffer({ providerId: 337, providerName: "Disney" })],
      }),
    ]);

    const offers = await getOffersForTitle("movie-123");
    expect(offers).toHaveLength(1);
    expect(offers[0].provider_id).toBe(337);
  });

  it("preserves existing offers when re-upserting with empty offers", async () => {
    await upsertTitles([
      makeParsedTitle({ offers: [makeParsedOffer({ providerId: 8 })] }),
    ]);
    await upsertTitles([makeParsedTitle({ offers: [] })]);

    const offers = await getOffersForTitle("movie-123");
    expect(offers).toHaveLength(1);
    expect(offers[0].provider_id).toBe(8);
  });

  it("returns deep_link via COALESCE when available", async () => {
    await upsertTitles([
      makeParsedTitle({
        offers: [
          makeParsedOffer({ providerId: 8, url: "https://tmdb.org/movie/123" }),
        ],
      }),
    ]);

    // Manually set deep_link
    const db = getRawDb();
    db.prepare("UPDATE offers SET deep_link = ? WHERE title_id = ?").run(
      "https://www.netflix.com/watch/123",
      "movie-123",
    );

    const offers = await getOffersForTitle("movie-123");
    expect(offers).toHaveLength(1);
    expect(offers[0].url).toBe("https://www.netflix.com/watch/123");
  });

  it("falls back to url when deep_link is null", async () => {
    await upsertTitles([
      makeParsedTitle({
        offers: [
          makeParsedOffer({ providerId: 8, url: "https://tmdb.org/movie/123" }),
        ],
      }),
    ]);

    const offers = await getOffersForTitle("movie-123");
    expect(offers).toHaveLength(1);
    expect(offers[0].url).toBe("https://tmdb.org/movie/123");
  });

  it("preserves deep_link when re-upserting offers from TMDB", async () => {
    await upsertTitles([
      makeParsedTitle({
        offers: [
          makeParsedOffer({ providerId: 8, url: "https://tmdb.org/movie/123" }),
        ],
      }),
    ]);

    // Set deep_link
    const db = getRawDb();
    db.prepare("UPDATE offers SET deep_link = ? WHERE title_id = ?").run(
      "https://www.netflix.com/watch/123",
      "movie-123",
    );

    // Re-upsert with TMDB data (same provider)
    await upsertTitles([
      makeParsedTitle({
        offers: [
          makeParsedOffer({
            providerId: 8,
            url: "https://tmdb.org/movie/123-updated",
          }),
        ],
      }),
    ]);

    const offers = await getOffersForTitle("movie-123");
    expect(offers).toHaveLength(1);
    expect(offers[0].url).toBe("https://www.netflix.com/watch/123");
  });
});

// ─── Title Queries ──────────────────────────────────────────────────────────

describe("getTitleById", () => {
  it("returns null for non-existent title", async () => {
    expect(await getTitleById("nonexistent")).toBeNull();
  });

  it("returns title with parsed genres", async () => {
    await upsertTitles([makeParsedTitle({ genres: ["Action", "Comedy"] })]);
    const result = await getTitleById("movie-123");
    expect(result!.genres).toEqual(["Action", "Comedy"]);
  });

  it("returns is_tracked=false without user", async () => {
    await upsertTitles([makeParsedTitle()]);
    const result = await getTitleById("movie-123");
    expect(result!.is_tracked).toBe(false);
  });

  it("returns is_tracked=true when user has tracked", async () => {
    await upsertTitles([makeParsedTitle()]);
    const userId = await createUser("testuser", "hash");
    await trackTitle("movie-123", userId);

    const result = await getTitleById("movie-123", userId);
    expect(result!.is_tracked).toBe(true);
  });

  it("returns is_public=undefined without user", async () => {
    await upsertTitles([makeParsedTitle()]);
    const result = await getTitleById("movie-123");
    expect(result!.is_public).toBeUndefined();
  });

  it("returns is_public=true when tracked and public", async () => {
    await upsertTitles([makeParsedTitle()]);
    const userId = await createUser("testuser", "hash");
    await trackTitle("movie-123", userId);

    const result = await getTitleById("movie-123", userId);
    expect(result!.is_public).toBe(true);
  });

  it("returns is_public=undefined when not tracked", async () => {
    await upsertTitles([makeParsedTitle()]);
    const userId = await createUser("testuser", "hash");

    const result = await getTitleById("movie-123", userId);
    expect(result!.is_public).toBeUndefined();
  });
});

describe("getRecentTitles", () => {
  it("returns titles sorted by release date desc", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-1",
        title: "Old",
        releaseDate: "2020-01-01",
        releaseYear: 2020,
      }),
      makeParsedTitle({
        id: "movie-2",
        title: "New",
        releaseDate: "2025-01-01",
        releaseYear: 2025,
      }),
    ]);
    const results = await getRecentTitles({ daysBack: 0 });
    expect(results).toHaveLength(2);
    expect(results[0].title).toBe("New");
  });

  it("includes offers via batch fetch", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-1",
        releaseDate: "2025-01-01",
        offers: [
          makeParsedOffer({
            titleId: "movie-1",
            providerId: 8,
            providerName: "Netflix",
          }),
        ],
      }),
      makeParsedTitle({
        id: "movie-2",
        title: "No Offers",
        releaseDate: "2025-01-02",
        offers: [],
      }),
    ]);
    const results = await getRecentTitles({ daysBack: 0 });
    expect(results).toHaveLength(2);
    const withOffers = results.find((r) => r.id === "movie-1")!;
    const withoutOffers = results.find((r) => r.id === "movie-2")!;
    expect(withOffers.offers).toHaveLength(1);
    expect(withOffers.offers[0].provider_name).toBe("Netflix");
    expect(withoutOffers.offers).toEqual([]);
  });

  it("filters by objectType", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-1",
        objectType: "MOVIE",
        releaseDate: "2025-01-01",
      }),
      makeParsedTitle({
        id: "tv-1",
        objectType: "SHOW",
        title: "Show",
        releaseDate: "2025-01-01",
      }),
    ]);
    const results = await getRecentTitles({
      daysBack: 0,
      objectTypes: ["SHOW"],
    });
    expect(results).toHaveLength(1);
    expect(results[0].object_type).toBe("SHOW");
  });

  it("respects limit and offset", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", releaseDate: "2025-01-01" }),
      makeParsedTitle({
        id: "movie-2",
        title: "Movie 2",
        releaseDate: "2025-01-02",
      }),
      makeParsedTitle({
        id: "movie-3",
        title: "Movie 3",
        releaseDate: "2025-01-03",
      }),
    ]);
    const results = await getRecentTitles({ daysBack: 0, limit: 1, offset: 1 });
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe("movie-2");
  });

  it("filters by genre", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-1",
        genres: ["Action", "Drama"],
        releaseDate: "2025-01-01",
      }),
      makeParsedTitle({
        id: "movie-2",
        title: "Comedy Film",
        genres: ["Comedy"],
        releaseDate: "2025-01-02",
      }),
    ]);
    const results = await getRecentTitles({ daysBack: 0, genres: ["Comedy"] });
    expect(results).toHaveLength(1);
    expect(results[0].title).toBe("Comedy Film");
  });

  it("filters by language", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-1",
        originalLanguage: "en",
        releaseDate: "2025-01-01",
      }),
      makeParsedTitle({
        id: "movie-2",
        title: "Japanese Movie",
        originalLanguage: "ja",
        releaseDate: "2025-01-02",
      }),
    ]);
    const results = await getRecentTitles({ daysBack: 0, languages: ["ja"] });
    expect(results).toHaveLength(1);
    expect(results[0].title).toBe("Japanese Movie");
  });

  it("combines genre and language filters", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-1",
        genres: ["Action"],
        originalLanguage: "en",
        releaseDate: "2025-01-01",
      }),
      makeParsedTitle({
        id: "movie-2",
        title: "Korean Action",
        genres: ["Action"],
        originalLanguage: "ko",
        releaseDate: "2025-01-02",
      }),
      makeParsedTitle({
        id: "movie-3",
        title: "Korean Drama",
        genres: ["Drama"],
        originalLanguage: "ko",
        releaseDate: "2025-01-03",
      }),
    ]);
    const results = await getRecentTitles({
      daysBack: 0,
      genres: ["Action"],
      languages: ["ko"],
    });
    expect(results).toHaveLength(1);
    expect(results[0].title).toBe("Korean Action");
  });

  it("excludes tracked titles when excludeTracked is true", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-1",
        title: "Tracked Movie",
        releaseDate: "2025-01-01",
      }),
      makeParsedTitle({
        id: "movie-2",
        title: "Untracked Movie",
        releaseDate: "2025-01-02",
      }),
    ]);
    const userId = await createUser("testuser", "hash");
    await trackTitle("movie-1", userId);

    const results = await getRecentTitles(
      { daysBack: 0, excludeTracked: true },
      userId,
    );
    expect(results).toHaveLength(1);
    expect(results[0].title).toBe("Untracked Movie");
  });

  it("includes tracked titles when excludeTracked is false", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-1",
        title: "Tracked Movie",
        releaseDate: "2025-01-01",
      }),
      makeParsedTitle({
        id: "movie-2",
        title: "Untracked Movie",
        releaseDate: "2025-01-02",
      }),
    ]);
    const userId = await createUser("testuser", "hash");
    await trackTitle("movie-1", userId);

    const results = await getRecentTitles(
      { daysBack: 0, excludeTracked: false },
      userId,
    );
    expect(results).toHaveLength(2);
  });

  it("ignores excludeTracked when no userId is provided", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", releaseDate: "2025-01-01" }),
      makeParsedTitle({
        id: "movie-2",
        title: "Movie 2",
        releaseDate: "2025-01-02",
      }),
    ]);
    const results = await getRecentTitles({
      daysBack: 0,
      excludeTracked: true,
    });
    expect(results).toHaveLength(2);
  });

  it("excludes titles with release dates in the future", async () => {
    const past = new Date();
    past.setDate(past.getDate() - 1);
    const future = new Date();
    future.setDate(future.getDate() + 365);
    await upsertTitles([
      makeParsedTitle({
        id: "movie-past",
        title: "Past Movie",
        releaseDate: past.toISOString().slice(0, 10),
      }),
      makeParsedTitle({
        id: "movie-future",
        title: "Future Movie",
        releaseDate: future.toISOString().slice(0, 10),
      }),
    ]);
    const results = await getRecentTitles({ daysBack: 0 });
    expect(results.some((r) => r.id === "movie-future")).toBe(false);
    expect(results.some((r) => r.id === "movie-past")).toBe(true);
  });

  it("returns is_tracked=false without userId", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", releaseDate: "2025-01-01" }),
    ]);
    const results = await getRecentTitles({ daysBack: 0 });
    expect(results[0].is_tracked).toBe(false);
  });

  it("returns correct is_tracked via LEFT JOIN when userId is provided", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-1",
        title: "Tracked",
        releaseDate: "2025-01-01",
      }),
      makeParsedTitle({
        id: "movie-2",
        title: "Untracked",
        releaseDate: "2025-01-02",
      }),
    ]);
    const userId = await createUser("testuser2", "hash");
    await trackTitle("movie-1", userId);

    const results = await getRecentTitles({ daysBack: 0 }, userId);
    const trackedResult = results.find((r) => r.id === "movie-1")!;
    const untrackedResult = results.find((r) => r.id === "movie-2")!;
    expect(trackedResult.is_tracked).toBe(true);
    expect(untrackedResult.is_tracked).toBe(false);
  });
});

describe("getGenres", () => {
  it("returns distinct genres sorted alphabetically", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", genres: ["Drama", "Action"] }),
      makeParsedTitle({ id: "movie-2", genres: ["Comedy", "Action"] }),
    ]);
    const genres = await getGenres();
    // "Action" is grouped into canonical "Action & Adventure"
    expect(genres).toEqual(["Action & Adventure", "Comedy", "Drama"]);
  });

  it("returns empty array when no titles exist", async () => {
    expect(await getGenres()).toEqual([]);
  });

  it("returns cached value on subsequent calls without upsert", async () => {
    await upsertTitles([makeParsedTitle({ id: "movie-1", genres: ["Drama"] })]);
    const first = await getGenres();
    // Cache is populated; result should be identical reference
    const second = await getGenres();
    expect(second).toBe(first);
  });

  it("reflects new genres after upsertTitles invalidates cache", async () => {
    await upsertTitles([makeParsedTitle({ id: "movie-1", genres: ["Drama"] })]);
    expect(await getGenres()).toEqual(["Drama"]);
    await upsertTitles([
      makeParsedTitle({ id: "movie-2", genres: ["Comedy"] }),
    ]);
    expect(await getGenres()).toEqual(["Comedy", "Drama"]);
  });
});

describe("getLanguages", () => {
  it("returns distinct languages sorted", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", originalLanguage: "ja" }),
      makeParsedTitle({ id: "movie-2", originalLanguage: "en" }),
      makeParsedTitle({ id: "movie-3", originalLanguage: "en" }),
    ]);
    const languages = await getLanguages();
    expect(languages).toEqual(["en", "ja"]);
  });

  it("excludes null languages", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", originalLanguage: null }),
      makeParsedTitle({ id: "movie-2", originalLanguage: "en" }),
    ]);
    const languages = await getLanguages();
    expect(languages).toEqual(["en"]);
  });

  it("returns cached value on subsequent calls without upsert", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", originalLanguage: "en" }),
    ]);
    const first = await getLanguages();
    const second = await getLanguages();
    expect(second).toBe(first);
  });

  it("reflects new languages after upsertTitles invalidates cache", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", originalLanguage: "en" }),
    ]);
    expect(await getLanguages()).toEqual(["en"]);
    await upsertTitles([
      makeParsedTitle({ id: "movie-2", originalLanguage: "ja" }),
    ]);
    expect(await getLanguages()).toEqual(["en", "ja"]);
  });
});

describe("searchLocalTitles", () => {
  it("finds titles by partial name match", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", title: "The Dark Knight" }),
      makeParsedTitle({ id: "movie-2", title: "Batman Begins" }),
    ]);
    const results = await searchLocalTitles("Dark");
    expect(results).toHaveLength(1);
    expect(results[0].title).toBe("The Dark Knight");
  });

  it("returns empty for no matches", async () => {
    await upsertTitles([makeParsedTitle()]);
    expect(await searchLocalTitles("NonExistent")).toHaveLength(0);
  });

  it("returns is_tracked=false without userId", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", title: "Test Movie" }),
    ]);
    const results = await searchLocalTitles("Test");
    expect(results[0].is_tracked).toBe(false);
  });

  it("returns correct is_tracked via LEFT JOIN when userId is provided", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", title: "Tracked Film" }),
      makeParsedTitle({ id: "movie-2", title: "Untracked Film" }),
    ]);
    const userId = await createUser("searchuser", "hash");
    await trackTitle("movie-1", userId);

    const results = await searchLocalTitles("Film", 50, userId);
    const trackedResult = results.find((r) => r.id === "movie-1")!;
    const untrackedResult = results.find((r) => r.id === "movie-2")!;
    expect(trackedResult.is_tracked).toBe(true);
    expect(untrackedResult.is_tracked).toBe(false);
  });
});

// ─── Tracking ───────────────────────────────────────────────────────────────

describe("tracking", () => {
  it("tracks and untracks a title", async () => {
    await upsertTitles([makeParsedTitle()]);
    const userId = await createUser("testuser", "hash");

    await trackTitle("movie-123", userId);
    let tracked = await getTrackedTitles(userId);
    expect(tracked).toHaveLength(1);
    expect(tracked[0].is_tracked).toBe(true);

    await untrackTitle("movie-123", userId);
    tracked = await getTrackedTitles(userId);
    expect(tracked).toHaveLength(0);
  });

  it("tracking is idempotent", async () => {
    await upsertTitles([makeParsedTitle()]);
    const userId = await createUser("testuser", "hash");

    await trackTitle("movie-123", userId);
    await trackTitle("movie-123", userId);
    expect(await getTrackedTitles(userId)).toHaveLength(1);
  });

  it("updates notes on re-track", async () => {
    await upsertTitles([makeParsedTitle()]);
    const userId = await createUser("testuser", "hash");

    await trackTitle("movie-123", userId, "first note");
    await trackTitle("movie-123", userId, "updated note");

    const tracked = await getTrackedTitles(userId);
    expect(tracked[0].notes).toBe("updated note");
  });

  it("getTrackedTitleIds returns set of tracked title IDs", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-1" }),
      makeParsedTitle({ id: "movie-2" }),
    ]);
    const userId = await createUser("testuser", "hash");

    await trackTitle("movie-1", userId);
    await trackTitle("movie-2", userId);

    const ids = await getTrackedTitleIds(userId);
    expect(ids).toBeInstanceOf(Set);
    expect(ids.size).toBe(2);
    expect(ids.has("movie-1")).toBe(true);
    expect(ids.has("movie-2")).toBe(true);
    expect(ids.has("movie-999")).toBe(false);
  });

  it("getTrackedTitleIds returns empty set for user with no tracked titles", async () => {
    const userId = await createUser("testuser", "hash");
    const ids = await getTrackedTitleIds(userId);
    expect(ids.size).toBe(0);
  });
});

// ─── Users ──────────────────────────────────────────────────────────────────

describe("users", () => {
  it("creates and retrieves a user by username", async () => {
    const userId = await createUser("alice", "hash123", "Alice");
    const user = await getUserByUsername("alice");

    expect(user).not.toBeNull();
    expect(user!.id).toBe(userId);
    expect(user!.username).toBe("alice");
    expect(user!.display_name).toBe("Alice");
    expect(user!.is_admin).toBe(0);
  });

  it("retrieves user by ID", async () => {
    const userId = await createUser("bob", "hash");
    const user = await getUserById(userId);
    expect(user).not.toBeNull();
    expect(user!.username).toBe("bob");
  });

  it("returns null for non-existent user", async () => {
    expect(await getUserByUsername("nonexistent")).toBeNull();
    expect(await getUserById("nonexistent")).toBeNull();
  });

  it("creates admin user", async () => {
    await createUser("admin", "hash", undefined, "local", undefined, true);
    const user = await getUserByUsername("admin");
    expect(user!.is_admin).toBe(1);
  });

  it("counts users", async () => {
    expect(await getUserCount()).toBe(0);
    await createUser("user1", "hash");
    await createUser("user2", "hash");
    expect(await getUserCount()).toBe(2);
  });

  it("updates only the credential and keeps the hash out of profile queries", async () => {
    const userId = await createUser("user", "oldhash");
    await updateUserPassword(userId, "newhash");
    expect(await getCredentialPasswordHash(userId)).toBe("newhash");
    expect(await getUserById(userId)).not.toHaveProperty("password_hash");
  });

  it("updates admin status", async () => {
    const userId = await createUser("user", "hash");
    await updateUserAdmin(userId, true);
    expect((await getUserById(userId))!.is_admin).toBe(1);

    await updateUserAdmin(userId, false);
    expect((await getUserById(userId))!.is_admin).toBe(0);
  });

  it("finds user by provider subject", async () => {
    await createUser("oidcuser", null, "OIDC User", "oidc", "subject-123");
    const user = await getUserByProviderSubject("oidc", "subject-123");
    expect(user).not.toBeNull();
    expect(user!.username).toBe("oidcuser");
  });
});

// ─── Sessions ───────────────────────────────────────────────────────────────

describe("sessions", () => {
  it("creates session and retrieves user", async () => {
    const userId = await createUser("sessionuser", "hash", "Session User");
    const token = await createSession(userId);

    const session = await getSessionWithUser(token);
    expect(session).not.toBeNull();
    expect(session!.id).toBe(userId);
    expect(session!.username).toBe("sessionuser");
  });

  it("returns null for invalid token", async () => {
    expect(await getSessionWithUser("invalid-token")).toBeNull();
  });

  it("deletes session", async () => {
    const userId = await createUser("user", "hash");
    const token = await createSession(userId);

    await deleteSession(token);
    expect(await getSessionWithUser(token)).toBeNull();
  });

  it("returns is_admin as boolean", async () => {
    const userId = await createUser(
      "admin",
      "hash",
      undefined,
      "local",
      undefined,
      true,
    );
    const token = await createSession(userId);
    const session = await getSessionWithUser(token);
    expect(session!.is_admin).toBe(true);
  });
});

// ─── Settings ───────────────────────────────────────────────────────────────

describe("settings", () => {
  it("get/set/delete settings", async () => {
    expect(await getSetting("key1")).toBeNull();

    await setSetting("key1", "value1");
    expect(await getSetting("key1")).toBe("value1");

    await setSetting("key1", "updated");
    expect(await getSetting("key1")).toBe("updated");

    await deleteSetting("key1");
    expect(await getSetting("key1")).toBeNull();
  });

  it("gets settings by prefix", async () => {
    await setSetting("oidc_issuer", "https://auth.example.com");
    await setSetting("oidc_client_id", "my-client");
    await setSetting("other_key", "other");

    const result = await getSettingsByPrefix("oidc_");
    expect(Object.keys(result)).toHaveLength(2);
    expect(result["oidc_issuer"]).toBe("https://auth.example.com");
    expect(result["oidc_client_id"]).toBe("my-client");
  });
});

// ─── OIDC Config ────────────────────────────────────────────────────────────

describe("OIDC config", () => {
  it("returns empty config when nothing set", async () => {
    const savedConfig = { ...CONFIG };
    CONFIG.OIDC_ISSUER_URL = "";
    CONFIG.OIDC_CLIENT_ID = "";
    CONFIG.OIDC_CLIENT_SECRET = "";
    CONFIG.OIDC_REDIRECT_URI = "";
    CONFIG.OIDC_ADMIN_CLAIM = "";
    CONFIG.OIDC_ADMIN_VALUE = "";

    const config = await getOidcConfig();
    expect(config.issuerUrl).toBe("");
    expect(await isOidcConfigured()).toBe(false);

    Object.assign(CONFIG, savedConfig);
  });

  it("prefers env vars over DB settings", async () => {
    const savedConfig = { ...CONFIG };
    CONFIG.OIDC_ISSUER_URL = "https://env.example.com";
    CONFIG.OIDC_CLIENT_ID = "env-client";
    CONFIG.OIDC_CLIENT_SECRET = "env-secret";

    await setSetting("oidc_issuer_url", "https://db.example.com");

    const config = await getOidcConfig();
    expect(config.issuerUrl).toBe("https://env.example.com");
    expect(await isOidcConfigured()).toBe(true);

    Object.assign(CONFIG, savedConfig);
  });

  it("falls back to DB settings", async () => {
    const savedConfig = { ...CONFIG };
    CONFIG.OIDC_ISSUER_URL = "";
    CONFIG.OIDC_CLIENT_ID = "";
    CONFIG.OIDC_CLIENT_SECRET = "";

    await setSetting("oidc_issuer_url", "https://db.example.com");
    await setSetting("oidc_client_id", "db-client");
    await setSetting("oidc_client_secret", "db-secret");

    const config = await getOidcConfig();
    expect(config.issuerUrl).toBe("https://db.example.com");
    expect(await isOidcConfigured()).toBe(true);

    Object.assign(CONFIG, savedConfig);
  });
});

// ─── Episodes ───────────────────────────────────────────────────────────────

describe("episodes", () => {
  it("upserts and deletes episodes", async () => {
    await upsertTitles([makeParsedTitle({ id: "tv-1", objectType: "SHOW" })]);

    const count = await upsertEpisodes([
      {
        title_id: "tv-1",
        season_number: 1,
        episode_number: 1,
        name: "Pilot",
        overview: null,
        air_date: "2024-01-01",
        still_path: null,
      },
      {
        title_id: "tv-1",
        season_number: 1,
        episode_number: 2,
        name: "Episode 2",
        overview: null,
        air_date: "2024-01-08",
        still_path: null,
      },
    ]);
    expect(count).toBe(2);

    await deleteEpisodesForTitle("tv-1");
    // After delete, no episodes should exist — verify via upsert working again without conflicts
    const count2 = await upsertEpisodes([
      {
        title_id: "tv-1",
        season_number: 1,
        episode_number: 1,
        name: "New Pilot",
        overview: null,
        air_date: "2024-01-01",
        still_path: null,
      },
    ]);
    expect(count2).toBe(1);
  });

  it("upserts episodes on conflict", async () => {
    await upsertTitles([makeParsedTitle({ id: "tv-1", objectType: "SHOW" })]);

    await upsertEpisodes([
      {
        title_id: "tv-1",
        season_number: 1,
        episode_number: 1,
        name: "Original",
        overview: null,
        air_date: "2024-01-01",
        still_path: null,
      },
    ]);
    await upsertEpisodes([
      {
        title_id: "tv-1",
        season_number: 1,
        episode_number: 1,
        name: "Updated",
        overview: null,
        air_date: "2024-01-01",
        still_path: null,
      },
    ]);

    const row = getRawDb()
      .prepare(
        "SELECT count(*) as cnt FROM episodes WHERE title_id = 'tv-1' AND season_number = 1 AND episode_number = 1",
      )
      .get() as { cnt: number };
    expect(row.cnt).toBe(1);

    // Also verify the upsert updated the name
    const ep = getRawDb()
      .prepare(
        "SELECT name FROM episodes WHERE title_id = 'tv-1' AND season_number = 1 AND episode_number = 1",
      )
      .get() as { name: string };
    expect(ep.name).toBe("Updated");
  });
});

// ─── Watched Episodes ───────────────────────────────────────────────────────

describe("watched episodes", () => {
  it("watches and unwatches an episode", async () => {
    await upsertTitles([makeParsedTitle({ id: "tv-1", objectType: "SHOW" })]);
    await upsertEpisodes([
      {
        title_id: "tv-1",
        season_number: 1,
        episode_number: 1,
        name: "Ep1",
        overview: null,
        air_date: "2024-01-01",
        still_path: null,
      },
    ]);
    const userId = await createUser("user", "hash");

    // Watch is idempotent
    await watchEpisode(1, userId);
    await watchEpisode(1, userId);

    // Unwatch
    await unwatchEpisode(1, userId);
    // Should not throw
    await unwatchEpisode(1, userId);
  });

  it("bulk watch and unwatch", async () => {
    await upsertTitles([makeParsedTitle({ id: "tv-1", objectType: "SHOW" })]);
    await upsertEpisodes([
      {
        title_id: "tv-1",
        season_number: 1,
        episode_number: 1,
        name: "Ep1",
        overview: null,
        air_date: "2024-01-01",
        still_path: null,
      },
      {
        title_id: "tv-1",
        season_number: 1,
        episode_number: 2,
        name: "Ep2",
        overview: null,
        air_date: "2024-01-08",
        still_path: null,
      },
    ]);
    const userId = await createUser("user", "hash");

    await watchEpisodesBulk([1, 2], userId);
    await unwatchEpisodesBulk([1, 2], userId);
    // Should not throw
  });
});

// ─── Providers ──────────────────────────────────────────────────────────────

describe("getProviders", () => {
  it("returns providers sorted by name", async () => {
    await upsertTitles([
      makeParsedTitle({
        offers: [
          makeParsedOffer({ providerId: 337, providerName: "Disney Plus" }),
          makeParsedOffer({ providerId: 8, providerName: "Netflix" }),
        ],
      }),
    ]);
    const providers = await getProviders();
    expect(providers).toHaveLength(2);
    expect(providers[0].name).toBe("Disney Plus");
    expect(providers[1].name).toBe("Netflix");
  });

  it("returns providers directly from the DB without runtime dedup", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-dedup-1",
        offers: [
          makeParsedOffer({
            titleId: "movie-dedup-1",
            providerId: 9,
            providerName: "Amazon Prime Video",
            providerTechnicalName: "amazon_prime_video",
          }),
          makeParsedOffer({
            titleId: "movie-dedup-1",
            providerId: 384,
            providerName: "HBO Max",
            providerTechnicalName: "hbo_max",
          }),
        ],
      }),
    ]);

    const results = await getProviders();
    const ids = results.map((p) => p.id);
    expect(ids).toContain(9);
    expect(ids).toContain(384);
    expect(ids.filter((id) => id === 9)).toHaveLength(1);
    expect(ids.filter((id) => id === 384)).toHaveLength(1);
  });
});

// ─── Notifier JSON.parse error handling ─────────────────────────────────────

describe("notifier config parsing", () => {
  async function createTestUser() {
    return await createUser("testuser", "hash123");
  }

  function corruptNotifierConfig(notifierId: string) {
    const raw = getRawDb();
    raw
      .prepare("UPDATE notifiers SET config = '{invalid json' WHERE id = ?")
      .run(notifierId);
  }

  it("getNotifiersByUser returns empty config for corrupted JSON", async () => {
    const userId = await createTestUser();
    const id = await createNotifier(
      userId,
      "email",
      "Test",
      { url: "http://example.com" },
      "09:00",
      "UTC",
    );
    corruptNotifierConfig(id);

    const notifiers = await getNotifiersByUser(userId);
    expect(notifiers).toHaveLength(1);
    expect(notifiers[0].config).toEqual({});
  });

  it("getNotifierById returns empty config for corrupted JSON", async () => {
    const userId = await createTestUser();
    const id = await createNotifier(
      userId,
      "email",
      "Test",
      { url: "http://example.com" },
      "09:00",
      "UTC",
    );
    corruptNotifierConfig(id);

    const notifier = await getNotifierById(id, userId);
    expect(notifier).not.toBeNull();
    expect(notifier!.config).toEqual({});
  });

  it("getDueNotifiers returns empty config for corrupted JSON", async () => {
    const userId = await createTestUser();
    const id = await createNotifier(
      userId,
      "email",
      "Test",
      { url: "http://example.com" },
      "09:00",
      "UTC",
    );
    corruptNotifierConfig(id);

    const timesByTimezone = new Map([
      ["UTC", { time: "09:00", date: "2026-03-15", dayOfWeek: 0 }],
    ]);
    const due = await getDueNotifiers(timesByTimezone);
    expect(due).toHaveLength(1);
    expect(due[0].config).toEqual({});
  });

  it("getNotifiersByUser parses valid config correctly", async () => {
    const userId = await createTestUser();
    await createNotifier(
      userId,
      "email",
      "Test",
      { url: "http://example.com" },
      "09:00",
      "UTC",
    );

    const notifiers = await getNotifiersByUser(userId);
    expect(notifiers).toHaveLength(1);
    expect(notifiers[0].config).toEqual({ url: "http://example.com" });
  });
});

describe("quiet hours filtering in getDueNotifiers", () => {
  let quietUserId: string;
  beforeEach(async () => {
    quietUserId = await createUser("quietuser", "hash");
  });

  it("skips a notifier when current time is inside the quiet window", async () => {
    await createNotifier(
      quietUserId,
      "discord",
      "Night",
      { webhookUrl: "https://x.com" },
      "01:00",
      "UTC",
      null,
      null,
      true,
      {
        quietHoursStart: "23:00",
        quietHoursEnd: "07:00",
      },
    );

    const due = await getDueNotifiers(
      new Map([["UTC", { time: "01:00", date: "2026-05-01", dayOfWeek: 4 }]]),
    );
    expect(due).toHaveLength(0);
  });

  it("does not skip when current time is outside the quiet window", async () => {
    await createNotifier(
      quietUserId,
      "discord",
      "Day",
      { webhookUrl: "https://x.com" },
      "09:00",
      "UTC",
      null,
      null,
      true,
      {
        quietHoursStart: "23:00",
        quietHoursEnd: "07:00",
      },
    );

    const due = await getDueNotifiers(
      new Map([["UTC", { time: "09:00", date: "2026-05-01", dayOfWeek: 4 }]]),
    );
    expect(due).toHaveLength(1);
  });

  it("skips only on matching quiet_hours_days", async () => {
    // Quiet Mon–Fri (1-5), current day is Sunday (0) — should NOT be skipped
    await createNotifier(
      quietUserId,
      "discord",
      "Weekday",
      { webhookUrl: "https://x.com" },
      "01:00",
      "UTC",
      null,
      null,
      true,
      {
        quietHoursStart: "00:00",
        quietHoursEnd: "06:00",
        quietHoursDays: "1,2,3,4,5",
      },
    );

    const due = await getDueNotifiers(
      new Map([["UTC", { time: "01:00", date: "2026-05-03", dayOfWeek: 0 }]]),
    );
    expect(due).toHaveLength(1);
  });

  it("skips when current day matches quiet_hours_days and inside window", async () => {
    // Quiet Mon–Fri, current day is Monday (1), inside window
    await createNotifier(
      quietUserId,
      "discord",
      "Work",
      { webhookUrl: "https://x.com" },
      "01:00",
      "UTC",
      null,
      null,
      true,
      {
        quietHoursStart: "00:00",
        quietHoursEnd: "06:00",
        quietHoursDays: "1,2,3,4,5",
      },
    );

    const due = await getDueNotifiers(
      new Map([["UTC", { time: "01:00", date: "2026-05-04", dayOfWeek: 1 }]]),
    );
    expect(due).toHaveLength(0);
  });
});
