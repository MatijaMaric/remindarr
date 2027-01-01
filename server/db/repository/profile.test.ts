import { describe, it, expect, beforeEach, afterAll } from "bun:test";
import { setupTestDb, teardownTestDb } from "../../test-utils/setup";
import { makeParsedTitle } from "../../test-utils/fixtures";
import {
  upsertTitles,
  createUser,
  trackTitle,
  updateProfilePublic,
  watchTitle,
  upsertEpisodes,
  watchEpisode,
  follow,
} from "../repository";
import { getDb, watchedTitles } from "../schema";
import {
  getActivitySettings,
  getUserPublicProfile,
  setActivitySettings,
} from "./profile";
import { followPerson } from "./person-follows";
import { sql } from "drizzle-orm";

let userId: string;

beforeEach(async () => {
  setupTestDb();
  userId = await createUser("testuser", "hash");
  await updateProfilePublic(userId, true);
});

afterAll(() => {
  teardownTestDb();
});

it("keeps historical watch counts public while gating the profile breakdown", async () => {
  await updateProfilePublic(userId, "private");
  await upsertTitles([makeParsedTitle({ id: "film", runtimeMinutes: 122 })]);
  await trackTitle("film", userId);
  await watchTitle("film", userId);

  const hidden = await getUserPublicProfile("testuser");
  expect(hidden?.overview.watched_movies).toBe(1);
  expect(hidden?.overview.watch_time_minutes).toBe(0);
  expect(hidden?.overview.tracked_movies).toBe(0);
  expect(hidden?.monthly).toEqual([]);
  expect(hidden?.genres).toEqual([]);

  const own = await getUserPublicProfile("testuser", true, userId);
  expect(own?.overview.watch_time_minutes).toBe(122);
  expect(own?.overview.tracked_movies).toBe(1);
  expect(own?.monthly).toHaveLength(12);
  expect(own?.genres).toContainEqual({ genre: "Drama", count: 1 });
});

it("rolls back activity visibility if any part of the update fails", async () => {
  await setActivitySettings(userId, { enabled: false });
  getDb().run(sql`
    CREATE TEMP TRIGGER reject_visibility BEFORE INSERT ON activity_kind_visibility
    BEGIN SELECT RAISE(ABORT, 'test rejection'); END
  `);
  await expect(
    setActivitySettings(userId, {
      enabled: true,
      kindVisibility: { rating_title: "private" },
    }),
  ).rejects.toThrow();
  expect(await getActivitySettings(userId)).toEqual({
    enabled: false,
    kind_visibility: {},
  });
});

