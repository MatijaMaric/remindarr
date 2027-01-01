import {
  describe,
  it,
  expect,
  beforeEach,
  afterAll,
  spyOn,
  afterEach,
} from "bun:test";
import { setupTestDb, teardownTestDb } from "../../test-utils/setup";
import {
  makeParsedTitle,
  makeParsedOffer,
  makeTmdbMovieDetails,
  makeTmdbTvDetails,
  makeTmdbDiscoverMovie,
  makeTmdbDiscoverTv,
} from "../../test-utils/fixtures";
import {
  parseMovieDetails,
  parseTvDetails,
  parseDiscoverMovie,
  parseDiscoverTv,
  parseSearchResult,
} from "../../tmdb/parser";
import type { ParsedTitle, ParsedOffer } from "../../tmdb/parser";
import {
  upsertTitles,
  insertTitlesIfAbsent,
  insertProvidersIfAbsent,
  getGenresForTitles,
  getGenres,
  getLanguages,
  getTitleById,
  getTitlesByTmdbIds,
  getTitleLabels,
  invalidateFilterCaches,
} from "./titles";
import {
  getDb,
  titles,
  providers,
  offers,
  scores,
  titleGenres,
} from "../schema";
import { eq } from "drizzle-orm";
import * as tracing from "../../tracing";
import * as native from "../../native";
import { getRawDb } from "../bun-db";

beforeEach(() => {
  setupTestDb();
});

afterAll(() => {
  teardownTestDb();
});

describe("upsertTitles", () => {
  it("inserts a title with genres and scores", async () => {
    const title = makeParsedTitle({
      id: "movie-1",
      title: "Test Movie",
      genres: ["Action", "Drama"],
    });
    const count = await upsertTitles([title]);
    expect(count).toBe(1);

    const db = getDb();
    const genres = await db
      .select({ genre: titleGenres.genre })
      .from(titleGenres)
      .where(eq(titleGenres.titleId, "movie-1"))
      .all();
    expect(genres.map((g) => g.genre).sort()).toEqual(["Action", "Drama"]);
  });

  it("replaces genres on re-upsert", async () => {
    const title = makeParsedTitle({
      id: "movie-2",
      genres: ["Action", "Drama"],
    });
    await upsertTitles([title]);

    const updated = makeParsedTitle({ id: "movie-2", genres: ["Comedy"] });
    await upsertTitles([updated]);

    const db = getDb();
    const genres = await db
      .select({ genre: titleGenres.genre })
      .from(titleGenres)
      .where(eq(titleGenres.titleId, "movie-2"))
      .all();
    expect(genres.map((g) => g.genre)).toEqual(["Comedy"]);
  });

  it("inserts offers and preserves deep links across upserts", async () => {
    const offer = makeParsedOffer({
      titleId: "movie-4",
      providerId: 8,
      monetizationType: "FLATRATE",
    });
    const title = makeParsedTitle({ id: "movie-4", offers: [offer] });
    await upsertTitles([title]);

    // Manually set a deep link in the DB to simulate an existing deep link
    const rawDb = getRawDb();
    rawDb
      .prepare(
        "UPDATE offers SET deep_link = 'plex://movie/4' WHERE title_id = 'movie-4'",
      )
      .run();

    // Re-upsert with same offer — deep link should be preserved
    await upsertTitles([title]);

    const deepLinkRow = rawDb
      .prepare("SELECT deep_link FROM offers WHERE title_id = 'movie-4'")
      .get() as { deep_link: string | null };
    expect(deepLinkRow?.deep_link).toBe("plex://movie/4");
  });

  it.each([
    parseMovieDetails(
      makeTmdbMovieDetails({ "watch/providers": { id: 123, results: {} } }),
    ),
    parseTvDetails(
      makeTmdbTvDetails({ "watch/providers": { id: 456, results: {} } }),
    ),
  ])(
    "clears offers after an authoritative empty provider response: $id",
    async (title) => {
      await upsertTitles([
        makeParsedTitle({
          id: title.id,
          offers: [makeParsedOffer({ titleId: title.id })],
        }),
      ]);
      await upsertTitles([title]);
      const rows = await getDb()
        .select()
        .from(offers)
        .where(eq(offers.titleId, title.id))
        .all();
      expect(rows).toHaveLength(0);
    },
  );

  it.each([
    parseMovieDetails(makeTmdbMovieDetails()),
    parseTvDetails(makeTmdbTvDetails()),
    parseDiscoverMovie(makeTmdbDiscoverMovie(), new Map()),
    parseDiscoverTv(makeTmdbDiscoverTv(), new Map()),
    parseSearchResult(
      { id: 123, media_type: "movie", title: "Fallback" },
      new Map(),
    )!,
  ])("preserves offers when provider data is missing: $id", async (title) => {
    await upsertTitles([
      makeParsedTitle({
        id: title.id,
        offers: [makeParsedOffer({ titleId: title.id })],
      }),
    ]);
    await upsertTitles([title]);
    const rows = await getDb()
      .select()
      .from(offers)
      .where(eq(offers.titleId, title.id))
      .all();
    expect(rows).toHaveLength(1);
    expect(rows[0].providerId).toBe(8);
  });

  it("handles empty input without error", async () => {
    const count = await upsertTitles([]);
    expect(count).toBe(0);
  });

  it("upserts multiple titles in a batch", async () => {
    const titles = [
      makeParsedTitle({ id: "movie-10", title: "Movie Ten" }),
      makeParsedTitle({ id: "movie-11", title: "Movie Eleven" }),
      makeParsedTitle({ id: "movie-12", title: "Movie Twelve" }),
    ];
    const count = await upsertTitles(titles);
    expect(count).toBe(3);
  });
});

