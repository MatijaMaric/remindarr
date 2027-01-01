import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { readFileSync } from "node:fs";
import { MemoryRateLimitStore, rateLimiter } from "./middleware/rate-limit";
import type { AppEnv } from "./types";

// Keep the entry point's protection rules testable without starting the
// database, native service, network listener and job queue.
const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
const mounts = [
  ...source.matchAll(/app\.use\(\s*"([^"]+)"\s*,\s*([^;]+?)\);/g),
];

function middleware(path: string) {
  return mounts
    .filter(([, prefix]) => prefix === path)
    .map(([, , args]) => args);
}

describe("API rate limits", () => {
  test("collection and child requests each consume exactly one token", async () => {
    const app = new Hono<AppEnv>();
    const store = new MemoryRateLimitStore();
    app.use(
      "/api/track/*",
      rateLimiter({ store, scope: "writes", limit: 2, windowMs: 60_000 }),
    );
    app.get("/api/track", (c) => c.text("root"));
    app.get("/api/track/:id", (c) => c.text("child"));
    expect((await app.request("/api/track")).status).toBe(200);
    expect((await app.request("/api/track/1")).status).toBe(200);
    expect((await app.request("/api/track")).status).toBe(429);
  });

  test("wildcard middleware is not mounted twice on a collection", () => {
    for (const [, path, args] of mounts) {
      if (path.endsWith("/*")) {
        expect(middleware(path.slice(0, -2))).not.toContain(args);
      }
    }
  });

  test("write-heavy routes charge the shared bucket before authentication", () => {
    for (const name of [
      "track",
      "watched",
      "imdb",
      "notifiers",
      "integrations",
      "account",
    ]) {
      expect(middleware(`/api/${name}/*`)).toEqual([
        "writeRateLimiter, requireAuth",
      ]);
    }
    expect(middleware("/api/import/*")).toEqual([
      "importRateLimiter, requireAuth",
    ]);
    expect(middleware("/api/account/export")).toEqual([
      "accountExportRateLimiter",
    ]);
  });

  test("ratings and discussion reads do not consume the shared write budget", () => {
    expect(middleware("/api/ratings/*")).toEqual([
      "ratingsRateLimiter, optionalAuth",
    ]);
    for (const name of ["owned", "episode-comments"]) {
      expect(middleware(`/api/${name}/*`)).toEqual([
        "episodeCommentsRateLimiter, requireAuth",
      ]);
    }
  });

  test("dismiss and undo do not consume the suggestions list budget", () => {
    expect(middleware("/api/suggestions/dismiss/*")).toEqual([
      "dismissRateLimiter, requireAuth",
    ]);
    expect(middleware("/api/suggestions")).toEqual([
      "suggestionsRateLimiter, requireAuth",
    ]);
    expect(middleware("/api/suggestions/*")).toEqual([]);
  });
});
