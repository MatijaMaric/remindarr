import { nativeQuery } from "../../native";
import { traceDbQuery } from "../../tracing";

export interface StatsOverview {
  tracked_movies: number;
  tracked_shows: number;
  watched_movies: number;
  watched_episodes: number;
  watch_time_minutes: number;
  watch_time_minutes_movies: number;
  watch_time_minutes_shows: number;
  watch_time_unknown_episodes: number;
}

export interface GenreCount {
  genre: string;
  count: number;
}

export interface LanguageCount {
  language: string;
  count: number;
}

export interface MonthlyActivity {
  month: string;
  movies_watched: number;
  episodes_watched: number;
}

export interface ShowsByStatus {
  watching: number;
  caught_up: number;
  completed: number;
  not_started: number;
  unreleased: number;
  on_hold: number;
  dropped: number;
  plan_to_watch: number;
}

export interface UserPace {
  minutesPerDay: number | null;
}

interface ProfileStats {
  overview: StatsOverview;
  genres: GenreCount[];
  monthly: MonthlyActivity[];
}

interface DashboardStats extends ProfileStats, UserPace {
  languages: LanguageCount[];
  shows_by_status: ShowsByStatus;
  remainingMinutes: number | null;
}

/** One SQLite snapshot and one round trip per page. */
export function getDashboardStats(userId: string) {
  return traceDbQuery("getDashboardStats", async () => {
    const { minutesPerDay, remainingMinutes, ...stats } =
      await nativeQuery<DashboardStats>("stats.dashboard", {
        userId,
        months: buildMonthRange(13),
        limit: 10,
      });
    return {
      ...stats,
      pace: {
        minutesPerDay,
        watchlistEtaDays: computeEta(remainingMinutes, minutesPerDay),
      },
    };
  });
}

export function getProfileStats(userId: string) {
  return traceDbQuery("getProfileStats", () =>
    nativeQuery<ProfileStats>("stats.profile", {
      userId,
      months: buildMonthRange(12),
      limit: 6,
    }),
  );
}

export function getStatsOverview(userId: string) {
  return traceDbQuery("getStatsOverview", () =>
    nativeQuery<StatsOverview>("stats.overview", { userId }),
  );
}

export function getUserGenreBreakdown(userId: string, limit = 10) {
  return traceDbQuery("getUserGenreBreakdown", () =>
    nativeQuery<GenreCount[]>("stats.genres", { userId, limit }),
  );
}

export function getUserLanguageBreakdown(userId: string, limit = 10) {
  return traceDbQuery("getUserLanguageBreakdown", () =>
    nativeQuery<LanguageCount[]>("stats.languages", { userId, limit }),
  );
}

export function getMonthlyActivity(userId: string, months = 13) {
  return traceDbQuery("getMonthlyActivity", () =>
    nativeQuery<MonthlyActivity[]>("stats.monthly", {
      userId,
      months: buildMonthRange(months),
    }),
  );
}

export function getShowsByStatus(userId: string) {
  return traceDbQuery("getShowsByStatus", () =>
    nativeQuery<ShowsByStatus>("stats.shows", { userId }),
  );
}

export function getUserPace(userId: string) {
  return traceDbQuery("getUserPace", () =>
    nativeQuery<UserPace>("stats.pace", { userId }),
  );
}

export function getWatchlistRemainingMinutes(userId: string) {
  return traceDbQuery("getWatchlistRemainingMinutes", () =>
    nativeQuery<number | null>("stats.remaining", { userId }),
  );
}

export function computeEta(
  remainingMinutes: number | null,
  minutesPerDay: number | null,
): number | null {
  if (remainingMinutes === null || !minutesPerDay || minutesPerDay <= 0)
    return null;
  return Math.ceil(remainingMinutes / minutesPerDay);
}

/** Returns an array of YYYY-MM strings for the last N months (oldest first). */
export function buildMonthRange(count: number): string[] {
  const months: string[] = [];
  const now = new Date();
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push(
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
    );
  }
  return months;
}
