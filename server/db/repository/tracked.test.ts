import { SQLITE_BATCH_ROWS } from "./sqlite";
import { describe, it, expect, beforeEach, afterAll } from "bun:test";
import { setupTestDb, teardownTestDb } from "../../test-utils/setup";
import { makeParsedTitle } from "../../test-utils/fixtures";
import {
  upsertTitles,
  createUser,
  trackTitle,
  upsertEpisodes,
  watchEpisode,
  watchEpisodesBulk,
  updateTrackedStatus,
  updateNotificationMode,
  watchTitle,
} from "../repository";
import {
  getTrackedTitles,
  getPublicTrackedTitles,
  getPublicTrackedTitleIds,
  updateTrackedVisibility,
  getReleasedUnwatchedTrackedMovies,
  getUpcomingTrackedMoviesOpen,
  getTrackedStatusForIds,
  getTrackedTitleIds,
  getUsersTrackingTitles,
  untrackTitlesBulk,
  updateTrackedStatusBulk,
  updateNotificationModeBulk,
  trackTitlesBulk,
  trackTitleFromIntegration,
  MAX_TRACKED_LOAD,
} from "./tracked";
import { getDb, tracked } from "../schema";
import { and, eq } from "drizzle-orm";
import { getWatchedTitleIds, watchTitlesBulk } from "./watched-titles";
import { getRawDb } from "../bun-db";

let userId: string;

beforeEach(async () => {
  setupTestDb();
  userId = await createUser("testuser", "hash");
});

afterAll(() => {
  teardownTestDb();
});

describe("trackTitleFromIntegration", () => {
  it("enables release reminders for new titles without overwriting existing tracking", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-jellyfin-new",
        objectType: "MOVIE",
      }),
      makeParsedTitle({
        id: "movie-jellyfin-existing",
        objectType: "MOVIE",
      }),
    ]);
    await trackTitleFromIntegration("movie-jellyfin-new", userId, true);
    await trackTitle("movie-jellyfin-existing", userId, "keep this note");
    await getDb()
      .update(tracked)
      .set({ remindOnRelease: 0 })
      .where(
        and(
          eq(tracked.titleId, "movie-jellyfin-existing"),
          eq(tracked.userId, userId),
        ),
      )
      .run();

    await trackTitleFromIntegration("movie-jellyfin-existing", userId, true);
    const rows = await getDb()
      .select({
        titleId: tracked.titleId,
        remindOnRelease: tracked.remindOnRelease,
        notes: tracked.notes,
      })
      .from(tracked)
      .all();
    expect(rows.find((row) => row.titleId === "movie-jellyfin-new")).toEqual({
      titleId: "movie-jellyfin-new",
      remindOnRelease: 1,
      notes: null,
    });
    expect(
      rows.find((row) => row.titleId === "movie-jellyfin-existing"),
    ).toEqual({
      titleId: "movie-jellyfin-existing",
      remindOnRelease: 0,
      notes: "keep this note",
    });
  });
});

// Helper: insert episodes for a title and return their DB ids
async function insertEpisodes(
  titleId: string,
  eps: { season: number; episode: number; airDate: string | null }[],
): Promise<number[]> {
  await upsertEpisodes(
    eps.map((e) => ({
      title_id: titleId,
      season_number: e.season,
      episode_number: e.episode,
      name: `S${e.season}E${e.episode}`,
      overview: null,
      air_date: e.airDate,
      still_path: null,
    })),
  );

  // Retrieve inserted episode ids
  const db = getRawDb();
  const rows = db
    .prepare(
      `SELECT id, season_number, episode_number FROM episodes WHERE title_id = ? ORDER BY season_number, episode_number`,
    )
    .all(titleId) as {
    id: number;
    season_number: number;
    episode_number: number;
  }[];
  return rows.map((r) => r.id);
}

async function setTrackedAt(titleId: string, at: string) {
  await getDb()
    .update(tracked)
    .set({ trackedAt: at })
    .where(and(eq(tracked.titleId, titleId), eq(tracked.userId, userId)))
    .run();
}

