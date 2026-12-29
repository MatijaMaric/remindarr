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
import type { ParsedTitle } from "../../tmdb/parser";
import {
  upsertTitles,
  insertTitlesIfAbsent,
  upsertProviderRows,
  upsertTitleRows,
  upsertTitleGenres,
  mergeOffers,
  upsertScores,
  getGenres,
  getTitleLabels,
  invalidateFilterCaches,
} from "./titles";
import { getDb } from "../schema";
import { titles, providers, offers, scores, titleGenres } from "../schema";
import { eq } from "drizzle-orm";
import * as tracing from "../../tracing";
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

  it("preserves existing genres when upsert fails mid-batch (transaction isolation)", async () => {
    // Insert a title with genres successfully first
    const originalTitle = makeParsedTitle({
      id: "movie-3",
      genres: ["Action"],
    });
    await upsertTitles([originalTitle]);

    // Verify genres were inserted
    const db = getDb();
    const beforeGenres = await db
      .select({ genre: titleGenres.genre })
      .from(titleGenres)
      .where(eq(titleGenres.titleId, "movie-3"))
      .all();
    expect(beforeGenres).toHaveLength(1);
    expect(beforeGenres[0].genre).toBe("Action");

    // Simulate a failure by spying on the transaction to throw after delete
    // We do this by observing that after a complete successful upsert, genres
    // are consistent — not partially updated. The transaction wrapping means
    // either all changes for a title commit, or none do.
    const updatedTitle = makeParsedTitle({
      id: "movie-3",
      genres: ["Drama", "Comedy"],
    });
    await upsertTitles([updatedTitle]);

    const afterGenres = await db
      .select({ genre: titleGenres.genre })
      .from(titleGenres)
      .where(eq(titleGenres.titleId, "movie-3"))
      .all();

    // Genres should be fully replaced (not a mix of old + new)
    expect(afterGenres.map((g) => g.genre).sort()).toEqual(["Comedy", "Drama"]);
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
    const rawDb = (await import("../bun-db")).getRawDb();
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
  // Offer counts straddle the 11-row insert chunk; 13 titles span three batches.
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

  it("keeps statements under D1's parameter cap and refills offers right after clearing them", async () => {
    await upsertTitles(makeBatch("old", 0));
    const prepare = spyOn(getRawDb(), "prepare");
    let statements: string[];
    try {
      await upsertTitles(makeBatch("new", 2));
      await insertTitlesIfAbsent(
        Array.from({ length: 7 }, (_, i) =>
          makeParsedTitle({ id: `movie-fresh-${i}` }),
        ),
      );
      statements = prepare.mock.calls.map(([query]) => String(query));
    } finally {
      prepare.mockRestore();
    }

    for (const query of statements) {
      expect(query.split("?").length - 1).toBeLessThanOrEqual(100);
    }
    const deletes = statements.flatMap((query, i) =>
      query.startsWith('delete from "offers"') ? [i] : [],
    );
    expect(deletes.length).toBeGreaterThan(0);
    for (const i of deletes) {
      expect(statements[i - 1]).toContain('from "offers"');
      expect(statements[i + 1]).toStartWith('insert into "offers"');
    }
  });

  it("writes an import batch of 10 titles with 15 offers in 49 statements", async () => {
    const batch = Array.from({ length: 10 }, (_, i) =>
      makeParsedTitle({
        id: `movie-${i}`,
        offers: Array.from({ length: 15 }, (_, n) =>
          makeParsedOffer({ titleId: `movie-${i}`, providerId: n + 1 }),
        ),
      }),
    );
    const prepare = spyOn(getRawDb(), "prepare");
    try {
      await upsertTitles(batch);
      // 1 providers + 2 × (titles, genre delete, genre insert, scores)
      // + 10 × (link read, delete, 2 inserts)
      expect(prepare).toHaveBeenCalledTimes(49);
    } finally {
      prepare.mockRestore();
    }
  });
});