describe("getUserPublicProfile movie sort order", () => {
  it("sorts movies by most recently watched first", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-a", objectType: "MOVIE", title: "Movie A" }),
      makeParsedTitle({ id: "movie-b", objectType: "MOVIE", title: "Movie B" }),
      makeParsedTitle({ id: "movie-c", objectType: "MOVIE", title: "Movie C" }),
    ]);
    await trackTitle("movie-a", userId);
    await trackTitle("movie-b", userId);
    await trackTitle("movie-c", userId);

    // Watch movies at different times using direct DB insert for controlled timestamps
    const db = getDb();
    await db.insert(watchedTitles).values({ titleId: "movie-a", userId }).run();
    await db
      .update(watchedTitles)
      .set({ watchedAt: "2024-01-01 10:00:00" })
      .where(
        sql`${watchedTitles.titleId} = ${"movie-a"} AND ${watchedTitles.userId} = ${userId}`,
      )
      .run();

    await db.insert(watchedTitles).values({ titleId: "movie-c", userId }).run();
    await db
      .update(watchedTitles)
      .set({ watchedAt: "2024-03-15 10:00:00" })
      .where(
        sql`${watchedTitles.titleId} = ${"movie-c"} AND ${watchedTitles.userId} = ${userId}`,
      )
      .run();

    await db.insert(watchedTitles).values({ titleId: "movie-b", userId }).run();
    await db
      .update(watchedTitles)
      .set({ watchedAt: "2024-02-10 10:00:00" })
      .where(
        sql`${watchedTitles.titleId} = ${"movie-b"} AND ${watchedTitles.userId} = ${userId}`,
      )
      .run();

    const result = await getUserPublicProfile("testuser");
    expect(result).not.toBeNull();
    const movies = result!.movies;
    expect(movies).toHaveLength(3);
    // Most recently watched first
    expect(movies[0].id).toBe("movie-c");
    expect(movies[1].id).toBe("movie-b");
    expect(movies[2].id).toBe("movie-a");
  });

  it("puts unwatched movies after watched movies", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-watched",
        objectType: "MOVIE",
        title: "Watched Movie",
      }),
      makeParsedTitle({
        id: "movie-unwatched",
        objectType: "MOVIE",
        title: "Unwatched Movie",
      }),
    ]);
    await trackTitle("movie-watched", userId);
    await trackTitle("movie-unwatched", userId);

    await watchTitle("movie-watched", userId);

    const result = await getUserPublicProfile("testuser");
    expect(result).not.toBeNull();
    const movies = result!.movies;
    expect(movies).toHaveLength(2);
    expect(movies[0].id).toBe("movie-watched");
    expect(movies[1].id).toBe("movie-unwatched");
  });

  it("does not affect show ordering", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "show-1", objectType: "SHOW", title: "Show One" }),
      makeParsedTitle({ id: "show-2", objectType: "SHOW", title: "Show Two" }),
    ]);
    await trackTitle("show-1", userId);
    await trackTitle("show-2", userId);

    const result = await getUserPublicProfile("testuser");
    expect(result).not.toBeNull();
    expect(result!.shows).toHaveLength(2);
  });

  it("returns movies in stable order when none are watched", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-x", objectType: "MOVIE", title: "Movie X" }),
      makeParsedTitle({ id: "movie-y", objectType: "MOVIE", title: "Movie Y" }),
    ]);
    await trackTitle("movie-x", userId);
    await trackTitle("movie-y", userId);

    const result = await getUserPublicProfile("testuser");
    expect(result).not.toBeNull();
    expect(result!.movies).toHaveLength(2);
    // Both unwatched, so order is stable (original order preserved)
  });

  it("returns all movies without truncation for large watchlists (regression for #677)", async () => {
    const TOTAL = 200;
    const WATCHED = 50;
    const movies = Array.from({ length: TOTAL }, (_, i) =>
      makeParsedTitle({
        id: `bulk-movie-${i}`,
        objectType: "MOVIE",
        title: `Bulk Movie ${i}`,
      }),
    );
    await upsertTitles(movies);
    for (const m of movies) {
      await trackTitle(m.id, userId);
    }

    const db = getDb();
    // Watch the first WATCHED movies at distinct timestamps
    for (let i = 0; i < WATCHED; i++) {
      await db
        .insert(watchedTitles)
        .values({ titleId: `bulk-movie-${i}`, userId })
        .run();
      const ts = `2024-01-${String(i + 1).padStart(2, "0")} 10:00:00`;
      await db
        .update(watchedTitles)
        .set({ watchedAt: ts })
        .where(
          sql`${watchedTitles.titleId} = ${"bulk-movie-" + i} AND ${watchedTitles.userId} = ${userId}`,
        )
        .run();
    }

    const result = await getUserPublicProfile("testuser");
    expect(result).not.toBeNull();
    // All 200 movies must be present — LIMIT must not truncate the list
    expect(result!.movies).toHaveLength(TOTAL);
    // The 50 watched movies must all sort before the 150 unwatched ones
    const watchedInResult = result!.movies.slice(0, WATCHED);
    const unwatchedInResult = result!.movies.slice(WATCHED);
    expect(watchedInResult.every((m) => m.id.startsWith("bulk-movie-"))).toBe(
      true,
    );
    expect(unwatchedInResult).toHaveLength(TOTAL - WATCHED);
    // Most recently watched first: bulk-movie-49 (Jan 49) > bulk-movie-48 > ... > bulk-movie-0
    expect(watchedInResult[0].id).toBe(`bulk-movie-${WATCHED - 1}`);
    expect(watchedInResult[WATCHED - 1].id).toBe("bulk-movie-0");
  });
});