describe("getTrackedTitles show_status", () => {
  it("returns 'completed' when all episodes released and watched", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "show-1",
        objectType: "SHOW",
        title: "Completed Show",
      }),
    ]);
    await trackTitle("show-1", userId);

    // All episodes have past air dates
    const epIds = await insertEpisodes("show-1", [
      { season: 1, episode: 1, airDate: "2020-01-01" },
      { season: 1, episode: 2, airDate: "2020-01-08" },
      { season: 1, episode: 3, airDate: "2020-01-15" },
    ]);

    // Watch all episodes
    await watchEpisodesBulk(epIds, userId);

    const titles = await getTrackedTitles(userId);
    const show = titles.find((t) => t.id === "show-1");
    expect(show).toBeDefined();
    expect(show!.show_status).toBe("completed");
    expect(show!.released_episodes_count).toBe(3);
    expect(show!.latest_released_air_date).toBe("2020-01-15");
    expect(show!.next_episode_air_date).toBeNull();
  });

  it("returns 'caught_up' when all released episodes watched but more coming", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "show-2",
        objectType: "SHOW",
        title: "Caught Up Show",
      }),
    ]);
    await trackTitle("show-2", userId);

    // 2 released episodes + 1 future episode
    const epIds = await insertEpisodes("show-2", [
      { season: 1, episode: 1, airDate: "2020-01-01" },
      { season: 1, episode: 2, airDate: "2020-01-08" },
      { season: 1, episode: 3, airDate: "2099-12-31" },
    ]);

    // Watch only the released ones
    await watchEpisodesBulk([epIds[0], epIds[1]], userId);

    const titles = await getTrackedTitles(userId);
    const show = titles.find((t) => t.id === "show-2");
    expect(show).toBeDefined();
    expect(show!.show_status).toBe("caught_up");
    expect(show!.released_episodes_count).toBe(2);
    expect(show!.total_episodes).toBe(3);
    expect(show!.watched_episodes_count).toBe(2);
    expect(show!.next_episode_air_date).toBe("2099-12-31");
  });

  it("returns 'watching' when released episodes exist but not all watched", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "show-3",
        objectType: "SHOW",
        title: "Watching Show",
      }),
    ]);
    await trackTitle("show-3", userId);

    const epIds = await insertEpisodes("show-3", [
      { season: 1, episode: 1, airDate: "2020-01-01" },
      { season: 1, episode: 2, airDate: "2020-01-08" },
      { season: 1, episode: 3, airDate: "2020-01-15" },
    ]);

    // Watch only the first episode
    await watchEpisode(epIds[0], userId);

    const titles = await getTrackedTitles(userId);
    const show = titles.find((t) => t.id === "show-3");
    expect(show).toBeDefined();
    expect(show!.show_status).toBe("watching");
    expect(show!.released_episodes_count).toBe(3);
    expect(show!.watched_episodes_count).toBe(1);
  });

  it("returns 'not_started' when episodes released but none watched", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "show-4",
        objectType: "SHOW",
        title: "Not Started Show",
      }),
    ]);
    await trackTitle("show-4", userId);

    await insertEpisodes("show-4", [
      { season: 1, episode: 1, airDate: "2020-01-01" },
      { season: 1, episode: 2, airDate: "2020-01-08" },
    ]);

    const titles = await getTrackedTitles(userId);
    const show = titles.find((t) => t.id === "show-4");
    expect(show).toBeDefined();
    expect(show!.show_status).toBe("not_started");
    expect(show!.released_episodes_count).toBe(2);
    expect(show!.watched_episodes_count).toBe(0);
  });

  it("returns 'unreleased' when no episodes have been released yet", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "show-5",
        objectType: "SHOW",
        title: "Unreleased Show",
      }),
    ]);
    await trackTitle("show-5", userId);

    // All episodes in the future
    await insertEpisodes("show-5", [
      { season: 1, episode: 1, airDate: "2099-01-01" },
      { season: 1, episode: 2, airDate: "2099-01-08" },
    ]);

    const titles = await getTrackedTitles(userId);
    const show = titles.find((t) => t.id === "show-5");
    expect(show).toBeDefined();
    expect(show!.show_status).toBe("unreleased");
    expect(show!.released_episodes_count).toBe(0);
    expect(show!.next_episode_air_date).toBe("2099-01-01");
  });

  it("returns null show_status for movies", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-1",
        objectType: "MOVIE",
        title: "Test Movie",
      }),
    ]);
    await trackTitle("movie-1", userId);

    const titles = await getTrackedTitles(userId);
    const movie = titles.find((t) => t.id === "movie-1");
    expect(movie).toBeDefined();
    expect(movie!.show_status).toBeNull();
    expect(movie!.released_episodes_count).toBe(0);
  });

  it("returns 'unreleased' for show with no episodes at all", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "show-6",
        objectType: "SHOW",
        title: "Empty Show",
      }),
    ]);
    await trackTitle("show-6", userId);

    const titles = await getTrackedTitles(userId);
    const show = titles.find((t) => t.id === "show-6");
    expect(show).toBeDefined();
    expect(show!.show_status).toBe("unreleased");
    expect(show!.released_episodes_count).toBe(0);
    expect(show!.total_episodes).toBe(0);
  });
});

