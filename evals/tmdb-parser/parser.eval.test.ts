/**
 * Offline reference outputs from revision 1a3f317e, using the checked-in
 * responses and their US region. Run `bun run eval:tmdb`. Review any intended
 * contract changes in the JSON diff. Tests never create or rewrite snapshots.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG } from "../../server/config";
import { parseMovieDetails, parseTvDetails } from "../../server/tmdb/parser";
import type { TmdbMovieDetails, TmdbTvDetails } from "../../server/tmdb/types";

const { COUNTRY, FALLBACK_COUNTRIES } = CONFIG;

beforeAll(() => {
  CONFIG.COUNTRY = "US";
  CONFIG.FALLBACK_COUNTRIES = [];
});

afterAll(() => {
  CONFIG.COUNTRY = COUNTRY;
  CONFIG.FALLBACK_COUNTRIES = FALLBACK_COUNTRIES;
});

function fixture<T>(name: string): T {
  const path = join(import.meta.dir, "fixtures", `${name}.json`);
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

function checkSnapshot(name: string, actual: unknown) {
  const path = join(import.meta.dir, "expected", `${name}.parsed.json`);
  expect(actual).toStrictEqual(JSON.parse(readFileSync(path, "utf8")));
}

describe("parseMovieDetails golden set", () => {
  it("includes the subscription and rental providers", () => {
    const name = "movie-with-providers";
    const result = parseMovieDetails(fixture<TmdbMovieDetails>(name));
    expect(result.objectType).toBe("MOVIE");
    expect(result.id).toMatch(/^movie-\d+$/);
    expect(result.title.length).toBeGreaterThan(0);
    expect(result.offers.map((offer) => offer.monetizationType)).toEqual([
      "FLATRATE",
      "RENT",
    ]);
    checkSnapshot(name, result);
  });

  it("distinguishes an empty provider response from missing data", () => {
    const name = "movie-no-providers";
    const result = parseMovieDetails(fixture<TmdbMovieDetails>(name));
    expect(result.offersFetched).toBe(true);
    expect(result.offers).toHaveLength(0);
    checkSnapshot(name, result);
  });

  it("retains nulls and marks missing provider data as unfetched", () => {
    const name = "movie-sparse";
    const result = parseMovieDetails(fixture<TmdbMovieDetails>(name));
    expect(result.posterUrl).toBeNull();
    expect(result.releaseYear).toBeNull();
    expect(result.runtimeMinutes).toBeNull();
    expect(result.offersFetched).toBe(false);
    checkSnapshot(name, result);
  });
});

describe("parseTvDetails golden set", () => {
  it("includes watch providers for shows", () => {
    const name = "show-with-providers";
    const result = parseTvDetails(fixture<TmdbTvDetails>(name));
    expect(result.objectType).toBe("SHOW");
    expect(result.id).toMatch(/^tv-\d+$/);
    expect(result.title.length).toBeGreaterThan(0);
    expect(result.offers).toHaveLength(1);
    checkSnapshot(name, result);
  });

  it("preserves separate offer types from the same provider", () => {
    const name = "show-provider-dedup";
    const result = parseTvDetails(fixture<TmdbTvDetails>(name));
    expect(
      result.offers.map((offer) => [offer.providerId, offer.monetizationType]),
    ).toEqual([
      [8, "FLATRATE"],
      [8, "FREE"],
      [386, "ADS"],
    ]);
    checkSnapshot(name, result);
  });

  it("collapses duplicate offers within a provider and offer type", () => {
    const name = "show-provider-dedup";
    const data = fixture<TmdbTvDetails>(name);
    const entries = data["watch/providers"]!.results.US.flatrate!;
    entries.push({ ...entries[0] });
    checkSnapshot(name, parseTvDetails(data));
  });
});
