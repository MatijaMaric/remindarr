import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  afterAll,
} from "bun:test";
import { Hono } from "hono";
import { CONFIG } from "../config";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import {
  createUser,
  createSession,
  getSessionWithUser,
} from "../db/repository";
import { requireAuth, requireAdmin } from "../middleware/auth";
import {
  registerCron,
  enqueueJob,
  getRecentJobs,
  claimNextJob,
  completeJob,
} from "../jobs/queue";
import jobsApp from "./jobs";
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
const originalEnabled = CONFIG.ENABLE_BACKGROUND_JOBS;

beforeEach(async () => {
  setupTestDb();
  CONFIG.ENABLE_BACKGROUND_JOBS = true;
  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("auth", createMockAuth() as any);
    await next();
  });
  app.use("/jobs/*", requireAuth, requireAdmin);
  app.use("/jobs", requireAuth, requireAdmin);
  app.route("/jobs", jobsApp);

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
});

afterEach(() => {
  CONFIG.ENABLE_BACKGROUND_JOBS = originalEnabled;
});

afterAll(() => {
  teardownTestDb();
});

describe("GET /jobs", () => {
  it("shows only sends and failures in notification history while preserving the schedule and queue totals", async () => {
    const name = "send-notifications";
    registerCron(name, "* * * * *");
    const other = enqueueJob("sync-titles", { delivery: "failed" });
    const sent = enqueueJob(name);
    completeJob(claimNextJob(name)!.id, { delivery: "sent" });
    const failed = enqueueJob(name);
    completeJob(claimNextJob(name)!.id, { delivery: "failed" });
    for (let i = 0; i < 21; i++) {
      enqueueJob(name);
      completeJob(claimNextJob(name)!.id);
    }
    const headers = { Cookie: adminCookie };
    const trigger = await app.request("/jobs/send-notifications", {
      method: "POST",
      headers,
    });
    expect(trigger.status).toBe(200);
    const response = await app.request("/jobs", { headers });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.crons).toMatchObject([{ name, cron: "* * * * *" }]);
    expect(body.stats[name]).toEqual({
      pending: 1,
      running: 0,
      completed: 23,
      failed: 0,
    });
    expect(body.recentJobs).toMatchObject([
      { id: failed, name, status: "failed" },
      { id: sent, name, status: "completed" },
      { id: other, name: "sync-titles", status: "pending" },
    ]);
  });

  it("returns stats, crons, and recent jobs", async () => {
    registerCron("sync-titles", "0 3 * * *");
    enqueueJob("sync-titles");

    const res = await app.request("/jobs", {
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.backgroundJobsEnabled).toBe(true);
    expect(body.stats).toBeDefined();
    expect(body.crons).toBeArray();
    expect(body.crons).toHaveLength(1);
    expect(body.crons[0].name).toBe("sync-titles");
    expect(body.recentJobs).toBeArray();
    expect(body.recentJobs).toHaveLength(1);
    expect(body.recentJobs[0].name).toBe("sync-titles");
  });

  it("returns 401 without auth", async () => {
    const res = await app.request("/jobs");
    expect(res.status).toBe(401);
  });

  it("returns 403 for non-admin user", async () => {
    const hash = await Bun.password.hash("user123");
    const userId = await createUser("regularuser", hash, "User");
    const token = await createSession(userId);
    const userCookie = `better-auth.session_token=${token}`;

    const res = await app.request("/jobs", {
      headers: { Cookie: userCookie },
    });
    expect(res.status).toBe(403);
  });
});

describe("POST /jobs/:name", () => {
  it("manually triggers a job", async () => {
    registerCron("sync-titles", "0 3 * * *");
    const res = await app.request("/jobs/sync-titles", {
      method: "POST",
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.jobId).toBeGreaterThan(0);
    expect(body.success).toBe(true);
    const again = await app.request("/jobs/sync-titles", {
      method: "POST",
      headers: { Cookie: adminCookie },
    });
    expect((await again.json()).jobId).toBe(body.jobId);
    expect(getRecentJobs()).toHaveLength(1);
  });

  it("rejects unregistered jobs without storing unprocessable work", async () => {
    const res = await app.request("/jobs/unknown", {
      method: "POST",
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(400);
    expect(getRecentJobs()).toHaveLength(0);
  });

  it("reports disabled scheduling and rejects manual triggers when jobs are paused", async () => {
    CONFIG.ENABLE_BACKGROUND_JOBS = false;
    registerCron("sync-titles", "0 3 * * *");
    const headers = { Cookie: adminCookie };
    const res = await app.request("/jobs", { headers });
    expect(await res.json()).toMatchObject({
      backgroundJobsEnabled: false,
      backupEnabled: false,
    });
    expect(
      (await app.request("/jobs/sync-titles", { method: "POST", headers }))
        .status,
    ).toBe(503);
    expect(getRecentJobs()).toHaveLength(0);
  });

  it("returns 401 without auth", async () => {
    const res = await app.request("/jobs/sync-titles", {
      method: "POST",
    });
    expect(res.status).toBe(401);
  });
});
