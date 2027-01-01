import { describe, it, expect, beforeEach, afterAll } from "bun:test";
import { setupTestDb, teardownTestDb } from "../../test-utils/setup";
import { makeParsedTitle } from "../../test-utils/fixtures";
import {
  upsertTitles,
  createUser,
  upsertEpisodes,
  watchEpisode,
  trackTitle,
} from "../repository";
import { logWatch } from "./watch-history";
import { computeYearInReview } from "./year-in-review";
import {
  buildMonthRange,
  computeEta,
  getDashboardStats,
  getMonthlyActivity,
  getProfileStats,
  getShowsByStatus,
  getStatsOverview,
  getUserGenreBreakdown,
  getUserLanguageBreakdown,
  getUserPace,
  getWatchlistRemainingMinutes,
} from "./stats";
import { getRawDb } from "../bun-db";

let userId: string;

beforeEach(async () => {
  setupTestDb();
  userId = await createUser("testuser", "hash");
});

afterAll(() => {
  teardownTestDb();
});

async function insertShow(id: string, runtimeMinutes: number | null = 45) {
  await upsertTitles([
    makeParsedTitle({
      id,
      objectType: "SHOW",
      title: `Show ${id}`,
      runtimeMinutes,
    }),
  ]);
}

async function insertEpisodeForShow(
  showId: string,
  season: number,
  episode: number,
  airDate: string,
): Promise<number> {
  await upsertEpisodes([
    {
      title_id: showId,
      season_number: season,
      episode_number: episode,
      name: `S${season}E${episode}`,
      overview: null,
      air_date: airDate,
      still_path: null,
    },
  ]);
  const db = getRawDb();
  const row = db
    .prepare(
      `SELECT id FROM episodes WHERE title_id = ? AND season_number = ? AND episode_number = ?`,
    )
    .get(showId, season, episode) as { id: number } | undefined;
  if (!row) throw new Error("Episode not found after insert");
  return row.id;
}

// Insert a watch_history row with a specific watched_at date
async function insertWatchHistory(
  titleId: string,
  episodeId: number,
  watchedAt: string,
) {
  await logWatch(userId, titleId, episodeId, watchedAt);
}

