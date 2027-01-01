function parseCountryList(value: string | undefined): string[] {
  return (value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseBoolean(
  name: string,
  value: string | undefined,
  fallback: boolean,
) {
  switch (value?.trim().toLowerCase()) {
    case undefined:
    case "":
      return fallback;
    case "true":
    case "1":
      return true;
    case "false":
    case "0":
      return false;
    default:
      throw new Error(`${name} must be true or false`);
  }
}

/** Unknown values must not silently start a queue during a restore rehearsal. */
export function parseBackgroundJobs(value?: string): boolean {
  return parseBoolean("ENABLE_BACKGROUND_JOBS", value, true);
}

/** Reject typos instead of silently turning local sign-in back on. */
export function parseOidcOnly(value?: string): boolean {
  return parseBoolean("OIDC_ONLY", value, false);
}

export const CONFIG = {
  OUTBOUND_ALLOWED_ORIGINS: process.env.OUTBOUND_ALLOWED_ORIGINS || "",
  OUTBOUND_PRIVATE_ORIGINS: process.env.OUTBOUND_PRIVATE_ORIGINS || "",
  LOG_LEVEL: (process.env.LOG_LEVEL || "info") as
    | "debug"
    | "info"
    | "warn"
    | "error",
  COUNTRY: process.env.TMDB_COUNTRY || "HR",
  FALLBACK_COUNTRIES: parseCountryList(process.env.TMDB_FALLBACK_COUNTRIES),
  LANGUAGE: process.env.TMDB_LANGUAGE || "en",
  DEFAULT_DAYS_BACK: 30,
  PAGE_SIZE: 20,
  PAGE_DELAY_MS: 300,
  PORT: Number(process.env.PORT) || 3000,
  BIND_ADDRESS: process.env.BIND_ADDRESS || "127.0.0.1",
  DB_PATH: process.env.DB_PATH || "./remindarr.db",
  TMDB_API_KEY: process.env.TMDB_API_KEY?.trim() || "",
  TMDB_BASE_URL: "https://api.themoviedb.org/3",
  TMDB_IMAGE_BASE_URL: "https://image.tmdb.org/t/p",
  TMDB_API_TIMEOUT_MS: Number(process.env.TMDB_API_TIMEOUT_MS) || 5000,
  ENABLE_BACKGROUND_JOBS: parseBackgroundJobs(
    process.env.ENABLE_BACKGROUND_JOBS,
  ),
  JOB_HANDLER_TIMEOUT_MS: Number(process.env.JOB_HANDLER_TIMEOUT_MS) || 300000,
  EPISODE_SYNC_DELAY_MS: 500,
  SYNC_TITLES_CRON: process.env.SYNC_TITLES_CRON || "0 3 * * *",
  SYNC_EPISODES_CRON: process.env.SYNC_EPISODES_CRON || "30 3 * * *",

  // Trending (home screen)
  SYNC_TRENDING_CRON: process.env.SYNC_TRENDING_CRON || "0 5 * * *",
  TRENDING_TIME_WINDOW: (process.env.TRENDING_TIME_WINDOW || "week") as
    | "day"
    | "week",

  // Backup
  BACKUP_DIR: process.env.BACKUP_DIR || "",
  BACKUP_CRON: process.env.BACKUP_CRON || "0 2 * * *",
  // Keep zero and NaN visible to runBackup's validator before any pruning.
  BACKUP_RETAIN: Number(process.env.BACKUP_RETAIN || "7"),

  // Auth
  BASE_URL: process.env.BASE_URL || "",
  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET || "",

  TRUSTED_PROXIES: (process.env.TRUSTED_PROXIES || "")
    .split(",")
    .map((ip) => ip.trim())
    .filter(Boolean),

  // Rate limit knob for /api/auth/* — keeps brute-force protection on by
  // default but lets e2e / CI raise the cap so test flows don't 429.
  AUTH_RATE_LIMIT_PER_MINUTE:
    Number(process.env.AUTH_RATE_LIMIT_PER_MINUTE) || 20,
  // Global per-IP cap across all /api/* routes — guards against aggregate abuse.
  GLOBAL_RATE_LIMIT_PER_MINUTE:
    Number(process.env.GLOBAL_RATE_LIMIT_PER_MINUTE) || 300,

  // Passkeys (WebAuthn)
  PASSKEY_RP_ID: process.env.PASSKEY_RP_ID || "",
  PASSKEY_RP_NAME: process.env.PASSKEY_RP_NAME || "",
  PASSKEY_ORIGIN: process.env.PASSKEY_ORIGIN || "",

  // OIDC (env vars take precedence over DB settings)
  OIDC_ONLY: parseOidcOnly(process.env.OIDC_ONLY),
  OIDC_ISSUER_URL: process.env.OIDC_ISSUER_URL || "",
  OIDC_CLIENT_ID: process.env.OIDC_CLIENT_ID || "",
  OIDC_CLIENT_SECRET: process.env.OIDC_CLIENT_SECRET || "",
  OIDC_REDIRECT_URI: process.env.OIDC_REDIRECT_URI || "",
  OIDC_ADMIN_CLAIM: process.env.OIDC_ADMIN_CLAIM || "",
  OIDC_ADMIN_VALUE: process.env.OIDC_ADMIN_VALUE || "",

  // CORS
  CORS_ORIGIN: process.env.CORS_ORIGIN || "",

  // Web Push (VAPID)
  VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY || "",
  VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY || "",
  VAPID_SUBJECT: process.env.VAPID_SUBJECT || "",

  // Streaming Availability API (deep links)
  STREAMING_AVAILABILITY_API_KEY:
    process.env.STREAMING_AVAILABILITY_API_KEY || "",
  SYNC_DEEP_LINKS_CRON: process.env.SYNC_DEEP_LINKS_CRON || "0 4 * * *",

  // Plex
  PLEX_CLIENT_ID: process.env.PLEX_CLIENT_ID || "remindarr-plex-client",
  SYNC_PLEX_CRON: process.env.SYNC_PLEX_CRON || "0 5 * * *",
  SYNC_PLEX_LIBRARY_CRON: process.env.SYNC_PLEX_LIBRARY_CRON || "0 6 * * *",

  // Sentry
  SENTRY_DSN: process.env.SENTRY_DSN || "",

  // Prometheus metrics bearer token. If set, /metrics requires
  // `Authorization: Bearer <token>`. If empty, /metrics is disabled.
  METRICS_TOKEN: process.env.METRICS_TOKEN || "",

  // Cache
  CACHE_BACKEND: process.env.CACHE_BACKEND || "memory",
  REDIS_URL: process.env.REDIS_URL || "",
  CACHE_TTL_GENRES: Number(process.env.CACHE_TTL_GENRES) || 86400,
  CACHE_TTL_PROVIDERS: Number(process.env.CACHE_TTL_PROVIDERS) || 86400,
  CACHE_TTL_LANGUAGES: Number(process.env.CACHE_TTL_LANGUAGES) || 86400,
  CACHE_TTL_SEARCH: Number(process.env.CACHE_TTL_SEARCH) || 300,
  CACHE_TTL_DETAILS: Number(process.env.CACHE_TTL_DETAILS) || 86400,
  CACHE_TTL_BROWSE: Number(process.env.CACHE_TTL_BROWSE) || 900,
  CACHE_TTL_FEED_ICS: Number(process.env.CACHE_TTL_FEED_ICS) || 300,
  CACHE_TTL_STREAMING: Number(process.env.CACHE_TTL_STREAMING) || 86400,
  CACHE_TTL_TRENDING: Number(process.env.CACHE_TTL_TRENDING) || 86400,
  CACHE_MAX_MEMORY_ENTRIES:
    Number(process.env.CACHE_MAX_MEMORY_ENTRIES) || 1000,
};