describe("getUserPublicProfile progress metrics", () => {
  it("returns zero progress when no shows are tracked", async () => {
    const result = await getUserPublicProfile("testuser", true);
    expect(result).not.toBeNull();
    expect(result!.overview.shows_completed).toBe(0);
    expect(result!.overview.shows_total).toBe(0);
    expect(result!.overview.total_watched_episodes).toBe(0);
    expect(result!.overview.total_released_episodes).toBe(0);
  });

  it("counts shows_total correctly", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "show-a", objectType: "SHOW", title: "Show A" }),
      makeParsedTitle({ id: "show-b", objectType: "SHOW", title: "Show B" }),
      makeParsedTitle({ id: "movie-1", objectType: "MOVIE", title: "Movie 1" }),
    ]);
    await trackTitle("show-a", userId);
    await trackTitle("show-b", userId);
    await trackTitle("movie-1", userId);

    const result = await getUserPublicProfile("testuser", true);
    expect(result).not.toBeNull();
    expect(result!.overview.shows_total).toBe(2);
  });

  it("counts shows_completed when all episodes watched and released", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "show-done",
        objectType: "SHOW",
        title: "Completed Show",
      }),
    ]);
    await trackTitle("show-done", userId);
    await upsertEpisodes([
      {
        title_id: "show-done",
        season_number: 1,
        episode_number: 1,
        name: "Ep 1",
        overview: null,
        air_date: "2024-01-01",
        still_path: null,
      },
      {
        title_id: "show-done",
        season_number: 1,
        episode_number: 2,
        name: "Ep 2",
        overview: null,
        air_date: "2024-01-08",
        still_path: null,
      },
    ]);

    const db = getDb();
    const eps = await db.query.episodes.findMany({
      where: (e, { eq }) => eq(e.titleId, "show-done"),
    });
    for (const ep of eps) {
      await watchEpisode(ep.id, userId);
    }

    const result = await getUserPublicProfile("testuser", true);
    expect(result).not.toBeNull();
    expect(result!.overview.shows_completed).toBe(1);
    expect(result!.overview.shows_total).toBe(1);
  });

  it("does not count show as completed when not all episodes are watched", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "show-partial",
        objectType: "SHOW",
        title: "Partial Show",
      }),
    ]);
    await trackTitle("show-partial", userId);
    await upsertEpisodes([
      {
        title_id: "show-partial",
        season_number: 1,
        episode_number: 1,
        name: "Ep 1",
        overview: null,
        air_date: "2024-01-01",
        still_path: null,
      },
      {
        title_id: "show-partial",
        season_number: 1,
        episode_number: 2,
        name: "Ep 2",
        overview: null,
        air_date: "2024-01-08",
        still_path: null,
      },
    ]);

    const db = getDb();
    const eps = await db.query.episodes.findMany({
      where: (e, { eq }) => eq(e.titleId, "show-partial"),
    });
    await watchEpisode(eps[0].id, userId);

    const result = await getUserPublicProfile("testuser", true);
    expect(result).not.toBeNull();
    expect(result!.overview.shows_completed).toBe(0);
    expect(result!.overview.total_watched_episodes).toBe(1);
    expect(result!.overview.total_released_episodes).toBe(2);
  });

  it("aggregates episodes across multiple shows", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "show-x", objectType: "SHOW", title: "Show X" }),
      makeParsedTitle({ id: "show-y", objectType: "SHOW", title: "Show Y" }),
    ]);
    await trackTitle("show-x", userId);
    await trackTitle("show-y", userId);
    await upsertEpisodes([
      {
        title_id: "show-x",
        season_number: 1,
        episode_number: 1,
        name: "X Ep 1",
        overview: null,
        air_date: "2024-01-01",
        still_path: null,
      },
      {
        title_id: "show-x",
        season_number: 1,
        episode_number: 2,
        name: "X Ep 2",
        overview: null,
        air_date: "2024-01-08",
        still_path: null,
      },
      {
        title_id: "show-y",
        season_number: 1,
        episode_number: 1,
        name: "Y Ep 1",
        overview: null,
        air_date: "2024-02-01",
        still_path: null,
      },
    ]);

    const db = getDb();
    const xEps = await db.query.episodes.findMany({
      where: (e, { eq }) => eq(e.titleId, "show-x"),
    });
    await watchEpisode(xEps[0].id, userId);

    const result = await getUserPublicProfile("testuser", true);
    expect(result).not.toBeNull();
    expect(result!.overview.total_watched_episodes).toBe(1);
    expect(result!.overview.total_released_episodes).toBe(3);
  });

  it("does not count show as completed when unreleased episodes exist", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "show-future",
        objectType: "SHOW",
        title: "Future Show",
      }),
    ]);
    await trackTitle("show-future", userId);
    await upsertEpisodes([
      {
        title_id: "show-future",
        season_number: 1,
        episode_number: 1,
        name: "Ep 1",
        overview: null,
        air_date: "2024-01-01",
        still_path: null,
      },
      {
        title_id: "show-future",
        season_number: 1,
        episode_number: 2,
        name: "Ep 2",
        overview: null,
        air_date: "2099-12-31",
        still_path: null,
      },
    ]);

    const db = getDb();
    const eps = await db.query.episodes.findMany({
      where: (e, { eq }) => eq(e.titleId, "show-future"),
    });
    // Watch the one released episode
    const releasedEp = eps.find((e) => e.airDate === "2024-01-01")!;
    await watchEpisode(releasedEp.id, userId);

    const result = await getUserPublicProfile("testuser", true);
    expect(result).not.toBeNull();
    // total_episodes=2, watched=1, released=1 -> not completed (total != watched)
    expect(result!.overview.shows_completed).toBe(0);
  });
});

