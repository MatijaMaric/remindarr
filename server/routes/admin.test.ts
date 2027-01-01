import { describe, it, expect, beforeEach, afterAll, spyOn } from "bun:test";
import { Hono } from "hono";
import { CONFIG } from "../config";
import { withConfigGuard } from "../test-utils/config";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import {
  createUser,
  createSession,
  getSessionWithUser,
  getSetting,
  setSetting,
  getUserById,
} from "../db/repository";
import { requireAuth, requireAdmin } from "../middleware/auth";
import * as jobBackend from "../jobs/backend";
import adminApp, { setOnOidcSettingsChanged } from "./admin";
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
let adminCookie: string;

beforeEach(async () => {
  setupTestDb();

  // Create admin user
  const hash = await Bun.password.hash("admin123");
  const adminId = await createUser(
    "admin",
    hash,
    "Admin",
    "local",
    undefined,
    true,
  );
  const token = await createSession(adminId);
  adminCookie = `better-auth.session_token=${token}`;

  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("auth", createMockAuth() as any);
    await next();
  });
  app.use("/admin/*", requireAuth);
  app.use("/admin/*", requireAdmin);
  app.route("/admin", adminApp);
});

afterAll(() => {
  teardownTestDb();
});

describe("GET /admin/settings", () => {
  it("returns OIDC settings for admin", async () => {
    const res = await app.request("/admin/settings", {
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.oidc).toBeDefined();
    expect(body.oidc.issuer_url).toBeDefined();
    expect(body.oidc.client_id).toBeDefined();
    expect(body.oidc.client_secret).toBeDefined();
    expect(body.oidc.redirect_uri).toBeDefined();
    expect(body.oidc_configured).toBeDefined();
    expect(body.jellyfin.server_url.value).toBe("");
    expect(body.jellyfin.api_key_configured).toBe(false);
    expect(body.signup_invite_only).toBe(false);
  });

  it("returns 401 without auth", async () => {
    const res = await app.request("/admin/settings");
    expect(res.status).toBe(401);
  });

  it("returns 403 for non-admin user", async () => {
    const userId = await createUser("regular", "hash");
    const token = await createSession(userId);
    const userCookie = `better-auth.session_token=${token}`;

    const res = await app.request("/admin/settings", {
      headers: { Cookie: userCookie },
    });
    expect(res.status).toBe(403);
  });

  it("reflects DB-stored OIDC values", async () => {
    await setSetting("oidc_issuer_url", "https://auth.example.com");
    await setSetting("oidc_client_id", "my-client");

    const res = await app.request("/admin/settings", {
      headers: { Cookie: adminCookie },
    });
    const body = await res.json();
    expect(body.oidc.issuer_url.value).toBe("https://auth.example.com");
    expect(body.oidc.client_id.value).toBe("my-client");
  });

  it("reports Jellyfin configuration without exposing the API key", async () => {
    await setSetting("jellyfin_server_url", "http://jellyfin:8096");
    await setSetting("jellyfin_api_key", "synthetic-jellyfin-key");

    const res = await app.request("/admin/settings", {
      headers: { Cookie: adminCookie },
    });
    const body = await res.json();
    expect(body.jellyfin.server_url.value).toBe("http://jellyfin:8096");
    expect(body.jellyfin.api_key_configured).toBe(true);
    expect(JSON.stringify(body)).not.toContain("synthetic-jellyfin-key");
  });

  it("reports whether sign-up invitations are required", async () => {
    await setSetting("signup_invite_only", "true");

    const res = await app.request("/admin/settings", {
      headers: { Cookie: adminCookie },
    });
    expect((await res.json()).signup_invite_only).toBe(true);
  });
});

describe("PUT /admin/settings", () => {
  it("saves OIDC settings", async () => {
    const res = await app.request("/admin/settings", {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        oidc_issuer_url: "https://auth.example.com",
        oidc_client_id: "test-client",
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.oidc_configured).toBeDefined();

    // Verify settings persisted
    expect(await getSetting("oidc_issuer_url")).toBe(
      "https://auth.example.com",
    );
    expect(await getSetting("oidc_client_id")).toBe("test-client");
  });

  it("saves the invite-only registration setting", async () => {
    const res = await app.request("/admin/settings", {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ signup_invite_only: true }),
    });
    expect(res.status).toBe(200);
    expect(await getSetting("signup_invite_only")).toBe("true");
    expect((await res.json()).signup_invite_only).toBe(true);
  });

  it("rejects non-boolean invite-only registration values", async () => {
    const res = await app.request("/admin/settings", {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ signup_invite_only: "true" }),
    });
    expect(res.status).toBe(400);
  });

  it("saves Jellyfin URL and API key, while returning only configured status", async () => {
    const enqueue = spyOn(jobBackend, "enqueueAdhoc").mockResolvedValue(
      undefined,
    );
    const res = await app.request("/admin/settings", {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        jellyfin_server_url: "http://jellyfin:8096/",
        jellyfin_api_key: "synthetic-jellyfin-key",
      }),
    });
    expect(res.status).toBe(200);
    expect(await getSetting("jellyfin_server_url")).toBe(
      "http://jellyfin:8096",
    );
    expect(await getSetting("jellyfin_api_key")).toBe("synthetic-jellyfin-key");
    expect(await res.text()).not.toContain("synthetic-jellyfin-key");
    expect(enqueue).toHaveBeenCalledWith("sync-jellyfin-favorites");
    enqueue.mockRestore();
  });

  it("rejects non-HTTP Jellyfin URLs and URLs containing credentials", async () => {
    for (const url of [
      "file:///etc/passwd",
      "http://user:pass@jellyfin:8096",
      "https://jellyfin:8096/api?key=secret",
    ]) {
      const res = await app.request("/admin/settings", {
        method: "PUT",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ jellyfin_server_url: url }),
      });
      expect(res.status).toBe(400);
    }
  });

  it("deletes settings when value is empty string", async () => {
    await setSetting("oidc_issuer_url", "https://auth.example.com");

    const res = await app.request("/admin/settings", {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ oidc_issuer_url: "" }),
    });
    expect(res.status).toBe(200);
    expect(await getSetting("oidc_issuer_url")).toBeNull();
  });

  it("deletes settings when value is null", async () => {
    await setSetting("oidc_client_id", "old-client");

    const res = await app.request("/admin/settings", {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ oidc_client_id: null }),
    });
    expect(res.status).toBe(200);
    expect(await getSetting("oidc_client_id")).toBeNull();
  });

  it("ignores unknown keys", async () => {
    const res = await app.request("/admin/settings", {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        unknown_key: "value",
        oidc_issuer_url: "https://auth.example.com",
      }),
    });
    expect(res.status).toBe(200);
    expect(await getSetting("unknown_key")).toBeNull();
    expect(await getSetting("oidc_issuer_url")).toBe(
      "https://auth.example.com",
    );
  });

  it("returns 401 without auth", async () => {
    const res = await app.request("/admin/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ oidc_issuer_url: "https://auth.example.com" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 403 for non-admin user", async () => {
    const userId = await createUser("regular", "hash");
    const token = await createSession(userId);
    const userCookie = `better-auth.session_token=${token}`;

    const res = await app.request("/admin/settings", {
      method: "PUT",
      headers: { Cookie: userCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ oidc_issuer_url: "https://auth.example.com" }),
    });
    expect(res.status).toBe(403);
  });

  it("rejects invalid JSON body", async () => {
    const res = await app.request("/admin/settings", {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: "not json",
    });
    expect(res.status).toBe(400);
  });
});

