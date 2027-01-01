import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  afterAll,
  spyOn,
} from "bun:test";
import { Hono } from "hono";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import {
  makeParsedTitle,
  makeTmdbMovieDetails,
  makeTmdbTvDetails,
  makeTmdbSearchMultiMovie,
  makeTmdbSearchMultiTv,
} from "../test-utils/fixtures";
import {
  createUser,
  createSession,
  getSessionWithUser,
} from "../db/repository";
import { getRawDb } from "../db/bun-db";
import { requireAuth } from "../middleware/auth";
import * as resolver from "../imdb/resolver";
import * as repository from "../db/repository";
import * as tmdbClient from "../tmdb/client";
import type { AppEnv } from "../types";
import {
  parseCsv,
  detectCsvFormat,
  extractImdbIdFromRow,
  extractTvTimeTitleFromRow,
  collectTvTimeQueries,
  type CsvFormat,
} from "./import";

// ─── Auth helper ───────────────────────────────────────────────────────────

function createMockAuth() {
  return {
    api: {
      getSession: async ({ headers }: { headers: Headers }) => {
        const cookieHeader = headers.get("cookie") || "";
        const match = cookieHeader.match(/better-auth\.session_token=([^;]+)/);
        const token = match?.[1];
        if (!token) return null;
        const user = await getSessionWithUser(token);
        if (!user) return null;
        return {
          session: { id: "session-id", userId: user.id },
          user: {
            id: user.id,
            name: user.display_name,
            username: user.username,
            role: user.role || (user.is_admin ? "admin" : "user"),
          },
        };
      },
    },
  };
}

// ─── CSV unit tests ─────────────────────────────────────────────────────────

describe("parseCsv", () => {
  beforeEach(setupTestDb);
  afterEach(teardownTestDb);
  it("parses a simple CSV", async () => {
    const csv = "Name,Year\nInception,2010\nDune,2021";
    const rows = await parseCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ Name: "Inception", Year: "2010" });
    expect(rows[1]).toEqual({ Name: "Dune", Year: "2021" });
  });

  it("handles quoted fields with commas", async () => {
    const csv = `Title,Note\n"Hello, World",Test`;
    const rows = await parseCsv(csv);
    expect(rows[0]["Title"]).toBe("Hello, World");
  });

  it("returns empty array for header-only CSV", async () => {
    const rows = await parseCsv("Name,Year\n");
    expect(rows).toHaveLength(0);
  });

  it("returns empty array for empty string", async () => {
    expect(await parseCsv("")).toHaveLength(0);
  });
});

describe("detectCsvFormat", () => {
  it("detects Letterboxd format", () => {
    const headers = [
      "Name",
      "Year",
      "Letterboxd URI",
      "Rating",
      "Watched Date",
    ];
    expect(detectCsvFormat(headers)).toBe("letterboxd");
  });

  it("detects IMDB format", () => {
    const headers = [
      "Const",
      "Your Rating",
      "Date Rated",
      "Title",
      "Title Type",
    ];
    expect(detectCsvFormat(headers)).toBe("imdb");
  });

  it("detects Trakt format", () => {
    const headers = ["imdb_id", "tmdb_id", "title", "type", "listed_at"];
    expect(detectCsvFormat(headers)).toBe("trakt");
  });

  it("detects TV Time movies format", () => {
    const headers = ["movie_name", "Date", "type"];
    expect(detectCsvFormat(headers)).toBe("tvtime");
  });

  it("detects TV Time series format", () => {
    const headers = [
      "Series Name",
      "Season Number",
      "Episode Number",
      "Season Name",
      "Episode Name",
      "Date",
    ];
    expect(detectCsvFormat(headers)).toBe("tvtime");
  });

  it("returns unknown for unrecognized headers", () => {
    expect(detectCsvFormat(["foo", "bar", "baz"])).toBe("unknown");
  });
});

