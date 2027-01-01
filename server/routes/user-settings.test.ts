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
import { CONFIG } from "../config";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import {
  createUser,
  upsertTitles,
  setHomepageLayout,
  setJellyfinUsername,
  getJellyfinUsername,
  setSetting,
} from "../db/repository";
import * as repository from "../db/repository";
import * as jobBackend from "../jobs/backend";
import * as tmdbClient from "../tmdb/client";
import { makeParsedTitle, makeParsedOffer } from "../test-utils/fixtures";
import userSettingsApp, {
  DEFAULT_HOMEPAGE_LAYOUT,
  HOMEPAGE_SECTION_IDS,
} from "./user-settings";
import type { AppEnv } from "../types";
import Sentry from "../sentry";

let userId: string;

function makeAuthedApp() {
  const a = new Hono<AppEnv>();
  a.use("*", async (c, next) => {
    c.set("user", {
      id: userId,
      username: "testuser",
      name: null,
      role: null,
      is_admin: false,
    });
    await next();
  });
  a.route("/user/settings", userSettingsApp);
  return a;
}

function jsonHeaders() {
  return { "Content-Type": "application/json" };
}

describe("Jellyfin profile settings", () => {
  it("returns the user's profile name and whether the shared server is configured", async () => {
    const app = makeAuthedApp();
    await setSetting("jellyfin_server_url", "http://jellyfin:8096");
    await setSetting("jellyfin_api_key", "synthetic-jellyfin-key");
    await setJellyfinUsername(userId, "Alice");

    const res = await app.request("/user/settings/jellyfin-profile");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      profileName: "Alice",
      serverConfigured: true,
    });
  });

  it("trims the profile name and allows clearing it", async () => {
    const app = makeAuthedApp();
    const saved = await app.request("/user/settings/jellyfin-profile", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ profileName: "  Alice  " }),
    });
    expect(saved.status).toBe(200);
    expect(await getJellyfinUsername(userId)).toBe("Alice");

    await app.request("/user/settings/jellyfin-profile", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ profileName: " " }),
    });
    expect(await getJellyfinUsername(userId)).toBeNull();
  });

  it("queues a manual sync only when server credentials and a profile are configured", async () => {
    const app = makeAuthedApp();
    const enqueue = spyOn(jobBackend, "enqueueAdhoc").mockResolvedValue(
      undefined,
    );

    const unconfigured = await app.request("/user/settings/jellyfin-sync", {
      method: "POST",
    });
    expect(unconfigured.status).toBe(409);

    await setSetting("jellyfin_server_url", "http://jellyfin:8096");
    await setSetting("jellyfin_api_key", "synthetic-jellyfin-key");
    const savedProfile = await app.request("/user/settings/jellyfin-profile", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ profileName: "Alice" }),
    });
    expect(savedProfile.status).toBe(200);
    expect(await savedProfile.json()).toEqual({
      profileName: "Alice",
      syncQueued: true,
    });
    expect(enqueue).toHaveBeenCalledWith("sync-jellyfin-favorites", {
      userId,
    });

    const syncWithProfile = await app.request("/user/settings/jellyfin-sync", {
      method: "POST",
    });
    expect(syncWithProfile.status).toBe(200);

    await setJellyfinUsername(userId, null);
    const missingProfile = await app.request("/user/settings/jellyfin-sync", {
      method: "POST",
    });
    expect(missingProfile.status).toBe(409);

    await setJellyfinUsername(userId, "Alice");
    const queued = await app.request("/user/settings/jellyfin-sync", {
      method: "POST",
    });
    expect(queued.status).toBe(200);
    expect(await queued.json()).toEqual({ queued: true });
    expect(enqueue).toHaveBeenCalledWith("sync-jellyfin-favorites", {
      userId,
    });
    expect(enqueue).toHaveBeenCalledTimes(2);
    enqueue.mockRestore();
  });

  it("rejects a profile name longer than 128 characters", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/jellyfin-profile", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ profileName: "x".repeat(129) }),
    });
    expect(res.status).toBe(400);
  });
});