// ─── User management tests ────────────────────────────────────────────────────

describe("GET /admin/users", () => {
  it("returns user list for admin", async () => {
    await createUser("alice", "hash");
    await createUser("bob", "hash");
    const res = await app.request("/admin/users", {
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.users)).toBe(true);
    expect(body.total).toBeGreaterThanOrEqual(3); // admin + alice + bob
    expect(body.page).toBe(1);
    expect(body.page_size).toBe(50);
  });

  it("filters by search query", async () => {
    await createUser("searchable_user", "hash");
    const res = await app.request("/admin/users?search=searchable", {
      headers: { Cookie: adminCookie },
    });
    const body = await res.json();
    expect(
      body.users.some(
        (u: { username: string }) => u.username === "searchable_user",
      ),
    ).toBe(true);
  });

  it("filters banned users", async () => {
    const userId = await createUser("tobebanned", "hash");
    await app.request(`/admin/users/${userId}/ban`, {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "test ban" }),
    });
    const res = await app.request("/admin/users?filter=banned", {
      headers: { Cookie: adminCookie },
    });
    const body = await res.json();
    expect(
      body.users.some((u: { username: string }) => u.username === "tobebanned"),
    ).toBe(true);
  });

  it("accepts a valid filter + page", async () => {
    const res = await app.request("/admin/users?filter=active&page=1", {
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.users)).toBe(true);
  });

  it("returns 403 for non-admin", async () => {
    const userId = await createUser("regular", "hash");
    const token = await createSession(userId);
    const res = await app.request("/admin/users", {
      headers: { Cookie: `better-auth.session_token=${token}` },
    });
    expect(res.status).toBe(403);
  });
});

