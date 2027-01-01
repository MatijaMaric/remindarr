import { Hono } from "hono";
import type { AppEnv } from "../types";
import { err, ok } from "./response";
import { CONFIG } from "../config";
import { logger } from "../logger";
import { getCache } from "../cache";
import { getCronJobs, enqueueCronJob } from "../jobs/queue";
import { BACKUP_JOB_NAME } from "../jobs/backup";

const log = logger.child({ module: "admin-maintenance" });

const app = new Hono<AppEnv>();

// POST /api/admin/maintenance/flush-cache — evict all cache entries
app.post("/flush-cache", async (c) => {
  const user = c.get("user")!;
  const cache = getCache();
  if (cache.flush) {
    await cache.flush();
    log.info("admin maintenance", { action: "flush-cache", by: user.id });
    return ok(c, { flushed: true });
  }
  return c.json({ error: "Cache backend does not support flush" }, 501);
});

// POST /api/admin/maintenance/run-jobs — enqueue all registered cron jobs immediately
app.post("/run-jobs", (c) => {
  if (!CONFIG.ENABLE_BACKGROUND_JOBS) {
    return err(c, "Background jobs are disabled", 503);
  }
  const user = c.get("user")!;
  const crons = getCronJobs();
  const queued: string[] = [];
  for (const cron of crons) {
    if (cron.enabled) {
      enqueueCronJob(cron.name);
      queued.push(cron.name);
    }
  }
  log.info("admin maintenance", { action: "run-jobs", queued, by: user.id });
  return ok(c, { queued });
});

// POST /api/admin/maintenance/backup — enqueue an immediate DB backup
app.post("/backup", (c) => {
  if (!CONFIG.ENABLE_BACKGROUND_JOBS) {
    return err(c, "Background jobs are disabled", 503);
  }
  if (!CONFIG.BACKUP_DIR) {
    return err(c, "Set BACKUP_DIR to enable backups", 503);
  }
  const user = c.get("user")!;
  enqueueCronJob(BACKUP_JOB_NAME);
  log.info("admin maintenance", { action: "backup", by: user.id });
  return ok(c, { queued: true });
});

export default app;