beforeEach(async () => {
  setupTestDb();
  userId = await createUser("testuser", "hash");
});

afterAll(() => {
  teardownTestDb();
});

describe("GET /user/settings/homepage-layout", () => {
  it("returns 500 with a structured error and captures via Sentry when DB query throws", async () => {
    const app = makeAuthedApp();
    const dbSpy = spyOn(repository, "getHomepageLayout").mockRejectedValueOnce(
      new Error("SQLite connection lost"),
    );
    const captureSpy = spyOn(Sentry, "captureException");

    const res = await app.request("/user/settings/homepage-layout");
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("Failed to load homepage layout");
    expect(captureSpy).toHaveBeenCalled();

    dbSpy.mockRestore();
    captureSpy.mockRestore();
  });

  it("returns default layout for new user", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/homepage-layout");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.homepage_layout).toEqual(DEFAULT_HOMEPAGE_LAYOUT);
  });

  it("returns saved layout after update", async () => {
    const app = makeAuthedApp();
    const newLayout = [
      { id: "today", enabled: true },
      { id: "upcoming", enabled: false },
      { id: "unwatched", enabled: true },
      { id: "recommendations", enabled: true },
    ];
    await app.request("/user/settings/homepage-layout", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ homepage_layout: newLayout }),
    });

    const res = await app.request("/user/settings/homepage-layout");
    const body = await res.json();
    expect(body.homepage_layout[0].id).toBe("today");
    expect(body.homepage_layout[1].enabled).toBe(false);
  });
});

describe("PUT /user/settings/homepage-layout", () => {
  it("saves a valid layout", async () => {
    const app = makeAuthedApp();
    const layout = [
      { id: "recommendations", enabled: false },
      { id: "today", enabled: true },
      { id: "unwatched", enabled: true },
      { id: "upcoming", enabled: true },
    ];
    const res = await app.request("/user/settings/homepage-layout", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ homepage_layout: layout }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.homepage_layout[0].id).toBe("recommendations");
    expect(body.homepage_layout[0].enabled).toBe(false);
  });

  it("returns 400 for non-array payload", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/homepage-layout", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ homepage_layout: "invalid" }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 for unknown section id", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/homepage-layout", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({
        homepage_layout: [{ id: "unknown_section", enabled: true }],
      }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 for duplicate section ids", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/homepage-layout", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({
        homepage_layout: [
          { id: "today", enabled: true },
          { id: "today", enabled: false },
        ],
      }),
    });
    expect(res.status).toBe(400);
  });

  it("partial layout: missing sections are appended with defaults", async () => {
    const app = makeAuthedApp();
    // Save only 2 sections
    await app.request("/user/settings/homepage-layout", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({
        homepage_layout: [
          { id: "today", enabled: true },
          { id: "unwatched", enabled: false },
        ],
      }),
    });

    const res = await app.request("/user/settings/homepage-layout");
    const body = await res.json();
    // All 11 sections returned; the 9 missing ones are appended from DEFAULT_HOMEPAGE_LAYOUT
    expect(body.homepage_layout).toHaveLength(11);
    expect(body.homepage_layout[0].id).toBe("today");
    expect(body.homepage_layout[1].id).toBe("unwatched");
  });
});

