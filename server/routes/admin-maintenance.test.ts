import {
  describe,
  it,
  expect,
  beforeEach,
  afterAll,
  afterEach,
} from "bun:test";
import { Hono } from "hono";
import { CONFIG } from "../config";
import { registerBackupJob } from "../jobs/backup";
import { getRecentJobs, registerCron } from "../jobs/queue";
import { processJobs } from "../jobs/worker";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import {
  createUser,
  createSession,
  getSessionWithUser,
} from "../db/repository";
import { requireAuth, requireAdmin } from "../middleware/auth";
import maintenanceApp from "./admin-maintenance";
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
const originalBackup = CONFIG.BACKUP_DIR;
const originalEnabled = CONFIG.ENABLE_BACKGROUND_JOBS;

beforeEach(async () => {
  setupTestDb();
  CONFIG.ENABLE_BACKGROUND_JOBS = true;
  CONFIG.BACKUP_DIR = "";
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
  app.use("/maintenance/*", requireAuth, requireAdmin);
  app.route("/maintenance", maintenanceApp);
});

afterEach(() => {
  CONFIG.BACKUP_DIR = originalBackup;
  CONFIG.ENABLE_BACKGROUND_JOBS = originalEnabled;
});

afterAll(() => {
  teardownTestDb();
});

describe("POST /maintenance/flush-cache", () => {
  it("flushes cache and returns flushed: true", async () => {
    const res = await app.request("/maintenance/flush-cache", {
      method: "POST",
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.flushed).toBe(true);
  });

  it("returns 401 without auth", async () => {
    const res = await app.request("/maintenance/flush-cache", {
      method: "POST",
    });
    expect(res.status).toBe(401);
  });

  it("returns 403 for non-admin", async () => {
    const userId = await createUser("regular", "hash");
    const token = await createSession(userId);
    const res = await app.request("/maintenance/flush-cache", {
      method: "POST",
      headers: { Cookie: `better-auth.session_token=${token}` },
    });
    expect(res.status).toBe(403);
  });
});

describe("POST /maintenance/run-jobs", () => {
  it("queues the registered schedules", async () => {
    registerCron("sync-titles", "0 3 * * *");
    const res = await app.request("/maintenance/run-jobs", {
      method: "POST",
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.queued).toEqual(["sync-titles"]);
    expect(getRecentJobs()).toMatchObject([
      { name: "sync-titles", status: "pending" },
    ]);
  });

  it("does not claim maintenance was scheduled while jobs are disabled", async () => {
    CONFIG.ENABLE_BACKGROUND_JOBS = false;
    registerCron("sync-titles", "0 3 * * *");
    for (const action of ["run-jobs", "backup"]) {
      const res = await app.request(`/maintenance/${action}`, {
        method: "POST",
        headers: { Cookie: adminCookie },
      });
      expect(res.status).toBe(503);
    }
    expect(getRecentJobs()).toHaveLength(0);
  });

  it("returns 401 without auth", async () => {
    const res = await app.request("/maintenance/run-jobs", { method: "POST" });
    expect(res.status).toBe(401);
  });
});

describe("POST /maintenance/backup", () => {
  it("queues the configured handler and produces a database snapshot", async () => {
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), "remindarr-manual-backup-"),
    );
    try {
      CONFIG.BACKUP_DIR = dir;
      registerBackupJob();
      const res = await app.request("/maintenance/backup", {
        method: "POST",
        headers: { Cookie: adminCookie },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.queued).toBe(true);
      await processJobs();
      expect(getRecentJobs()).toMatchObject([
        { name: "backup-db", status: "completed" },
      ]);
      expect(fs.readdirSync(dir)).toHaveLength(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("explains missing backup configuration without enqueueing an unusable job", async () => {
    const res = await app.request("/maintenance/backup", {
      method: "POST",
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain("BACKUP_DIR");
    expect(getRecentJobs()).toHaveLength(0);
  });

  it("returns 401 without auth", async () => {
    const res = await app.request("/maintenance/backup", { method: "POST" });
    expect(res.status).toBe(401);
  });
});
