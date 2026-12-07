import { describe, it, expect, beforeEach, afterAll, spyOn } from "bun:test";
import { Hono } from "hono";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import { makeParsedTitle } from "../test-utils/fixtures";
import {
  createUser,
  createSession,
  getSessionWithUser,
  upsertTitles,
  trackTitle,
  upsertEpisodes,
} from "../db/repository";
import * as tracing from "../tracing";
import { requireAuth } from "../middleware/auth";
import { initCache } from "../cache";
import { MemoryCache } from "../cache/memory";
import feedApp, { foldLine } from "./feed";
import type { AppEnv } from "../types";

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

let app: Hono<AppEnv>;
let userToken: string;
let userId: string;

beforeEach(async () => {
  setupTestDb();
  initCache(new MemoryCache(1000));

  userId = await createUser("feeduser", "hash");
  userToken = await createSession(userId);

  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("auth", createMockAuth() as any);
    await next();
  });
  app.use("/feed/token*", requireAuth);
  app.route("/feed", feedApp);
});

afterAll(() => {
  teardownTestDb();
});

function authHeaders() {
  return { Cookie: `better-auth.session_token=${userToken}` };
}

describe("GET /feed/calendar.ics", () => {
  it("returns 401 when token is missing", async () => {
    const res = await app.request("/feed/calendar.ics");
    expect(res.status).toBe(401);
  });

  it("returns 401 for invalid token", async () => {
    const res = await app.request("/feed/calendar.ics?token=not-a-real-token");
    expect(res.status).toBe(401);
  });

  it("returns valid iCal after regenerating token", async () => {
    // Generate a token first
    const tokenRes = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    expect(tokenRes.status).toBe(200);
    const { token } = (await tokenRes.json()) as { token: string };
    expect(typeof token).toBe("string");
    expect(token.length).toBeGreaterThan(0);

    // Fetch the feed with the token
    const feedRes = await app.request(`/feed/calendar.ics?token=${token}`);
    expect(feedRes.status).toBe(200);
    expect(feedRes.headers.get("Content-Type")).toContain("text/calendar");

    const body = await feedRes.text();
    expect(body).toContain("BEGIN:VCALENDAR");
    expect(body).toContain("END:VCALENDAR");
    expect(body).toContain("VERSION:2.0");
  });

  it("includes tracked upcoming movies in the feed", async () => {
    // Generate token
    const tokenRes = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    const { token } = (await tokenRes.json()) as { token: string };

    // Create and track a future movie
    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + 10);
    const releaseDate = futureDate.toISOString().slice(0, 10);

    await upsertTitles([
      makeParsedTitle({
        id: "movie-future",
        objectType: "MOVIE",
        title: "Future Movie",
        releaseDate,
      }),
    ]);
    await trackTitle("movie-future", userId);

    const feedRes = await app.request(`/feed/calendar.ics?token=${token}`);
    const body = await feedRes.text();
    expect(body).toContain("Future Movie");
    expect(body).toContain(`remindarr-movie-movie-future@remindarr`);
  });

  it("does not fetch streaming offers when building the feed (#1345)", async () => {
    const tokenRes = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    const { token } = (await tokenRes.json()) as { token: string };

    const airDate = new Date();
    airDate.setDate(airDate.getDate() + 3);
    await upsertTitles([
      makeParsedTitle({
        id: "show-feed",
        objectType: "SHOW",
        title: "Feed Show",
      }),
    ]);
    await trackTitle("show-feed", userId);
    await upsertEpisodes([
      {
        title_id: "show-feed",
        season_number: 1,
        episode_number: 1,
        name: "Pilot",
        overview: null,
        air_date: airDate.toISOString().slice(0, 10),
        still_path: null,
      },
    ]);

    const ops: string[] = [];
    const traceSpy = spyOn(tracing, "traceDbQuery").mockImplementation(((
      op: string,
      fn: () => unknown,
    ) => {
      ops.push(op);
      return fn();
    }) as typeof tracing.traceDbQuery);
    try {
      for (const feed of ["calendar", "episodes"]) {
        const res = await app.request(`/feed/${feed}.ics?token=${token}`);
        expect(res.status).toBe(200);
        expect(await res.text()).toContain("Feed Show S01E01");
      }
    } finally {
      traceSpy.mockRestore();
    }
    expect(ops).toContain("getEpisodesByDateRange");
    expect(ops).not.toContain("getOffersForTitles");
    expect(ops).not.toContain("getPlexOffersForUser");
  });

  it("serves the cached body on repeat requests within the TTL", async () => {
    const tokenRes = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    const { token } = (await tokenRes.json()) as { token: string };

    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + 10);
    const releaseDate = futureDate.toISOString().slice(0, 10);

    await upsertTitles([
      makeParsedTitle({
        id: "movie-cache-1",
        objectType: "MOVIE",
        title: "Cached Movie One",
        releaseDate,
      }),
    ]);
    await trackTitle("movie-cache-1", userId);

    const firstRes = await app.request(`/feed/calendar.ics?token=${token}`);
    expect(firstRes.status).toBe(200);
    const firstBody = await firstRes.text();
    expect(firstBody).toContain("Cached Movie One");

    // Track another title — a fresh build would include it, the cache won't
    await upsertTitles([
      makeParsedTitle({
        id: "movie-cache-2",
        objectType: "MOVIE",
        title: "Cached Movie Two",
        releaseDate,
      }),
    ]);
    await trackTitle("movie-cache-2", userId);

    const secondRes = await app.request(`/feed/calendar.ics?token=${token}`);
    expect(secondRes.status).toBe(200);
    expect(secondRes.headers.get("Content-Type")).toContain("text/calendar");
    const secondBody = await secondRes.text();
    expect(secondBody).toBe(firstBody);
    expect(secondBody).not.toContain("Cached Movie Two");
  });

  it("isolates cached feeds between different users", async () => {
    const tokenRes = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    const { token: tokenA } = (await tokenRes.json()) as { token: string };

    const otherUserId = await createUser("otherfeeduser", "hash");
    const otherSession = await createSession(otherUserId);
    const tokenResB = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: { Cookie: `better-auth.session_token=${otherSession}` },
    });
    const { token: tokenB } = (await tokenResB.json()) as { token: string };

    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + 10);
    const releaseDate = futureDate.toISOString().slice(0, 10);

    await upsertTitles([
      makeParsedTitle({
        id: "movie-user-a",
        objectType: "MOVIE",
        title: "User A Movie",
        releaseDate,
      }),
      makeParsedTitle({
        id: "movie-user-b",
        objectType: "MOVIE",
        title: "User B Movie",
        releaseDate,
      }),
    ]);
    await trackTitle("movie-user-a", userId);
    await trackTitle("movie-user-b", otherUserId);

    const resA = await app.request(`/feed/calendar.ics?token=${tokenA}`);
    const bodyA = await resA.text();
    const resB = await app.request(`/feed/calendar.ics?token=${tokenB}`);
    const bodyB = await resB.text();

    expect(bodyA).toContain("User A Movie");
    expect(bodyA).not.toContain("User B Movie");
    expect(bodyB).toContain("User B Movie");
    expect(bodyB).not.toContain("User A Movie");
    expect(bodyA).not.toBe(bodyB);
  });
});