describe("validation", () => {
  it("returns 400 + issues array for non-array payload", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/homepage-layout", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ homepage_layout: "invalid" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("returns 400 + issues array for unknown section id", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/homepage-layout", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({
        homepage_layout: [{ id: "garbage", enabled: true }],
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("returns 400 + issues array for duplicate section ids", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/homepage-layout", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({
        homepage_layout: [
          { id: "today", enabled: true },
          { id: "today", enabled: false },
        ],
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("returns 400 + issues array when homepage_layout is missing", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/homepage-layout", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("returns 400 + issues array when enabled is not a boolean", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/homepage-layout", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({
        homepage_layout: [{ id: "today", enabled: "yes" }],
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("accepts airing_soon section id", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/homepage-layout", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({
        homepage_layout: [{ id: "airing_soon", enabled: true }],
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(
      body.homepage_layout.some((s: { id: string }) => s.id === "airing_soon"),
    ).toBe(true);
  });
});

// ─── homepage-layout: new section IDs regression ─────────────────────────────
// Regression for #803: user-settings.ts must include all HomepageSectionId values
// so parseLayout() doesn't strip them. See frontend/src/types.ts for canonical list.

describe("homepage-layout — new section IDs (regression #803)", () => {
  it("HOMEPAGE_SECTION_IDS contains all 11 sections including trending, movies_to_watch, upcoming_movies, streak, friends_loved", () => {
    const ids = [...HOMEPAGE_SECTION_IDS];
    expect(ids).toContain("trending");
    expect(ids).toContain("movies_to_watch");
    expect(ids).toContain("upcoming_movies");
    expect(ids).toContain("streak");
    expect(ids).toContain("friends_loved");
    expect(ids).toContain("suggested");
    expect(ids).not.toContain("up_next");
    expect(ids).toHaveLength(11);
  });

  it("default layout for new user includes movies_to_watch and upcoming_movies", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/homepage-layout");
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = body.homepage_layout.map((s: { id: string }) => s.id);
    expect(ids).toContain("trending");
    expect(ids).toContain("movies_to_watch");
    expect(ids).toContain("upcoming_movies");
    expect(ids).toContain("streak");
    expect(ids).toContain("friends_loved");
    expect(body.homepage_layout).toHaveLength(11);
  });

  it("parseLayout preserves movies_to_watch, upcoming_movies, streak, friends_loved from stored layout", async () => {
    const app = makeAuthedApp();
    const stored = JSON.stringify([
      { id: "movies_to_watch", enabled: true },
      { id: "upcoming_movies", enabled: false },
      { id: "streak", enabled: true },
      { id: "friends_loved", enabled: true },
      { id: "up_next", enabled: true },
    ]);
    await setHomepageLayout(userId, stored);

    const res = await app.request("/user/settings/homepage-layout");
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = body.homepage_layout.map((s: { id: string }) => s.id);
    expect(ids).toContain("movies_to_watch");
    expect(ids).toContain("upcoming_movies");
    expect(ids).toContain("streak");
    expect(ids).toContain("friends_loved");
    expect(
      body.homepage_layout.find(
        (s: { id: string; enabled: boolean }) => s.id === "upcoming_movies",
      )?.enabled,
    ).toBe(false);
  });

  // up_next was retired. A cached client may still send it: the save must
  // succeed and the retired id must be dropped, not stored.
  it("PUT accepts movies_to_watch and upcoming_movies and drops retired up_next — does not 400", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/homepage-layout", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({
        homepage_layout: [
          { id: "movies_to_watch", enabled: true },
          { id: "upcoming_movies", enabled: false },
          { id: "up_next", enabled: true },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = body.homepage_layout.map((s: { id: string }) => s.id);
    expect(ids).toContain("movies_to_watch");
    expect(ids).toContain("upcoming_movies");
    expect(ids).not.toContain("up_next");
    expect(await repository.getHomepageLayout(userId)).not.toContain("up_next");
  });

  it("PUT with all 10 sections returns 200 and round-trips them", async () => {
    const app = makeAuthedApp();
    const fullLayout = HOMEPAGE_SECTION_IDS.map((id, i) => ({
      id,
      enabled: i % 2 === 0,
    }));
    const res = await app.request("/user/settings/homepage-layout", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ homepage_layout: fullLayout }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.homepage_layout).toHaveLength(11);
    for (const id of HOMEPAGE_SECTION_IDS) {
      expect(
        body.homepage_layout.some((s: { id: string }) => s.id === id),
      ).toBe(true);
    }
  });
});

// ─── Departure alert settings ──────────────────────────────────────────────────

describe("GET /user/settings/departure-alerts", () => {
  it("returns default departure settings for new user", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/departure-alerts");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.streamingDeparturesEnabled).toBe(true);
    expect(body.departureAlertLeadDays).toBe(7);
  });
});

describe("PUT /user/settings/departure-alerts", () => {
  it("happy path: empty body returns 200", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/departure-alerts", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
  });

  it("saves streamingDeparturesEnabled and departureAlertLeadDays", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/departure-alerts", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({
        streamingDeparturesEnabled: false,
        departureAlertLeadDays: 14,
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.streamingDeparturesEnabled).toBe(false);
    expect(body.departureAlertLeadDays).toBe(14);

    // GET reflects updated values
    const getRes = await app.request("/user/settings/departure-alerts");
    const getBody = await getRes.json();
    expect(getBody.streamingDeparturesEnabled).toBe(false);
    expect(getBody.departureAlertLeadDays).toBe(14);
  });

  it("can re-enable after disabling", async () => {
    const app = makeAuthedApp();
    await app.request("/user/settings/departure-alerts", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ streamingDeparturesEnabled: false }),
    });
    const res = await app.request("/user/settings/departure-alerts", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ streamingDeparturesEnabled: true }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.streamingDeparturesEnabled).toBe(true);
  });
});