describe("multi-row writes", () => {
  // Include sparse and dense titles, repeated providers and repeated titles.
  const OFFER_COUNTS = [0, 1, 5, 11, 12, 15, 25, 3, 3, 3, 3, 3, 0];

  function makeBatch(version: string, offerShift: number) {
    const batch = OFFER_COUNTS.map((count, i) => {
      const id = `movie-${i}`;
      return makeParsedTitle({
        id,
        title: `${version} ${i}`,
        tmdbId: String(i),
        genres: i === 4 ? undefined : [version, "Drama", "Drama", `G${i}`],
        offersFetched: i === 12,
        offers: Array.from({ length: count }, (_, n) =>
          makeParsedOffer({
            titleId: id,
            // Repeats providers within a title, with and without the same type.
            providerId: ((n + offerShift) % 7) + 1,
            monetizationType: n % 2 ? "RENT" : "FLATRATE",
            priceValue: n,
            url: `https://example.com/${version}/${i}/${n}`,
          }),
        ),
        scores: { imdbScore: i, imdbVotes: null, tmdbScore: offerShift },
      });
    });
    // The same titles again: the later entry wins, but an entry without offer
    // data must not clear the offers written by the earlier one.
    batch.splice(
      3,
      0,
      makeParsedTitle({ ...batch[2], title: `${version} again`, offers: [] }),
    );
    batch.push(
      makeParsedTitle({
        ...batch[1],
        genres: ["Late"],
        offers: [
          makeParsedOffer({ titleId: "movie-1", providerId: 384 }),
          makeParsedOffer({ titleId: "movie-1", providerId: 9 }),
        ],
      }),
    );
    return batch;
  }

  const TABLES = {
    titles: "SELECT * FROM titles ORDER BY rowid",
    providers: "SELECT * FROM providers ORDER BY id",
    title_genres: "SELECT * FROM title_genres ORDER BY title_id, rowid",
    offers: "SELECT * FROM offers ORDER BY title_id, id",
    scores: "SELECT * FROM scores ORDER BY title_id",
  };
  const dump = () =>
    Object.fromEntries(
      Object.entries(TABLES).map(([table, query]) => [
        table,
        (getRawDb().prepare(query).all() as Record<string, unknown>[]).map(
          ({ updated_at: _updatedAt, ...row }) => {
            // Offer ids depend on how many rows were ever written.
            if (table === "offers") delete row.id;
            return row;
          },
        ),
      ]),
    );

  async function run(write: (batch: ParsedTitle[]) => Promise<unknown>) {
    setupTestDb();
    await write(makeBatch("old", 0));
    const inserted = dump();

    // movie-12 has an offer to clear and movie-1 a link on a remapped provider.
    const raw = getRawDb();
    raw.run(
      "INSERT INTO offers (title_id, provider_id, monetization_type) VALUES ('movie-12', 1, 'BUY')",
    );
    raw.run("INSERT INTO providers (id, name) VALUES (1899, 'HBO Max')");
    raw.run("UPDATE offers SET provider_id = 1899 WHERE provider_id = 384");
    raw.run(
      "UPDATE offers SET deep_link = 'app://' || title_id || '/' || provider_id || '/' || monetization_type",
    );
    await write(makeBatch("new", 2));
    return { inserted, updated: dump() };
  }

  it("stores the same rows as writing one title at a time", async () => {
    const single = await run(async (batch) => {
      for (const title of batch) await upsertTitles([title]);
    });
    const multi = await run(upsertTitles);
    expect(multi).toEqual(single);

    const offersOf = (id: string, rows = multi.updated.offers) =>
      rows.filter((o) => o.title_id === id);
    expect(offersOf("movie-6")).toHaveLength(25);
    expect(offersOf("movie-2")).toHaveLength(5);
    expect(offersOf("movie-12", multi.inserted.offers)).toHaveLength(0);
    expect(offersOf("movie-12")).toHaveLength(0);
    // movie-10 keeps its own links, not those of the titles written with it.
    expect(offersOf("movie-10").map((o) => o.deep_link)).toEqual([
      "app://movie-10/3/FLATRATE",
      null,
      null,
    ]);
  });

  it("rolls back changes to every table when an offer insert fails mid-sync", async () => {
    await upsertTitles(makeBatch("old", 0));
    const raw = getRawDb();
    raw.run("UPDATE offers SET deep_link = 'app://old/' || id");
    const before = dump();
    raw.exec(`
      CREATE TRIGGER reject_offer BEFORE INSERT ON offers
      WHEN NEW.title_id = 'movie-6'
      BEGIN
        SELECT RAISE(ABORT, 'fixture failure after deleting existing offers');
      END;
    `);
    const failure = await upsertTitles(makeBatch("new", 2)).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(dump()).toEqual(before);
    raw.exec("DROP TRIGGER reject_offer");
    expect(await upsertTitles(makeBatch("retry", 3))).toBe(
      OFFER_COUNTS.length + 2,
    );
    expect(dump().titles[0].title).toBe("retry 0");
  });

  it("commits 10 titles with 15 offers each in a single transaction", async () => {
    const batch = Array.from({ length: 10 }, (_, i) =>
      makeParsedTitle({
        id: `movie-${i}`,
        offers: Array.from({ length: 15 }, (_, n) =>
          makeParsedOffer({ titleId: `movie-${i}`, providerId: n + 1 }),
        ),
      }),
    );
    expect(await upsertTitles(batch)).toBe(10);
    const rows = dump();
    expect(rows.offers).toHaveLength(150);
    expect(rows.providers).toHaveLength(15);
    expect(rows.title_genres).toHaveLength(20);
    expect(rows.scores).toHaveLength(10);
    expect(getRawDb().query("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("rolls back newly imported rows on an error and accepts a retry", async () => {
    const batch = makeBatch("import", 1);
    const raw = getRawDb();
    raw.exec(`
      CREATE TRIGGER reject_genre BEFORE INSERT ON title_genres
      WHEN NEW.title_id = 'movie-8'
      BEGIN
        SELECT RAISE(ABORT, 'fixture error');
      END;
    `);
    const failure = await insertTitlesIfAbsent(batch).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    for (const rows of Object.values(dump())) expect(rows).toEqual([]);
    raw.exec("DROP TRIGGER reject_genre");
    expect(await insertTitlesIfAbsent(batch)).toBe(OFFER_COUNTS.length);
    expect(await insertTitlesIfAbsent(batch)).toBe(0);
    const rows = dump();
    expect(rows.titles.map((t) => t.id)).toEqual(
      OFFER_COUNTS.map((_, i) => `movie-${i}`),
    );
    expect(rows.titles[2].title).toBe("import again");
    expect(rows.offers.filter((o) => o.title_id === "movie-2")).toEqual([]);
    expect(rows.title_genres.filter((g) => g.title_id === "movie-1")).toEqual([
      { title_id: "movie-1", genre: "Late" },
    ]);
  });
});

// Exercise the public write paths so these tests see the same transaction and
// parser-to-SQL conversion as a full sync.
function syncOne(fields: Partial<ParsedTitle>) {
  return upsertTitles([makeParsedTitle(fields)]);
}

describe("catalog providers", () => {
  it("takes metadata from the first occurrence of each provider in a batch", async () => {
    await upsertTitles([
      makeParsedTitle({
        offers: [
          makeParsedOffer(),
          makeParsedOffer({ providerId: 9, providerName: "Prime" }),
        ],
      }),
      makeParsedTitle({
        id: "another",
        offers: [
          makeParsedOffer({ titleId: "another", providerName: "Duplicate" }),
        ],
      }),
    ]);
    const rows = await getDb().select().from(providers).all();
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(rows).toHaveLength(2);
    expect(byId.get(8)?.name).toBe("Netflix");
    expect(byId.get(8)?.technicalName).toBe("netflix");
    expect(byId.get(9)?.name).toBe("Prime");
  });

  it("updates provider metadata on the next sync", async () => {
    await syncOne({ offers: [makeParsedOffer()] });
    await syncOne({
      offers: [
        makeParsedOffer({
          providerName: "Netflix Renamed",
          providerTechnicalName: "nf",
          providerIconUrl: "n2.png",
        }),
      ],
    });
    const row = await getDb()
      .select()
      .from(providers)
      .where(eq(providers.id, 8))
      .get();
    expect(row?.name).toBe("Netflix Renamed");
    expect(row?.technicalName).toBe("nf");
    expect(row?.iconUrl).toBe("n2.png");
  });

  it("is a no-op for empty provider and title lists", async () => {
    await insertProvidersIfAbsent([]);
    await upsertTitles([]);
    await syncOne({ offers: [] });
    expect(await getDb().select().from(providers).all()).toEqual([]);
  });

  it("allows registering unsynced subscriptions without overriding synced metadata", async () => {
    await syncOne({ offers: [makeParsedOffer()] });
    await insertProvidersIfAbsent(
      Array.from({ length: 250 }, (_, i) => ({
        id: i + 1,
        name: "Service",
        technicalName: "svc",
        iconUrl: "service.png",
      })),
    );
    const rows = await getDb().select().from(providers).all();
    expect(rows).toHaveLength(250);
    expect(rows.find((r) => r.id === 8)?.name).toBe("Netflix");
  });
});

describe("catalog metadata", () => {
  it("inserts a new title row", async () => {
    await syncOne({ id: "movie-row-1", title: "Row Test" });
    const row = await getDb()
      .select()
      .from(titles)
      .where(eq(titles.id, "movie-row-1"))
      .get();
    expect(row?.title).toBe("Row Test");
    expect(row?.objectType).toBe("MOVIE");
  });

  it("updates mutable fields and keeps enrichment flags and object type", async () => {
    await syncOne({
      id: "movie-row-2",
      title: "Original",
      shortDescription: "old",
    });
    getRawDb().run(`UPDATE titles SET backdrop_checked=1, offers_checked=1,
      sa_fetched_at='2026-01-01', updated_at='2000-01-01'`);
    await syncOne({
      id: "movie-row-2",
      title: "Renamed",
      shortDescription: "new",
      objectType: "SHOW",
      originalTitle: "Novi film",
      releaseYear: 2027,
      releaseDate: "2027-01-02",
      runtimeMinutes: 155,
      originalLanguage: "hr",
      imdbId: "tt123",
      tmdbId: "433",
      posterUrl: "new.png",
      backdropUrl: "back.png",
      ageCertification: "PG",
      tmdbUrl: "/movie/433",
    });
    const row = await getDb()
      .select()
      .from(titles)
      .where(eq(titles.id, "movie-row-2"))
      .get();
    expect(row).toMatchObject({
      id: "movie-row-2",
      objectType: "MOVIE",
      title: "Renamed",
      shortDescription: "new",
      originalTitle: "Novi film",
      releaseYear: 2027,
      releaseDate: "2027-01-02",
      runtimeMinutes: 155,
      originalLanguage: "hr",
      imdbId: "tt123",
      tmdbId: "433",
      posterUrl: "new.png",
      backdropUrl: "back.png",
      ageCertification: "PG",
      tmdbUrl: "/movie/433",
      backdropChecked: 1,
      offersChecked: 1,
      saFetchedAt: "2026-01-01",
    });
    expect(row?.updatedAt).not.toBe("2000-01-01");
  });

  it("deduplicates genres and returns each title once for large input lists", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `g-${i}`);
    await upsertTitles(
      ids.map((id) =>
        makeParsedTitle({ id, genres: ["Action", "Drama", "Drama"] }),
      ),
    );
    const result = await getGenresForTitles([...ids, ...ids]);
    expect(result.size).toBe(ids.length);
    for (const id of ids)
      expect(result.get(id)?.sort()).toEqual(["Action", "Drama"]);
  });

  it("replaces existing genres rather than appending", async () => {
    await syncOne({ id: "movie-g-2", genres: ["Action"] });
    await syncOne({ id: "movie-g-2", genres: ["Comedy", "Romance"] });
    expect(
      (await getGenresForTitles(["movie-g-2"])).get("movie-g-2")?.sort(),
    ).toEqual(["Comedy", "Romance"]);
  });

  it.each([
    { state: "empty", genres: new Array<string>() },
    { state: "absent", genres: undefined },
  ])("clears genres when $state", async ({ genres }) => {
    await syncOne({ id: "movie-g-3", genres: ["Action"] });
    await syncOne({ id: "movie-g-3", genres });
    expect((await getGenresForTitles(["movie-g-3"])).size).toBe(0);
  });

  it("inserts and updates scores on conflict", async () => {
    const first = { imdbScore: 7.5, imdbVotes: 100, tmdbScore: 6.9 };
    const second = { imdbScore: 8.1, imdbVotes: 999, tmdbScore: 8.0 };
    for (const values of [first, second]) {
      await syncOne({ id: "movie-s-1", scores: values });
      const row = await getDb()
        .select()
        .from(scores)
        .where(eq(scores.titleId, "movie-s-1"))
        .get();
      expect(row).toEqual({ titleId: "movie-s-1", ...values });
    }
  });

  it("accepts null score values", async () => {
    await syncOne({
      id: "movie-s-3",
      scores: { imdbScore: null, imdbVotes: null, tmdbScore: null },
    });
    const row = await getDb()
      .select()
      .from(scores)
      .where(eq(scores.titleId, "movie-s-3"))
      .get();
    expect(row?.imdbScore).toBeNull();
    expect(row?.imdbVotes).toBeNull();
    expect(row?.tmdbScore).toBeNull();
  });

  it("preserves fractional runtime minutes accepted by the tracking API", async () => {
    const title = makeParsedTitle({ runtimeMinutes: 94.5 });
    expect(await insertTitlesIfAbsent([title])).toBe(1);
    expect((await getTitleById(title.id))?.runtime_minutes).toBe(94.5);
  });
});

