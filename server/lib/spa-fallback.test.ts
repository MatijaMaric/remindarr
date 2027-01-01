import { afterAll, beforeAll, describe, it, expect } from "bun:test";
import { Hono } from "hono";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppEnv } from "../types";
import { isFileLikePath, registerSpaFallback } from "./spa-fallback";

describe("isFileLikePath", () => {
  it("returns true for scanner-probe file paths", () => {
    expect(isFileLikePath("/.env")).toBe(true);
    expect(isFileLikePath("/wp-login.php")).toBe(true);
    expect(isFileLikePath("/serviceAccount.json")).toBe(true);
    expect(isFileLikePath("/foo/bar.php")).toBe(true);
  });

  it("returns false for SPA routes without dots", () => {
    expect(isFileLikePath("/")).toBe(false);
    expect(isFileLikePath("/settings")).toBe(false);
  });

  it("returns false for routes where the last segment has no dot", () => {
    expect(isFileLikePath("/title/movie-123")).toBe(false);
  });

  it("returns false for username routes even when usernames contain dots", () => {
    expect(isFileLikePath("/u/john.doe")).toBe(false);
    expect(isFileLikePath("/user/john.doe")).toBe(false);
    expect(isFileLikePath("/u/alice/achievements")).toBe(false);
  });
});

describe("frontend routing", () => {
  const app = new Hono<AppEnv>();
  let root: string;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "remindarr-spa-"));
    fs.writeFileSync(path.join(root, "index.html"), "<main>Remindarr</main>");
    fs.writeFileSync(path.join(root, "icon.svg"), "<svg/>");
    app.get("/api/feed/calendar.ics", (c) => c.text("calendar"));
    registerSpaFallback(app, root);
  });

  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it("serves real assets and dotted API paths ahead of fallback routing", async () => {
    expect(await (await app.request("/api/feed/calendar.ics")).text()).toBe(
      "calendar",
    );
    const icon = await app.request("/icon.svg");
    expect(icon.headers.get("Content-Type")).toContain("image/svg+xml");
    expect(await icon.text()).toBe("<svg/>");
  });

  it("serves the SPA for deep links, including usernames with dots", async () => {
    for (const route of ["/", "/settings", "/title/movie-123", "/u/john.doe"]) {
      const response = await app.request(route);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("<main>Remindarr</main>");
    }
  });

  it("returns 404 for missing assets, API paths and unsupported methods", async () => {
    for (const route of [
      "/.env.local",
      "/assets/missing.js",
      "/wp-content/debug.log",
    ]) {
      expect((await app.request(route)).status).toBe(404);
    }
    for (const method of ["GET", "POST"]) {
      const response = await app.request("/api/missing", { method });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Not Found" });
    }
    expect((await app.request("/settings", { method: "POST" })).status).toBe(
      404,
    );
  });
});