describe("getTrackedTitles soft cap", () => {
  // Seed 5 tracked titles with distinct tracked_at values (cap-1 oldest .. cap-5 newest)
  async function seedFiveTracked() {
    const ids = ["cap-1", "cap-2", "cap-3", "cap-4", "cap-5"];
    await upsertTitles(
      ids.map((id) =>
        makeParsedTitle({ id, objectType: "MOVIE", title: `Cap ${id}` }),
      ),
    );
    const db = getRawDb();
    for (const [i, id] of ids.entries()) {
      await trackTitle(id, userId);
      db.prepare(
        `UPDATE tracked SET tracked_at = ? WHERE title_id = ? AND user_id = ?`,
      ).run(`2024-01-0${i + 1} 00:00:00`, id, userId);
    }
    return ids;
  }

  it("returns at most opts.limit rows, keeping the most recently tracked", async () => {
    await seedFiveTracked();

    const results = await getTrackedTitles(userId, { limit: 3 });
    expect(results).toHaveLength(3);
    expect(results.map((r) => r.id)).toEqual(["cap-5", "cap-4", "cap-3"]);
  });

  it("returns all rows by default when under MAX_TRACKED_LOAD", async () => {
    await seedFiveTracked();

    const results = await getTrackedTitles(userId);
    expect(MAX_TRACKED_LOAD).toBeGreaterThan(5);
    expect(results).toHaveLength(5);
    expect(results.map((r) => r.id)).toEqual([
      "cap-5",
      "cap-4",
      "cap-3",
      "cap-2",
      "cap-1",
    ]);
  });
});

describe("getPublicTrackedTitles soft cap", () => {
  async function seedFivePublic() {
    const ids = ["pub-1", "pub-2", "pub-3", "pub-4", "pub-5"];
    await upsertTitles(
      ids.map((id) =>
        makeParsedTitle({ id, objectType: "MOVIE", title: `Pub ${id}` }),
      ),
    );
    const db = getRawDb();
    for (const [i, id] of ids.entries()) {
      await trackTitle(id, userId);
      db.prepare(
        `UPDATE tracked SET tracked_at = ? WHERE title_id = ? AND user_id = ?`,
      ).run(`2024-01-0${i + 1} 00:00:00`, id, userId);
    }
    return ids;
  }

  it("returns at most opts.limit public rows, newest tracked first", async () => {
    await seedFivePublic();
    await updateTrackedVisibility("pub-5", userId, false);

    const results = await getPublicTrackedTitles(userId, { limit: 2 });
    expect(results.map((r) => r.id)).toEqual(["pub-4", "pub-3"]);
  });

  it("returns every public title under the default cap", async () => {
    await seedFivePublic();
    await updateTrackedVisibility("pub-1", userId, false);

    const results = await getPublicTrackedTitles(userId);
    expect(results.map((r) => r.id)).toEqual([
      "pub-5",
      "pub-4",
      "pub-3",
      "pub-2",
    ]);
  });

  it("getPublicTrackedTitleIds returns public ids and skips private ones", async () => {
    await seedFivePublic();
    await updateTrackedVisibility("pub-2", userId, false);
    await updateTrackedVisibility("pub-4", userId, false);

    const ids = await getPublicTrackedTitleIds(userId);
    expect(ids).toEqual(new Set(["pub-1", "pub-3", "pub-5"]));
  });
});

