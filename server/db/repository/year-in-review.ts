import { nativeQuery } from "../../native";
import { traceDbQuery } from "../../tracing";
import { getCache } from "../../cache";
import type { Cache } from "../../cache/types";

export interface YearInReviewTitleRef {
  title_id: string;
  title: string;
  poster_url: string | null;
}

export interface YearInReviewGenre {
  genre: string;
  count: number;
}

export interface YearInReviewProvider {
  provider_id: number;
  name: string;
  count: number;
}

export interface YearInReviewShow extends YearInReviewTitleRef {
  count: number;
}

export interface YearInReviewBinge extends YearInReviewTitleRef {
  days: number;
  episodes: number;
}

export interface YearInReviewRewatch extends YearInReviewTitleRef {
  /** Plays this year of a movie or episode the user had already played. */
  rewatches: number;
}

export interface YearInReviewWatch extends YearInReviewTitleRef {
  watched_at: string;
}

export interface YearInReview {
  year: number;
  movies_watched: number;
  episodes_watched: number;
  watch_time_minutes: number;
  watch_time_unknown_episodes: number;
  top_genres: YearInReviewGenre[];
  top_providers: YearInReviewProvider[];
  top_shows: YearInReviewShow[];
  longest_binge: YearInReviewBinge | null;
  most_rewatched: YearInReviewRewatch | null;
  first_watch: YearInReviewWatch | null;
  last_watch: YearInReviewWatch | null;
  years: number[];
}

function tryGetCache(): Cache | null {
  try {
    return getCache();
  } catch {
    return null;
  }
}

function cacheKey(userId: string, year: number): string {
  return `year-in-review:v3:${userId}:${year}`;
}

function cacheTtlSeconds(year: number): number {
  const currentYear = new Date().getUTCFullYear();
  return year < currentYear ? 90 * 24 * 3600 : 3600;
}

export async function getYearInReview(
  userId: string,
  year: number,
): Promise<YearInReview> {
  const cache = tryGetCache();
  const key = cacheKey(userId, year);
  if (cache) {
    const hit = await cache.get<YearInReview>(key);
    if (hit) return hit;
  }
  const data = await computeYearInReview(userId, year);
  if (cache) {
    await cache.set(key, data, cacheTtlSeconds(year));
  }
  return data;
}

export async function computeYearInReview(
  userId: string,
  year: number,
): Promise<YearInReview> {
  return traceDbQuery("computeYearInReview", () =>
    nativeQuery<YearInReview>("stats.year", { userId, year }),
  );
}
