import { routePath } from "hono/route";
import { redactTelemetry } from "./lib/telemetry-redaction";
/**
 * Cloudflare Workers entry point for Remindarr.
 *
 * This file mirrors server/index.ts but targets the CF Workers runtime:
 * - Uses D1 database binding instead of bun:sqlite
 * - Uses cron triggers instead of setInterval-based job polling
 * - Uses Web Crypto PBKDF2 for password hashing
 *
 * Schema migrations are applied via `wrangler d1 migrations apply` before
 * deploying. Data migrations run once on first request per isolate.
 */

// CF Workers types — these are provided by @cloudflare/workers-types at deploy time.
// Declared here so the file compiles with bun's tsc too.
// DurableObject types are also declared in server/jobs/durable-object.ts (merged).
declare global {
  interface D1Database {
    prepare(query: string): any;
    batch(statements: any[]): Promise<any[]>;
    exec(query: string): Promise<any>;
  }
  interface ExecutionContext {
    waitUntil(promise: Promise<any>): void;
    passThroughOnException(): void;
  }
  interface ScheduledEvent {
    cron: string;
    type: string;
    scheduledTime: number;
  }
  interface KVNamespace {
    get(key: string, type: "text"): Promise<string | null>;
    get(key: string, type: "json"): Promise<any>;
    put(
      key: string,
      value: string,
      options?: { expirationTtl?: number },
    ): Promise<void>;
    delete(key: string): Promise<void>;
  }
}
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { drizzle } from "drizzle-orm/d1";
import { getDb, runWithDb, schemaExports } from "./db/schema";
import {
  getUserCount,
  createUser,
  isOidcConfigured,
  getOidcConfig,
  getUserByWatchlistShareToken,
  getSharedWatchlistTitles,
  deleteExpiredSessions,
  pruneOldRows,
} from "./db/repository";
import { buildOgTags, wrappedShareOgTags } from "./lib/og-tags";
import { optionalAuth, requireAuth, requireAdmin } from "./middleware/auth";
import {
  rateLimiter,
  SqlRateLimitStore,
  pruneRateLimits,
  isSafeAuthRead,
} from "./middleware/rate-limit";
import syncRoutes from "./routes/sync";
import titlesRoutes from "./routes/titles";
import searchRoutes from "./routes/search";
import trackRoutes from "./routes/track";
import watchedRoutes from "./routes/watched";
import imdbRoutes from "./routes/imdb";
import calendarRoutes from "./routes/calendar";
import episodesRoutes from "./routes/episodes";
import authCustomRoutes from "./routes/auth-custom";
import adminRoutes, { setOnOidcSettingsChanged } from "./routes/admin";
// jobsRoutes excluded: uses Bun-only in-memory job queue (bun:sqlite).
// CF Workers uses cron triggers instead (see scheduled handler below).
import browseRoutes from "./routes/browse";
import trendingRoutes from "./routes/trending";
import detailsRoutes from "./routes/details";
import notifierRoutes from "./routes/notifiers";
import integrationRoutes from "./routes/integrations";
import jobsCfRoutes from "./routes/jobs-cf";
import profileRoutes from "./routes/profile";
import socialRoutes from "./routes/social";
import ratingsRoutes from "./routes/ratings";
import episodeCommentsRoutes from "./routes/episode-comments";
import ownedRoutes from "./routes/owned";
import recommendationsRoutes from "./routes/recommendations";
import suggestionsRoutes from "./routes/suggestions";
import invitationsRoutes from "./routes/invitations";
import healthRoutes from "./routes/health";
import statsRoutes from "./routes/stats";
import userSettingsRoutes from "./routes/user-settings";
import feedRoutes from "./routes/feed";
import kioskRoutes from "./routes/kiosk";
import shareRoutes from "./routes/share";
import importRoutes from "./routes/import";
import accountRoutes from "./routes/account";
import { purgeDeletedAccounts } from "./db/repository/account-data";
import moviesRoutes from "./routes/movies";
import overlapRoutes from "./routes/overlap";
import achievementsRoutes, {
  leaderboardApp,
  streakApp,
} from "./routes/achievements";
import type { AppEnv } from "./types";
import { logger, requestLogger, resetLogLevel } from "./logger";
import { patchConfig, CONFIG, cfEnvToConfigOverrides } from "./config";
import { classifyError } from "./lib/error-classifier";
import { isFileLikePath, isScannerProbePath } from "./lib/spa-fallback";
import { errorsByCategory } from "./metrics";
import Sentry from "./sentry";
import {
  withSentry,
  instrumentDurableObjectWithSentry,
} from "@sentry/cloudflare";
import { CloudflarePlatform } from "./platform/cloudflare";
import {
  armCron,
  tickCron,
  cleanupOld,
  enqueueOnce,
  processPending,
  recoverStale,
  runWithEnv,
  CRON_JOBS,
} from "./jobs/backend";
import { JobQueueDO as JobQueueDOBase } from "./jobs/durable-object";
export const JobQueueDO = instrumentDurableObjectWithSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN,
    release: env.SENTRY_RELEASE,
    tracesSampleRate: 1.0,
    sendDefaultPii: false,
    beforeSend: redactTelemetry,
    beforeSendTransaction: redactTelemetry,
    beforeSendSpan: redactTelemetry,
  }),
  JobQueueDOBase,
);
import { createAuth } from "./auth/better-auth";
import { migrateAuthData, resetMigrationState } from "./db/migrate-auth";
import { syncAchievementRegistry } from "./achievements";
import type { DrizzleDb } from "./platform/types";
import { runWithCache } from "./cache";
import { CloudflareKvCache } from "./cache/cloudflare-kv";
import { MemoryCache } from "./cache/memory";