describe("native dashboard", () => {
  it("preserves fractional runtime minutes in older imported titles", async () => {
    await insertShow("shorts");
    const db = getRawDb();
    db.run("UPDATE titles SET runtime_minutes=12.5 WHERE id='shorts'");
    const first = await insertEpisodeForShow("shorts", 1, 1, "2024-01-01");
    await insertEpisodeForShow("shorts", 1, 2, "2024-01-02");
    await trackTitle("shorts", userId);
    await watchEpisode(first, userId);
    const dashboard = await getDashboardStats(userId);
    expect(dashboard.overview.watch_time_minutes_shows).toBe(12.5);
    expect(dashboard.pace.minutesPerDay).toBeCloseTo(12.5 / 30);
    expect(await getWatchlistRemainingMinutes(userId)).toBe(12.5);
    const review = await computeYearInReview(
      userId,
      new Date().getUTCFullYear(),
    );
    expect(review.watch_time_minutes).toBe(12.5);
  });

  it("counts unique titles by genre and language and fills months without watches", async () => {
    const other = await createUser("viewer-two", "hash");
    await insertShow("show");
    await upsertTitles([makeParsedTitle({ id: "film" })]);
    const one = await insertEpisodeForShow("show", 1, 1, "2024-01-01");
    const two = await insertEpisodeForShow("show", 1, 2, "2024-01-08");
    const previous = buildMonthRange(2)[0];
    const at = `${previous}-10 12:00:00`;
    const db = getRawDb();
    for (const id of [one, two]) {
      db.run(
        "INSERT INTO watched_episodes (episode_id, user_id, watched_at) VALUES (?, ?, ?)",
        [id, userId, at],
      );
    }
    db.run(
      "INSERT INTO watched_titles (title_id, user_id, watched_at) VALUES (?, ?, ?)",
      ["film", other, at],
    );

    const dashboard = await getDashboardStats(userId);
    expect(dashboard.overview).toEqual(await getStatsOverview(userId));
    expect(dashboard.overview.watched_movies).toBe(0);
    expect(dashboard.overview.watched_episodes).toBe(2);
    expect(dashboard.genres).toEqual(await getUserGenreBreakdown(userId));
    expect(dashboard.genres).toContainEqual({ genre: "Drama", count: 1 });
    expect(dashboard.languages).toEqual(await getUserLanguageBreakdown(userId));
    expect(dashboard.languages).toEqual([{ language: "en", count: 1 }]);
    expect(dashboard.monthly).toEqual(await getMonthlyActivity(userId));
    expect(dashboard.monthly.at(-2)).toEqual({
      month: previous,
      movies_watched: 0,
      episodes_watched: 2,
    });
    expect(dashboard.monthly.at(-1)?.episodes_watched).toBe(0);
    expect(await getProfileStats(userId)).toEqual({
      overview: dashboard.overview,
      genres: dashboard.genres,
      monthly: dashboard.monthly.slice(1),
    });
  });

  it("honors status overrides and distinguishes caught-up from completed shows", async () => {
    const db = getRawDb();
    const derived = [
      "watching",
      "caught_up",
      "completed",
      "not_started",
      "unreleased",
    ];
    const overrides = ["on_hold", "dropped", "plan_to_watch"];
    for (const status of [...derived, ...overrides]) {
      await insertShow(status);
      await trackTitle(status, userId);
      if (overrides.includes(status)) {
        db.run(
          "UPDATE tracked SET user_status=? WHERE title_id=? AND user_id=?",
          [status, status, userId],
        );
        continue;
      }
      if (status === "unreleased") continue;
      const first = await insertEpisodeForShow(status, 1, 1, "2024-01-01");
      if (status === "not_started") continue;
      await watchEpisode(first, userId);
      if (status !== "completed") {
        await insertEpisodeForShow(
          status,
          1,
          2,
          status === "caught_up" ? "2999-01-01" : "2024-01-08",
        );
      }
    }
    const dashboard = await getDashboardStats(userId);
    expect(dashboard.shows_by_status).toEqual(await getShowsByStatus(userId));
    expect(dashboard.shows_by_status).toEqual({
      watching: 1,
      caught_up: 1,
      completed: 1,
      not_started: 1,
      unreleased: 1,
      on_hold: 1,
      dropped: 1,
      plan_to_watch: 1,
    });
    expect(await getWatchlistRemainingMinutes(userId)).toBe(90);
    expect(dashboard.pace).toEqual({
      minutesPerDay: 4.5,
      watchlistEtaDays: 20,
    });
  });
});

