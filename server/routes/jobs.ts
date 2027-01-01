import { Hono } from "hono";
import { z } from "zod";
import {
  getJobStats,
  getCronJobs,
  getRecentJobs,
  enqueueCronJob,
  getCronExpression,
} from "../jobs/queue";
import { CONFIG } from "../config";
import type { AppEnv } from "../types";
import { ok, err } from "./response";
import { zValidator } from "../lib/validator";

const app = new Hono<AppEnv>();

const jobNameParamSchema = z.object({
  name: z.string().min(1),
});

// GET /api/jobs — job stats, cron schedules, and recent history
app.get("/", (c) => {
  return ok(c, {
    backgroundJobsEnabled: CONFIG.ENABLE_BACKGROUND_JOBS,
    backupEnabled: CONFIG.ENABLE_BACKGROUND_JOBS && !!CONFIG.BACKUP_DIR,
    stats: getJobStats(),
    crons: getCronJobs(),
    recentJobs: getRecentJobs(),
  });
});

// POST /api/jobs/:name — manually trigger a job
app.post("/:name", zValidator("param", jobNameParamSchema), (c) => {
  const { name } = c.req.valid("param");
  if (!CONFIG.ENABLE_BACKGROUND_JOBS) {
    return err(c, "Background jobs are disabled", 503);
  }
  if (!getCronExpression(name)) {
    return err(c, `Unknown or disabled job: ${name}`);
  }
  return ok(c, { jobId: enqueueCronJob(name), success: true });
});

export default app;