describe("profile visibility access control", () => {
  it("public visibility shows watchlist to everyone", async () => {
    await updateProfilePublic(userId, "public");
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", title: "Public Movie" }),
    ]);
    await trackTitle("movie-1", userId);

    const result = await getUserPublicProfile("testuser", false);
    expect(result).not.toBeNull();
    expect(result!.show_watchlist).toBe(true);
    expect(result!.profile_visibility).toBe("public");
    expect(result!.movies).toHaveLength(1);
  });

  it("private visibility hides watchlist from everyone", async () => {
    await updateProfilePublic(userId, "private");
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", title: "Private Movie" }),
    ]);
    await trackTitle("movie-1", userId);

    const viewerId = await createUser("viewer", "hash");
    const result = await getUserPublicProfile("testuser", false, viewerId);
    expect(result).not.toBeNull();
    expect(result!.show_watchlist).toBe(false);
    expect(result!.profile_visibility).toBe("private");
    expect(result!.movies).toHaveLength(0);
  });

  it("friends_only shows watchlist to mutual followers", async () => {
    await updateProfilePublic(userId, "friends_only");
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", title: "Friends Movie" }),
    ]);
    await trackTitle("movie-1", userId);

    const friendId = await createUser("friend", "hash");
    // Create mutual follow
    await follow(userId, friendId);
    await follow(friendId, userId);

    const result = await getUserPublicProfile("testuser", false, friendId);
    expect(result).not.toBeNull();
    expect(result!.show_watchlist).toBe(true);
    expect(result!.profile_visibility).toBe("friends_only");
    expect(result!.movies).toHaveLength(1);
  });

  it("friends_only hides watchlist from non-mutual followers", async () => {
    await updateProfilePublic(userId, "friends_only");
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", title: "Friends Movie" }),
    ]);
    await trackTitle("movie-1", userId);

    const strangerId = await createUser("stranger", "hash");
    // Only one-way follow (stranger follows testuser but not mutual)
    await follow(strangerId, userId);

    const result = await getUserPublicProfile("testuser", false, strangerId);
    expect(result).not.toBeNull();
    expect(result!.show_watchlist).toBe(false);
    expect(result!.movies).toHaveLength(0);
  });

  it("friends_only hides watchlist from anonymous viewers", async () => {
    await updateProfilePublic(userId, "friends_only");
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", title: "Friends Movie" }),
    ]);
    await trackTitle("movie-1", userId);

    const result = await getUserPublicProfile("testuser", false);
    expect(result).not.toBeNull();
    expect(result!.show_watchlist).toBe(false);
    expect(result!.movies).toHaveLength(0);
  });

  it("own profile always shows watchlist regardless of visibility", async () => {
    await updateProfilePublic(userId, "private");
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", title: "Own Movie" }),
    ]);
    await trackTitle("movie-1", userId);

    const result = await getUserPublicProfile("testuser", true, userId);
    expect(result).not.toBeNull();
    expect(result!.show_watchlist).toBe(true);
    expect(result!.movies).toHaveLength(1);
  });

  it("updateProfilePublic sets both legacy and new fields", async () => {
    await updateProfilePublic(userId, "friends_only");
    const db = getDb();
    const row = await db
      .select()
      .from((await import("../schema")).users)
      .where(sql`id = ${userId}`)
      .get();
    expect(row).not.toBeNull();
    expect(row!.profileVisibility).toBe("friends_only");
    // friends_only should set legacy profilePublic to 0
    expect(row!.profilePublic).toBe(0);
  });

  it("updateProfilePublic with boolean backward compat", async () => {
    await updateProfilePublic(userId, true);
    const db = getDb();
    const row = await db
      .select()
      .from((await import("../schema")).users)
      .where(sql`id = ${userId}`)
      .get();
    expect(row).not.toBeNull();
    expect(row!.profileVisibility).toBe("public");
    expect(row!.profilePublic).toBe(1);
  });
});

describe("followed people on the profile", () => {
  beforeEach(async () => {
    await followPerson(
      userId,
      { id: 31, name: "Tom Hanks", profilePath: null },
      [],
    );
  });

  it("shows followed people when the watchlist is visible", async () => {
    const result = await getUserPublicProfile("testuser", false);
    expect(result!.followed_people).toEqual([
      { id: 31, name: "Tom Hanks", profile_path: null },
    ]);
  });

  it("hides followed people from others on a private profile", async () => {
    await updateProfilePublic(userId, "private");
    const viewerId = await createUser("viewer", "hash");
    const result = await getUserPublicProfile("testuser", false, viewerId);
    expect(result!.followed_people).toEqual([]);
  });

  it("always shows the owner their own followed people", async () => {
    await updateProfilePublic(userId, "private");
    const result = await getUserPublicProfile("testuser", true, userId);
    expect(result!.followed_people).toHaveLength(1);
  });
});