describe("updateTrackedStatus — watched_titles sync for movies", () => {
  it("inserts into watched_titles when status set to 'completed' for a MOVIE", async () => {
    await upsertTitles([makeParsedTitle({ id: "st-m1", objectType: "MOVIE" })]);
    await trackTitle("st-m1", userId);
    await updateTrackedStatus("st-m1", userId, "completed");

    const ids = await getWatchedTitleIds(userId);
    expect(ids.has("st-m1")).toBe(true);
  });

  it("deletes from watched_titles when status set to 'plan_to_watch' for a MOVIE", async () => {
    await upsertTitles([makeParsedTitle({ id: "st-m2", objectType: "MOVIE" })]);
    await trackTitle("st-m2", userId);
    await updateTrackedStatus("st-m2", userId, "completed");
    await updateTrackedStatus("st-m2", userId, "plan_to_watch");

    const ids = await getWatchedTitleIds(userId);
    expect(ids.has("st-m2")).toBe(false);
  });

  it("deletes from watched_titles when status cleared to null for a MOVIE", async () => {
    await upsertTitles([makeParsedTitle({ id: "st-m3", objectType: "MOVIE" })]);
    await trackTitle("st-m3", userId);
    await updateTrackedStatus("st-m3", userId, "completed");
    await updateTrackedStatus("st-m3", userId, null);

    const ids = await getWatchedTitleIds(userId);
    expect(ids.has("st-m3")).toBe(false);
  });

  it("does NOT touch watched_titles when status set to 'completed' for a SHOW", async () => {
    await upsertTitles([makeParsedTitle({ id: "st-s1", objectType: "SHOW" })]);
    await trackTitle("st-s1", userId);
    await updateTrackedStatus("st-s1", userId, "completed");

    const ids = await getWatchedTitleIds(userId);
    expect(ids.has("st-s1")).toBe(false);
  });
});

describe("getReleasedUnwatchedTrackedMovies", () => {
  it("returns a released tracked unwatched movie", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "ruw-1",
        objectType: "MOVIE",
        title: "Released Unwatched",
        releaseDate: "2020-01-01",
      }),
    ]);
    await trackTitle("ruw-1", userId);

    const results = await getReleasedUnwatchedTrackedMovies(userId);
    expect(results.some((r) => r.id === "ruw-1")).toBe(true);
  });

  it("excludes a movie that has been marked watched", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "ruw-2",
        objectType: "MOVIE",
        title: "Watched Movie",
        releaseDate: "2020-01-01",
      }),
    ]);
    await trackTitle("ruw-2", userId);
    await watchTitle("ruw-2", userId);

    const results = await getReleasedUnwatchedTrackedMovies(userId);
    expect(results.some((r) => r.id === "ruw-2")).toBe(false);
  });

  it("excludes an upcoming movie (release_date in the future)", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "ruw-3",
        objectType: "MOVIE",
        title: "Upcoming Movie",
        releaseDate: "2099-12-31",
      }),
    ]);
    await trackTitle("ruw-3", userId);

    const results = await getReleasedUnwatchedTrackedMovies(userId);
    expect(results.some((r) => r.id === "ruw-3")).toBe(false);
  });

  it("excludes a movie with null release_date", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "ruw-4",
        objectType: "MOVIE",
        title: "No Date Movie",
        releaseDate: null,
      }),
    ]);
    await trackTitle("ruw-4", userId);

    const results = await getReleasedUnwatchedTrackedMovies(userId);
    expect(results.some((r) => r.id === "ruw-4")).toBe(false);
  });

  it("excludes tracked shows", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "ruw-5",
        objectType: "SHOW",
        title: "A Show",
        releaseDate: "2020-01-01",
      }),
    ]);
    await trackTitle("ruw-5", userId);

    const results = await getReleasedUnwatchedTrackedMovies(userId);
    expect(results.some((r) => r.id === "ruw-5")).toBe(false);
  });

  it("returns results sorted by release_date descending", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "ruw-6a",
        objectType: "MOVIE",
        title: "Older",
        releaseDate: "2021-01-01",
      }),
      makeParsedTitle({
        id: "ruw-6b",
        objectType: "MOVIE",
        title: "Newer",
        releaseDate: "2022-06-01",
      }),
    ]);
    await trackTitle("ruw-6a", userId);
    await trackTitle("ruw-6b", userId);

    const results = await getReleasedUnwatchedTrackedMovies(userId);
    const ids = results
      .filter((r) => r.id === "ruw-6a" || r.id === "ruw-6b")
      .map((r) => r.id);
    expect(ids[0]).toBe("ruw-6b");
    expect(ids[1]).toBe("ruw-6a");
  });

  it("excludes movies tracked by a different user", async () => {
    const otherId = await createUser("other-user-ruw", "hash");
    await upsertTitles([
      makeParsedTitle({
        id: "ruw-7",
        objectType: "MOVIE",
        title: "Other User Movie",
        releaseDate: "2020-01-01",
      }),
    ]);
    await trackTitle("ruw-7", otherId);

    const results = await getReleasedUnwatchedTrackedMovies(userId);
    expect(results.some((r) => r.id === "ruw-7")).toBe(false);
  });
});

