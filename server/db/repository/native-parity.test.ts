import { afterEach, beforeEach, expect, test } from "bun:test";
import { setupTestDb, teardownTestDb } from "../../test-utils/setup";
import { makeParsedOffer, makeParsedTitle } from "../../test-utils/fixtures";
import { createUser } from "./users";
import {
  getRecentTitles,
  getTitleById,
  insertTitlesIfAbsent,
  upsertTitles,
} from "./titles";
import { trackTitle, updateTrackedVisibility } from "./tracked";
import { watchTitle } from "./watched-titles";
import { setOwnedFormats } from "./owned-media";
import { createIntegration } from "./integrations";
import { upsertPlexLibraryItems } from "./plex-library";
import {
  getEpisodeIdsBySE,
  setWatchedEpisodeWatchedAt,
  upsertEpisodes,
  watchEpisode,
} from "./episodes";
import { logWatch } from "./watch-history";
import { getStatsOverview, getUserPace } from "./stats";
import { computeYearInReview } from "./year-in-review";

let a: string, b: string;

beforeEach(async () => {
  setupTestDb();
  a = await createUser("alpha", "hash");
  b = await createUser("beta", "hash");
});

afterEach(teardownTestDb);

test("imports, authoritative sync and viewer-specific offers", async () => {
  const movie = makeParsedTitle({
    title: "Orbit",
    offers: [makeParsedOffer()],
  });
  const { id } = movie;
  const stale = {
    ...movie,
    title: "Old",
    genres: ["Comedy"],
    offers: [],
  };

  expect(await insertTitlesIfAbsent([stale, movie])).toBe(1);
  expect(await insertTitlesIfAbsent([stale])).toBe(0);
  expect(await getTitleById(id)).toMatchObject({
    title: "Orbit",
    offers: [{ provider_id: 8 }],
  });

  const sync = { ...stale, title: "New", genres: ["Drama"] };
  await upsertTitles([sync]);
  expect(await getTitleById(id)).toMatchObject({
    title: "New",
    genres: ["Drama"],
    offers: [{ provider_id: 8 }],
  });

  await trackTitle(id, a, "private");
  await updateTrackedVisibility(id, a, false);
  await watchTitle(id, a);
  await setOwnedFormats(a, id, ["dvd"]);

  const integrationId = await createIntegration(a, "plex", "Box", {
    plexToken: "fake",
    serverId: "box",
    serverName: "Box",
    serverUrl: "https://box.invalid",
    plexUsername: "alpha",
    syncMovies: true,
    syncEpisodes: false,
  });

  const item = {
    integrationId,
    userId: a,
    titleId: id,
    mediaType: "movie" as const,
  };

  await upsertPlexLibraryItems([
    { ...item, ratingKey: "1", plexSlug: "A & B" },
  ]);
  await upsertPlexLibraryItems([{ ...item, ratingKey: "2", plexSlug: null }]);

  await upsertTitles([{ ...sync, offersFetched: true }]);

  expect(await getTitleById(id, a)).toMatchObject({
    is_tracked: true,
    is_public: false,
    is_watched: true,
    notes: "private",
    owned_formats: ["dvd"],
    offers: [
      {
        provider_id: 9999,
        url: "https://app.plex.tv/#!/server/box/details?key=%2Flibrary%2Fmetadata%2F2&watchSlug=A%20%26%20B&mediaType=movie",
      },
    ],
  });

  for (const viewer of [b, undefined]) {
    const row = await getTitleById(id, viewer);
    expect(row).toMatchObject({
      id,
      is_tracked: false,
      is_watched: false,
      notes: null,
      owned_formats: [],
      offers: [],
    });
    expect(row?.is_public).toBeUndefined();
  }

  const owned = { daysBack: 0, providers: ["owned"] };
  expect((await getRecentTitles(owned, a)).map((t) => t.id)).toEqual([id]);
  expect(await getRecentTitles(owned, b)).toEqual([]);

  const filters = { daysBack: 0, excludeTracked: true };
  expect(await getRecentTitles(filters, a)).toEqual([]);
  expect((await getRecentTitles(filters, b)).map((t) => t.id)).toEqual([id]);
});

test("leap day, tied streaks, unknown minutes and replay history", async () => {
  const id = "show-77";

  await upsertTitles([
    makeParsedTitle({
      id,
      tmdbId: "77",
      objectType: "SHOW",
      title: "Arc",
      runtimeMinutes: null,
      genres: ["Drama"],
    }),
  ]);

  const minutes = [20, 30, 40, null, 10, 12];

  await upsertEpisodes(
    minutes.map((runtime_minutes, i) => ({
      title_id: id,
      season_number: 1,
      episode_number: i + 1,
      runtime_minutes,
      air_date: "2020-01-01",
      name: null,
      overview: null,
      still_path: null,
    })),
  );

  async function mark(user: string, episode: number, date: string) {
    const [key] = await getEpisodeIdsBySE(id, [{ season: 1, episode }]);
    await watchEpisode(key, user);
    await setWatchedEpisodeWatchedAt(key, user, date);
    return key;
  }

  const first = await mark(a, 1, "2024-02-26");
  await mark(a, 2, "2024-02-27");
  await mark(b, 3, "2024-02-28");
  await mark(a, 3, "2024-02-29");
  const unknown = await mark(a, 4, "2024-02-29");
  await mark(a, 5, "2024-03-01");
  await mark(a, 6, "2025-01-01");

  for (let i = 0; i < 2; i++) {
    await logWatch(a, id, first, "2024-02-26");
  }

  expect(await computeYearInReview(a, 2024)).toMatchObject({
    years: [2025, 2024],
    episodes_watched: 5,
    watch_time_minutes: 100,
    watch_time_unknown_episodes: 1,
    top_genres: [{ genre: "Drama", count: 1 }],
    longest_binge: { title_id: id, days: 2, episodes: 3 },
    most_rewatched: { title_id: id, rewatches: 1 },
    last_watch: { watched_at: "2024-03-01" },
  });

  expect(await getStatsOverview(a)).toMatchObject({
    watched_episodes: 6,
    watch_time_minutes: 112,
    watch_time_unknown_episodes: 1,
  });

  expect(await getStatsOverview(b)).toMatchObject({
    watched_episodes: 1,
    watch_time_minutes: 40,
  });

  await logWatch(a, id, first);
  await logWatch(a, id, first);
  expect((await getUserPace(a)).minutesPerDay).toBeCloseTo(20 / 30);

  await logWatch(a, id, unknown);
  expect((await getUserPace(a)).minutesPerDay).toBeNull();
});
