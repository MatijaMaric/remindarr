import { Hono } from "hono";
import { z } from "zod";
import { resolveImdbUrl } from "../imdb/resolver";
import { upsertTitles, trackTitlesBulk } from "../db/repository";
import { searchMulti, fetchMovieDetails, fetchTvDetails } from "../tmdb/client";
import {
  parseMovieDetails,
  parseTvDetails,
  type ParsedTitle,
} from "../tmdb/parser";
import type { AppEnv } from "../types";
import { ok, err } from "./response";
import { logger } from "../logger";
import { pLimit } from "../lib/p-limit";

const log = logger.child({ module: "import" });

const MAX_ROWS = 500;
const BATCH_SIZE = 10;
// Rows resolved against TMDB at once, as in search and browse. The TMDB client
// backs off on 429, so batches need no fixed delay between them.
const RESOLVE_CONCURRENCY = 5;
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB

// `@hono/zod-validator` does not cleanly handle multipart `File` objects, so
// we parse the FormData manually and then validate the shape via zod. This
// keeps the 400 response shape consistent with the shared `zValidator`.
//
// Note: `instanceof File` is unreliable across Bun runtimes (happy-dom can
// replace the global `File` in test setup), so we duck-type the upload field
// instead: must look like a `Blob`/`File` and have a numeric `size`.
const uploadedFileSchema = z
  .custom<Blob>(
    (v) =>
      typeof v === "object" &&
      v !== null &&
      typeof (v as Blob).size === "number" &&
      typeof (v as Blob).text === "function" &&
      typeof (v as Blob).arrayBuffer === "function",
    { message: "Missing 'file' field in form data" },
  )
  .refine((f) => f.size > 0, { message: "File is empty" })
  .refine((f) => f.size <= MAX_FILE_SIZE, {
    message: `File too large. Maximum allowed size is ${MAX_FILE_SIZE / (1024 * 1024)} MB.`,
  });

const uploadSchema = z.object({
  file: uploadedFileSchema,
});

export type CsvFormat = "letterboxd" | "imdb" | "trakt" | "tvtime" | "unknown";

export type TvTimeTitleQuery = {
  name: string;
  mediaType: "movie" | "tv";
};

/**
 * Parse a CSV string into an array of objects keyed by header row.
 * Handles quoted fields (including fields containing commas and newlines).
 */
export function parseCsv(text: string): Record<string, string>[] {
  const lines = splitCsvLines(text);
  if (lines.length < 2) return [];

  const headers = parseCsvRow(lines[0]).map((h) => h.trim());
  const rows: Record<string, string>[] = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const values = parseCsvRow(line);
    const row: Record<string, string> = {};
    for (let j = 0; j < headers.length; j++) {
      row[headers[j]] = values[j] ?? "";
    }
    rows.push(row);
  }

  return rows;
}

/** Split CSV text into logical lines, respecting quoted multi-line fields. */
function splitCsvLines(text: string): string[] {
  const lines: string[] = [];
  let current = "";
  let inQuote = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      // Handle escaped quotes ""
      if (inQuote && text[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuote = !inQuote;
        current += ch;
      }
    } else if ((ch === "\n" || ch === "\r") && !inQuote) {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      if (current.trim()) lines.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) lines.push(current);
  return lines;
}

/** Parse a single CSV row into fields, handling quoted fields. */
function parseCsvRow(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  let inQuote = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuote && line[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        inQuote = !inQuote;
      }
    } else if (ch === "," && !inQuote) {
      fields.push(field);
      field = "";
    } else {
      field += ch;
    }
  }
  fields.push(field);
  return fields;
}