describe("GET /feed/token", () => {
  it("returns 401 without auth", async () => {
    const res = await app.request("/feed/token");
    expect(res.status).toBe(401);
  });

  it("returns null token before any regeneration", async () => {
    const res = await app.request("/feed/token", { headers: authHeaders() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string | null };
    expect(body.token).toBeNull();
  });

  it("returns token after regeneration", async () => {
    await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    const res = await app.request("/feed/token", { headers: authHeaders() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string };
    expect(typeof body.token).toBe("string");
  });
});

describe("POST /feed/token/regenerate", () => {
  it("returns 401 without auth", async () => {
    const res = await app.request("/feed/token/regenerate", { method: "POST" });
    expect(res.status).toBe(401);
  });

  it("generates a new token", async () => {
    const res = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string };
    expect(typeof body.token).toBe("string");
    expect(body.token.length).toBeGreaterThan(0);
  });

  it("new token replaces the old one", async () => {
    const res1 = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    const { token: token1 } = (await res1.json()) as { token: string };

    const res2 = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    const { token: token2 } = (await res2.json()) as { token: string };

    expect(token1).not.toBe(token2);

    // Old token no longer works
    const feedRes = await app.request(`/feed/calendar.ics?token=${token1}`);
    expect(feedRes.status).toBe(401);

    // New token works
    const feedRes2 = await app.request(`/feed/calendar.ics?token=${token2}`);
    expect(feedRes2.status).toBe(200);
  });
});

describe("GET /feed/episodes.ics", () => {
  it("returns 401 when token is missing", async () => {
    const res = await app.request("/feed/episodes.ics");
    expect(res.status).toBe(401);
  });

  it("returns 401 for invalid token", async () => {
    const res = await app.request("/feed/episodes.ics?token=not-a-real-token");
    expect(res.status).toBe(401);
  });

  it("returns valid iCal with only episode UIDs", async () => {
    const tokenRes = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    const { token } = (await tokenRes.json()) as { token: string };

    // Track a future movie (should NOT appear in episodes feed)
    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + 10);
    const releaseDate = futureDate.toISOString().slice(0, 10);
    await upsertTitles([
      makeParsedTitle({
        id: "movie-ep-test",
        objectType: "MOVIE",
        title: "Movie For Episode Test",
        releaseDate,
      }),
    ]);
    await trackTitle("movie-ep-test", userId);

    const feedRes = await app.request(`/feed/episodes.ics?token=${token}`);
    expect(feedRes.status).toBe(200);
    expect(feedRes.headers.get("Content-Type")).toContain("text/calendar");

    const body = await feedRes.text();
    expect(body).toContain("BEGIN:VCALENDAR");
    expect(body).toContain("END:VCALENDAR");
    expect(body).not.toContain("remindarr-movie-");
  });

  it("serves the cached body on repeat requests within the TTL", async () => {
    const tokenRes = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    const { token } = (await tokenRes.json()) as { token: string };

    const firstRes = await app.request(`/feed/episodes.ics?token=${token}`);
    expect(firstRes.status).toBe(200);
    const firstBody = await firstRes.text();

    const secondRes = await app.request(`/feed/episodes.ics?token=${token}`);
    expect(secondRes.status).toBe(200);
    expect(await secondRes.text()).toBe(firstBody);
  });
});