interface Env {
  DB: D1Database;
  CACHE_KV?: KVNamespace;
  JOB_QUEUE_DO?: DurableObjectNamespace;
  JOB_QUEUE_BACKEND?: string;
  ASSETS?: { fetch: typeof fetch };
  TMDB_API_KEY?: string;
  TMDB_COUNTRY?: string;
  TMDB_FALLBACK_COUNTRIES?: string;
  TMDB_LANGUAGE?: string;
  LOG_LEVEL?: string;
  CORS_ORIGIN?: string;
  SENTRY_DSN?: string;
  SENTRY_RELEASE?: string;
  OIDC_ISSUER_URL?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  OIDC_REDIRECT_URI?: string;
  OIDC_ADMIN_CLAIM?: string;
  OIDC_ADMIN_VALUE?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  BETTER_AUTH_SECRET?: string;
  BASE_URL?: string;
  PASSKEY_RP_ID?: string;
  PASSKEY_RP_NAME?: string;
  PASSKEY_ORIGIN?: string;
  STREAMING_AVAILABILITY_API_KEY?: string;
}

const platform = new CloudflarePlatform();
let configPatched = false;

/**
 * Patch the global CONFIG singleton with CF Workers env bindings.
 * Secrets and vars are only available via the env parameter, not process.env.
 * Only patches once per isolate lifetime (values don't change between requests).
 */
function patchConfigFromEnv(env: Env): void {
  if (configPatched) return;
  configPatched = true;

  patchConfig(cfEnvToConfigOverrides(env));

  // Reinitialize logger in case LOG_LEVEL changed
  if (env.LOG_LEVEL) {
    resetLogLevel(env.LOG_LEVEL as "debug" | "info" | "warn" | "error");
  }
}

// ─── Per-isolate state (survives across requests within the same Worker instance) ──

let adminChecked = false;
let achievementRegistrySynced = false;
let oidcConfigLoaded = false;
let cachedOidcConfig: Parameters<typeof createAuth>[2] | undefined;

/** Invalidate cached OIDC config (called when admin updates settings). */
function invalidateOidcConfig(): void {
  oidcConfigLoaded = false;
  cachedOidcConfig = undefined;
}

/**
 * Sync the achievement registry once per isolate. Called from scheduled()
 * (CF) and at process startup (Bun) — never from the fetch path.
 *
 * ctx.waitUntil on fetch still counts toward CF wallTimeMs, so deferring the
 * UPSERT loop from the first request inflated p95 (#1067 / #799 recurrence).
 * On error the flag resets so the next cron tick retries.
 */
