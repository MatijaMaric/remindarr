import type { Hono } from "hono";
import { serveStatic } from "hono/bun";
import type { AppEnv } from "../types";

/**
 * Heuristic for the SPA fallback: does this path look like a request for a
 * static file rather than a client-side route?
 *
 * Paths under /u/ and /user/ are exempt: better-auth usernames may contain
 * dots, and /user/:username plus /u/:username/... are real SPA routes (see
 * frontend/src/App.tsx).
 */
export function isFileLikePath(path: string): boolean {
  if (path.startsWith("/u/") || path.startsWith("/user/")) return false;
  const lastSegment = path.slice(path.lastIndexOf("/") + 1);
  return lastSegment.includes(".");
}

/** Register last so only client-side navigations receive the SPA shell. */
export function registerSpaFallback(
  app: Hono<AppEnv>,
  root = "./frontend/dist",
) {
  app.all("/api/*", (c) => c.json({ error: "Not Found" }, 404));
  app.get("*", serveStatic({ root }));
  app.get(
    "*",
    async (c, next) => {
      if (isFileLikePath(c.req.path)) return c.notFound();
      await next();
    },
    serveStatic({ root, path: "/index.html" }),
  );
}
