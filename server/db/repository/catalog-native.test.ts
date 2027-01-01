import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { getRawDb } from "../bun-db";
import { setupTestDb, teardownTestDb } from "../../test-utils/setup";
import { makeParsedOffer, makeParsedTitle } from "../../test-utils/fixtures";
import { createUser } from "./users";
import { getOffersWithPlex } from "./offers";
import { upsertPlexLibraryItems } from "./plex-library";
import { setOwnedFormats } from "./owned-media";
import {
  getRecentTitles,
  getTitleById,
  getTitlesByMonth,
  getTitlesByTmdbIds,
  searchLocalTitles,
  upsertTitles,
} from "./titles";

beforeEach(setupTestDb);
afterEach(teardownTestDb);

describe("native catalog", () => {
  it("preserves equal-date order across mixed movie and show release pages", async () => {
    await upsertTitles([
      makeParsedTitle({ id: "tv-9", objectType: "SHOW" }),
      makeParsedTitle({ id: "movie-2" }),
      makeParsedTitle({ id: "movie-1" }),
      makeParsedTitle({ id: "tv-8", objectType: "SHOW" }),
    ]);
    const filters = { objectTypes: ["MOVIE", "SHOW"], daysBack: 0, limit: 2 };
    const first = await getRecentTitles(filters);
    const second = await getRecentTitles({ ...filters, offset: 2 });
    expect(first.map((item) => item.id)).toEqual(["movie-2", "movie-1"]);
    expect(second.map((item) => item.id)).toEqual(["tv-9", "tv-8"]);
  });

  it("preserves fractional values from legacy imports in both response shapes", async () => {
    await upsertTitles([makeParsedTitle()]);
    getRawDb().run(
      "UPDATE titles SET runtime_minutes = 95.5 WHERE id = 'movie-123'",
    );
    const detail = await getTitleById("movie-123");
    const [cached] = await getTitlesByTmdbIds([
      { objectType: "MOVIE", tmdbId: 123 },
    ]);
    expect(detail?.runtime_minutes).toBe(95.5);
    expect(cached.runtimeMinutes).toBe(95.5);
  });

  it("keeps notes, visibility, owned copies, watched state and Plex offers local to their viewer", async () => {
    const owner = await createUser("owner", "hash");
    const other = await createUser("other", "hash");
    const title = makeParsedTitle({ offers: [makeParsedOffer()] });
    await upsertTitles([title]);
    const db = getRawDb();
    db.run(
      "INSERT INTO tracked (user_id,title_id,public,notes) VALUES (?, ?, 0, 'private note')",
      [owner, title.id],
    );
    db.run("INSERT INTO watched_titles (user_id,title_id) VALUES (?, ?)", [
      owner,
      title.id,
    ]);
    db.run(
      "UPDATE offers SET deep_link = 'https://provider.test/item' WHERE title_id = ?",
      [title.id],
    );
    db.run(
      "INSERT INTO integrations (id,user_id,provider,name,config) VALUES ('plex-1', ?, 'plex', 'Plex', ?)",
      [
        owner,
        JSON.stringify({ serverId: "example", plexToken: "secret-sentinel" }),
      ],
    );
    await setOwnedFormats(owner, title.id, ["dvd", "bluray"]);
    await upsertPlexLibraryItems([
      {
        integrationId: "plex-1",
        userId: owner,
        titleId: title.id,
        ratingKey: "key/2",
        mediaType: "movie",
        plexSlug: "Život! (2024) & 100%",
      },
    ]);

    // Compare the local link, including encoded Android hints, with the
    // independent Plex integration used on watchlists and notifications.
    const expectedOffers =
      (await getOffersWithPlex([title.id], owner)).get(title.id) ?? [];
    const detail = await getTitleById(title.id, owner);
    expect(detail).toMatchObject({
      is_tracked: true,
      is_public: false,
      is_watched: true,
      notes: "private note",
      owned_formats: ["bluray", "dvd"],
    });
    expect(detail?.offers).toEqual(expectedOffers);
    expect(detail?.offers[0].provider_name).toBe("Plex");
    expect(detail?.offers[1].url).toBe("https://provider.test/item");
    expect(JSON.stringify(detail)).not.toContain("secret-sentinel");
    for (const viewer of [undefined, other]) {
      const stranger = await getTitleById(title.id, viewer);
      expect(stranger).toMatchObject({
        is_tracked: false,
        is_watched: false,
        notes: null,
        owned_formats: [],
      });
      expect(stranger?.is_public).toBeUndefined();
      expect(stranger?.offers.map((o) => o.provider_name)).toEqual(["Netflix"]);
    }

    const [cached] = await getTitlesByTmdbIds([
      { objectType: "MOVIE", tmdbId: 123 },
    ]);
    expect(cached).toEqual({
      ...title,
      offers: [makeParsedOffer({ url: "https://provider.test/item" })],
    });
    expect(
      await getRecentTitles({ daysBack: 0, providers: ["owned"] }, other),
    ).toEqual([]);
    const [mine] = await getRecentTitles(
      { daysBack: 0, providers: ["owned"] },
      owner,
    );
    expect(mine.offers).toEqual(expectedOffers);
    expect(mine).not.toHaveProperty("notes");
    expect(mine).not.toHaveProperty("is_public");
  });

  it("returns tracked calendar releases across a year boundary with provider ID or technical name", async () => {
    const user = await createUser("calendar", "hash");
    await upsertTitles([
      makeParsedTitle({
        releaseDate: "2025-12-31",
        offers: [makeParsedOffer()],
      }),
      makeParsedTitle({ id: "movie-2", releaseDate: "2026-01-01" }),
      makeParsedTitle({ id: "movie-3", releaseDate: "2025-12-01" }),
    ]);
    getRawDb().run(
      "INSERT INTO tracked(user_id,title_id) VALUES (?, 'movie-123'), (?, 'movie-2')",
      [user, user],
    );
    for (const provider of [undefined, "8", "netflix"]) {
      const rows = await getTitlesByMonth({ month: "2025-12", provider }, user);
      expect(rows.map((t) => t.id)).toEqual(["movie-123"]);
      expect(rows[0].is_tracked).toBe(true);
    }
    expect(await getTitlesByMonth({ month: "2025-12" })).toEqual([]);
    expect(
      (await getTitlesByMonth({ month: "2026-01" }, user)).map((t) => t.id),
    ).toEqual(["movie-2"]);
  });

  it("binds long provider lists, combines filters and preserves legacy search score semantics", async () => {
    await upsertTitles([
      makeParsedTitle({
        offers: [makeParsedOffer()],
        originalLanguage: "hr",
        genres: ["Fantasy"],
      }),
      makeParsedTitle({
        id: "movie-2",
        scores: { imdbScore: 5, imdbVotes: null, tmdbScore: 9 },
      }),
    ]);
    const rows = await getRecentTitles({
      daysBack: 0,
      languages: ["hr", "es"],
      genres: ["Fantasy", "Science Fiction"],
      providers: [
        ...Array.from({ length: 1_100 }, (_, i) => String(i + 100)),
        "netflix",
        "owned",
      ],
      objectTypes: ["MOVIE", "SHOW"],
    });
    expect(rows.map((t) => t.id)).toEqual(["movie-123"]);
    expect(
      (
        await searchLocalTitles("Test", 10, undefined, {
          yearMin: 2023,
          yearMax: 2025,
          minRating: 7.3,
        })
      ).map((t) => t.id),
    ).toEqual(["movie-123"]);
  });
});
