import { clientAddress } from "./client-address";
import { describe, it, expect, spyOn } from "bun:test";
import { Hono, type Context } from "hono";
import { Logger } from "../logger";
import {
  rateLimiter,
  MemoryRateLimitStore,
  isSafeAuthRead,
  type RateLimitStore,
} from "./rate-limit";
import type { AppEnv } from "../types";

// ─── MemoryRateLimitStore tests ─────────────────────────────────────────────

describe("MemoryRateLimitStore", () => {
  it("allows requests under the limit", async () => {
    const store = new MemoryRateLimitStore();
    const app = new Hono<AppEnv>();
    app.use("/test/*", rateLimiter({ store, limit: 3, windowMs: 60_000 }));
    app.get("/test/hello", (c) => c.json({ ok: true }));

    for (let i = 0; i < 3; i++) {
      const res = await app.request("/test/hello");
      expect(res.status).toBe(200);
    }
  });

  it("returns 429 when limit is exceeded", async () => {
    const store = new MemoryRateLimitStore();
    const app = new Hono<AppEnv>();
    app.use("/test/*", rateLimiter({ store, limit: 2, windowMs: 60_000 }));
    app.get("/test/hello", (c) => c.json({ ok: true }));

    await app.request("/test/hello");
    await app.request("/test/hello");

    const res = await app.request("/test/hello");
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error).toBe("Too many requests");
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  it("ignores spoofed forwarding headers", async () => {
    const app = new Hono<AppEnv>();
    app.use(
      "*",
      rateLimiter({
        store: new MemoryRateLimitStore(),
        limit: 1,
        windowMs: 60_000,
      }),
    );
    app.get("/", (c) => c.text("ok"));
    expect(
      (await app.request("/", { headers: { "x-forwarded-for": "1.1.1.1" } }))
        .status,
    ).toBe(200);
    expect(
      (
        await app.request("/", {
          headers: {
            "x-forwarded-for": "2.2.2.2",
            "x-real-ip": "2.2.2.2",
          },
        })
      ).status,
    ).toBe(429);
  });

  it("refills tokens over time", async () => {
    const store = new MemoryRateLimitStore();
    const app = new Hono<AppEnv>();
    app.use("/test/*", rateLimiter({ store, limit: 1, windowMs: 50 }));
    app.get("/test/hello", (c) => c.json({ ok: true }));

    const res1 = await app.request("/test/hello");
    expect(res1.status).toBe(200);

    const res2 = await app.request("/test/hello");
    expect(res2.status).toBe(429);

    // Wait for tokens to refill
    await new Promise((resolve) => setTimeout(resolve, 60));

    const res3 = await app.request("/test/hello");
    expect(res3.status).toBe(200);
  });

  it("sets up a periodic cleanup interval on initialization", () => {
    let capturedCallback: (() => void) | null = null;
    const originalSetInterval = globalThis.setInterval;
    const spy = spyOn(globalThis, "setInterval").mockImplementation(((
      fn: TimerHandler,
      ms?: number,
    ) => {
      if (typeof fn === "function") capturedCallback = fn as () => void;
      return originalSetInterval(fn, ms);
    }) as typeof setInterval);

    new MemoryRateLimitStore(60_000);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(capturedCallback).not.toBeNull();

    spy.mockRestore();
  });

  it("periodic cleanup removes stale buckets", async () => {
    let capturedCallback: (() => void) | null = null;
    const originalSetInterval = globalThis.setInterval;
    const spy = spyOn(globalThis, "setInterval").mockImplementation(((
      fn: TimerHandler,
      ms?: number,
    ) => {
      if (typeof fn === "function") capturedCallback = fn as () => void;
      return originalSetInterval(fn, ms);
    }) as typeof setInterval);

    const store = new MemoryRateLimitStore(50);
    const app = new Hono<AppEnv>();
    app.use("/test/*", rateLimiter({ store, limit: 1, windowMs: 10 }));
    app.get("/test/hello", (c) => c.json({ ok: true }));

    spy.mockRestore();

    // Consume all tokens for a specific IP
    await app.request("/test/hello", {
      headers: { "x-forwarded-for": "5.5.5.5" },
    });
    const limited = await app.request("/test/hello", {
      headers: { "x-forwarded-for": "5.5.5.5" },
    });
    expect(limited.status).toBe(429);

    // Simulate time passing beyond the stale threshold (5 min from the store cleanup)
    // by reaching into the bucket map and backdating the entry
    const buckets = store.getBuckets();
    for (const [, bucket] of buckets) {
      bucket.lastRefill = Date.now() - 6 * 60 * 1000;
    }

    // Manually invoke the cleanup callback (simulating the interval firing)
    expect(capturedCallback).not.toBeNull();
    capturedCallback!();

    // After cleanup, the IP should get a fresh bucket and be allowed again
    const res = await app.request("/test/hello", {
      headers: { "x-forwarded-for": "5.5.5.5" },
    });
    expect(res.status).toBe(200);
  });

  it("supports custom keyGenerator", async () => {
    const store = new MemoryRateLimitStore();
    const app = new Hono<AppEnv>();
    app.use(
      "/test/*",
      rateLimiter({
        store,
        limit: 1,
        windowMs: 60_000,
        keyGenerator: () => "same-key",
      }),
    );
    app.get("/test/hello", (c) => c.json({ ok: true }));

    const res1 = await app.request("/test/hello", {
      headers: { "x-forwarded-for": "1.1.1.1" },
    });
    expect(res1.status).toBe(200);

    // Different IP but same key → rate limited
    const res2 = await app.request("/test/hello", {
      headers: { "x-forwarded-for": "2.2.2.2" },
    });
    expect(res2.status).toBe(429);
  });
});

// ─── Cross-route enforcement tests ─────────────────────────────────────────

describe("rateLimiter — cross-route enforcement", () => {
  it("enforces shared budget across routes with same scope", async () => {
    const store = new MemoryRateLimitStore();
    const limiter = rateLimiter({
      store,
      scope: "global",
      limit: 3,
      windowMs: 60_000,
    });
    const app = new Hono<AppEnv>();
    app.use("/api/*", limiter);
    app.get("/api/foo", (c) => c.json({ ok: true }));
    app.get("/api/bar", (c) => c.json({ ok: true }));

    const ip = { headers: { "x-forwarded-for": "9.9.9.9" } };

    const r1 = await app.request("/api/foo", ip);
    const r2 = await app.request("/api/bar", ip);
    const r3 = await app.request("/api/foo", ip);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(200);

    // Budget exhausted — any route is now blocked
    const r4 = await app.request("/api/bar", ip);
    expect(r4.status).toBe(429);
  });

  it("isolates budgets across different scopes for the same store", async () => {
    const store = new MemoryRateLimitStore();
    const searchLimiter = rateLimiter({
      store,
      scope: "search",
      limit: 2,
      windowMs: 60_000,
    });
    const browseLimiter = rateLimiter({
      store,
      scope: "browse",
      limit: 2,
      windowMs: 60_000,
    });
    const app = new Hono<AppEnv>();
    app.use("/api/search", searchLimiter);
    app.use("/api/browse", browseLimiter);
    app.get("/api/search", (c) => c.json({ ok: true }));
    app.get("/api/browse", (c) => c.json({ ok: true }));

    const ip = { headers: { "x-forwarded-for": "8.8.8.8" } };

    // Exhaust search budget
    await app.request("/api/search", ip);
    await app.request("/api/search", ip);
    expect((await app.request("/api/search", ip)).status).toBe(429);

    // Browse budget is independent — should still allow
    expect((await app.request("/api/browse", ip)).status).toBe(200);
  });

  it("layers global cap on top of per-route cap", async () => {
    const store = new MemoryRateLimitStore();
    const globalLimiter = rateLimiter({
      store,
      scope: "global",
      limit: 10,
      windowMs: 60_000,
    });
    const searchLimiter = rateLimiter({
      store,
      scope: "search",
      limit: 3,
      windowMs: 60_000,
    });
    const app = new Hono<AppEnv>();
    app.use("/api/*", globalLimiter);
    app.use("/api/search", searchLimiter);
    app.get("/api/search", (c) => c.json({ ok: true }));
    app.get("/api/other", (c) => c.json({ ok: true }));

    const ip = { headers: { "x-forwarded-for": "7.7.7.7" } };

    // Hit search 3 times — hits per-route cap
    for (let i = 0; i < 3; i++) {
      expect((await app.request("/api/search", ip)).status).toBe(200);
    }
    expect((await app.request("/api/search", ip)).status).toBe(429);

    // /api/other still works (only 3 out of 10 global tokens consumed so far)
    expect((await app.request("/api/other", ip)).status).toBe(200);
  });
});

describe("trusted client addresses", () => {
  const app = new Hono<AppEnv>();
  app.use("*", clientAddress(["127.0.0.1", "10.0.0.1"]));
  app.get("/", (c) =>
    c.json({
      clientIp: c.get("clientIp"),
      authIp: c.req.raw.headers.get("x-forwarded-for"),
      host: c.req.raw.headers.get("x-forwarded-host"),
      protocol: c.req.raw.headers.get("x-forwarded-proto"),
    }),
  );

  async function resolve(
    peerAddress: string | undefined,
    forwardedFor: string,
  ) {
    const response = await app.request(
      "/",
      {
        headers: {
          "x-forwarded-for": forwardedFor,
          "x-forwarded-host": "example.test",
          "x-forwarded-proto": "https",
        },
      },
      { peerAddress },
    );
    return response.json();
  }

  it("uses the network peer and strips forwarding metadata on direct requests", async () => {
    expect(await resolve("203.0.113.4", "1.1.1.1")).toEqual({
      clientIp: "203.0.113.4",
      authIp: "203.0.113.4",
      host: null,
      protocol: null,
    });
    expect(await resolve(undefined, "1.1.1.1")).toEqual({
      clientIp: "anonymous",
      authIp: null,
      host: null,
      protocol: null,
    });
  });

  it("accepts only hops from trusted proxies for rate limits and sessions", async () => {
    for (const chain of ["1.1.1.1, 203.0.113.4", "203.0.113.4, 10.0.0.1"]) {
      expect(await resolve("127.0.0.1", chain)).toEqual({
        clientIp: "203.0.113.4",
        authIp: "203.0.113.4",
        host: "example.test",
        protocol: "https",
      });
    }
    expect(await resolve("::ffff:127.0.0.1", "bad-ip")).toMatchObject({
      clientIp: "127.0.0.1",
      authIp: "127.0.0.1",
    });
  });
});

describe("store outage policy", () => {
  const failingStore: RateLimitStore = {
    consume: async () => {
      throw new Error("unavailable");
    },
  };
  function outageApp(
    scope: string,
    failOpenReads?: boolean | ((c: Context<AppEnv>) => boolean),
  ) {
    const app = new Hono<AppEnv>();
    app.use(
      "*",
      rateLimiter({
        store: failingStore,
        scope,
        limit: 1,
        windowMs: 60_000,
        failOpenReads,
      }),
    );
    app.all("*", (c) => c.text("ran"));
    return app;
  }

  for (const scope of ["auth", "import", "account-export", "sync"]) {
    it(`fails closed for ${scope} without failOpenReads`, async () => {
      const res = await outageApp(scope).request("/api/x");
      expect(res.status).toBe(503);
      expect(res.headers.get("Retry-After")).toBe("60");
    });
  }

  it("lets GET and HEAD through on a fail-open read scope", async () => {
    const app = outageApp("global", true);
    for (const method of ["GET", "HEAD"]) {
      const res = await app.request("/api/titles", { method });
      expect(res.status).toBe(200);
    }
  });

  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    it(`fails closed for ${method} even on a fail-open read scope`, async () => {
      const res = await outageApp("writes", true).request("/api/track/1", {
        method,
      });
      expect(res.status).toBe(503);
    });
  }

  it("fails open on auth only for the safe read paths", async () => {
    const app = outageApp("auth", isSafeAuthRead);
    expect((await app.request("/api/auth/get-session")).status).toBe(200);
    expect((await app.request("/api/auth/custom/providers")).status).toBe(200);
    for (const path of [
      "/api/auth/callback/github",
      "/api/auth/oauth2/callback/oidc",
      "/api/auth/passkey/generate-authenticate-options",
      "/api/auth/get-session/",
    ]) {
      expect((await app.request(path)).status).toBe(503);
    }
    const signIn = await app.request("/api/auth/sign-in/username", {
      method: "POST",
    });
    expect(signIn.status).toBe(503);
    const postSession = await app.request("/api/auth/get-session", {
      method: "POST",
    });
    expect(postSession.status).toBe(503);
  });

  it("logs whether the request was let through", async () => {
    const warn = spyOn(Logger.prototype, "warn");
    try {
      await outageApp("global", true).request("/api/titles");
      await outageApp("global", true).request("/api/titles", {
        method: "POST",
      });
      const calls = warn.mock.calls.filter(
        (c) => c[0] === "Rate limit store error",
      );
      expect(calls.map((call) => call[1]?.failOpen)).toEqual([true, false]);
    } finally {
      warn.mockRestore();
    }
  });
});