describe("catalog offers", () => {
  it("stores offer fields under the parent title", async () => {
    const offer = makeParsedOffer({
      titleId: "movie-o-1",
      providerId: 8,
      monetizationType: "RENT",
      presentationType: "HD",
      priceValue: 3.99,
      priceCurrency: "EUR",
      availableTo: "2027-02-01",
    });
    await syncOne({ id: "movie-o-1", offers: [offer] });
    const rows = await getDb()
      .select()
      .from(offers)
      .where(eq(offers.titleId, "movie-o-1"))
      .all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      providerId: 8,
      monetizationType: "RENT",
      presentationType: "HD",
      url: offer.url,
      priceValue: 3.99,
      priceCurrency: "EUR",
      availableTo: "2027-02-01",
    });
  });

  it.each([
    [1899, 384],
    [119, 9],
  ])("preserves deep links when remapping %i to %i", async (oldId, newId) => {
    const id = "movie-o-3";
    await syncOne({
      id,
      offers: [makeParsedOffer({ titleId: id, providerId: oldId })],
    });
    getRawDb().run("UPDATE offers SET deep_link='app://deep'");
    await syncOne({
      id,
      offers: [
        makeParsedOffer({ titleId: id, providerId: newId }),
        makeParsedOffer({
          titleId: id,
          providerId: newId,
          monetizationType: "BUY",
        }),
      ],
    });
    const rows = getRawDb()
      .query("SELECT monetization_type, deep_link FROM offers ORDER BY id")
      .all();
    expect(rows).toEqual([
      { monetization_type: "FLATRATE", deep_link: "app://deep" },
      { monetization_type: "BUY", deep_link: null },
    ]);
  });

  it("leaves offers untouched when no fresh data is supplied", async () => {
    await syncOne({ offers: [makeParsedOffer()] });
    const existing = await getDb().select().from(offers).all();
    await syncOne({ offers: [] });
    expect(await getDb().select().from(offers).all()).toEqual(existing);
  });
});