// ─── Subscriptions ────────────────────────────────────────────────────────────

describe("GET /user/settings/subscriptions", () => {
  it("returns empty providerIds and onlyMine=false for new user", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/subscriptions");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.providerIds).toEqual([]);
    expect(body.onlyMine).toBe(false);
  });
});

describe("PUT /user/settings/subscriptions", () => {
  let tmdbSpies: ReturnType<typeof spyOn>[] = [];
  let originalKey: string;

  afterEach(() => {
    CONFIG.TMDB_API_KEY = originalKey;
    for (const spy of tmdbSpies) spy.mockRestore();
    tmdbSpies = [];
  });

  beforeEach(async () => {
    originalKey = CONFIG.TMDB_API_KEY;
    CONFIG.TMDB_API_KEY = "test-key";
    tmdbSpies = [
      spyOn(tmdbClient, "getMovieWatchProviders").mockResolvedValue([
        { id: 8, name: "Netflix (TMDB)", iconUrl: "nf.jpg" },
        { id: 350, name: "Apple TV", iconUrl: "atv.jpg" },
      ]),
      spyOn(tmdbClient, "getTvWatchProviders").mockResolvedValue([]),
    ];
    // Seed provider 8 (Netflix) so FK is satisfied
    await upsertTitles([
      makeParsedTitle({
        id: "movie-settings-sub-1",
        offers: [
          makeParsedOffer({
            titleId: "movie-settings-sub-1",
            providerId: 8,
            providerName: "Netflix",
            providerTechnicalName: "netflix",
          }),
        ],
      }),
    ]);
  });

  it("subscribes to a local provider without a key or network request", async () => {
    CONFIG.TMDB_API_KEY = "";
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/subscriptions", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ providerIds: [8] }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.providerIds).toEqual([8]);
    for (const spy of tmdbSpies) expect(spy).not.toHaveBeenCalled();
  });

  it("subscribes to a region provider not yet in the providers table", async () => {
    // Regression: Apple TV (350) is listed by TMDB for the region but no synced
    // offer has created its providers row, so the FK check used to reject it.
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/subscriptions", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ providerIds: [8, 350] }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.providerIds.sort((a: number, b: number) => a - b)).toEqual([
      8, 350,
    ]);
    const providers = await repository.getProviders();
    expect(providers.find((p) => p.id === 350)?.name).toBe("Apple TV");
    // Existing rows learned from offers are not overwritten.
    expect(providers.find((p) => p.id === 8)?.name).toBe("Netflix");
  });

  it("returns 400 when region provider lookup fails for an unknown ID", async () => {
    tmdbSpies[0].mockRejectedValueOnce(new Error("TMDB down"));
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/subscriptions", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ providerIds: [350] }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 for invalid (non-existent) providerId", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/subscriptions", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ providerIds: [9999] }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 for missing providerIds field (zod validation)", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/subscriptions", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.issues).toBeDefined();
  });

  it("allows saving an empty list", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/subscriptions", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ providerIds: [] }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.providerIds).toEqual([]);
  });
});