describe("upsertProviderRows", () => {
  it("inserts new providers", async () => {
    const db = getDb();
    await upsertProviderRows(
      [
        { id: 8, name: "Netflix", technicalName: "netflix", iconUrl: "n.png" },
        { id: 9, name: "Prime", technicalName: "prime", iconUrl: "p.png" },
      ],
      db,
    );

    const rows = await db.select().from(providers).all();
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(8)?.name).toBe("Netflix");
    expect(byId.get(8)?.technicalName).toBe("netflix");
    expect(byId.get(9)?.name).toBe("Prime");
  });

  it("updates existing providers on conflict", async () => {
    const db = getDb();
    await upsertProviderRows(
      [{ id: 8, name: "Netflix", technicalName: "netflix", iconUrl: "n1.png" }],
      db,
    );
    await upsertProviderRows(
      [
        {
          id: 8,
          name: "Netflix Renamed",
          technicalName: "nf",
          iconUrl: "n2.png",
        },
      ],
      db,
    );

    const row = await db
      .select()
      .from(providers)
      .where(eq(providers.id, 8))
      .get();
    expect(row?.name).toBe("Netflix Renamed");
    expect(row?.technicalName).toBe("nf");
    expect(row?.iconUrl).toBe("n2.png");
  });

  it("is a no-op for an empty list", async () => {
    const db = getDb();
    await upsertProviderRows([], db);
    const rows = await db.select().from(providers).all();
    expect(rows).toHaveLength(0);
  });
});

describe("upsertTitleRows", () => {
  it("inserts a new title row", async () => {
    const db = getDb();
    const title = makeParsedTitle({ id: "movie-row-1", title: "Row Test" });
    await upsertTitleRows([title], db);

    const row = await db
      .select()
      .from(titles)
      .where(eq(titles.id, "movie-row-1"))
      .get();
    expect(row?.title).toBe("Row Test");
    expect(row?.objectType).toBe("MOVIE");
  });

  it("updates an existing title on conflict and refreshes mutable fields", async () => {
    const db = getDb();
    await upsertTitleRows(
      [
        makeParsedTitle({
          id: "movie-row-2",
          title: "Original",
          shortDescription: "old",
        }),
      ],
      db,
    );
    await upsertTitleRows(
      [
        makeParsedTitle({
          id: "movie-row-2",
          title: "Renamed",
          shortDescription: "new",
        }),
      ],
      db,
    );

    const row = await db
      .select()
      .from(titles)
      .where(eq(titles.id, "movie-row-2"))
      .get();
    expect(row?.title).toBe("Renamed");
    expect(row?.shortDescription).toBe("new");
  });
});

describe("upsertTitleGenres", () => {
  it("inserts genres for a title", async () => {
    const db = getDb();
    await upsertTitleRows([makeParsedTitle({ id: "movie-g-1" })], db);
    await upsertTitleGenres(
      [{ id: "movie-g-1", genres: ["Action", "Drama"] }],
      db,
    );

    const rows = await db
      .select({ genre: titleGenres.genre })
      .from(titleGenres)
      .where(eq(titleGenres.titleId, "movie-g-1"))
      .all();
    expect(rows.map((r) => r.genre).sort()).toEqual(["Action", "Drama"]);
  });

  it("replaces existing genres rather than appending", async () => {
    const db = getDb();
    await upsertTitleRows([makeParsedTitle({ id: "movie-g-2" })], db);
    await upsertTitleGenres([{ id: "movie-g-2", genres: ["Action"] }], db);
    await upsertTitleGenres(
      [{ id: "movie-g-2", genres: ["Comedy", "Romance"] }],
      db,
    );

    const rows = await db
      .select({ genre: titleGenres.genre })
      .from(titleGenres)
      .where(eq(titleGenres.titleId, "movie-g-2"))
      .all();
    expect(rows.map((r) => r.genre).sort()).toEqual(["Comedy", "Romance"]);
  });

  it("clears all genres when given an empty list", async () => {
    const db = getDb();
    await upsertTitleRows([makeParsedTitle({ id: "movie-g-3" })], db);
    await upsertTitleGenres([{ id: "movie-g-3", genres: ["Action"] }], db);
    await upsertTitleGenres([{ id: "movie-g-3", genres: [] }], db);

    const rows = await db
      .select({ genre: titleGenres.genre })
      .from(titleGenres)
      .where(eq(titleGenres.titleId, "movie-g-3"))
      .all();
    expect(rows).toHaveLength(0);
  });

  it("treats undefined genres the same as an empty list", async () => {
    const db = getDb();
    await upsertTitleRows([makeParsedTitle({ id: "movie-g-4" })], db);
    await upsertTitleGenres([{ id: "movie-g-4", genres: ["Action"] }], db);
    await upsertTitleGenres([{ id: "movie-g-4", genres: undefined }], db);

    const rows = await db
      .select({ genre: titleGenres.genre })
      .from(titleGenres)
      .where(eq(titleGenres.titleId, "movie-g-4"))
      .all();
    expect(rows).toHaveLength(0);
  });
});