describe("getGenres / getLanguages — TTL cache", () => {
  let traceSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    invalidateFilterCaches();
    traceSpy = spyOn(tracing, "traceDbQuery");
  });

  afterEach(() => {
    traceSpy.mockRestore();
    invalidateFilterCaches();
  });

  it.each([
    { name: "genres", read: getGenres },
    { name: "languages", read: getLanguages },
  ])(
    "shares concurrent $name reads but evicts outstanding queries on sync",
    async ({ read }) => {
      const pending = read();
      expect(read()).toBe(pending);
      invalidateFilterCaches();
      await pending;
      await read();
      await read();
      expect(traceSpy).toHaveBeenCalledTimes(2);
    },
  );

  it("allows retry after a transient query failure", async () => {
    const query = spyOn(native, "nativeQuery").mockRejectedValueOnce(
      new Error("test failure"),
    );
    try {
      const failure = await getGenres().catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
    } finally {
      query.mockRestore();
    }
    expect(await getGenres()).toEqual([]);
    expect(traceSpy).toHaveBeenCalledTimes(2);
  });
});

// ─── getTitlesByTmdbIds ───────────────────────────────────────────────────────

describe("getTitlesByTmdbIds", () => {
  it("returns [] for empty input", async () => {
    const result = await getTitlesByTmdbIds([]);
    expect(result).toEqual([]);
  });

  it("returns [] when none of the IDs exist in DB", async () => {
    const result = await getTitlesByTmdbIds([
      { tmdbId: 999999, objectType: "MOVIE" },
    ]);
    expect(result).toEqual([]);
  });

  it("returns a ParsedTitle for a stored movie with genres and scores", async () => {
    const title = makeParsedTitle({
      id: "movie-501",
      tmdbId: "501",
      objectType: "MOVIE",
      title: "DB Movie",
      genres: ["Action", "Drama"],
      scores: { imdbScore: 7.5, imdbVotes: 1000, tmdbScore: 7.8 },
    });
    await upsertTitles([title]);

    const result = await getTitlesByTmdbIds([
      { tmdbId: 501, objectType: "MOVIE" },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("movie-501");
    expect(result[0].objectType).toBe("MOVIE");
    expect(result[0].title).toBe("DB Movie");
    expect(result[0].genres.sort()).toEqual(["Action", "Drama"]);
    expect(result[0].scores.imdbScore).toBe(7.5);
    expect(result[0].scores.tmdbScore).toBe(7.8);
    expect(Array.isArray(result[0].offers)).toBe(true);
  });

  it("returns a ParsedTitle for a stored show", async () => {
    const title = makeParsedTitle({
      id: "tv-601",
      tmdbId: "601",
      objectType: "SHOW",
      title: "DB Show",
      genres: ["Drama"],
    });
    await upsertTitles([title]);

    const result = await getTitlesByTmdbIds([
      { tmdbId: 601, objectType: "SHOW" },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("tv-601");
    expect(result[0].objectType).toBe("SHOW");
  });

  it("returns offers when title has associated offers", async () => {
    const offer = makeParsedOffer({
      titleId: "movie-701",
      providerId: 8,
      monetizationType: "FLATRATE",
    });
    const title = makeParsedTitle({
      id: "movie-701",
      tmdbId: "701",
      objectType: "MOVIE",
      title: "Movie With Offers",
      offers: [offer],
    });
    await upsertTitles([title]);

    const result = await getTitlesByTmdbIds([
      { tmdbId: 701, objectType: "MOVIE" },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].offers.length).toBeGreaterThan(0);
    const foundOffer = result[0].offers.find(
      (o: ParsedOffer) => o.providerId === 8,
    );
    expect(foundOffer).toBeDefined();
    expect(foundOffer?.monetizationType).toBe("FLATRATE");
  });

  it("handles mixed MOVIE and SHOW lookups in one batch", async () => {
    const movie = makeParsedTitle({
      id: "movie-801",
      tmdbId: "801",
      objectType: "MOVIE",
      title: "Batch Movie",
    });
    const show = makeParsedTitle({
      id: "tv-802",
      tmdbId: "802",
      objectType: "SHOW",
      title: "Batch Show",
    });
    await upsertTitles([movie, show]);

    const result = await getTitlesByTmdbIds([
      { tmdbId: 801, objectType: "MOVIE" },
      { tmdbId: 802, objectType: "SHOW" },
    ]);
    expect(result).toHaveLength(2);
    const ids = result.map((r) => r.id).sort();
    expect(ids).toEqual(["movie-801", "tv-802"]);
  });

  it("silently omits IDs that don't exist in DB", async () => {
    const movie = makeParsedTitle({
      id: "movie-901",
      tmdbId: "901",
      objectType: "MOVIE",
      title: "Existing Movie",
    });
    await upsertTitles([movie]);

    const result = await getTitlesByTmdbIds([
      { tmdbId: 901, objectType: "MOVIE" },
      { tmdbId: 902, objectType: "MOVIE" }, // doesn't exist
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("movie-901");
  });
});

describe("getTitleLabels", () => {
  it("returns an empty map for no titles", async () => {
    const result = await getTitleLabels([]);
    expect(result.size).toBe(0);
  });

  it("returns title and poster and omits unknown ids", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-label-1",
        tmdbId: "501",
        title: "Labeled",
        posterUrl: "https://example.com/p.jpg",
      }),
    ]);
    const result = await getTitleLabels(["movie-label-1", "missing-title"]);
    expect(result.get("movie-label-1")).toEqual({
      title: "Labeled",
      poster_url: "https://example.com/p.jpg",
    });
    expect(result.has("missing-title")).toBe(false);
  });

  it("returns every label for a large list", async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `label-chunk-${i}`);
    await upsertTitles(
      ids.map((id, i) =>
        makeParsedTitle({
          id,
          tmdbId: String(2000 + i),
          title: `Label ${i}`,
          posterUrl: null,
        }),
      ),
    );
    const result = await getTitleLabels(ids);
    expect(result.size).toBe(ids.length);
    expect(result.get(ids[100])).toEqual({
      title: "Label 100",
      poster_url: null,
    });
  });
});