describe("GET /feed/releases.ics", () => {
  it("returns 401 when token is missing", async () => {
    const res = await app.request("/feed/releases.ics");
    expect(res.status).toBe(401);
  });

  it("returns 401 for invalid token", async () => {
    const res = await app.request("/feed/releases.ics?token=not-a-real-token");
    expect(res.status).toBe(401);
  });

  it("returns valid iCal with only movie UIDs", async () => {
    const tokenRes = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    const { token } = (await tokenRes.json()) as { token: string };

    // Track a future movie
    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + 10);
    const releaseDate = futureDate.toISOString().slice(0, 10);
    await upsertTitles([
      makeParsedTitle({
        id: "movie-releases-test",
        objectType: "MOVIE",
        title: "Future Release Movie",
        releaseDate,
      }),
    ]);
    await trackTitle("movie-releases-test", userId);

    const feedRes = await app.request(`/feed/releases.ics?token=${token}`);
    expect(feedRes.status).toBe(200);
    expect(feedRes.headers.get("Content-Type")).toContain("text/calendar");

    const body = await feedRes.text();
    expect(body).toContain("BEGIN:VCALENDAR");
    expect(body).toContain("END:VCALENDAR");
    expect(body).toContain("remindarr-movie-movie-releases-test@remindarr");
    expect(body).not.toContain("remindarr-episode-");
  });

  it("serves the cached body on repeat requests within the TTL", async () => {
    const tokenRes = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    const { token } = (await tokenRes.json()) as { token: string };

    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + 10);
    const releaseDate = futureDate.toISOString().slice(0, 10);
    await upsertTitles([
      makeParsedTitle({
        id: "movie-releases-cache-1",
        objectType: "MOVIE",
        title: "Cached Release One",
        releaseDate,
      }),
    ]);
    await trackTitle("movie-releases-cache-1", userId);

    const firstRes = await app.request(`/feed/releases.ics?token=${token}`);
    expect(firstRes.status).toBe(200);
    const firstBody = await firstRes.text();
    expect(firstBody).toContain("Cached Release One");

    await upsertTitles([
      makeParsedTitle({
        id: "movie-releases-cache-2",
        objectType: "MOVIE",
        title: "Cached Release Two",
        releaseDate,
      }),
    ]);
    await trackTitle("movie-releases-cache-2", userId);

    const secondRes = await app.request(`/feed/releases.ics?token=${token}`);
    expect(secondRes.status).toBe(200);
    const secondBody = await secondRes.text();
    expect(secondBody).toBe(firstBody);
    expect(secondBody).not.toContain("Cached Release Two");
  });
});