describe("PUT /user/settings/subscriptions/only-mine", () => {
  it("saves and returns onlyMine=true", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/subscriptions/only-mine", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ onlyMine: true }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.onlyMine).toBe(true);
  });

  it("returns 400 for invalid body (zod validation)", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/subscriptions/only-mine", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ onlyMine: "yes" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.issues).toBeDefined();
  });
});

// ─── Crowded week settings ──────────────────────────────────────────────────────

describe("GET /user/settings/crowded-weeks", () => {
  it("returns default crowded week settings for new user", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/crowded-weeks");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.crowdedWeekThreshold).toBe(5);
    expect(body.crowdedWeekBadgeEnabled).toBe(1);
  });
});

describe("PUT /user/settings/crowded-weeks", () => {
  it("happy path: smallest valid body { crowdedWeekThreshold: 3 } returns 200", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/crowded-weeks", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ crowdedWeekThreshold: 3 }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.crowdedWeekThreshold).toBe(3);
  });

  it("happy path: empty body returns 200 with current settings", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/crowded-weeks", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.crowdedWeekThreshold).toBe(5);
    expect(body.crowdedWeekBadgeEnabled).toBe(1);
  });

  it("saves crowdedWeekThreshold and crowdedWeekBadgeEnabled", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/crowded-weeks", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({
        crowdedWeekThreshold: 10,
        crowdedWeekBadgeEnabled: 0,
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.crowdedWeekThreshold).toBe(10);
    expect(body.crowdedWeekBadgeEnabled).toBe(0);

    // GET reflects updated values
    const getRes = await app.request("/user/settings/crowded-weeks");
    const getBody = await getRes.json();
    expect(getBody.crowdedWeekThreshold).toBe(10);
    expect(getBody.crowdedWeekBadgeEnabled).toBe(0);
  });
});

describe("validation — departure alerts", () => {
  it("returns 400 + issues for departureAlertLeadDays = 0", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/departure-alerts", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ departureAlertLeadDays: 0 }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("returns 400 + issues for departureAlertLeadDays = 31", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/departure-alerts", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ departureAlertLeadDays: 31 }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("returns 400 + issues for non-boolean streamingDeparturesEnabled", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/departure-alerts", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ streamingDeparturesEnabled: "yes" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });
});

// ─── Appearance settings ─────────────────────────────────────────────────────

describe("GET /user/settings/appearance", () => {
  it("returns defaults for new user", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/appearance");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.themeVariant).toBe("dark");
    expect(body.accentColor).toBe("amber");
    expect(body.density).toBe("comfortable");
    expect(body.reduceMotion).toBe(0);
    expect(body.highContrast).toBe(0);
    expect(body.hideEpisodeSpoilers).toBe(0);
    expect(body.autoplayTrailers).toBe(0);
  });
});

describe("PUT /user/settings/appearance", () => {
  it("happy path: minimal body {} returns 200 with current settings", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/appearance", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.themeVariant).toBe("dark");
  });

  it("saves all appearance fields", async () => {
    const app = makeAuthedApp();
    const patch = {
      themeVariant: "midnight",
      accentColor: "cobalt",
      density: "compact",
      reduceMotion: 1,
      highContrast: 1,
      hideEpisodeSpoilers: 1,
      autoplayTrailers: 1,
    };
    const res = await app.request("/user/settings/appearance", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify(patch),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.themeVariant).toBe("midnight");
    expect(body.accentColor).toBe("cobalt");
    expect(body.density).toBe("compact");
    expect(body.reduceMotion).toBe(1);

    const getRes = await app.request("/user/settings/appearance");
    const getBody = await getRes.json();
    expect(getBody.themeVariant).toBe("midnight");
    expect(getBody.density).toBe("compact");
  });

  it("accepts partial update without changing other fields", async () => {
    const app = makeAuthedApp();
    await app.request("/user/settings/appearance", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ accentColor: "moss" }),
    });
    const res = await app.request("/user/settings/appearance");
    const body = await res.json();
    expect(body.accentColor).toBe("moss");
    expect(body.themeVariant).toBe("dark");
  });
});