describe("GET /admin/users/:id", () => {
  it("is not an endpoint (removed as unused)", async () => {
    const userId = await createUser("detailuser", "hash");
    const res = await app.request(`/admin/users/${userId}`, {
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(404);
  });
});

describe("validation", () => {
  it("rejects PUT /settings when OIDC value is a non-string", async () => {
    const res = await app.request("/admin/settings", {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ oidc_issuer_url: 123 }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("rejects PUT /users/:id/role with invalid enum", async () => {
    const userId = await createUser("zodcheck", "hash");
    const res = await app.request(`/admin/users/${userId}/role`, {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "superadmin" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("rejects PUT /users/:id/role without role field", async () => {
    const userId = await createUser("zodcheck2", "hash");
    const res = await app.request(`/admin/users/${userId}/role`, {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("rejects GET /admin/users with invalid filter enum", async () => {
    const res = await app.request("/admin/users?filter=superadmin", {
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("rejects GET /admin/users with non-numeric page", async () => {
    const res = await app.request("/admin/users?page=abc", {
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("rejects PUT /users/:id/ban with non-string reason", async () => {
    const userId = await createUser("banzodcheck", "hash");
    const res = await app.request(`/admin/users/${userId}/ban`, {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ reason: 12345 }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("rejects a malformed :id on the user routes", async () => {
    for (const path of [
      "/admin/users/invalid%20id/role",
      "/admin/users/invalid%20id/ban",
      "/admin/users/invalid%20id/unban",
    ]) {
      const res = await app.request(path, {
        method: "PUT",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("Validation failed");
      expect(Array.isArray(body.issues)).toBe(true);
    }

    const del = await app.request("/admin/users/invalid%20id", {
      method: "DELETE",
      headers: { Cookie: adminCookie },
    });
    expect(del.status).toBe(400);
  });
});

describe("PUT /admin/users/:id/role", () => {
  it("promotes a user to admin", async () => {
    const userId = await createUser("toPromote", "hash");
    const res = await app.request(`/admin/users/${userId}/role`, {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "admin" }),
    });
    expect(res.status).toBe(200);
    const user = await getUserById(userId);
    expect(user?.role).toBe("admin");
  });

  it("demotes admin to user", async () => {
    const userId = await createUser(
      "toDemote",
      "hash",
      undefined,
      "local",
      undefined,
      true,
    );
    const res = await app.request(`/admin/users/${userId}/role`, {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "user" }),
    });
    expect(res.status).toBe(200);
    const user = await getUserById(userId);
    expect(user?.role).toBe("user");
  });

  it("returns 400 for invalid role", async () => {
    const userId = await createUser("roletest", "hash");
    const res = await app.request(`/admin/users/${userId}/role`, {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "superuser" }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 when trying to change own role", async () => {
    // Get admin's userId from the session
    const sessionUser = await getSessionWithUser(adminCookie.split("=")[1]);
    const res = await app.request(`/admin/users/${sessionUser!.id}/role`, {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "user" }),
    });
    expect(res.status).toBe(400);
  });
});

describe("PUT /admin/users/:id/ban and /unban", () => {
  it("bans a user with a reason", async () => {
    const userId = await createUser("tobanned", "hash");
    const res = await app.request(`/admin/users/${userId}/ban`, {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "spam" }),
    });
    expect(res.status).toBe(200);
    const user = await getUserById(userId);
    expect(user).not.toBeNull();
  });

  it("unbans a user", async () => {
    const userId = await createUser("bannedUser", "hash");
    await app.request(`/admin/users/${userId}/ban`, {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const res = await app.request(`/admin/users/${userId}/unban`, {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(200);
  });

  it("returns 400 when trying to ban yourself", async () => {
    const sessionUser = await getSessionWithUser(adminCookie.split("=")[1]);
    const res = await app.request(`/admin/users/${sessionUser!.id}/ban`, {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  it("revokes existing sessions so a banned user is logged out", async () => {
    const userId = await createUser("stillloggedin", "hash");
    const token = await createSession(userId);
    const other = await createSession(userId);
    const userCookie = `better-auth.session_token=${token}`;

    const before = await app.request("/admin/settings", {
      headers: { Cookie: userCookie },
    });
    expect(before.status).toBe(403);

    const res = await app.request(`/admin/users/${userId}/ban`, {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "spam" }),
    });
    expect(res.status).toBe(200);
    expect(await getSessionWithUser(token)).toBeNull();
    expect(await getSessionWithUser(other)).toBeNull();

    const after = await app.request("/admin/settings", {
      headers: { Cookie: userCookie },
    });
    expect(after.status).toBe(401);

    const adminStillIn = await app.request("/admin/settings", {
      headers: { Cookie: adminCookie },
    });
    expect(adminStillIn.status).toBe(200);
  });
});

describe("DELETE /admin/users/:id", () => {
  it("deletes a user", async () => {
    const userId = await createUser("todelete", "hash");
    const res = await app.request(`/admin/users/${userId}`, {
      method: "DELETE",
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(200);
    const user = await getUserById(userId);
    expect(user).toBeNull();
  });

  it("returns 404 for non-existent user", async () => {
    const res = await app.request(
      "/admin/users/00000000-0000-4000-8000-000000000000",
      {
        method: "DELETE",
        headers: { Cookie: adminCookie },
      },
    );
    expect(res.status).toBe(404);
  });

  it("returns 400 when trying to delete yourself", async () => {
    const sessionUser = await getSessionWithUser(adminCookie.split("=")[1]);
    const res = await app.request(`/admin/users/${sessionUser!.id}`, {
      method: "DELETE",
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(400);
  });
});

describe("GET /admin/config", () => {
  it("returns safe and secrets arrays for admin", async () => {
    const res = await app.request("/admin/config", {
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.safe)).toBe(true);
    expect(Array.isArray(body.secrets)).toBe(true);
    // Safe entries have key, value, source fields
    expect(
      body.safe.every(
        (e: { key: string; value: unknown; source: string }) =>
          e.key && "value" in e && e.source,
      ),
    ).toBe(true);
    // Secret entries have key and source, but NO value
    for (const entry of body.secrets as {
      key: string;
      source: string;
      value?: unknown;
    }[]) {
      expect("value" in entry).toBe(false);
      expect(entry.source === "env" || entry.source === "unset").toBe(true);
    }
  });

  it("includes LOG_LEVEL in safe entries", async () => {
    const res = await app.request("/admin/config", {
      headers: { Cookie: adminCookie },
    });
    const body = await res.json();
    const logLevel = body.safe.find(
      (e: { key: string }) => e.key === "LOG_LEVEL",
    );
    expect(logLevel).toBeDefined();
    expect(logLevel.value).toBe("info");
    const jobs = body.safe.find(
      (entry: { key: string }) => entry.key === "ENABLE_BACKGROUND_JOBS",
    );
    expect(typeof jobs.value).toBe("boolean");
  });

  it("returns 401 without auth", async () => {
    const res = await app.request("/admin/config");
    expect(res.status).toBe(401);
  });

  it("returns 403 for non-admin", async () => {
    const userId = await createUser("regular2", "hash");
    const token = await createSession(userId);
    const res = await app.request("/admin/config", {
      headers: { Cookie: `better-auth.session_token=${token}` },
    });
    expect(res.status).toBe(403);
  });
});

describe("GET /admin/logs", () => {
  it("returns entries and count for admin", async () => {
    const res = await app.request("/admin/logs", {
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.entries)).toBe(true);
    expect(typeof body.count).toBe("number");
    expect(body.count).toBe(body.entries.length);
  });

  it("respects limit query param", async () => {
    const res = await app.request("/admin/logs?limit=5", {
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.entries.length).toBeLessThanOrEqual(5);
  });

  it("rejects invalid limit", async () => {
    const res = await app.request("/admin/logs?limit=0", {
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
  });

  it("returns 401 without auth", async () => {
    const res = await app.request("/admin/logs");
    expect(res.status).toBe(401);
  });

  it("returns 403 for non-admin", async () => {
    const userId = await createUser("regular3", "hash");
    const token = await createSession(userId);
    const res = await app.request("/admin/logs", {
      headers: { Cookie: `better-auth.session_token=${token}` },
    });
    expect(res.status).toBe(403);
  });
});

describe("PUT /admin/settings — OIDC reload callback error handling", () => {
  it("returns 500 with oidc_reload_failed when the callback throws", async () => {
    setOnOidcSettingsChanged(async () => {
      throw new Error("discovery doc unreachable");
    });

    const res = await app.request("/admin/settings", {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ oidc_issuer_url: "https://auth.example.com" }),
    });

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("oidc_reload_failed");
    expect(typeof body.message).toBe("string");
    expect(body.message).toContain("discovery doc unreachable");

    // Settings must still have been persisted despite the reload failure
    expect(await getSetting("oidc_issuer_url")).toBe(
      "https://auth.example.com",
    );
  });

  it("returns 200 when callback succeeds", async () => {
    let called = false;
    setOnOidcSettingsChanged(async () => {
      called = true;
    });

    const res = await app.request("/admin/settings", {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ oidc_issuer_url: "https://auth.example.com" }),
    });

    expect(res.status).toBe(200);
    expect(called).toBe(true);
  });
});

describe("PUT /admin/users/:id/password", () => {
  withConfigGuard();
  const platform = {
    hashPassword: async (p: string) => `hashed:${p}`,
    verifyPassword: async (p: string, h: string) => h === `hashed:${p}`,
  };

  function withPlatform() {
    const a = new Hono<AppEnv>();
    a.use("*", async (c, next) => {
      c.set("auth", createMockAuth() as any);
      c.set("platform", platform as any);
      await next();
    });
    a.use("/admin/*", requireAuth);
    a.use("/admin/*", requireAdmin);
    a.route("/admin", adminApp);
    return a;
  }

  function reset(id: string, body: unknown) {
    return withPlatform().request(`/admin/users/${id}/password`, {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("rejects a password shorter than 8 characters", async () => {
    const id = await createUser("locked", "old-hash");
    const res = await reset(id, { password: "short" });
    expect(res.status).toBe(400);
    expect((await res.json()).issues).toBeInstanceOf(Array);
  });

  it("rejects administrator-assisted local password resets in Pocket ID-only mode", async () => {
    CONFIG.OIDC_ONLY = true;
    const id = await createUser("locked", "old-hash");
    const res = await reset(id, { password: "new-password-1" });
    expect(res.status).toBe(403);
    const { getCredentialPasswordHash } =
      await import("../db/repository/account-data");
    expect(await getCredentialPasswordHash(id)).toBe("old-hash");
  });

  it("sets a new password and signs the user out everywhere", async () => {
    const id = await createUser("locked", "old-hash");
    const userToken = await createSession(id);

    const res = await reset(id, { password: "new-password-1" });
    expect(res.status).toBe(200);

    const { getCredentialPasswordHash } =
      await import("../db/repository/account-data");
    expect(await getCredentialPasswordHash(id)).toBe("hashed:new-password-1");
    expect(await getSessionWithUser(userToken)).toBeNull();
  });

  it("refuses users without a local password", async () => {
    const id = await createUser("sso", null, "SSO", "oidc", "sub-1");
    const res = await reset(id, { password: "new-password-1" });
    expect(res.status).toBe(400);
  });

  it("refuses the acting admin's own account", async () => {
    const me = await getSessionWithUser(adminCookie.split("=")[1]);
    const res = await reset(me!.id, { password: "new-password-1" });
    expect(res.status).toBe(400);
  });
});