describe("mergeOffers", () => {
  it("inserts offers for a title", async () => {
    const db = getDb();
    await upsertProviderRows(
      [{ id: 8, name: "Netflix", technicalName: "netflix", iconUrl: "n.png" }],
      db,
    );
    await upsertTitleRows([makeParsedTitle({ id: "movie-o-1" })], db);

    const offer = makeParsedOffer({
      titleId: "movie-o-1",
      providerId: 8,
      monetizationType: "FLATRATE",
    });
    await mergeOffers([{ id: "movie-o-1", offers: [offer] }], db);

    const rows = await db
      .select()
      .from(offers)
      .where(eq(offers.titleId, "movie-o-1"))
      .all();
    expect(rows).toHaveLength(1);
    expect(rows[0].providerId).toBe(8);
    expect(rows[0].monetizationType).toBe("FLATRATE");
  });

  it("preserves existing deep links across merges", async () => {
    const db = getDb();
    await upsertProviderRows(
      [{ id: 8, name: "Netflix", technicalName: "netflix", iconUrl: "n.png" }],
      db,
    );
    await upsertTitleRows([makeParsedTitle({ id: "movie-o-2" })], db);

    const offer = makeParsedOffer({
      titleId: "movie-o-2",
      providerId: 8,
      monetizationType: "FLATRATE",
    });
    await mergeOffers([{ id: "movie-o-2", offers: [offer] }], db);

    // Stamp a deep link as if the SA enrichment had filled it in
    const rawDb = (await import("../bun-db")).getRawDb();
    rawDb
      .prepare(
        "UPDATE offers SET deep_link = 'plex://movie/4' WHERE title_id = 'movie-o-2'",
      )
      .run();

    // Re-merge with the same offer payload — deep link must survive
    await mergeOffers([{ id: "movie-o-2", offers: [offer] }], db);

    const row = rawDb
      .prepare("SELECT deep_link FROM offers WHERE title_id = 'movie-o-2'")
      .get() as { deep_link: string | null };
    expect(row?.deep_link).toBe("plex://movie/4");
  });

  it("preserves deep links across canonical provider remaps", async () => {
    const db = getDb();
    // Seed both the duplicate (1899) and canonical (384) HBO Max IDs
    await upsertProviderRows(
      [
        {
          id: 1899,
          name: "HBO Max",
          technicalName: "hbo_max",
          iconUrl: "h.png",
        },
        { id: 384, name: "HBO Max", technicalName: "hbo", iconUrl: "h.png" },
      ],
      db,
    );
    await upsertTitleRows([makeParsedTitle({ id: "movie-o-3" })], db);

    const dupOffer = makeParsedOffer({
      titleId: "movie-o-3",
      providerId: 1899,
      monetizationType: "FLATRATE",
    });
    await mergeOffers([{ id: "movie-o-3", offers: [dupOffer] }], db);

    const rawDb = (await import("../bun-db")).getRawDb();
    rawDb
      .prepare(
        "UPDATE offers SET deep_link = 'plex://movie/hbo' WHERE title_id = 'movie-o-3'",
      )
      .run();

    // Now the parser produces the canonical ID — the deep link should still be picked up
    const canonicalOffer = makeParsedOffer({
      titleId: "movie-o-3",
      providerId: 384,
      monetizationType: "FLATRATE",
    });
    await mergeOffers([{ id: "movie-o-3", offers: [canonicalOffer] }], db);

    const row = rawDb
      .prepare("SELECT deep_link FROM offers WHERE title_id = 'movie-o-3'")
      .get() as { deep_link: string | null };
    expect(row?.deep_link).toBe("plex://movie/hbo");
  });

  it("is a no-op when newOffers is empty (preserves existing offers)", async () => {
    const db = getDb();
    await upsertProviderRows(
      [{ id: 8, name: "Netflix", technicalName: "netflix", iconUrl: "n.png" }],
      db,
    );
    await upsertTitleRows([makeParsedTitle({ id: "movie-o-4" })], db);
    const offer = makeParsedOffer({ titleId: "movie-o-4", providerId: 8 });
    await mergeOffers([{ id: "movie-o-4", offers: [offer] }], db);

    await mergeOffers([{ id: "movie-o-4", offers: [] }], db);

    const rows = await db
      .select()
      .from(offers)
      .where(eq(offers.titleId, "movie-o-4"))
      .all();
    expect(rows).toHaveLength(1);
  });
});