describe("validation — appearance", () => {
  it("returns 400 + issues for invalid themeVariant", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/appearance", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ themeVariant: "neon" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("returns 400 + issues for invalid accentColor", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/appearance", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ accentColor: "hot-pink" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("returns 400 + issues for invalid density", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/appearance", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ density: "mega" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("returns 400 + issues for reduceMotion out of range", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/appearance", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ reduceMotion: 2 }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("accepts all valid theme variants", async () => {
    const app = makeAuthedApp();
    for (const variant of [
      "dark",
      "light",
      "oled",
      "midnight",
      "moss",
      "plum",
      "auto",
    ]) {
      const res = await app.request("/user/settings/appearance", {
        method: "PUT",
        headers: jsonHeaders(),
        body: JSON.stringify({ themeVariant: variant }),
      });
      expect(res.status).toBe(200);
    }
  });
});

describe("validation — crowded weeks", () => {
  it("returns 400 + issues for crowdedWeekThreshold = 0 (too low)", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/crowded-weeks", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ crowdedWeekThreshold: 0 }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("returns 400 + issues for crowdedWeekThreshold = 25 (too high)", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/crowded-weeks", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ crowdedWeekThreshold: 25 }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("returns 400 + issues for crowdedWeekBadgeEnabled = 2 (out of range)", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/crowded-weeks", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ crowdedWeekBadgeEnabled: 2 }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });
});

// ─── Content advisory settings ───────────────────────────────────────────────

describe("GET /user/settings/advisory", () => {
  it("returns defaults for new user", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/advisory");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.level).toBe("none");
    expect(body.allowlist).toEqual([]);
  });
});

describe("PUT /user/settings/advisory", () => {
  it("happy path: minimal body {} returns 200 with current settings", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/advisory", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.level).toBe("none");
    expect(body.allowlist).toEqual([]);
  });

  it("saves advisory level", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/advisory", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ level: "strict" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.level).toBe("strict");

    const getRes = await app.request("/user/settings/advisory");
    const getBody = await getRes.json();
    expect(getBody.level).toBe("strict");
    expect(getBody.allowlist).toEqual([]);
  });
});

describe("PUT /user/settings/advisory/allowlist", () => {
  it("happy path: allowlists a title without changing the level", async () => {
    const app = makeAuthedApp();
    await app.request("/user/settings/advisory", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ level: "moderate" }),
    });
    const res = await app.request("/user/settings/advisory/allowlist", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ titleId: "movie-42", allowed: true }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.level).toBe("moderate");
    expect(body.allowlist).toEqual(["movie-42"]);
  });

  it("removes a title from the allowlist", async () => {
    const app = makeAuthedApp();
    await app.request("/user/settings/advisory/allowlist", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ titleId: "tv-9", allowed: true }),
    });
    const res = await app.request("/user/settings/advisory/allowlist", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ titleId: "tv-9", allowed: false }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.allowlist).toEqual([]);
  });
});

describe("validation — advisory", () => {
  it("returns 400 + issues for invalid level", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/advisory", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ level: "kids" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("returns 400 + issues for missing titleId on allowlist", async () => {
    const app = makeAuthedApp();
    const res = await app.request("/user/settings/advisory/allowlist", {
      method: "PUT",
      headers: jsonHeaders(),
      body: JSON.stringify({ allowed: true }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });
});
