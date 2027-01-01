import "./instrument";
import { clientAddress } from "./middleware/client-address";
import { routePath } from "hono/route";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { CONFIG } from "./config";
import { NativeError, nativeQuery, shutdownNative } from "./native";
import { initBunDb, migrateTrackedData, getRawDb } from "./db/bun-db";
import { getUserCount, createUser } from "./db/repository";
import {
  renderSharePage,
  watchlistShareOgTags,
  wrappedShareOgTags,
} from "./lib/og-tags";
import { optionalAuth, requireAuth, requireAdmin } from "./middleware/auth";
import {
  rateLimiter,
  MemoryRateLimitStore,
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
import adminMaintenanceRoutes from "./routes/admin-maintenance";
import jobsRoutes from "./routes/jobs";
import browseRoutes from "./routes/browse";
import trendingRoutes from "./routes/trending";
import detailsRoutes from "./routes/details";
import notifierRoutes from "./routes/notifiers";
import integrationRoutes from "./routes/integrations";
import importRoutes from "./routes/import";
import accountRoutes from "./routes/account";
import profileRoutes from "./routes/profile";
import socialRoutes from "./routes/social";
import ratingsRoutes from "./routes/ratings";
import episodeCommentsRoutes from "./routes/episode-comments";
import ownedRoutes from "./routes/owned";
import recommendationsRoutes from "./routes/recommendations";
import suggestionsRoutes from "./routes/suggestions";
import invitationsRoutes from "./routes/invitations";
import healthRoutes from "./routes/health";
import metricsRoutes from "./routes/metrics";
import statsRoutes from "./routes/stats";
import userSettingsRoutes from "./routes/user-settings";
import feedRoutes from "./routes/feed";
import kioskRoutes from "./routes/kiosk";
import moviesRoutes from "./routes/movies";
import shareRoutes from "./routes/share";
import overlapRoutes from "./routes/overlap";
import achievementsRoutes, {
  leaderboardApp,
  streakApp,
} from "./routes/achievements";
import type { AppEnv } from "./types";
import Sentry from "./sentry";
import { logger, requestLogger } from "./logger";
import { classifyError } from "./lib/error-classifier";
import { registerSpaFallback } from "./lib/spa-fallback";
import { errorsByCategory } from "./metrics";
import { registerSyncJobs } from "./jobs/sync";
import { registerNotificationJobs } from "./jobs/notifications";
import { registerBackupJob } from "./jobs/backup";
import { registerCleanupJob } from "./jobs/cleanup";
import { registerPruneNotificationLogJob } from "./jobs/prune-notification-log";
import "./jobs/evaluate-achievements";
import "./jobs/backfill-achievements";
import { startWorker, stopWorker } from "./jobs/worker";
import { createShutdownHandler } from "./graceful-shutdown";
import { registerCron } from "./jobs/queue";
import { setScheduleCallback } from "./jobs/schedule";
import { BunPlatform } from "./platform/bun";
import { createAuthWithOidc } from "./auth/better-auth";
import { handleAuthWithSignupInvitation } from "./auth/signup-invitations";
import { migrateAuthData } from "./db/migrate-auth";
import { applyAuthMode } from "./db/auth-mode";
import { validateStartup, writeAdminPassword } from "./startup-validation";
import { createCache, initCache } from "./cache";
import { syncAchievementRegistry } from "./achievements";

// Validate required configuration before anything else
validateStartup();

// Initialize DB on startup
const db = initBunDb();
await nativeQuery("health", {});

// Sync achievement registry to DB (idempotent — safe on every startup)
await syncAchievementRegistry();

// Initialize the instance cache
const cache = await createCache();
initCache(cache);

// Shared rate-limit store — single instance so all middleware shares the same buckets.
const rateLimitStore = new MemoryRateLimitStore();

const platform = new BunPlatform();

// Run auth migration
await migrateAuthData();
if (applyAuthMode(getRawDb(), CONFIG.OIDC_ONLY)) {
  logger.info(
    "Login mode changed. Expired prior sessions and pending sign-ins.",
  );
}

// A Pocket ID deployment grants roles through the issuer or retains restored roles.
if (!CONFIG.OIDC_ONLY && (await getUserCount()) === 0) {
  const password = crypto.randomUUID();
  const hash = await platform.hashPassword(password);
  const passwordFile = writeAdminPassword(CONFIG.DB_PATH, password);
  const adminId = await createUser(
    "admin",
    hash,
    "Admin",
    "local",
    undefined,
    true,
  );
  migrateTrackedData(adminId);

  logger.warn("Admin account created — default password written to file", {
    username: "admin",
    passwordFile,
  });
}

// Share one auth instance until the administrator changes OIDC settings.
let auth = await createAuthWithOidc(db, platform);
setOnOidcSettingsChanged(async () => {
  auth = await createAuthWithOidc(db, platform);
});

const app = new Hono<AppEnv>();
app.use("/api/*", clientAddress(CONFIG.TRUSTED_PROXIES));

// Inject platform and auth into context for route handlers
app.use("/api/*", async (c, next) => {
  c.set("platform", platform);
  c.set("auth", auth);
  await next();
});

const log = logger.child({ module: "index" });

app.onError((err, c) => {
  if (err instanceof NativeError && err.code === "EngineBusy") {
    return c.json({ error: "Database busy" }, 503, { "Retry-After": "1" });
  }
  if (err instanceof HTTPException) {
    return err.getResponse();
  }
  const category = classifyError(err);
  errorsByCategory.inc({ category });

  const requestId = c.req.header("x-request-id") ?? crypto.randomUUID();

  Sentry.addBreadcrumb({
    message: "Unhandled error",
    data: {
      category,
      requestId,
      path: routePath(c) || "<unmatched>",
      method: c.req.method,
    },
  });
  Sentry.captureException(err);

  log.error(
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

// CORS — restricted to explicit origins via CORS_ORIGIN env var (comma-separated).
// When not set, no CORS headers are sent (same-origin policy applies).
if (CONFIG.CORS_ORIGIN) {
  const origins = CONFIG.CORS_ORIGIN.split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  app.use(
    "/api/*",
    cors({
      origin: origins,
      credentials: true,
    }),
  );
}

// Request logging
app.use("/api/*", requestLogger());

// Global per-IP cap — applies to all /api/* before any per-route limiter.
// Prevents aggregate abuse across routes from a single client.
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

// Health check for the container and uptime monitoring
app.route("/api/health", healthRoutes);

// Prometheus metrics (disabled unless METRICS_TOKEN is configured)
app.route("/metrics", metricsRoutes);

// Rate limit auth routes to prevent brute-force attacks. Defaults to 20/min,
// configurable via AUTH_RATE_LIMIT_PER_MINUTE for environments (like e2e) that
// need a higher cap.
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
  return handleAuthWithSignupInvitation(c.req.raw, (request) =>
    auth.handler(request),
  );
});

// Hono matches /name/* on the collection itself as well as child routes.
// A second /name mount would charge two tokens and resolve the session twice.
// Public API routes (optionalAuth for is_tracked)
app.use("/api/titles/*", optionalAuth);
app.route("/api/titles", titlesRoutes);

// Rate limit search: 30 requests per minute
const searchRateLimiter = rateLimiter({
  store: rateLimitStore,
  scope: "search",
  limit: 30,
  windowMs: 60_000,
});
app.use("/api/search/*", searchRateLimiter, optionalAuth);
app.route("/api/search", searchRoutes);

const browseRateLimiter = rateLimiter({
  store: rateLimitStore,
  scope: "browse",
  limit: 30,
  windowMs: 60_000,
});
app.use("/api/browse/*", browseRateLimiter, optionalAuth);
app.route("/api/browse", browseRoutes);

// Trending (home screen) — optionalAuth for per-user isTracked overlay
app.use("/api/trending/*", optionalAuth);
app.route("/api/trending", trendingRoutes);

app.use("/api/calendar/*", optionalAuth);
app.route("/api/calendar", calendarRoutes);

app.use("/api/user/*", optionalAuth);
app.route("/api/user", profileRoutes);

// Social routes — follow/unfollow (auth), follower/following lists (public), friends-loved (auth)
app.use("/api/social/follow/*", requireAuth);
app.use("/api/social/followers/*", optionalAuth);
app.use("/api/social/following/*", optionalAuth);
app.use("/api/social/friends-loved", requireAuth);
app.route("/api/social", socialRoutes);

// Rate limit write-heavy routes: 60 requests per minute per IP.
// Applied before requireAuth so floods are rejected cheaply.
const writeRateLimiter = rateLimiter({
  store: rateLimitStore,
  scope: "writes",
  failOpenReads: true,
  limit: 60,
  windowMs: 60_000,
});

// Ratings routes — optionalAuth base, POST/DELETE check auth internally.
// Rate-limit applies to all (reads + writes) so unauth scrapers get throttled too.
// Own bucket: detail pages read ratings, which must not use up `writes` (#1476).
const ratingsRateLimiter = rateLimiter({
  store: rateLimitStore,
  scope: "ratings",
  failOpenReads: true,
  limit: 60,
  windowMs: 60_000,
});
app.use("/api/ratings/*", ratingsRateLimiter, optionalAuth);
app.route("/api/ratings", ratingsRoutes);

// Episode discussion threads — watched gate, auth required.
const episodeCommentsRateLimiter = rateLimiter({
  store: rateLimitStore,
  scope: "episode-comments",
  failOpenReads: true,
  limit: 60,
  windowMs: 60_000,
});
app.use("/api/episode-comments/*", episodeCommentsRateLimiter, requireAuth);
app.route("/api/episode-comments", episodeCommentsRoutes);

// Owned copies (physical/digital media) — auth required.
app.use("/api/owned/*", episodeCommentsRateLimiter, requireAuth);
app.route("/api/owned", ownedRoutes);

// Recommendations routes (social broadcast)
app.use("/api/recommendations/*", requireAuth);
app.route("/api/recommendations", recommendationsRoutes);

// Suggestions routes (TMDB-based, auth required for aggregate)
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
app.route("/api/invitations", invitationsRoutes);

// Protected routes
app.use("/api/movies/*", requireAuth);
app.route("/api/movies", moviesRoutes);

app.use("/api/track/*", writeRateLimiter, requireAuth);
app.route("/api/track", trackRoutes);

app.use("/api/watched/*", writeRateLimiter, requireAuth);
app.route("/api/watched", watchedRoutes);

app.use("/api/imdb/*", writeRateLimiter, requireAuth);
app.route("/api/imdb", imdbRoutes);

app.use("/api/notifiers/*", writeRateLimiter, requireAuth);
app.route("/api/notifiers", notifierRoutes);

app.use("/api/integrations/*", writeRateLimiter, requireAuth);
app.route("/api/integrations", integrationRoutes);

// Import is more expensive per request — tighter cap.
const importRateLimiter = rateLimiter({
  store: rateLimitStore,
  scope: "import",
  limit: 10,
  windowMs: 60_000,
});
app.use("/api/import/*", importRateLimiter, requireAuth);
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
app.route("/api/stats", statsRoutes);

// Overlap / "what to watch together" (requires auth)
app.use("/api/overlap/*", requireAuth);
app.route("/api/overlap", overlapRoutes);

// Achievements — GET /api/achievements is public; /me, /u/:username require auth (applied per-route)
app.use("/api/achievements/*", optionalAuth);
app.route("/api/achievements", achievementsRoutes);

// Leaderboard — requireAuth applied per-route
app.use("/api/leaderboard/*", optionalAuth);
app.route("/api/leaderboard", leaderboardApp);

// Streak — requireAuth applied per-route
app.use("/api/streak/*", optionalAuth);
app.route("/api/streak", streakApp);

app.use("/api/user/settings/*", requireAuth);
app.route("/api/user/settings", userSettingsRoutes);

// Calendar feed — /calendar.ics is public (token-authenticated); /token endpoints require session
app.use("/api/feed/token*", requireAuth);
app.route("/api/feed", feedRoutes);

// Kiosk — /:token is public (token-authenticated); /token endpoints require session
app.use("/api/kiosk/token*", requireAuth);
app.route("/api/kiosk", kioskRoutes);

// Share — /watchlist/:token is public; /token endpoints require session
app.use("/api/share/token*", requireAuth);
app.route("/api/share", shareRoutes);

// Admin routes (auth + admin guard applied globally for /api/admin/*)
app.use("/api/admin/*", requireAuth, requireAdmin);
app.route("/api/admin", adminRoutes);
app.route("/api/admin/maintenance", adminMaintenanceRoutes);

app.use("/api/jobs/*", requireAuth, requireAdmin);
app.route("/api/jobs", jobsRoutes);

// Detail pages (optionalAuth for is_tracked)
const detailsRateLimiter = rateLimiter({
  store: rateLimitStore,
  scope: "details",
  limit: 60,
  windowMs: 60_000,
});
app.use("/api/details/*", detailsRateLimiter, optionalAuth);
app.route("/api/details", detailsRoutes);

// Sync (admin only — rate limited + require admin)
const syncRateLimiter = rateLimiter({
  store: rateLimitStore,
  scope: "sync",
  limit: 5,
  windowMs: 60_000,
});
app.use("/api/sync/*", syncRateLimiter);
app.use("/api/sync/*", requireAuth, requireAdmin);
app.route("/api/sync", syncRoutes);

// Episodes (optionalAuth for upcoming/status; POST /sync is admin + sync rate limit)
app.use("/api/episodes/sync", syncRateLimiter);
app.use("/api/episodes/*", optionalAuth);
app.route("/api/episodes", episodesRoutes);

// Share previews must precede the general frontend fallback.
app.get("/share/watchlist/:token", async (c) =>
  renderSharePage(await watchlistShareOgTags(c.req.param("token"))),
);
app.get("/share/wrapped/:token/:year", async (c) =>
  renderSharePage(
    await wrappedShareOgTags(c.req.param("token"), Number(c.req.param("year"))),
  ),
);
registerSpaFallback(app);

// During a restore rehearsal the operator can keep pending jobs dormant.
if (CONFIG.ENABLE_BACKGROUND_JOBS) {
  setScheduleCallback(registerCron);
  registerSyncJobs();
  await registerNotificationJobs();
  registerBackupJob();
  registerCleanupJob();
  registerPruneNotificationLogJob();
  startWorker();
} else {
  logger.warn(
    "Background jobs are disabled. Scheduled sync, backups and notifications are paused.",
  );
}

const server = Bun.serve({
  hostname: CONFIG.BIND_ADDRESS,
  port: CONFIG.PORT,
  fetch: (request, server) =>
    app.fetch(request, { peerAddress: server.requestIP(request)?.address }),
});

logger.info("Server started", {
  hostname: CONFIG.BIND_ADDRESS,
  port: CONFIG.PORT,
});

const shutdown = createShutdownHandler({
  server,
  stopWorker,
  closeDb: async () => {
    await shutdownNative();
    // Finalize prepared statements now so SQLite can checkpoint and release
    // its WAL before a stopped instance is backed up or restored.
    getRawDb().close(true);
  },
  closeCache: () => cache.close?.() ?? Promise.resolve(),
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