describe("getUpcomingTrackedMoviesOpen", () => {
  it("returns a tracked movie with a future release date", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "upc-1",
        objectType: "MOVIE",
        title: "Future Movie",
        releaseDate: "2099-06-01",
      }),
    ]);
    await trackTitle("upc-1", userId);

    const results = await getUpcomingTrackedMoviesOpen(userId);
    expect(results.some((r) => r.id === "upc-1")).toBe(true);
  });

  it("excludes movies with a past release date", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "upc-2",
        objectType: "MOVIE",
        title: "Past Movie",
        releaseDate: "2020-01-01",
      }),
    ]);
    await trackTitle("upc-2", userId);

    const results = await getUpcomingTrackedMoviesOpen(userId);
    expect(results.some((r) => r.id === "upc-2")).toBe(false);
  });

  it("excludes movies with null release_date", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "upc-3",
        objectType: "MOVIE",
        title: "No Date",
        releaseDate: null,
      }),
    ]);
    await trackTitle("upc-3", userId);

    const results = await getUpcomingTrackedMoviesOpen(userId);
    expect(results.some((r) => r.id === "upc-3")).toBe(false);
  });

  it("excludes tracked shows", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "upc-4",
        objectType: "SHOW",
        title: "Future Show",
        releaseDate: "2099-01-01",
      }),
    ]);
    await trackTitle("upc-4", userId);

    const results = await getUpcomingTrackedMoviesOpen(userId);
    expect(results.some((r) => r.id === "upc-4")).toBe(false);
  });

  it("returns results sorted by release_date ascending", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "upc-5a",
        objectType: "MOVIE",
        title: "Later",
        releaseDate: "2099-12-01",
      }),
      makeParsedTitle({
        id: "upc-5b",
        objectType: "MOVIE",
        title: "Sooner",
        releaseDate: "2099-06-01",
      }),
    ]);
    await trackTitle("upc-5a", userId);
    await trackTitle("upc-5b", userId);

    const results = await getUpcomingTrackedMoviesOpen(userId);
    const ids = results
      .filter((r) => r.id === "upc-5a" || r.id === "upc-5b")
      .map((r) => r.id);
    expect(ids[0]).toBe("upc-5b");
    expect(ids[1]).toBe("upc-5a");
  });
});

describe("getTrackedStatusForIds", () => {
  it("returns only the requested IDs that the user tracks", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-a" }),
      makeParsedTitle({ id: "movie-b" }),
      makeParsedTitle({ id: "movie-c" }),
    ]);
    await trackTitle("movie-a", userId);
    await trackTitle("movie-b", userId);
    await trackTitle("movie-c", userId);

    const ids = await getTrackedStatusForIds(userId, ["movie-a", "movie-z"]);
    expect(ids).toEqual(new Set(["movie-a"]));
    expect(ids.has("movie-b")).toBe(false);
    expect(ids.has("movie-c")).toBe(false);
  });

  it("returns an empty set when titleIds is empty without querying", async () => {
    await upsertTitles([makeParsedTitle({ id: "movie-empty-check" })]);
    await trackTitle("movie-empty-check", userId);

    const ids = await getTrackedStatusForIds(userId, []);
    expect(ids.size).toBe(0);
  });
});