export async function maybeSyncAchievementRegistry(
  run: () => Promise<void>,
): Promise<void> {
  if (achievementRegistrySynced) return;
  achievementRegistrySynced = true;
  try {
    await run();
  } catch (err) {
    achievementRegistrySynced = false;
    logger.error("Achievement registry sync failed", {
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
  }
}

/** Reset the per-isolate achievement sync flag — test seam only. */
export function resetAchievementRegistrySync(): void {
  achievementRegistrySynced = false;
}

/** Resolve OIDC config once per isolate, caching the result. */
async function resolveOidcConfig(): Promise<typeof cachedOidcConfig> {
  if (oidcConfigLoaded) return cachedOidcConfig;
  oidcConfigLoaded = true;

  if (await isOidcConfigured()) {
    const config = await getOidcConfig();
    cachedOidcConfig = {
      issuerUrl: config.issuerUrl,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      redirectUri: config.redirectUri,
      adminClaim: config.adminClaim,
      adminValue: config.adminValue,
    };
  }
  return cachedOidcConfig;
}

function createApp(env: Env) {
  const app = new Hono<AppEnv>();

  const rateLimitStore = new SqlRateLimitStore();
  app.use("*", async (c, next) => {
    c.set("clientIp", c.req.header("cf-connecting-ip") ?? "anonymous");
    await next();
  });

  // Per-request setup: inject platform and auth into context.
  // One-time initialization (migration, admin creation, OIDC config) is
  // guarded by module-level flags so it only runs on the first request.
  // Each init step is wrapped in its own try/catch so a transient failure
  // doesn't 500 the request — the step retries on the next request (flags
  // are reset on error), and the error message is captured in CF logs even
  // when Sentry is unconfigured.
  app.use("*", async (c, next) => {
    c.set("platform", platform);

    // One-time data migration (skipped after first successful check)
    try {
      await migrateAuthData();
    } catch (err) {
      resetMigrationState();
      logger.error("Auth data migration failed", {
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
    }

    // Create admin on first request if no users exist
    if (!adminChecked) {
      adminChecked = true;
      try {
        const userCount = await getUserCount();
        if (userCount === 0) {
          const password = crypto.randomUUID().slice(0, 16);
          const hash = await platform.hashPassword(password);
          await createUser("admin", hash, "Admin", "local", undefined, true);
          // Keep the password inline in the human-readable message only —
          // do NOT pass it as a structured field so it isn't indexed by log
          // aggregators. The operator still sees it once in dev/server logs.
          const bootstrapLog = logger.child({ module: "worker-bootstrap" });
          bootstrapLog.warn(
            `Admin account created — default password: ${password} (change it after first login)`,
            { username: "admin" },
          );
        }
      } catch (err) {
        adminChecked = false;
        logger.error("Admin bootstrap check failed", {
          error: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        });
      }
    }

    // Create auth instance per-request (D1 binding is per-request),
    // but reuse cached OIDC config to avoid DB queries every time.
    let oidcConfig: Awaited<ReturnType<typeof resolveOidcConfig>>;
    try {
      oidcConfig = await resolveOidcConfig();
    } catch (err) {
      invalidateOidcConfig();
      oidcConfig = undefined;
      logger.error("OIDC config resolve failed", {
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
    }
    let db;
    try {
      db = getDb();
      c.set("auth", createAuth(db, platform, oidcConfig));
    } catch (err) {
      logger.error("Auth context init failed", {
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
      Sentry.captureException(err);
      return c.json({ error: "Service initializing, please retry" }, 503);
    }

    await next();
  });

  // Wire up OIDC settings invalidation so admin changes take effect
  setOnOidcSettingsChanged(async () => {
    invalidateOidcConfig();
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return err.getResponse();
    }
    const category = classifyError(err);
    errorsByCategory.inc({ category });

    const requestId = c.req.header("x-request-id") ?? crypto.randomUUID();

    (
      Sentry.addBreadcrumb as
        | ((opts: { message: string; data: Record<string, string> }) => void)
        | undefined
    )?.({
      message: "Unhandled error",
      data: {
        category,
        requestId,
        path: routePath(c) || "<unmatched>",
        method: c.req.method,
      },
    });
    Sentry.captureException(err);

    logger.error(
      `Unhandled ${err instanceof Error ? err.constructor.name : "error"}: ${err instanceof Error ? err.message : String(err)}`,
      {
        category,
        requestId,
        path: routePath(c) || "<unmatched>",
        method: c.req.method,
        error: err.message,
        stack: err.stack,
      },
    );

    return c.json({ error: "Internal server error" }, 500, {
      "X-Request-Id": requestId,
    });
  });

  // CORS — restricted to explicit origins via CORS_ORIGIN env var
  if (env.CORS_ORIGIN) {
    const origins = env.CORS_ORIGIN.split(",")
      .map((o) => o.trim())
      .filter(Boolean);
    app.use("/api/*", cors({ origin: origins, credentials: true }));
  }

  // Request logging
  app.use("/api/*", requestLogger());

  // Global per-IP cap — applies to all /api/* before any per-route limiter.
  app.use(
    "/api/*",
    rateLimiter({
      store: rateLimitStore,
      scope: "global",
      failOpenReads: true,
      limit: CONFIG.GLOBAL_RATE_LIMIT_PER_MINUTE,
      windowMs: 60_000,
    }),
  );

  // Health check
  app.route("/api/health", healthRoutes);

  // Rate limit auth routes: 20 requests per minute to prevent brute-force attacks
  app.use(
    "/api/auth/*",
    rateLimiter({
      store: rateLimitStore,
      scope: "auth",
      failOpenReads: isSafeAuthRead,
      limit: CONFIG.AUTH_RATE_LIMIT_PER_MINUTE,
      windowMs: 60_000,
    }),
  );

  // Custom auth routes (providers endpoint) — must be before better-auth catch-all
  app.route("/api/auth/custom", authCustomRoutes);

  // better-auth handler (handles /api/auth/* — sign-in, sign-up, session, etc.)
  app.on(["POST", "GET"], "/api/auth/*", async (c) => {
    const authInstance = c.get("auth");
    if (!authInstance) {
      return c.json({ error: "Auth not initialized" }, 500);
    }
    return authInstance.handler(c.req.raw);
  });

  // Public API routes (optionalAuth for is_tracked)
  app.use("/api/titles/*", optionalAuth);
  app.use("/api/titles", optionalAuth);
  app.route("/api/titles", titlesRoutes);

  // Rate limit search
  const searchRateLimiter = rateLimiter({
    store: rateLimitStore,
    scope: "search",
    limit: 30,
    windowMs: 60_000,
  });
  app.use("/api/search/*", searchRateLimiter, optionalAuth);
  app.use("/api/search", searchRateLimiter, optionalAuth);
  app.route("/api/search", searchRoutes);

  const browseRateLimiter = rateLimiter({
    store: rateLimitStore,
    scope: "browse",
    limit: 30,
    windowMs: 60_000,
  });
  app.use("/api/browse/*", browseRateLimiter, optionalAuth);
  app.use("/api/browse", browseRateLimiter, optionalAuth);
  app.route("/api/browse", browseRoutes);

  // Trending (home screen) — optionalAuth for per-user isTracked overlay
  app.use("/api/trending/*", optionalAuth);
  app.use("/api/trending", optionalAuth);
  app.route("/api/trending", trendingRoutes);

  app.use("/api/calendar/*", optionalAuth);
  app.use("/api/calendar", optionalAuth);
  app.route("/api/calendar", calendarRoutes);

  app.use("/api/user/*", optionalAuth);
  app.use("/api/user", optionalAuth);
  app.route("/api/user", profileRoutes);

  // Social routes — follow/unfollow (auth), follower/following lists (public), friends-loved (auth)
  app.use("/api/social/follow/*", requireAuth);
  app.use("/api/social/follow", requireAuth);
  app.use("/api/social/followers/*", optionalAuth);
  app.use("/api/social/followers", optionalAuth);
  app.use("/api/social/following/*", optionalAuth);
  app.use("/api/social/following", optionalAuth);
  app.use("/api/social/friends-loved", requireAuth);
  app.route("/api/social", socialRoutes);

  // Ratings routes — optionalAuth base, POST/DELETE check auth internally
  const ratingsRateLimiter = rateLimiter({
    store: rateLimitStore,
    scope: "ratings",
    failOpenReads: true,
    limit: 60,
    windowMs: 60_000,
  });
  app.use("/api/ratings/*", ratingsRateLimiter, optionalAuth);
  app.use("/api/ratings", ratingsRateLimiter, optionalAuth);
  app.route("/api/ratings", ratingsRoutes);

  const episodeCommentsRateLimiter = rateLimiter({
    store: rateLimitStore,
    scope: "episode-comments",
    failOpenReads: true,
    limit: 60,
    windowMs: 60_000,
  });
  app.use("/api/episode-comments/*", episodeCommentsRateLimiter, requireAuth);
  app.use("/api/episode-comments", episodeCommentsRateLimiter, requireAuth);
  app.route("/api/episode-comments", episodeCommentsRoutes);

  // Owned copies (physical/digital media) — auth required.
  app.use("/api/owned/*", episodeCommentsRateLimiter, requireAuth);
  app.route("/api/owned", ownedRoutes);

  // Recommendations routes (social broadcast)
  app.use("/api/recommendations/*", requireAuth);
  app.use("/api/recommendations", requireAuth);
  app.route("/api/recommendations", recommendationsRoutes);

  // Suggestions routes (TMDB-based)
  const suggestionsRateLimiter = rateLimiter({
    store: rateLimitStore,
    scope: "suggestions",
    limit: 20,
    windowMs: 60_000,
  });
  // Dismiss/undo get their own budget so a run of dismissals is not capped by
  // the list limit above (#1407).
  const dismissRateLimiter = rateLimiter({
    store: rateLimitStore,
    scope: "suggestion-dismiss",
    failOpenReads: true,
    limit: 60,
    windowMs: 60_000,
  });
  app.use("/api/suggestions/dismiss/*", dismissRateLimiter, requireAuth);
  app.use("/api/suggestions", suggestionsRateLimiter, requireAuth);
  app.route("/api/suggestions", suggestionsRoutes);

  // Invitations routes
  app.use("/api/invitations/*", requireAuth);
  app.use("/api/invitations", requireAuth);
  app.route("/api/invitations", invitationsRoutes);

  // Rate limit write-heavy routes: 60 requests per minute per IP.
  // Applied before requireAuth so floods are rejected cheaply.
  const writeRateLimiter = rateLimiter({
    store: rateLimitStore,
    scope: "writes",
    failOpenReads: true,
    limit: 60,
    windowMs: 60_000,
  });

  // Protected routes
  app.use("/api/track/*", writeRateLimiter, requireAuth);
  app.use("/api/track", writeRateLimiter, requireAuth);
  app.route("/api/track", trackRoutes);

  app.use("/api/watched/*", writeRateLimiter, requireAuth);
  app.use("/api/watched", writeRateLimiter, requireAuth);
  app.route("/api/watched", watchedRoutes);

  app.use("/api/imdb/*", writeRateLimiter, requireAuth);
  app.use("/api/imdb", writeRateLimiter, requireAuth);
  app.route("/api/imdb", imdbRoutes);

  app.use("/api/notifiers/*", writeRateLimiter, requireAuth);
  app.use("/api/notifiers", writeRateLimiter, requireAuth);
  app.route("/api/notifiers", notifierRoutes);

  app.use("/api/integrations/*", writeRateLimiter, requireAuth);
  app.use("/api/integrations", writeRateLimiter, requireAuth);
  app.route("/api/integrations", integrationRoutes);

  // Import is more expensive per request — tighter cap.
  const importRateLimiter = rateLimiter({
    store: rateLimitStore,
    scope: "import",
    limit: 10,
    windowMs: 60_000,
  });
  app.use("/api/import/*", importRateLimiter, requireAuth);
  app.use("/api/import", importRateLimiter, requireAuth);
  app.route("/api/import", importRoutes);

  // Account export is heavy; one per user per hour (keyed after requireAuth).
  const accountExportRateLimiter = rateLimiter({
    store: rateLimitStore,
    scope: "account-export",
    limit: 1,
    windowMs: 60 * 60_000,
    keyGenerator: (c) => c.get("user")?.id ?? "anonymous",
  });
  app.use("/api/account/*", writeRateLimiter, requireAuth);
  app.use("/api/account/export", accountExportRateLimiter);
  app.route("/api/account", accountRoutes);

  app.use("/api/stats/*", requireAuth);
  app.use("/api/stats", requireAuth);
  app.route("/api/stats", statsRoutes);

  // Movie tracking surfaces
  app.use("/api/movies/*", requireAuth);
  app.route("/api/movies", moviesRoutes);

  // Overlap / "what to watch together" (requires auth)
  app.use("/api/overlap/*", requireAuth);
  app.use("/api/overlap", requireAuth);
  app.route("/api/overlap", overlapRoutes);

  // Achievements — GET /api/achievements is public; /me, /u/:username require auth (applied per-route)
  app.use("/api/achievements/*", optionalAuth);
  app.use("/api/achievements", optionalAuth);
  app.route("/api/achievements", achievementsRoutes);

  // Leaderboard — requireAuth applied per-route
  app.use("/api/leaderboard/*", optionalAuth);
  app.use("/api/leaderboard", optionalAuth);
  app.route("/api/leaderboard", leaderboardApp);

  // Streak — requireAuth applied per-route
  app.use("/api/streak/*", optionalAuth);
  app.use("/api/streak", optionalAuth);
  app.route("/api/streak", streakApp);

  app.use("/api/user/settings/*", requireAuth);
  app.route("/api/user/settings", userSettingsRoutes);

  // Calendar feed
  app.use("/api/feed/token*", requireAuth);
  app.route("/api/feed", feedRoutes);

  // Kiosk — /:token is public (token-authenticated); /token endpoints require session
  app.use("/api/kiosk/token*", requireAuth);
  app.route("/api/kiosk", kioskRoutes);

  // Share — /watchlist/:token is public; /token endpoints require session
  app.use("/api/share/token*", requireAuth);
  app.route("/api/share", shareRoutes);

  // Admin routes
  app.use("/api/admin/*", requireAuth, requireAdmin);
  app.use("/api/admin", requireAuth, requireAdmin);
  app.route("/api/admin", adminRoutes);

  // Maintenance endpoints are Bun-only (job queue + cache flush).
  // CF stub — all methods return 501 so the path is registered for route-parity.
  const maintenanceStub = new Hono<AppEnv>();
  maintenanceStub.all("/*", (c) =>
    c.json(
      { error: "Maintenance endpoints are only available on the Bun server" },
      501,
    ),
  );
  app.route("/api/admin/maintenance", maintenanceStub);

  // Jobs admin (CF Workers-compatible — uses Drizzle ORM + static cron map)
  app.use("/api/jobs/*", requireAuth, requireAdmin);
  app.use("/api/jobs", requireAuth, requireAdmin);
  app.route("/api/jobs", jobsCfRoutes);

  // Detail pages
  const detailsRateLimiter = rateLimiter({
    store: rateLimitStore,
    scope: "details",
    limit: 60,
    windowMs: 60_000,
  });
  app.use("/api/details/*", detailsRateLimiter, optionalAuth);
  app.use("/api/details", detailsRateLimiter, optionalAuth);
  app.route("/api/details", detailsRoutes);

  // Sync (admin only — rate limited + require admin)
  const syncRateLimiter = rateLimiter({
    store: rateLimitStore,
    scope: "sync",
    limit: 5,
    windowMs: 60_000,
  });
  app.use("/api/sync/*", syncRateLimiter);
  app.use("/api/sync", syncRateLimiter);
  app.use("/api/sync/*", requireAuth, requireAdmin);
  app.use("/api/sync", requireAuth, requireAdmin);
  app.route("/api/sync", syncRoutes);

  // Episodes (optionalAuth for upcoming/status; POST /sync is admin + sync rate limit)
  app.use("/api/episodes/sync", syncRateLimiter);
  app.use("/api/episodes/*", optionalAuth);
  app.use("/api/episodes", optionalAuth);
  app.route("/api/episodes", episodesRoutes);

  // OG meta tags for shared watchlist — before the generic SPA fallback
  app.get("/share/watchlist/:token", async (c) => {
    const token = c.req.param("token");
    const user = await getUserByWatchlistShareToken(token);
    let ogTags = "";
    if (user) {
      const titles = await getSharedWatchlistTitles(user.id);
      const count = titles.length;
      const username = user.displayUsername ?? user.username;
      const firstPoster = titles[0]?.poster_url
        ? `https://image.tmdb.org/t/p/w342${titles[0].poster_url}`
        : null;
      const description = `${count} title${count !== 1 ? "s" : ""} tracked by @${username}`;
      ogTags = buildOgTags({
        title: `${username}'s Watchlist — Remindarr`,
        description,
        image: firstPoster,
      });
    }
    try {
      const assets = (c.env as unknown as Env).ASSETS;
      if (assets?.fetch) {
        const url = new URL("/index.html", c.req.url);
        const resp = await assets.fetch(url.toString());
        if (resp.ok) {
          const html = await resp.text();
          const injected = ogTags
            ? html.replace("</head>", `${ogTags}\n  </head>`)
            : html;
          return new Response(injected, {
            status: 200,
            headers: {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "no-cache, must-revalidate",
            },
          });
        }
      }
    } catch (err) {
      logger.error("Share OG fallback error", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return c.html(
      "<!DOCTYPE html><html><head><title>Remindarr</title></head><body></body></html>",
    );
  });

  // OG meta tags for shared Year in Review — before the generic SPA fallback
  app.get("/share/wrapped/:token/:year", async (c) => {
    const ogTags = await wrappedShareOgTags(
      c.req.param("token"),
      Number(c.req.param("year")),
    );
    try {
      const assets = (c.env as unknown as Env).ASSETS;
      if (assets?.fetch) {
        const url = new URL("/index.html", c.req.url);
        const resp = await assets.fetch(url.toString());
        if (resp.ok) {
          const html = await resp.text();
          const injected = ogTags
            ? html.replace("</head>", `${ogTags}\n  </head>`)
            : html;
          return new Response(injected, {
            status: 200,
            headers: {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "no-cache, must-revalidate",
            },
          });
        }
      }
    } catch (err) {
      logger.error("Wrapped OG fallback error", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return c.html(
      "<!DOCTYPE html><html><head><title>Remindarr</title></head><body></body></html>",
    );
  });

  // SPA fallback — serve index.html for client-side routes (mirrors serveStatic in index.ts)
  app.get("*", async (c) => {
    // Skip API paths that weren't matched by any route
    if (c.req.path.startsWith("/api/")) {
      return c.json({ error: "Not found" }, 404);
    }
    // File-like paths (scanner probes) are guaranteed 404s here — real assets
    // never reach the worker. The default export already 404s these before
    // Sentry/D1 (#1391); this stays as a backstop for direct handler calls.
    if (isFileLikePath(c.req.path)) {
      return c.text("Not Found", 404);
    }
    try {
      const assets = (c.env as unknown as Env).ASSETS;
      if (assets?.fetch) {
        const url = new URL("/index.html", c.req.url);
        const resp = await assets.fetch(url.toString());
        if (resp.ok) {
          return new Response(resp.body, {
            status: 200,
            headers: {
              "content-type": "text/html; charset=utf-8",
              "cache-control":
                "public, max-age=300, s-maxage=86400, stale-while-revalidate=604800",
            },
          });
        }
      }
    } catch (err) {
      logger.error("SPA fallback error", {
        error: err instanceof Error ? err.message : String(err),
        path: routePath(c) || "<unmatched>",
      });
    }
    return c.text("Not Found", 404);
  });

  return app;
}

let app: Hono<AppEnv> | null = null;

function getApp(env: Env): Hono<AppEnv> {
  if (!app) {
    app = createApp(env);
  }
  return app;
}

export const handler = {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    ctx.passThroughOnException();
    patchConfigFromEnv(env);
    try {
      const db = drizzle(env.DB, {
        schema: schemaExports,
      }) as unknown as DrizzleDb;
      const honoApp = getApp(env);
      const cache = env.CACHE_KV
        ? new CloudflareKvCache(env.CACHE_KV)
        : new MemoryCache();

      const cfEnv = env as unknown as import("./jobs/backend").CFEnv;
      const response = await runWithEnv(cfEnv, () =>
        runWithCache(cache, () =>
          runWithDb(db, () => honoApp.fetch(request, env, ctx as any)),
        ),
      );

      // In D1 mode, drain ad-hoc jobs (e.g. sync-show-episodes queued on track)
      // in the background so they run without waiting for the next cron trigger.
      // In DO mode, DOs self-drive via alarms — no drain needed here.
      if (CONFIG.JOB_QUEUE_BACKEND !== "durable-object") {
        ctx.waitUntil(
          runWithEnv(cfEnv, () =>
            runWithCache(cache, () => runWithDb(db, () => processPending())),
          ).catch((err) => {
            logger.error("Background job processing error", {
              error: err instanceof Error ? err.message : String(err),
            });
          }),
        );
      }

      return response;
    } catch (err) {
      Sentry.captureException(err);
      logger.error("Worker fetch error", {
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
  },

  async scheduled(
    event: ScheduledEvent,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    patchConfigFromEnv(env);
    // Two cron triggers run this handler:
    //   */5 * * * *  — watchdog: arm cron DOs + stale-job recovery only (no heavy cleanup)
    //   0 0 * * *    — daily: same watchdog work + cleanup + one-time migrations
    const isDailyTick = event.cron === "0 0 * * *";
    try {
      const db = drizzle(env.DB, {
        schema: schemaExports,
      }) as unknown as DrizzleDb;
      const cache = env.CACHE_KV
        ? new CloudflareKvCache(env.CACHE_KV)
        : new MemoryCache();

      const cfEnv = env as unknown as import("./jobs/backend").CFEnv;
      await runWithEnv(cfEnv, () =>
        runWithCache(cache, () =>
          runWithDb(db, async () => {
            logger.info("Scheduled bootstrap tick", { cron: event.cron });

            if (env.CACHE_KV) {
              await env.CACHE_KV.put(
                "cron_bootstrap_last_seen_at",
                new Date().toISOString(),
              );
            }

            // Once per isolate — cron/startup only so fetch wallTimeMs stays
            // clean (#1067). Bun still syncs at process boot in index.ts.
            // BACKFILL_DONE_KEY sentinel (#1064) is unchanged inside sync.
            await maybeSyncAchievementRegistry(() => syncAchievementRegistry());

            // Arm every cron-singleton DO, then drive it via /tick. armCron keeps
            // the native alarm schedule (and recovers a dropped alarm handle, #795),
            // but CF alarm() delivery has proven unreliable under the Sentry-wrapped
            // entrypoint, so tickCron is the load-bearing execution path: this
            // watchdog fires reliably every 5 min and drains due work over the
            // proven-working DO fetch RPC. Cron timing is honored inside the DO —
            // daily jobs only run once/day while send-notifications runs each tick.
            for (const { name, cron } of CRON_JOBS) {
              // Isolate each job: a blockConcurrencyWhile() timeout on /arm when
              // the DO is mid-execution of a long job (#1055) must not abort
              // ticks for the remaining cron jobs. tickCron has its own catch.
              try {
                await armCron(cfEnv, name, cron);
              } catch (err) {
                logger.warn("armCron failed, skipping tick", {
                  name,
                  error: err instanceof Error ? err.message : String(err),
                });
                continue;
              }
              await tickCron(cfEnv, name);
            }
            // Delayed reminders share one DO so the watchdog also recovers them
            // when native alarm delivery is missed.
            await tickCron(cfEnv, "release-reminder");

            // Recover stuck jobs and drain D1 pending jobs (no-ops in DO mode)
            await recoverStale(cfEnv, 15);
            const processed = await processPending();
            if (processed > 0) {
              logger.info("Processed jobs", { count: processed });
            }

            // Daily-only work — skip on the 5-min watchdog ticks to avoid repeated
            // heavy cleanup (session expiry, old job pruning, one-time migrations).
            if (isDailyTick) {
              await pruneRateLimits();
              // Bun runs this via the prune-notification-log job; Workers has no
              // equivalent cron, so prune here (#1441). Isolated so a failure
              // doesn't skip the cleanup below.
              try {
                await pruneOldRows();
              } catch (err) {
                logger.warn("pruneOldRows failed", {
                  error: err instanceof Error ? err.message : String(err),
                });
              }
              // One-time migrations (idempotent — no-ops once done)
              await enqueueOnce("migrate-offers");
              await enqueueOnce("migrate-backdrops");

              // Daily cleanup — moved out of JobQueueDO alarm to avoid the 30-second
              // DO alarm hard limit (#726). This handler has no such limit.
              await deleteExpiredSessions();
              const purged = await purgeDeletedAccounts();
              if (purged > 0) {
                logger.info("Purged deleted accounts", { purged });
              }
              const cleaned = await cleanupOld(cfEnv, 30);
              if (cleaned > 0) {
                logger.info("Daily cleanup pruned old jobs", { cleaned });
              }
            }
          }),
        ),
      );
    } catch (err) {
      Sentry.captureException(err);
      logger.error("Worker scheduled error", {
        cron: event.cron,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
};

const sentryHandler = withSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN,
    release: env.SENTRY_RELEASE,
    tracesSampleRate: 1.0,
    sendDefaultPii: false,
    beforeSend: redactTelemetry,
    beforeSendTransaction: redactTelemetry,
    beforeSendSpan: redactTelemetry,
  }),
  handler,
);

/**
 * Scanner probes (/.env, /wp-login.php, ...) are guaranteed 404s. Answer them
 * outside withSentry, before any D1/KV work or job drain (#1391). Sentry pipes
 * text/plain responses without Content-Length through a TransformStream, the
 * likely source of "Network connection lost." when a scanner hangs up; a null
 * body is never streamed.
 */
export default {
  ...sentryHandler,
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    if (isScannerProbePath(new URL(request.url).pathname)) {
      return new Response(null, { status: 404 });
    }
    return sentryHandler.fetch(request, env, ctx);
  },
};