describe("GET /feed/streaming.ics", () => {
  it("returns 401 when token is missing", async () => {
    const res = await app.request("/feed/streaming.ics");
    expect(res.status).toBe(401);
  });

  it("returns 401 for invalid token", async () => {
    const res = await app.request("/feed/streaming.ics?token=not-a-real-token");
    expect(res.status).toBe(401);
  });

  it("returns a valid (possibly empty) VCALENDAR", async () => {
    const tokenRes = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    const { token } = (await tokenRes.json()) as { token: string };

    const feedRes = await app.request(`/feed/streaming.ics?token=${token}`);
    expect(feedRes.status).toBe(200);
    expect(feedRes.headers.get("Content-Type")).toContain("text/calendar");

    const body = await feedRes.text();
    expect(body).toContain("BEGIN:VCALENDAR");
    expect(body).toContain("END:VCALENDAR");
  });

  it("serves the cached body on repeat requests within the TTL", async () => {
    const tokenRes = await app.request("/feed/token/regenerate", {
      method: "POST",
      headers: authHeaders(),
    });
    const { token } = (await tokenRes.json()) as { token: string };

    const firstRes = await app.request(`/feed/streaming.ics?token=${token}`);
    expect(firstRes.status).toBe(200);
    const firstBody = await firstRes.text();

    const secondRes = await app.request(`/feed/streaming.ics?token=${token}`);
    expect(secondRes.status).toBe(200);
    expect(await secondRes.text()).toBe(firstBody);
  });
});

describe("foldLine", () => {
  const octets = (s: string) => new TextEncoder().encode(s).length;

  it("leaves lines of 75 octets or fewer untouched", () => {
    const line = "SUMMARY:" + "a".repeat(67);
    expect(foldLine(line)).toBe(line);
  });

  it("folds ASCII lines at 75 octets with a leading space on continuations", () => {
    const line = "SUMMARY:" + "a".repeat(200);
    const parts = foldLine(line).split("\r\n");
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(octets(part)).toBeLessThanOrEqual(75);
    for (const part of parts.slice(1)) expect(part.startsWith(" ")).toBe(true);
    expect(parts.map((p, i) => (i === 0 ? p : p.slice(1))).join("")).toBe(line);
  });

  it("counts multi-byte characters as UTF-8 octets", () => {
    // 40 Japanese characters = 120 octets, well under 75 UTF-16 code units.
    const line = "SUMMARY:" + "進".repeat(40);
    const parts = foldLine(line).split("\r\n");
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(octets(part)).toBeLessThanOrEqual(75);
  });

  it("never splits a surrogate pair", () => {
    const line = "SUMMARY:" + "a".repeat(66) + "🎬🎬🎬";
    const parts = foldLine(line).split("\r\n");
    for (const part of parts) {
      expect(part).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      expect(part).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
      expect(octets(part)).toBeLessThanOrEqual(75);
    }
    expect(parts.map((p, i) => (i === 0 ? p : p.slice(1))).join("")).toBe(line);
  });
});