describe("insertTitlesIfAbsent", () => {
  it("only imports one complete version when two requests add the same title", async () => {
    const competing = ["first", "second"].map((version, index) =>
      makeParsedTitle({
        title: version,
        genres: [version],
        offers: [
          makeParsedOffer({ providerId: index + 10, providerName: version }),
        ],
      }),
    );
    const counts = await Promise.all(
      competing.map((title) => insertTitlesIfAbsent([title])),
    );
    expect(counts.toSorted()).toEqual([0, 1]);
    const winner = competing[counts.indexOf(1)];
    const row = await getTitleById(winner.id);
    expect(row?.title).toBe(winner.title);
    expect(row?.genres).toEqual(winner.genres);
    expect(row?.offers).toHaveLength(1);
    expect(row?.offers[0].provider_name).toBe(winner.title);
    expect(await getDb().select().from(providers).all()).toHaveLength(1);
  });

  it("prevents a new imported title from renaming a known provider", async () => {
    await syncOne({ offers: [makeParsedOffer()] });
    await insertTitlesIfAbsent([
      makeParsedTitle({
        id: "movie-new",
        offers: [
          makeParsedOffer({ titleId: "movie-new", providerName: "Different" }),
        ],
      }),
    ]);
    const imported = await getTitleById("movie-new");
    expect(imported?.offers[0].provider_name).toBe("Netflix");
  });

  it("inserts new titles and leaves existing titles and providers unchanged", async () => {
    await upsertTitles([
      makeParsedTitle({
        id: "movie-keep",
        title: "Original",
        posterUrl: "https://image.tmdb.org/keep.jpg",
        tmdbId: "1",
        genres: ["Drama"],
        offers: [
          makeParsedOffer({
            titleId: "movie-keep",
            providerName: "Netflix",
          }),
        ],
      }),
    ]);

    const count = await insertTitlesIfAbsent([
      makeParsedTitle({
        id: "movie-keep",
        title: "Hijacked",
        posterUrl: "https://evil.example/p.jpg",
        tmdbId: "9",
        genres: ["Horror"],
        offers: [
          makeParsedOffer({
            titleId: "movie-keep",
            providerName: "Hacked",
          }),
        ],
      }),
      ...Array.from({ length: 7 }, (_, i) =>
        makeParsedTitle({
          id: `movie-new-${i}`,
          title: `New ${i}`,
          tmdbId: String(1000 + i),
          genres: ["Comedy"],
          offers:
            i === 0
              ? [
                  makeParsedOffer({
                    titleId: "movie-new-0",
                    providerId: 99,
                    providerName: "NewFlix",
                    providerTechnicalName: "newflix",
                  }),
                ]
              : [],
        }),
      ),
    ]);
    expect(count).toBe(7);

    const db = getDb();
    const kept = await db
      .select({
        title: titles.title,
        posterUrl: titles.posterUrl,
        tmdbId: titles.tmdbId,
      })
      .from(titles)
      .where(eq(titles.id, "movie-keep"))
      .get();
    expect(kept).toEqual({
      title: "Original",
      posterUrl: "https://image.tmdb.org/keep.jpg",
      tmdbId: "1",
    });

    const keptGenres = await db
      .select({ genre: titleGenres.genre })
      .from(titleGenres)
      .where(eq(titleGenres.titleId, "movie-keep"))
      .all();
    expect(keptGenres.map((g) => g.genre)).toEqual(["Drama"]);

    const keptOffers = await db
      .select({ providerId: offers.providerId })
      .from(offers)
      .where(eq(offers.titleId, "movie-keep"))
      .all();
    expect(keptOffers).toEqual([{ providerId: 8 }]);

    const provider = await db
      .select({ name: providers.name })
      .from(providers)
      .where(eq(providers.id, 8))
      .get();
    expect(provider?.name).toBe("Netflix");

    const inserted = await db
      .select({ id: titles.id })
      .from(titles)
      .where(eq(titles.id, "movie-new-6"))
      .get();
    expect(inserted?.id).toBe("movie-new-6");

    const newOffer = await db
      .select({ providerId: offers.providerId })
      .from(offers)
      .where(eq(offers.titleId, "movie-new-0"))
      .all();
    expect(newOffer).toEqual([{ providerId: 99 }]);
    const newProvider = await db
      .select({ name: providers.name })
      .from(providers)
      .where(eq(providers.id, 99))
      .get();
    expect(newProvider?.name).toBe("NewFlix");
  });
});