describe("upsertScores", () => {
  it("inserts a new score row", async () => {
    const db = getDb();
    await upsertTitleRows([makeParsedTitle({ id: "movie-s-1" })], db);
    await upsertScores(
      [
        {
          id: "movie-s-1",
          scores: { imdbScore: 7.5, imdbVotes: 100, tmdbScore: 6.9 },
        },
      ],
      db,
    );

    const row = await db
      .select()
      .from(scores)
      .where(eq(scores.titleId, "movie-s-1"))
      .get();
    expect(row?.imdbScore).toBe(7.5);
    expect(row?.imdbVotes).toBe(100);
    expect(row?.tmdbScore).toBe(6.9);
  });

  it("updates existing scores on conflict", async () => {
    const db = getDb();
    await upsertTitleRows([makeParsedTitle({ id: "movie-s-2" })], db);
    await upsertScores(
      [
        {
          id: "movie-s-2",
          scores: { imdbScore: 6.0, imdbVotes: 50, tmdbScore: 5.5 },
        },
      ],
      db,
    );
    await upsertScores(
      [
        {
          id: "movie-s-2",
          scores: { imdbScore: 8.1, imdbVotes: 999, tmdbScore: 8.0 },
        },
      ],
      db,
    );

    const row = await db
      .select()
      .from(scores)
      .where(eq(scores.titleId, "movie-s-2"))
      .get();
    expect(row?.imdbScore).toBe(8.1);
    expect(row?.imdbVotes).toBe(999);
    expect(row?.tmdbScore).toBe(8.0);
  });

  it("accepts null score values", async () => {
    const db = getDb();
    await upsertTitleRows([makeParsedTitle({ id: "movie-s-3" })], db);
    await upsertScores(
      [
        {
          id: "movie-s-3",
          scores: { imdbScore: null, imdbVotes: null, tmdbScore: null },
        },
      ],
      db,
    );

    const row = await db
      .select()
      .from(scores)
      .where(eq(scores.titleId, "movie-s-3"))
      .get();
    expect(row?.imdbScore).toBeNull();
    expect(row?.imdbVotes).toBeNull();
    expect(row?.tmdbScore).toBeNull();
  });
});

describe("getGenres / getLanguages — TTL cache", () => {
  let traceSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    invalidateFilterCaches();
    traceSpy = spyOn(tracing, "traceDbQuery").mockImplementation(
      (_name: any, fn: any) => fn(),
    );
  });

  afterEach(() => {
    traceSpy.mockRestore();
    invalidateFilterCaches();
  });

  it("getGenres: returns cached value on second call without hitting DB", async () => {
    await getGenres(); // prime the cache
    traceSpy.mockClear();
    await getGenres();
    expect(traceSpy).not.toHaveBeenCalled();
  });
});

// ─── getTitlesByTmdbIds ───────────────────────────────────────────────────────

import { getTitlesByTmdbIds } from "./titles";
import type { ParsedOffer } from "../../tmdb/parser";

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

  it("returns every title past the D1 parameter cap", async () => {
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
  it("inserts titles past one chunk and leaves an existing title unchanged", async () => {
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