describe("bulk tracked writes", () => {
  const LARGE_REQUEST = SQLITE_BATCH_ROWS + 1;

  async function seedTracked(
    prefix: string,
    count: number,
    objectType: "MOVIE" | "SHOW" = "MOVIE",
  ) {
    const ids = Array.from({ length: count }, (_, i) => `${prefix}-${i}`);
    await upsertTitles(
      ids.map((id) =>
        makeParsedTitle({ id, objectType, title: id, tmdbId: id }),
      ),
    );
    for (const id of ids) await trackTitle(id, userId);
    return ids;
  }

  it("untrackTitlesBulk deletes every id in a large request and keeps other users", async () => {
    const ids = await seedTracked("untrack", LARGE_REQUEST);
    const otherId = await createUser("untrack-other", "hash");
    await trackTitle(ids[0], otherId);
    await trackTitle(ids[LARGE_REQUEST - 1], otherId);

    await untrackTitlesBulk(userId, ids);

    expect((await getTrackedTitleIds(userId)).size).toBe(0);
    const other = await getTrackedTitleIds(otherId);
    expect(other.has(ids[0])).toBe(true);
    expect(other.has(ids[LARGE_REQUEST - 1])).toBe(true);
  });

  it("keeps the movie status and watched flag atomic on write failure", async () => {
    const ids = await seedTracked("atomic", 2);
    getRawDb().exec(`
      CREATE TEMP TRIGGER reject_watch BEFORE INSERT ON watched_titles
      BEGIN SELECT RAISE(ABORT, 'watch write failed'); END;
    `);
    await expect(
      updateTrackedStatusBulk(userId, ids, "completed"),
    ).rejects.toThrow();
    const statuses = getDb()
      .select({ status: tracked.userStatus })
      .from(tracked)
      .all();
    expect(statuses).toEqual([{ status: null }, { status: null }]);
    expect((await getWatchedTitleIds(userId)).size).toBe(0);
  });

  it("updateTrackedStatusBulk sets every row, syncs movies, and skips other users", async () => {
    const movies = await seedTracked("status-m", LARGE_REQUEST);
    await upsertTitles([
      makeParsedTitle({
        id: "status-show",
        objectType: "SHOW",
        title: "Show",
        tmdbId: "status-show",
      }),
    ]);
    await trackTitle("status-show", userId);
    const otherId = await createUser("status-other", "hash");
    await trackTitle(movies[0], otherId);
    await updateTrackedStatus(movies[0], otherId, "watching");

    await updateTrackedStatusBulk(
      userId,
      [...movies, "status-show"],
      "completed",
    );

    const mine = await getDb()
      .select({ userStatus: tracked.userStatus })
      .from(tracked)
      .where(eq(tracked.userId, userId))
      .all();
    expect(mine).toHaveLength(LARGE_REQUEST + 1);
    expect(mine.every((row) => row.userStatus === "completed")).toBe(true);

    const watched = await getWatchedTitleIds(userId);
    expect(watched.size).toBe(LARGE_REQUEST);
    expect(watched.has("status-show")).toBe(false);
    expect(watched.has(movies[LARGE_REQUEST - 1])).toBe(true);

    const otherRows = await getDb()
      .select({ titleId: tracked.titleId, userStatus: tracked.userStatus })
      .from(tracked)
      .where(eq(tracked.userId, otherId))
      .all();
    expect(otherRows).toHaveLength(1);
    expect(otherRows[0]?.userStatus).toBe("watching");
    expect((await getWatchedTitleIds(otherId)).has(movies[0])).toBe(false);
  });

  it("updateTrackedStatusBulk clears movie watches when status is not completed", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "clear-m", objectType: "MOVIE" }),
    ]);
    await trackTitle("clear-m", userId);
    const otherId = await createUser("clear-other", "hash");
    await trackTitle("clear-m", otherId);
    await updateTrackedStatus("clear-m", userId, "completed");
    await updateTrackedStatus("clear-m", otherId, "completed");

    await updateTrackedStatusBulk(userId, ["clear-m"], null);

    expect((await getWatchedTitleIds(userId)).has("clear-m")).toBe(false);
    expect((await getWatchedTitleIds(otherId)).has("clear-m")).toBe(true);
    const row = await getDb()
      .select({ userId: tracked.userId, userStatus: tracked.userStatus })
      .from(tracked)
      .where(eq(tracked.titleId, "clear-m"))
      .all();
    expect(row.find((r) => r.userId === userId)?.userStatus).toBeNull();
    expect(row.find((r) => r.userId === otherId)?.userStatus).toBe("completed");
  });

  it("updateNotificationModeBulk updates every id in a large request and keeps other users", async () => {
    const ids = await seedTracked("mode", LARGE_REQUEST);
    const otherId = await createUser("mode-other", "hash");
    await trackTitle(ids[0], otherId);
    await trackTitle(ids[LARGE_REQUEST - 1], otherId);
    await updateNotificationMode(ids[0], otherId, "all");
    await updateNotificationMode(
      ids[LARGE_REQUEST - 1],
      otherId,
      "premieres_only",
    );

    await updateNotificationModeBulk(userId, ids, "none");

    const mine = await getDb()
      .select({ notificationMode: tracked.notificationMode })
      .from(tracked)
      .where(eq(tracked.userId, userId))
      .all();
    expect(mine).toHaveLength(LARGE_REQUEST);
    expect(mine.every((row) => row.notificationMode === "none")).toBe(true);

    const other = await getDb()
      .select({
        titleId: tracked.titleId,
        notificationMode: tracked.notificationMode,
      })
      .from(tracked)
      .where(eq(tracked.userId, otherId))
      .all();
    expect(other.find((row) => row.titleId === ids[0])?.notificationMode).toBe(
      "all",
    );
    expect(
      other.find((row) => row.titleId === ids[LARGE_REQUEST - 1])
        ?.notificationMode,
    ).toBe("premieres_only");
  });

  it("trackTitlesBulk writes every id in a large request and keeps notes", async () => {
    const count = LARGE_REQUEST;
    const ids = Array.from({ length: count }, (_, i) => `bulk-track-${i}`);
    await upsertTitles(
      ids.map((id) => makeParsedTitle({ id, title: id, tmdbId: id })),
    );
    await trackTitlesBulk(
      userId,
      ids.map((id, i) => ({
        titleId: id,
        notes: i === count - 1 ? "last" : null,
      })),
    );

    expect((await getTrackedTitleIds(userId)).size).toBe(count);
    const row = await getDb()
      .select({ notes: tracked.notes })
      .from(tracked)
      .where(eq(tracked.titleId, ids[count - 1]))
      .get();
    expect(row?.notes).toBe("last");
  });

  it("trackTitlesBulk overwrites notes unless told to keep existing ones", async () => {
    await upsertTitles([makeParsedTitle({ id: "noted" })]);
    const readNote = async () =>
      (
        await getDb()
          .select({ notes: tracked.notes })
          .from(tracked)
          .where(eq(tracked.titleId, "noted"))
          .get()
      )?.notes;

    await trackTitle("noted", userId, "mine");
    await trackTitlesBulk(userId, [{ titleId: "noted" }], {
      keepExistingNotes: true,
    });
    expect(await readNote()).toBe("mine");

    await trackTitlesBulk(userId, [{ titleId: "noted" }]);
    expect(await readNote()).toBeNull();
  });

  it("watchTitlesBulk marks every movie in a large request as watched", async () => {
    const count = LARGE_REQUEST;
    const ids = Array.from({ length: count }, (_, i) => `bulk-watch-${i}`);
    await upsertTitles(
      ids.map((id) => makeParsedTitle({ id, title: id, tmdbId: id })),
    );
    await trackTitlesBulk(
      userId,
      ids.map((id) => ({ titleId: id })),
    );
    await watchTitlesBulk(userId, ids);

    const watched = await getWatchedTitleIds(userId);
    expect(watched.size).toBe(count);
    expect(watched.has(ids[count - 1])).toBe(true);
    const row = await getDb()
      .select({ userStatus: tracked.userStatus })
      .from(tracked)
      .where(
        and(eq(tracked.userId, userId), eq(tracked.titleId, ids[count - 1])),
      )
      .get();
    expect(row?.userStatus).toBe("completed");
  });
});

