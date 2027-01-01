import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { createAuth } from "../auth/better-auth";
import { CONFIG } from "../config";
import { createUser } from "../db/repository";
import { getDb, sessions } from "../db/schema";
import { clientAddress } from "../middleware/client-address";
import { withConfigGuard } from "../test-utils/config";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import type { AppEnv } from "../types";
import { BunPlatform } from "./bun";

const platform = new BunPlatform();

async function importedHash(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bytes = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 },
    key,
    256,
  );
  return `pbkdf2:100000:${Buffer.from(salt).toString("base64")}:${Buffer.from(bytes).toString("base64")}`;
}

describe("local password compatibility", () => {
  withConfigGuard();

  it("verifies imported credentials without changing the format for new accounts", async () => {
    const password = "Grüße, 東京 🔑";
    const legacy = await importedHash(password);
    expect(await platform.verifyPassword(password, legacy)).toBe(true);
    expect(await platform.verifyPassword("incorrect", legacy)).toBe(false);
    const current = await platform.hashPassword(password);
    expect(current).not.toStartWith("pbkdf2:");
    expect(await platform.verifyPassword(password, current)).toBe(true);
    expect(await platform.verifyPassword("incorrect", current)).toBe(false);
  });

  it("signs in an imported administrator and records the same client address as the limiter", async () => {
    setupTestDb();
    try {
      CONFIG.BASE_URL = "http://localhost:3000";
      CONFIG.BETTER_AUTH_SECRET = crypto.randomUUID();
      const username = "restored_admin";
      const password = "imported test credential";
      const id = await createUser(
        username,
        await importedHash(password),
        "Restored",
        "local",
        undefined,
        true,
      );
      const auth = createAuth(getDb(), platform);
      const app = new Hono<AppEnv>();
      app.use("*", clientAddress(["127.0.0.1"]));
      app.post("/api/auth/*", (c) => auth.handler(c.req.raw));
      const response = await app.request(
        `${CONFIG.BASE_URL}/api/auth/sign-in/username`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "192.0.2.1, 203.0.113.4",
          },
          body: JSON.stringify({ username, password }),
        },
        { peerAddress: "127.0.0.1" },
      );
      expect(response.status).toBe(200);
      expect((await response.json()).user).toMatchObject({ id, role: "admin" });
      expect(
        getDb()
          .select({ userId: sessions.userId, address: sessions.ipAddress })
          .from(sessions)
          .get(),
      ).toEqual({ userId: id, address: "203.0.113.4" });
    } finally {
      teardownTestDb();
    }
  });

  it("rejects malformed or unexpected imported parameters", async () => {
    for (const hash of [
      "pbkdf2:",
      "pbkdf2:100000:short:truncated",
      "pbkdf2:2147483647:AAAAAAAAAAAAAAAAAAAAAA==:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    ]) {
      expect(await platform.verifyPassword("example", hash)).toBe(false);
    }
  });
});