/** Detect CSV format from header names. */
export function detectCsvFormat(headers: string[]): CsvFormat {
  const set = new Set(headers.map((h) => h.trim()));
  // Letterboxd: Name, Year, Letterboxd URI
  if (set.has("Name") && set.has("Year") && set.has("Letterboxd URI")) {
    return "letterboxd";
  }
  // IMDB: Const, Your Rating, Title Type
  if (set.has("Const") && set.has("Your Rating") && set.has("Title Type")) {
    return "imdb";
  }
  // Trakt: imdb_id, tmdb_id, title, type
  if (
    set.has("imdb_id") &&
    set.has("tmdb_id") &&
    set.has("title") &&
    set.has("type")
  ) {
    return "trakt";
  }
  // TV Time movies_history.csv: movie_name, Date, type
  if (set.has("movie_name") && set.has("Date")) {
    return "tvtime";
  }
  // TV Time tracking-prod-records-series.csv
  if (
    set.has("Series Name") &&
    set.has("Season Number") &&
    set.has("Episode Number")
  ) {
    return "tvtime";
  }
  return "unknown";
}

/**
 * Extract an IMDB ID from a CSV row depending on the detected format.
 * Returns null if the row doesn't have a valid IMDB ID.
 */
export function extractImdbIdFromRow(
  row: Record<string, string>,
  format: CsvFormat,
): string | null {
  switch (format) {
    case "letterboxd": {
      // Letterboxd URI looks like https://letterboxd.com/film/...
      // The IMDB ID isn't in the CSV directly, but some exports include it in
      // an "IMDB URI" or "IMDb" column. Otherwise we use the Letterboxd URI
      // column as identifier — but we can only resolve via IMDB ID.
      // Letterboxd does export an "IMDB URI" column in watchlist/ratings CSVs.
      const imdbUri =
        row["IMDB URI"] ?? row["IMDb URI"] ?? row["Imdb URI"] ?? "";
      if (imdbUri) {
        const match = imdbUri.match(/tt\d+/);
        if (match) return match[0];
      }
      // Some Letterboxd exports embed IMDB ID in a separate column
      const imdbId = row["IMDb ID"] ?? row["IMDB ID"] ?? row["imdb_id"] ?? "";
      const idMatch = imdbId.match(/tt\d+/);
      if (idMatch) return idMatch[0];
      return null;
    }
    case "imdb": {
      // "Const" column contains the IMDB ID (e.g. tt1234567)
      const constVal = (row["Const"] ?? "").trim();
      if (/^tt\d+$/.test(constVal)) return constVal;
      return null;
    }
    case "trakt": {
      const imdbId = (row["imdb_id"] ?? "").trim();
      if (/^tt\d+$/.test(imdbId)) return imdbId;
      return null;
    }
    case "tvtime":
      // TV Time exports have no IMDB/TMDB IDs — resolve via title search.
      return null;
    default:
      return null;
  }
}

/** Extract a title query from a TV Time CSV row (movies or series export). */
export function extractTvTimeTitleFromRow(
  row: Record<string, string>,
): TvTimeTitleQuery | null {
  const movieName = (row["movie_name"] ?? "").trim();
  if (movieName) return { name: movieName, mediaType: "movie" };
  const seriesName = (row["Series Name"] ?? "").trim();
  if (seriesName) return { name: seriesName, mediaType: "tv" };
  return null;
}

/**
 * Deduplicate TV Time rows by title name and cap unique titles at MAX_ROWS.
 * Series CSVs are episode-level; we only track each show once.
 */