describe("getUsersTrackingTitles", () => {
  it("groups trackers by title and omits titles nobody tracks", async () => {
    const otherId = await createUser("other-tracker", "hash");
    await upsertTitles([
      makeParsedTitle({ id: "movie-t1", tmdbId: "1", title: "One" }),
      makeParsedTitle({ id: "movie-t2", tmdbId: "2", title: "Two" }),
    ]);
    await trackTitle("movie-t1", userId);
    await trackTitle("movie-t1", otherId);
    await trackTitle("movie-t2", otherId);

    const map = await getUsersTrackingTitles([
      "movie-t1",
      "movie-t2",
      "movie-missing",
    ]);
    expect(new Set(map.get("movie-t1"))).toEqual(new Set([userId, otherId]));
    expect(map.get("movie-t2")).toEqual([otherId]);
    expect(map.has("movie-missing")).toBe(false);
  });

  it("returns trackers for every title in a large library", async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `track-chunk-${i}`);
    await upsertTitles(
      ids.map((id, i) =>
        makeParsedTitle({ id, tmdbId: String(3000 + i), title: id }),
      ),
    );
    for (const id of ids) await trackTitle(id, userId);

    const map = await getUsersTrackingTitles(ids);
    expect(map.size).toBe(ids.length);
    for (const id of ids) expect(map.get(id)).toEqual([userId]);
  });
});