describe("extractImdbIdFromRow", () => {
  it("extracts IMDB ID from Letterboxd row via IMDB URI column", () => {
    const row = {
      Name: "Inception",
      Year: "2010",
      "Letterboxd URI": "https://letterboxd.com/film/inception/",
      "IMDB URI": "https://www.imdb.com/title/tt1375666/",
    };
    expect(extractImdbIdFromRow(row, "letterboxd")).toBe("tt1375666");
  });

  it("extracts IMDB ID from IMDB row via Const column", () => {
    const row = {
      Const: "tt1375666",
      "Your Rating": "9",
      "Date Rated": "2024-01-01",
      Title: "Inception",
      "Title Type": "movie",
    };
    expect(extractImdbIdFromRow(row, "imdb")).toBe("tt1375666");
  });

  it("returns null for IMDB row with invalid Const value", () => {
    const row = {
      Const: "nm0000093",
      "Your Rating": "9",
      "Date Rated": "",
      Title: "Brad Pitt",
      "Title Type": "name",
    };
    expect(extractImdbIdFromRow(row, "imdb")).toBeNull();
  });

  it("extracts IMDB ID from Trakt row", () => {
    const row = {
      imdb_id: "tt1375666",
      tmdb_id: "27205",
      title: "Inception",
      type: "movie",
      listed_at: "2024-01-01",
    };
    expect(extractImdbIdFromRow(row, "trakt")).toBe("tt1375666");
  });

  it("returns null for Trakt row with empty imdb_id", () => {
    const row = {
      imdb_id: "",
      tmdb_id: "27205",
      title: "Inception",
      type: "movie",
    };
    expect(extractImdbIdFromRow(row, "trakt")).toBeNull();
  });

  it("returns null for unknown format", () => {
    const row = { foo: "bar" };
    expect(extractImdbIdFromRow(row, "unknown" as CsvFormat)).toBeNull();
  });

  it("returns null for TV Time format (no IMDB IDs in export)", () => {
    const row = {
      movie_name: "Inception",
      Date: "2024-01-01",
      type: "completed",
    };
    expect(extractImdbIdFromRow(row, "tvtime")).toBeNull();
  });
});

describe("extractTvTimeTitleFromRow", () => {
  it("extracts movie name from movies_history row", () => {
    const row = {
      movie_name: "Inception",
      Date: "2024-01-01",
      type: "completed",
    };
    expect(extractTvTimeTitleFromRow(row)).toEqual({
      name: "Inception",
      mediaType: "movie",
    });
  });

  it("extracts series name from tracking-prod-records-series row", () => {
    const row = {
      "Series Name": "Breaking Bad",
      "Season Number": "1",
      "Episode Number": "1",
      Date: "2024-01-01",
    };
    expect(extractTvTimeTitleFromRow(row)).toEqual({
      name: "Breaking Bad",
      mediaType: "tv",
    });
  });

  it("returns null when title columns are empty", () => {
    expect(
      extractTvTimeTitleFromRow({
        movie_name: "",
        Date: "2024-01-01",
        type: "started",
      }),
    ).toBeNull();
  });
});

describe("collectTvTimeQueries", () => {
  it("deduplicates series episode rows by show name", () => {
    const rows = [
      {
        "Series Name": "Breaking Bad",
        "Season Number": "1",
        "Episode Number": "1",
      },
      {
        "Series Name": "Breaking Bad",
        "Season Number": "1",
        "Episode Number": "2",
      },
      {
        "Series Name": "The Wire",
        "Season Number": "1",
        "Episode Number": "1",
      },
    ];
    const { queries, skippedEmpty, skippedOverflow } =
      collectTvTimeQueries(rows);
    expect(queries).toEqual([
      { name: "Breaking Bad", mediaType: "tv" },
      { name: "The Wire", mediaType: "tv" },
    ]);
    expect(skippedEmpty).toBe(0);
    expect(skippedOverflow).toBe(0);
  });

  it("deduplicates movie rows by name", () => {
    const rows = [
      { movie_name: "Dune", Date: "2024-01-01", type: "started" },
      { movie_name: "Dune", Date: "2024-01-02", type: "completed" },
      { movie_name: "Parasite", Date: "2024-01-03", type: "completed" },
    ];
    const { queries } = collectTvTimeQueries(rows);
    expect(queries).toEqual([
      { name: "Dune", mediaType: "movie" },
      { name: "Parasite", mediaType: "movie" },
    ]);
  });
});

// ─── HTTP endpoint tests ─────────────────────────────────────────────────────

let app: Hono<AppEnv>;
let userCookie: string;
let spies: ReturnType<typeof spyOn>[] = [];
let userId: string;

beforeEach(async () => {
  setupTestDb();

  spies = [
    spyOn(resolver, "resolveImdbUrl").mockResolvedValue(makeParsedTitle()),
    spyOn(repository, "upsertTitles").mockImplementation(async () => 0),
    spyOn(repository, "trackTitlesBulk").mockImplementation(async () => {}),
  ];

  userId = await createUser("csvuser", "hash");
  const token = await createSession(userId);
  userCookie = `better-auth.session_token=${token}`;

  const importApp = (await import("./import")).default;
  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("auth", createMockAuth() as any);
    await next();
  });
  app.use("/import/*", requireAuth);
  app.use("/import", requireAuth);
  app.route("/import", importApp);
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  spies = [];
});