export function collectTvTimeQueries(rows: Record<string, string>[]): {
  queries: TvTimeTitleQuery[];
  skippedEmpty: number;
  skippedOverflow: number;
} {
  const seen = new Set<string>();
  const queries: TvTimeTitleQuery[] = [];
  let skippedEmpty = 0;
  let skippedOverflow = 0;

  for (const row of rows) {
    const q = extractTvTimeTitleFromRow(row);
    if (!q) {
      skippedEmpty++;
      continue;
    }
    const key = `${q.mediaType}:${q.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (queries.length < MAX_ROWS) {
      queries.push(q);
    } else {
      skippedOverflow++;
    }
  }

  return { queries, skippedEmpty, skippedOverflow };
}

/** Resolve a title via TMDB search (used when CSV has no IMDB/TMDB IDs). */
export async function resolveTitleByName(
  name: string,
  mediaType: "movie" | "tv",
): Promise<ParsedTitle | null> {
  const result = await searchMulti(name);
  const match = result.results.find((r) => r.media_type === mediaType);
  if (!match) return null;
  if (mediaType === "movie") {
    return parseMovieDetails(await fetchMovieDetails(match.id));
  }
  return parseTvDetails(await fetchTvDetails(match.id));
}

type ImportItem = {
  /** Title name or IMDB ID, as shown in the error list. */
  label: string;
  kind: "title" | "IMDB ID";
  resolve: () => Promise<ParsedTitle | null>;
};

type ResolvedItem = { label: string; title: ParsedTitle };

/**
 * Write a batch with one upsert call and one track call. If that throws, retry
 * the rows one at a time so a single bad row cannot fail the others.
 */
async function writeBatch(
  batch: ResolvedItem[],
  userId: string,
  onError: (label: string, e: unknown) => void,
): Promise<number> {
  if (batch.length === 0) return 0;
  try {
    await upsertTitles(batch.map(({ title }) => title));
    await trackTitlesBulk(
      userId,
      batch.map(({ title }) => ({ titleId: title.id })),
      { keepExistingNotes: true },
    );
    return batch.length;
  } catch (e: unknown) {
    if (batch.length === 1) {
      onError(batch[0].label, e);
      return 0;
    }
    let written = 0;
    for (const item of batch) {
      written += await writeBatch([item], userId, onError);
    }
    return written;
  }
}

const app = new Hono<AppEnv>();

app.post("/csv", async (c) => {
  const user = c.get("user")!;

  let formData: FormData;
  try {
    formData = await c.req.formData();
  } catch {
    return err(c, "Expected multipart form data with a 'file' field");
  }

  const parsed = uploadSchema.safeParse({ file: formData.get("file") });
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", issues: parsed.error.issues },
      400,
    );
  }

  const { file } = parsed.data;
  let csvText: string;
  try {
    csvText = await file.text();
  } catch {
    return err(c, "Failed to read uploaded file");
  }

  const rows = parseCsv(csvText);
  if (rows.length === 0) {
    return err(c, "CSV file is empty or has no data rows");
  }

  const headers = Object.keys(rows[0]);
  const format = detectCsvFormat(headers);
  if (format === "unknown") {
    return err(
      c,
      "Unrecognized CSV format. Supported formats: Letterboxd, IMDB, Trakt, TV Time",
    );
  }

  log.info("CSV import started", {
    format,
    totalRows: rows.length,
    userId: user.id,
  });

  let imported = 0;
  let failed = 0;
  let skipped = 0;
  const errors: string[] = [];

  const onError = (label: string, e: unknown) => {
    failed++;
    const msg = e instanceof Error ? e.message : String(e);
    errors.push(`Failed to import ${label}: ${msg}`);
    log.warn("Failed to import CSV row", { row: label, err: msg });
  };

  let items: ImportItem[];
  if (format === "tvtime") {
    const { queries, skippedEmpty, skippedOverflow } =
      collectTvTimeQueries(rows);
    skipped = skippedEmpty + skippedOverflow;
    items = queries.map(({ name, mediaType }) => ({
      label: name,
      kind: "title",
      resolve: () => resolveTitleByName(name, mediaType),
    }));
  } else {
    items = rows.slice(0, MAX_ROWS).flatMap((row): ImportItem[] => {
      const imdbId = extractImdbIdFromRow(row, format);
      if (!imdbId) return [];
      return [
        {
          label: imdbId,
          kind: "IMDB ID",
          resolve: () => resolveImdbUrl(imdbId),
        },
      ];
    });
    skipped = rows.length - items.length;
  }

  const limit = pLimit(RESOLVE_CONCURRENCY);
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const batch = items.slice(i, i + BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map((item) => limit(item.resolve)),
    );

    const resolved: ResolvedItem[] = [];
    results.forEach((result, j) => {
      const { label, kind } = batch[j];
      if (result.status === "rejected") {
        onError(label, result.reason);
      } else if (!result.value) {
        failed++;
        errors.push(`Could not resolve ${kind}: ${label}`);
      } else {
        resolved.push({ label, title: result.value });
      }
    });

    imported += await writeBatch(resolved, user.id, onError);
  }

  log.info("CSV import complete", {
    format,
    imported,
    failed,
    skipped,
    userId: user.id,
  });

  return ok(c, { imported, failed, skipped, errors });
});

export default app;