describe("getUserPace", () => {
  it("returns null when no watch history", async () => {
    const pace = await getUserPace(userId);
    expect(pace.minutesPerDay).toBeNull();
  });

  it("computes pace from watch_history", async () => {
    await insertShow("show-1", 60);
    const epId = await insertEpisodeForShow("show-1", 1, 1, "2024-01-01");
    // Watch within last 30 days
    const recentDate = new Date();
    recentDate.setDate(recentDate.getDate() - 5);
    await insertWatchHistory("show-1", epId, recentDate.toISOString());

    const pace = await getUserPace(userId);
    // 1 episode * 60 min / 30 days = 2 min/day
    expect(pace.minutesPerDay).toBeCloseTo(2, 5);
  });

  it("falls back to watched_episodes when watch_history empty", async () => {
    await insertShow("show-2", 30);
    const epId = await insertEpisodeForShow("show-2", 1, 1, "2024-01-01");
    // Mark as watched (goes into watched_episodes) with recent date
    const recentDate = new Date();
    recentDate.setDate(recentDate.getDate() - 10);
    // Insert directly into watched_episodes with a recent watchedAt
    const db = getRawDb();
    db.prepare(
      `INSERT OR IGNORE INTO watched_episodes (episode_id, user_id, watched_at) VALUES (?, ?, ?)`,
    ).run(epId, userId, recentDate.toISOString());

    const pace = await getUserPace(userId);
    // 1 episode * 30 min / 30 days = 1 min/day
    expect(pace.minutesPerDay).toBeCloseTo(1, 5);
  });

  it("returns null (not 0) when pace is 0 — no episodes watched in last 30 days", async () => {
    await insertShow("show-3", 45);
    const epId = await insertEpisodeForShow("show-3", 1, 1, "2023-01-01");
    // Watched 60 days ago — outside the 30-day window
    const oldDate = new Date();
    oldDate.setDate(oldDate.getDate() - 60);
    await insertWatchHistory("show-3", epId, oldDate.toISOString());

    const pace = await getUserPace(userId);
    expect(pace.minutesPerDay).toBeNull();
  });

  it("ignores episodes from shows with null runtime_minutes", async () => {
    await insertShow("show-4", null); // no runtime set
    const epId = await insertEpisodeForShow("show-4", 1, 1, "2024-01-01");
    const recentDate = new Date();
    recentDate.setDate(recentDate.getDate() - 5);
    await insertWatchHistory("show-4", epId, recentDate.toISOString());

    const pace = await getUserPace(userId);
    expect(pace.minutesPerDay).toBeNull();
  });
});

describe("computeEta", () => {
  it("returns null when minutesPerDay is null", () => {
    expect(computeEta(300, null)).toBeNull();
  });

  it("returns null when minutesPerDay is 0", () => {
    expect(computeEta(300, 0)).toBeNull();
  });

  it("returns null when minutesPerDay is negative", () => {
    expect(computeEta(300, -5)).toBeNull();
  });

  it("computes correct ETA", () => {
    // 600 minutes remaining, 60 min/day => 10 days
    expect(computeEta(600, 60)).toBe(10);
  });

  it("rounds up fractional days", () => {
    // 61 minutes remaining, 60 min/day => ceil(61/60) = 2
    expect(computeEta(61, 60)).toBe(2);
  });

  it("returns 0 days when remaining is 0", () => {
    expect(computeEta(0, 60)).toBe(0);
  });
});

describe("getWatchlistRemainingMinutes", () => {
  it("returns 0 for an empty watchlist", async () => {
    expect(await getWatchlistRemainingMinutes(userId)).toBe(0);
  });

  it("sums aired, unwatched episodes across tracked shows only", async () => {
    await insertShow("show-a", 30);
    await insertShow("show-b", 45);
    await insertShow("show-untracked", 60);
    await trackTitle("show-a", userId);
    await trackTitle("show-b", userId);
    const watched = await insertEpisodeForShow("show-a", 1, 1, "2024-01-01");
    await insertEpisodeForShow("show-a", 1, 2, "2024-01-08");
    await insertEpisodeForShow("show-a", 1, 3, "2999-01-01");
    await insertEpisodeForShow("show-b", 1, 1, "2024-02-01");
    await insertEpisodeForShow("show-untracked", 1, 1, "2024-02-01");
    await watchEpisode(watched, userId);

    // show-a E2 (30) + show-b E1 (45); the watched, future and untracked
    // episodes are excluded.
    expect(await getWatchlistRemainingMinutes(userId)).toBe(75);
  });

  it("returns null when an unwatched aired episode has no known duration", async () => {
    await insertShow("show-a", 30);
    await insertShow("show-unknown", null);
    await trackTitle("show-a", userId);
    await trackTitle("show-unknown", userId);
    await insertEpisodeForShow("show-a", 1, 1, "2024-01-01");
    await insertEpisodeForShow("show-unknown", 1, 1, "2024-01-01");

    expect(await getWatchlistRemainingMinutes(userId)).toBeNull();
  });
});
