// scripts/benchmark-watchlist.ts
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

const runs = Number(process.env.RUNS ?? 20);
assert(Number.isSafeInteger(runs) && runs > 0);
const root = realpathSync(mkdtempSync(join(tmpdir(), "watchbench-")));
try {
  // Standalone process. Isolate paths before loading any application modules.
  process.env.TMPDIR = root;
  process.env.TMP = root;
  process.env.TEMP = root;
  process.env.DB_PATH = join(root, "fixture.sqlite");
  process.env.LOG_LEVEL = "error";
  const { setupTestDb, teardownTestDb } =
    await import("../server/test-utils/setup");
  const { CONFIG } = await import("../server/config");
  // The pinned Bun helper selects :memory: at import time.
  if (CONFIG.DB_PATH === ":memory:") CONFIG.DB_PATH = process.env.DB_PATH!;
  try {
    await setupTestDb();
    const file = realpathSync(CONFIG.DB_PATH);
    assert(
      file.startsWith(root + sep) && statSync(file).isFile(),
      "Expected an isolated SQLite file",
    );
    await benchmark();
  } finally {
    await teardownTestDb();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

async function benchmark() {
  const { makeParsedTitle, makeParsedOffer } =
    await import("../server/test-utils/fixtures");
  const { createUser } = await import("../server/db/repository/users");
  const { upsertTitles } = await import("../server/db/repository/titles");
  const {
    trackTitlesBulk,
    updateAllTrackedVisibility,
    updateTrackedVisibility,
    getTrackedTitles,
    getPublicTrackedTitles,
  } = await import("../server/db/repository/tracked");
  const { watchTitlesBulk } =
    await import("../server/db/repository/watched-titles");
  const {
    upsertEpisodes,
    getEpisodeIdsBySEForTitles,
    watchEpisodesBulk,
    getEpisodesByDateRange,
    getUnwatchedEpisodes,
  } = await import("../server/db/repository/episodes");
  const { addDays, localDateForTimezone } =
    await import("../server/utils/timezone");

  const a = await createUser("alpha", "fake");
  const b = await createUser("beta", "fake");
  const today = localDateForTimezone("UTC");
  const titles = Array.from({ length: 500 }, (_, i) => {
    const show = i < 300;
    const id = (show ? "tv-" : "movie-") + (i + 1);
    return makeParsedTitle({
      id,
      tmdbId: String(i + 1),
      objectType: show ? "SHOW" : "MOVIE",
      title: "Fixture " + String(i).padStart(3, "0"),
      runtimeMinutes: show ? (i % 7 ? 42 : null) : 95,
      offers: [makeParsedOffer({ titleId: id })],
    });
  });
  const shows = titles.slice(0, 300);
  const shared = [...shows.slice(0, 150), titles[300]];
  await upsertTitles(titles);
  await trackTitlesBulk(
    a,
    titles.map((t) => ({ titleId: t.id, notes: "alpha only" })),
  );
  await trackTitlesBulk(
    b,
    shared.map((t) => ({ titleId: t.id, notes: "beta only" })),
  );
  await updateAllTrackedVisibility(a, true);
  await updateAllTrackedVisibility(b, false);
  for (let i = 0; i < 500; i += 4)
    await updateTrackedVisibility(titles[i].id, a, false);
  await updateTrackedVisibility("tv-1", b, true);
  await watchTitlesBulk(
    a,
    titles
      .slice(300)
      .filter((_, i) => i % 2 === 0)
      .map((t) => t.id),
  );

  const pairs = Array.from({ length: 60 }, (_, i) => ({
    season: 1 + Math.floor(i / 12),
    episode: 1 + (i % 12),
  }));
  await upsertEpisodes(
    shows.flatMap((t) =>
      pairs.map(({ season, episode }, i) => ({
        title_id: t.id,
        season_number: season,
        episode_number: episode,
        name: null,
        overview: "x".repeat(180),
        still_path: null,
        air_date: i === 59 ? null : addDays(today, i - 47),
        runtime_minutes: episode % 3 ? 40 : null,
      })),
    ),
  );
  const seenA = await getEpisodeIdsBySEForTitles(
    shows.map((t, i) => ({
      titleId: t.id,
      pairs: pairs.slice(0, 12 * (i % 5)),
    })),
  );
  const seenB = await getEpisodeIdsBySEForTitles(
    shows.slice(0, 150).map((t) => ({
      titleId: t.id,
      pairs: pairs.filter((p) => p.episode % 2 === 0 && p.season <= 4),
    })),
  );
  assert.equal(seenA.length, 7200);
  assert.equal(seenB.length, 3600);
  for (const [user, ids] of [
    [a, seenA],
    [b, seenB],
  ] as const) {
    await watchEpisodesBulk(
      ids,
      user,
      new Map(ids.map((id) => [id, "2024-01-01 12:00:00"])),
    );
  }

  // Mirror GET /api/episodes/upcoming including its default per-show cap.
  async function upcoming(user: string) {
    const day = localDateForTimezone("UTC");
    const tomorrow = addDays(day, 1);
    return {
      today: await getEpisodesByDateRange(day, tomorrow, user),
      upcoming: await getEpisodesByDateRange(tomorrow, addDays(day, 8), user),
      unwatched: await getUnwatchedEpisodes(user, "UTC"),
    };
  }

  const privateA = await getTrackedTitles(a);
  const privateB = await getTrackedTitles(b);
  const publicA = await getPublicTrackedTitles(a);
  const publicB = await getPublicTrackedTitles(b);
  const ids = (rows: { id: string }[]) => rows.map((t) => t.id).sort();
  assert.deepEqual(ids(privateA), ids(titles));
  assert.deepEqual(ids(privateB), ids(shared));
  assert.deepEqual(ids(publicA), ids(titles.filter((_, i) => i % 4 !== 0)));
  assert.deepEqual(ids(publicB), ["tv-1"]);
  assert(
    [...publicA, ...publicB].every((t) => !("notes" in t) && !("tags" in t)),
  );
  assert(privateA.every((t) => t.notes === "alpha only"));
  assert(privateB.every((t) => t.notes === "beta only"));
  for (const t of [...privateA, ...publicA]) {
    const i = Number(t.id.split("-")[1]) - 1;
    assert.equal(t.is_watched, i >= 300 && i % 2 === 0);
    if (i >= 300) continue;
    assert.equal(t.total_episodes, 60);
    assert.equal(t.released_episodes_count, 48);
    assert.equal(t.watched_episodes_count, (i % 5) * 12);
    assert.equal(
      t.show_status,
      i % 5 === 4 ? "caught_up" : i % 5 ? "watching" : "not_started",
    );
  }
  for (const t of [...privateB, ...publicB]) {
    assert.equal(t.is_watched, false);
    assert.equal(t.watched_episodes_count, t.object_type === "SHOW" ? 24 : 0);
  }
  const byId = new Map(privateA.map((t) => [t.id, t]));
  assert.equal(byId.get("tv-1")?.remaining_runtime_minutes, null);
  assert.equal(byId.get("tv-2")?.remaining_runtime_minutes, 1464);
  assert.equal(byId.get("tv-5")?.remaining_runtime_minutes, 0);

  for (const user of [a, b]) {
    const result = await upcoming(user);
    const group = user === a ? shows : shows.slice(0, 150);
    assert.deepEqual(
      ids(result.today.map((e) => ({ id: e.title_id }))),
      ids(group),
    );
    assert.equal(result.upcoming.length, group.length * 7);
    assert.equal(result.unwatched.length, 2000);
    const allowed = new Set(ids(group));
    for (const e of result.today) {
      const i = Number(e.title_id.slice(3)) - 1;
      assert.equal(e.air_date, today);
      assert.equal(e.is_watched, user === b || i % 5 === 4);
    }
    for (const e of result.upcoming) {
      assert(
        allowed.has(e.title_id) &&
          e.air_date! > today &&
          e.air_date! < addDays(today, 8),
      );
    }
    for (const e of result.unwatched) {
      const i = Number(e.title_id.slice(3)) - 1;
      const n = (e.season_number - 1) * 12 + e.episode_number;
      assert(allowed.has(e.title_id) && n <= 48 && !e.is_watched);
      assert(user === a ? n > (i % 5) * 12 : n % 2 === 1);
      assert.equal(e.total_episodes, 48);
      assert.equal(e.watched_episodes_count, user === a ? (i % 5) * 12 : 24);
    }
  }

  console.log(
    "Checks passed | Bun",
    Bun.version,
    "| 500 titles, 18000 episodes | UTC",
    today,
  );
  async function measure(name: string, read: () => Promise<unknown>) {
    for (let i = 0; i < 3; i++) await read();
    const ms: number[] = [];
    for (let i = 0; i < runs; i++) {
      const start = performance.now();
      await read();
      ms.push(performance.now() - start);
    }
    assert.equal(localDateForTimezone("UTC"), today, "UTC day changed, rerun");
    ms.sort((x, y) => x - y);
    const p = (q: number) => ms[Math.ceil(q * runs) - 1].toFixed(2);
    console.log(name, "n", runs, "p50", p(0.5), "ms p95", p(0.95), "ms");
  }
  await measure("getTrackedTitles", () => getTrackedTitles(a));
  await measure("getPublicTrackedTitles", () => getPublicTrackedTitles(a));
  await measure("upcoming", () => upcoming(a));
}
