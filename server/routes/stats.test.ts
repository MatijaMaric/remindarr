import { describe, it, expect, beforeEach, afterAll } from "bun:test";
import { Hono } from "hono";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import { makeParsedTitle } from "../test-utils/fixtures";
import {
  upsertTitles,
  upsertEpisodes,
  createUser,
  trackTitle,
  watchEpisode,
} from "../db/repository";
import { getRawDb } from "../db/bun-db";
import statsApp from "./stats";
import type { AppEnv } from "../types";
import { requireAuth } from "../middleware/auth";

let userId: string;

function makeAuthedApp() {
  const a = new Hono<AppEnv>();
  a.use("*", async (c, next) => {
    c.set("user", {
      id: userId,
      username: "testuser",
      name: null,
      role: null,
      is_admin: false,
    });
    await next();
  });
  a.route("/stats", statsApp);
  return a;
}

function makeUnauthApp() {
  const a = new Hono<AppEnv>();
  a.use("/stats/*", requireAuth);
  a.use("/stats", requireAuth);
  a.route("/stats", statsApp);
  return a;
}

beforeEach(async () => {
  setupTestDb();
  userId = await createUser("testuser", "hash");
});

afterAll(() => {
  teardownTestDb();
});

describe("GET /stats", () => {
  it("leaves watchlist ETA unknown when an unwatched episode has no duration", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "tv-123",
        objectType: "SHOW",
        runtimeMinutes: null,
      }),
    ]);
    await trackTitle("tv-123", userId);
    await upsertEpisodes(
      [59, null].map((runtime, index) => ({
        title_id: "tv-123",
        season_number: 1,
        episode_number: index + 1,
        name: null,
        overview: null,
        air_date: "2024-01-01",
        still_path: null,
        runtime_minutes: runtime,
      })),
    );
    const first = getRawDb()
      .prepare("SELECT id FROM episodes WHERE episode_number = 1")
      .get() as { id: number };
    await watchEpisode(first.id, userId);
    const res = await makeAuthedApp().request("/stats");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pace.minutesPerDay).toBeCloseTo(59 / 30);
    expect(body.pace.watchlistEtaDays).toBeNull();
  });

  it("computes watchlist ETA from the remaining aired runtime and recent pace", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "tv-eta", objectType: "SHOW", runtimeMinutes: 60 }),
      makeParsedTitle({ id: "movie-eta", objectType: "MOVIE" }),
    ]);
    await trackTitle("tv-eta", userId);
    await trackTitle("movie-eta", userId);
    await upsertEpisodes(
      [1, 2, 3].map((n) => ({
        title_id: "tv-eta",
        season_number: 1,
        episode_number: n,
        name: null,
        overview: null,
        air_date: n === 3 ? "2999-01-01" : "2024-01-01",
        still_path: null,
      })),
    );
    const first = getRawDb()
      .prepare(
        "SELECT id FROM episodes WHERE title_id = 'tv-eta' AND episode_number = 1",
      )
      .get() as { id: number };
    await watchEpisode(first.id, userId);

    const body = await (await makeAuthedApp().request("/stats")).json();
    // 60 min watched in the last 30 days = 2 min/day; one aired episode
    // (60 min) left, the unaired one and the movie add nothing: 30 days.
    expect(body.pace.minutesPerDay).toBeCloseTo(2);
    expect(body.pace.watchlistEtaDays).toBe(30);
  });

  it("returns zeros with no watch history", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/stats");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.overview.watched_movies).toBe(0);
    expect(body.overview.watched_episodes).toBe(0);
    expect(body.overview.tracked_movies).toBe(0);
    expect(body.overview.tracked_shows).toBe(0);
    expect(body.overview.watch_time_minutes).toBe(0);
    expect(body.overview.watch_time_minutes_movies).toBe(0);
    expect(body.overview.watch_time_minutes_shows).toBe(0);
    expect(body.genres).toHaveLength(0);
    expect(body.languages).toHaveLength(0);
    expect(body.monthly).toHaveLength(13);
    expect(body.monthly[0].movies_watched).toBe(0);
    // pace field should be present with nulls when no watch history
    expect(body.pace).toBeDefined();
    expect(body.pace.minutesPerDay).toBeNull();
    expect(body.pace.watchlistEtaDays).toBeNull();
    expect(body.monthly[0].episodes_watched).toBe(0);
  });

  it("counts tracked titles correctly", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "movie-1", objectType: "MOVIE" }),
      makeParsedTitle({ id: "show-1", objectType: "SHOW" }),
    ]);
    await trackTitle("movie-1", userId);
    await trackTitle("show-1", userId);

    const app = makeAuthedApp();
    const res = await app.request("/stats");
    const body = await res.json();
    expect(body.overview.tracked_movies).toBe(1);
    expect(body.overview.tracked_shows).toBe(1);
  });

  it("counts watched movies and calculates watch time", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-1",
        objectType: "MOVIE",
        runtimeMinutes: 120,
      }),
      makeParsedTitle({
        id: "movie-2",
        objectType: "MOVIE",
        runtimeMinutes: 90,
      }),
    ]);
    const db = getRawDb();
    db.prepare(
      "INSERT INTO watched_titles (title_id, user_id, watched_at) VALUES (?, ?, datetime('now'))",
    ).run("movie-1", userId);
    db.prepare(
      "INSERT INTO watched_titles (title_id, user_id, watched_at) VALUES (?, ?, datetime('now'))",
    ).run("movie-2", userId);

    const app = makeAuthedApp();
    const res = await app.request("/stats");
    const body = await res.json();
    expect(body.overview.watched_movies).toBe(2);
    expect(body.overview.watch_time_minutes).toBe(210);
    expect(body.overview.watch_time_minutes_movies).toBe(210);
    expect(body.overview.watch_time_minutes_shows).toBe(0);
  });

  it("counts watched episodes and calculates show watch time", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "show-1", objectType: "SHOW", runtimeMinutes: 45 }),
    ]);
    const today = new Date().toISOString().slice(0, 10);
    await upsertEpisodes([
      {
        title_id: "show-1",
        season_number: 1,
        episode_number: 1,
        name: "E1",
        overview: null,
        air_date: today,
        still_path: null,
      },
      {
        title_id: "show-1",
        season_number: 1,
        episode_number: 2,
        name: "E2",
        overview: null,
        air_date: today,
        still_path: null,
      },
    ]);
    const db = getRawDb();
    const ep1 = db
      .prepare(
        "SELECT id FROM episodes WHERE title_id = ? AND episode_number = 1",
      )
      .get("show-1") as { id: number };
    const ep2 = db
      .prepare(
        "SELECT id FROM episodes WHERE title_id = ? AND episode_number = 2",
      )
      .get("show-1") as { id: number };
    db.prepare(
      "INSERT INTO watched_episodes (episode_id, user_id, watched_at) VALUES (?, ?, datetime('now'))",
    ).run(ep1.id, userId);
    db.prepare(
      "INSERT INTO watched_episodes (episode_id, user_id, watched_at) VALUES (?, ?, datetime('now'))",
    ).run(ep2.id, userId);

    const app = makeAuthedApp();
    const res = await app.request("/stats");
    const body = await res.json();
    expect(body.overview.watched_episodes).toBe(2);
    expect(body.overview.watch_time_minutes_shows).toBe(90);
    expect(body.overview.watch_time_minutes_movies).toBe(0);
    expect(body.overview.watch_time_minutes).toBe(90);
  });

  it("sums movie and show watch time into watch_time_minutes", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-1",
        objectType: "MOVIE",
        runtimeMinutes: 120,
      }),
      makeParsedTitle({ id: "show-1", objectType: "SHOW", runtimeMinutes: 30 }),
    ]);
    const today = new Date().toISOString().slice(0, 10);
    await upsertEpisodes([
      {
        title_id: "show-1",
        season_number: 1,
        episode_number: 1,
        name: "E1",
        overview: null,
        air_date: today,
        still_path: null,
      },
    ]);
    const db = getRawDb();
    db.prepare(
      "INSERT INTO watched_titles (title_id, user_id, watched_at) VALUES (?, ?, datetime('now'))",
    ).run("movie-1", userId);
    const ep = db
      .prepare("SELECT id FROM episodes WHERE title_id = ?")
      .get("show-1") as { id: number };
    await watchEpisode(ep.id, userId);

    const app = makeAuthedApp();
    const res = await app.request("/stats");
    const body = await res.json();
    expect(body.overview.watch_time_minutes_movies).toBe(120);
    expect(body.overview.watch_time_minutes_shows).toBe(30);
    expect(body.overview.watch_time_minutes).toBe(150);
  });

  it("returns monthly data with 13 months", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/stats");
    const body = await res.json();
    expect(body.monthly).toHaveLength(13);
    // Last entry should be current month
    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    expect(body.monthly[body.monthly.length - 1].month).toBe(currentMonth);
  });

  it("includes show genres when episodes are watched", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-1",
        objectType: "MOVIE",
        genres: ["Action"],
      }),
      makeParsedTitle({ id: "show-1", objectType: "SHOW", genres: ["Comedy"] }),
    ]);
    const db = getRawDb();
    db.prepare(
      "INSERT INTO watched_titles (title_id, user_id, watched_at) VALUES (?, ?, datetime('now'))",
    ).run("movie-1", userId);
    const today = new Date().toISOString().slice(0, 10);
    await upsertEpisodes([
      {
        title_id: "show-1",
        season_number: 1,
        episode_number: 1,
        name: "E1",
        overview: null,
        air_date: today,
        still_path: null,
      },
    ]);
    const ep = db
      .prepare("SELECT id FROM episodes WHERE title_id = ?")
      .get("show-1") as { id: number };
    await watchEpisode(ep.id, userId);

    const app = makeAuthedApp();
    const res = await app.request("/stats");
    const body = await res.json();
    const genreNames = body.genres.map((g: { genre: string }) => g.genre);
    expect(genreNames).toContain("Action");
    expect(genreNames).toContain("Comedy");
  });

  it("includes show language when episodes are watched", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "show-1",
        objectType: "SHOW",
        originalLanguage: "ja",
        genres: [],
      }),
    ]);
    const db = getRawDb();
    const today = new Date().toISOString().slice(0, 10);
    await upsertEpisodes([
      {
        title_id: "show-1",
        season_number: 1,
        episode_number: 1,
        name: "E1",
        overview: null,
        air_date: today,
        still_path: null,
      },
    ]);
    const ep = db
      .prepare("SELECT id FROM episodes WHERE title_id = ?")
      .get("show-1") as { id: number };
    await watchEpisode(ep.id, userId);

    const app = makeAuthedApp();
    const res = await app.request("/stats");
    const body = await res.json();
    const langs = body.languages.map((l: { language: string }) => l.language);
    expect(langs).toContain("ja");
  });

  it("requires authentication for the dashboard and yearly review", async () => {
    const app = makeUnauthApp();
    for (const path of ["/stats", "/stats/year/2025"]) {
      const res = await app.request(path);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "Authentication required" });
    }
  });
});

describe("GET /stats/year/:year", () => {
  describe("validation", () => {
    it("rejects a non-numeric year", async () => {
      const app = makeAuthedApp();
      const res = await app.request("/stats/year/nope");
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.issues).toBeInstanceOf(Array);
    });
  });

  it("happy path — empty year returns zeros", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/stats/year/2025");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.year).toBe(2025);
    expect(body.movies_watched).toBe(0);
    expect(body.episodes_watched).toBe(0);
    expect(body.watch_time_minutes).toBe(0);
    expect(body.top_genres).toEqual([]);
    expect(body.years).toEqual([]);
  });

  it("rejects a future year", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/stats/year/2099");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Year cannot be in the future");
  });
});