afterAll(() => {
  teardownTestDb();
});

function makeFormData(csvContent: string, filename = "test.csv"): FormData {
  const form = new FormData();
  form.append("file", new Blob([csvContent], { type: "text/csv" }), filename);
  return form;
}

describe("POST /import/csv", () => {
  it("returns 401 without auth", async () => {
    const form = makeFormData("Const,Title\ntt1234567,Inception");
    const res = await app.request("/import/csv", {
      method: "POST",
      body: form,
    });
    expect(res.status).toBe(401);
  });

  it("returns 400 when file field is missing", async () => {
    const res = await app.request("/import/csv", {
      method: "POST",
      headers: { Cookie: userCookie },
      body: new FormData(),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
    expect(body.issues.length).toBeGreaterThan(0);
  });

  it("rejects CSV rows with an oversized header before resolving titles", async () => {
    const res = await app.request("/import/csv", {
      method: "POST",
      headers: { Cookie: userCookie },
      body: makeFormData("Const" + ",".repeat(4096) + "\ntt1234567"),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("too many columns");
  });

  it("returns 400 for unrecognized CSV format", async () => {
    const csv = "foo,bar\n1,2";
    const form = makeFormData(csv);
    const res = await app.request("/import/csv", {
      method: "POST",
      headers: { Cookie: userCookie },
      body: form,
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("Unrecognized CSV format");
  });

  it("imports a valid IMDB CSV", async () => {
    const title = makeParsedTitle({ id: "movie-imdb-1", title: "Inception" });
    (resolver.resolveImdbUrl as any).mockResolvedValueOnce(title);

    const csv =
      "Const,Your Rating,Date Rated,Title,Title Type\ntt1375666,9,2024-01-01,Inception,movie";
    const form = makeFormData(csv);
    const res = await app.request("/import/csv", {
      method: "POST",
      headers: { Cookie: userCookie },
      body: form,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.imported).toBe(1);
    expect(body.failed).toBe(0);
    expect(body.skipped).toBe(0);
  });

  it("imports a valid Trakt CSV", async () => {
    const title = makeParsedTitle({ id: "movie-trakt-1", title: "Dune" });
    (resolver.resolveImdbUrl as any).mockResolvedValueOnce(title);

    const csv =
      "imdb_id,tmdb_id,title,type,listed_at\ntt1160419,438631,Dune,movie,2024-01-01";
    const form = makeFormData(csv);
    const res = await app.request("/import/csv", {
      method: "POST",
      headers: { Cookie: userCookie },
      body: form,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.imported).toBe(1);
    expect(body.failed).toBe(0);
    expect(body.skipped).toBe(0);
  });

  it("imports a valid Letterboxd CSV (with IMDB URI)", async () => {
    const title = makeParsedTitle({ id: "movie-lb-1", title: "Parasite" });
    (resolver.resolveImdbUrl as any).mockResolvedValueOnce(title);

    const csv =
      "Date,Name,Year,Letterboxd URI,Rating,Watched Date,IMDB URI\n2024-01-01,Parasite,2019,https://letterboxd.com/film/parasite-2019/,5,2024-01-01,https://www.imdb.com/title/tt6751668/";
    const form = makeFormData(csv);
    const res = await app.request("/import/csv", {
      method: "POST",
      headers: { Cookie: userCookie },
      body: form,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.imported).toBe(1);
    expect(body.failed).toBe(0);
  });

  it("counts rows without IMDB ID as skipped", async () => {
    // Trakt row with empty imdb_id
    const csv = "imdb_id,tmdb_id,title,type\n,438631,Dune,movie";
    const form = makeFormData(csv);
    const res = await app.request("/import/csv", {
      method: "POST",
      headers: { Cookie: userCookie },
      body: form,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skipped).toBe(1);
    expect(body.imported).toBe(0);
  });

  it("counts rows where resolver returns null as failed", async () => {
    (resolver.resolveImdbUrl as any).mockResolvedValueOnce(null);

    const csv =
      "Const,Your Rating,Date Rated,Title,Title Type\ntt9999999,5,2024-01-01,Unknown,movie";
    const form = makeFormData(csv);
    const res = await app.request("/import/csv", {
      method: "POST",
      headers: { Cookie: userCookie },
      body: form,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.failed).toBe(1);
    expect(body.errors).toHaveLength(1);
  });

  it("rejects oversized file via validation", async () => {
    // Build a file just over the 5 MB limit
    const oneMb = "x".repeat(1024 * 1024);
    const csvContent = "Const,Title\n" + oneMb.repeat(6);
    const form = makeFormData(csvContent);
    const res = await app.request("/import/csv", {
      method: "POST",
      headers: { Cookie: userCookie },
      body: form,
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("returns errors array with details for failed rows", async () => {
    (resolver.resolveImdbUrl as any).mockRejectedValueOnce(
      new Error("TMDB timeout"),
    );

    const csv =
      "Const,Your Rating,Date Rated,Title,Title Type\ntt0000001,5,2024-01-01,Ghost,movie";
    const form = makeFormData(csv);
    const res = await app.request("/import/csv", {
      method: "POST",
      headers: { Cookie: userCookie },
      body: form,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.failed).toBe(1);
    expect(body.errors[0]).toContain("TMDB timeout");
  });

  it("imports a valid TV Time movies CSV via TMDB search", async () => {
    const searchSpy = spyOn(tmdbClient, "searchMulti").mockResolvedValue({
      page: 1,
      results: [makeTmdbSearchMultiMovie({ id: 27205, title: "Inception" })],
      total_pages: 1,
      total_results: 1,
    });
    const detailsSpy = spyOn(tmdbClient, "fetchMovieDetails").mockResolvedValue(
      makeTmdbMovieDetails({ id: 27205, title: "Inception" }),
    );
    spies.push(searchSpy, detailsSpy);

    const csv = "movie_name,Date,type\nInception,2024-01-01,completed";
    const form = makeFormData(csv);
    const res = await app.request("/import/csv", {
      method: "POST",
      headers: { Cookie: userCookie },
      body: form,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.imported).toBe(1);
    expect(body.failed).toBe(0);
    expect(searchSpy).toHaveBeenCalledWith("Inception");
    expect(detailsSpy).toHaveBeenCalledWith(27205);
  });

  it("imports unique shows from a TV Time series CSV", async () => {
    const searchSpy = spyOn(tmdbClient, "searchMulti").mockResolvedValue({
      page: 1,
      results: [makeTmdbSearchMultiTv({ id: 1396, name: "Breaking Bad" })],
      total_pages: 1,
      total_results: 1,
    });
    const detailsSpy = spyOn(tmdbClient, "fetchTvDetails").mockResolvedValue(
      makeTmdbTvDetails({ id: 1396, name: "Breaking Bad" }),
    );
    spies.push(searchSpy, detailsSpy);

    const csv =
      "Series Name,Season Number,Episode Number,Season Name,Episode Name,Date\n" +
      "Breaking Bad,1,1,Season 1,Pilot,2024-01-01\n" +
      "Breaking Bad,1,2,Season 1,Cat's in the Bag...,2024-01-02";
    const form = makeFormData(csv);
    const res = await app.request("/import/csv", {
      method: "POST",
      headers: { Cookie: userCookie },
      body: form,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.imported).toBe(1);
    expect(body.failed).toBe(0);
    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(searchSpy).toHaveBeenCalledWith("Breaking Bad");
    expect(detailsSpy).toHaveBeenCalledWith(1396);
  });

  it("counts unresolved TV Time titles as failed", async () => {
    const searchSpy = spyOn(tmdbClient, "searchMulti").mockResolvedValue({
      page: 1,
      results: [],
      total_pages: 0,
      total_results: 0,
    });
    spies.push(searchSpy);

    const csv = "movie_name,Date,type\nUnknown Film,2024-01-01,completed";
    const form = makeFormData(csv);
    const res = await app.request("/import/csv", {
      method: "POST",
      headers: { Cookie: userCookie },
      body: form,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.failed).toBe(1);
    expect(body.imported).toBe(0);
    expect(body.errors[0]).toContain("Unknown Film");
  });
});

describe("POST /import/csv batching", () => {
  const imdbCsv = (count: number) =>
    [
      "Const,Your Rating,Title,Title Type",
      ...Array.from(
        { length: count },
        (_, i) => `tt${i + 1},5,Movie ${i + 1},movie`,
      ),
    ].join("\n");

  const importCsv = async (csv: string) => {
    const res = await app.request("/import/csv", {
      method: "POST",
      headers: { Cookie: userCookie },
      body: makeFormData(csv),
    });
    expect(res.status).toBe(200);
    return res.json();
  };

  const resolveById = () =>
    (resolver.resolveImdbUrl as any).mockImplementation(async (id: string) =>
      makeParsedTitle({ id: `movie-${id}`, title: id, imdbId: id }),
    );

  /** Drop the repository mocks so writes reach the test database. */
  const useRealRepository = () => {
    (repository.upsertTitles as any).mockRestore();
    (repository.trackTitlesBulk as any).mockRestore();
  };

  const trackedRows = () =>
    getRawDb()
      .prepare("SELECT title_id, notes FROM tracked ORDER BY title_id")
      .all();

  it("writes each batch of 10 IMDB rows with one upsert and one track call", async () => {
    resolveById();
    const body = await importCsv(imdbCsv(25));

    expect(body).toMatchObject({ imported: 25, failed: 0, skipped: 0 });
    const sizes = (repository.upsertTitles as any).mock.calls.map(
      ([titles]: [unknown[]]) => titles.length,
    );
    expect(sizes).toEqual([10, 10, 5]);
    expect(repository.trackTitlesBulk).toHaveBeenCalledTimes(3);
  });

  it("writes each batch of 10 TV Time rows with one upsert and one track call", async () => {
    let id = 0;
    spies.push(
      spyOn(tmdbClient, "searchMulti").mockImplementation(async () => ({
        page: 1,
        results: [makeTmdbSearchMultiMovie({ id: ++id })],
        total_pages: 1,
        total_results: 1,
      })),
      spyOn(tmdbClient, "fetchMovieDetails").mockImplementation(
        async (tmdbId) => makeTmdbMovieDetails({ id: tmdbId }),
      ),
    );
    const rows = Array.from({ length: 12 }, (_, i) => `Film ${i},2024-01-01,x`);
    const body = await importCsv(["movie_name,Date,type", ...rows].join("\n"));

    expect(body).toMatchObject({ imported: 12, failed: 0, skipped: 0 });
    expect(repository.upsertTitles).toHaveBeenCalledTimes(2);
    expect(repository.trackTitlesBulk).toHaveBeenCalledTimes(2);
  });

  it("keeps a note the user already wrote on a tracked title", async () => {
    useRealRepository();
    resolveById();
    await repository.upsertTitles([makeParsedTitle({ id: "movie-tt1" })]);
    await repository.trackTitle("movie-tt1", userId, "watch with Sam");

    expect(await importCsv(imdbCsv(2))).toMatchObject({ imported: 2 });
    expect(trackedRows()).toEqual([
      { title_id: "movie-tt1", notes: "watch with Sam" },
      { title_id: "movie-tt2", notes: null },
    ]);
  });

  it("imports the rest of a batch when one row does not resolve", async () => {
    (resolver.resolveImdbUrl as any).mockImplementation(async (id: string) => {
      if (id === "tt2") throw new Error("TMDB timeout");
      if (id === "tt3") return null;
      return makeParsedTitle({ id: `movie-${id}` });
    });
    const body = await importCsv(imdbCsv(4) + "\nnot-an-id,5,Bad,movie");

    expect(body).toMatchObject({ imported: 2, failed: 2, skipped: 1 });
    expect(body.errors).toEqual([
      "Failed to import tt2: TMDB timeout",
      "Could not resolve IMDB ID: tt3",
    ]);
  });

  it("imports the rest of a batch when one row cannot be written", async () => {
    useRealRepository();
    (resolver.resolveImdbUrl as any).mockImplementation(async (id: string) =>
      makeParsedTitle({
        id: `movie-${id}`,
        // Violates titles.title NOT NULL.
        ...(id === "tt2" && { title: null as unknown as string }),
      }),
    );
    const body = await importCsv(imdbCsv(3));

    expect(body).toMatchObject({ imported: 2, failed: 1, skipped: 0 });
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0]).toStartWith("Failed to import tt2:");
    expect(trackedRows()).toEqual([
      { title_id: "movie-tt1", notes: null },
      { title_id: "movie-tt3", notes: null },
    ]);
  });

  it("reports every row as failed when the database is down", async () => {
    resolveById();
    (repository.upsertTitles as any).mockRejectedValue(
      new Error("SQLite unavailable"),
    );
    const body = await importCsv(imdbCsv(3));

    expect(body).toMatchObject({ imported: 0, failed: 3, skipped: 0 });
    expect(body.errors).toHaveLength(3);
  });
});
