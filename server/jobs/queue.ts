import { CronExpressionParser } from "cron-parser";
import { getRawDb } from "../db/bun-db";
import { logger } from "../logger";
import { nextRetryAt } from "./time-utils";

const log = logger.child({ module: "jobs" });

// ─── Types ──────────────────────────────────────────────────────────────────

export type JobStatus = "pending" | "running" | "completed" | "failed";

export interface Job {
  id: number;
  name: string;
  data: string | null;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  error: string | null;
  run_at: string;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface CronJob {
  name: string;
  cron: string;
  last_run: string | null;
  next_run: string;
  enabled: number;
}

// Scheduled notification checks have no input payload. Only checks with
// delivery activity return a result to save in the completed job's data.
export type JobResult = { delivery: "sent" | "failed" };
export type JobHandler = (job: Job) => Promise<void | JobResult>;

// ─── Cron Expression Parser ─────────────────────────────────────────────────

export function getNextCronDate(cron: string, after: Date = new Date()): Date {
  try {
    const interval = CronExpressionParser.parse(cron, { currentDate: after });
    return interval.next().toDate();
  } catch {
    throw new Error(`Invalid cron expression: ${cron}`);
  }
}

// ─── Queue Operations ───────────────────────────────────────────────────────

export function enqueueJob(
  name: string,
  data?: Record<string, unknown>,
  options?: { runAt?: Date; maxAttempts?: number },
): number {
  const db = getRawDb();
  const now = new Date().toISOString();
  const runAt = (options?.runAt ?? new Date()).toISOString();
  const maxAttempts = options?.maxAttempts ?? 3;
  const dataStr = data ? JSON.stringify(data) : null;

  const result = db
    .query(
      "INSERT INTO jobs (name, data, run_at, max_attempts, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(name, dataStr, runAt, maxAttempts, now);

  return Number(result.lastInsertRowid);
}

/** Scheduled work is per instance. Repeat triggers share the active job ID. */
export function enqueueCronJob(name: string): number {
  const active = getRawDb()
    .query(
      "SELECT id FROM jobs WHERE name = ? AND status IN ('pending', 'running') LIMIT 1",
    )
    .get(name) as { id: number } | null;
  return active?.id ?? enqueueJob(name);
}

export function claimNextJob(name: string): Job | null {
  const db = getRawDb();
  const now = new Date().toISOString();

  // Keep this expression in sync with idx_jobs_pending_order. It sorts legacy
  // SQLite and ISO dates together. The row ID breaks ties in submission order.
  const row = db
    .query(
      `UPDATE jobs
       SET status = 'running', started_at = ?, attempts = attempts + 1
       WHERE id = (
         SELECT id FROM jobs
         WHERE name = ? AND status = 'pending'
           AND strftime('%Y-%m-%dT%H:%M:%fZ', run_at) <= ?
         ORDER BY strftime('%Y-%m-%dT%H:%M:%fZ', run_at) ASC, id ASC
         LIMIT 1
       )
       RETURNING *`,
    )
    .get(now, name, now) as Job | null;

  return row;
}

export function completeJob(id: number, result?: JobResult | void) {
  const db = getRawDb();
  db.query(
    `UPDATE jobs SET status = 'completed', completed_at = ?, error = NULL,
       data = coalesce(?, data) WHERE id = ?`,
  ).run(new Date().toISOString(), result ? JSON.stringify(result) : null, id);
}

export function failJob(id: number, error: string) {
  const db = getRawDb();
  const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Job;

  if (job && job.attempts < job.max_attempts) {
    // Re-queue with exponential backoff: 2^attempts * 30 seconds
    db.prepare(
      `UPDATE jobs SET status = 'pending', error = ?,
       run_at = ?
       WHERE id = ?`,
    ).run(error, nextRetryAt(job.attempts), id);
  } else {
    db.prepare(
      "UPDATE jobs SET status = 'failed', error = ?, completed_at = ? WHERE id = ?",
    ).run(error, new Date().toISOString(), id);
  }
}

/**
 * A one-time job can have multiple pages. An earlier completed page must not
 * block recovery if a later page failed and there is no outstanding work.
 */
export function hasActiveJob(name: string): boolean {
  const db = getRawDb();
  const row = db
    .query(
      `SELECT status FROM jobs WHERE name = ?
       ORDER BY status IN ('pending', 'running') DESC, id DESC LIMIT 1`,
    )
    .get(name) as { status: JobStatus } | null;
  return row != null && row.status !== "failed";
}

export function cleanupOldJobs(retentionDays: number = 30) {
  const db = getRawDb();
  const cutoff = new Date(Date.now() - retentionDays * 86400_000).toISOString();
  const result = db
    .prepare(
      `DELETE FROM jobs
       WHERE status IN ('completed', 'failed')
       AND strftime('%Y-%m-%dT%H:%M:%fZ', completed_at) < ?`,
    )
    .run(cutoff);
  return result.changes;
}

// At startup (zero minutes), every running job belongs to the previous
// process. Recover even an immediately preceding crash or a missing timestamp.
export function recoverStaleJobs(staleMinutes: number = 30) {
  const db = getRawDb();
  const cutoff = new Date(Date.now() - staleMinutes * 60_000).toISOString();
  const result = db
    .prepare(
      `UPDATE jobs SET status = 'pending', started_at = NULL, error = 'Recovered interrupted job'
       WHERE status = 'running'
       AND (? = 0 OR strftime('%Y-%m-%dT%H:%M:%fZ', started_at) < ?)`,
    )
    .run(staleMinutes, cutoff);
  if (result.changes > 0) {
    log.info("Recovered stale jobs", { count: result.changes });
  }
}

export function getJobStats(): Record<
  string,
  { pending: number; running: number; completed: number; failed: number }
> {
  const db = getRawDb();
  const rows = db
    .prepare(
      `SELECT name, status, COUNT(*) as count FROM jobs GROUP BY name, status`,
    )
    .all() as { name: string; status: JobStatus; count: number }[];

  const stats: Record<
    string,
    { pending: number; running: number; completed: number; failed: number }
  > = Object.create(null);
  for (const row of rows) {
    if (!stats[row.name]) {
      stats[row.name] = { pending: 0, running: 0, completed: 0, failed: 0 };
    }
    stats[row.name][row.status] = row.count;
  }
  return stats;
}

// ─── Cron Registration ──────────────────────────────────────────────────────

export function registerCron(name: string, cron: string) {
  const db = getRawDb();
  const nextRun = getNextCronDate(cron).toISOString();

  db.prepare(
    `INSERT INTO cron_jobs (name, cron, next_run)
     VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET cron = excluded.cron, next_run = excluded.next_run`,
  ).run(name, cron, nextRun);

  log.info("Registered cron", { name, cron, nextRun });
}

/** Drop a persisted schedule when its integration is no longer configured. */
export function unregisterCron(name: string) {
  getRawDb().query("DELETE FROM cron_jobs WHERE name = ?").run(name);
}

export function tickCrons() {
  const db = getRawDb();
  const now = new Date().toISOString();

  const dueCrons = db
    .prepare("SELECT * FROM cron_jobs WHERE enabled = 1 AND next_run <= ?")
    .all(now) as CronJob[];

  for (const cron of dueCrons) {
    // Advance to next run
    const nextRun = getNextCronDate(cron.cron, new Date()).toISOString();
    db.transaction(() => {
      enqueueCronJob(cron.name);
      db.query(
        "UPDATE cron_jobs SET last_run = ?, next_run = ? WHERE name = ?",
      ).run(now, nextRun, cron.name);
    })();
  }
}

export function getCronExpression(name: string): string | null {
  const db = getRawDb();
  const row = db
    .query("SELECT cron FROM cron_jobs WHERE name = ? AND enabled = 1")
    .get(name) as { cron: string } | null;
  return row?.cron ?? null;
}

export function getCronJobs(): CronJob[] {
  const db = getRawDb();
  return db.prepare("SELECT * FROM cron_jobs ORDER BY name").all() as CronJob[];
}

export function getRecentJobs(limit: number = 20): Job[] {
  // Filter before LIMIT so a night of quiet checks cannot bury other jobs.
  const rows = getRawDb()
    .query(
      `WITH runs AS (
      SELECT *, CASE WHEN name = 'send-notifications' AND status = 'completed'
        AND data IS NOT NULL AND json_valid(data)
        THEN json_extract(data, '$.delivery') END AS delivery
      FROM jobs
    )
    SELECT * FROM runs
    WHERE name <> 'send-notifications' OR status = 'failed' OR delivery IN ('sent', 'failed')
    ORDER BY id DESC LIMIT ?`,
    )
    .all(limit) as (Job & { delivery: string | null })[];
  // A destination can fail even though the worker finished the batch.
  // Reporting it here leaves the queue's retry and scheduling state intact.
  return rows.map(({ delivery, ...job }) => {
    if (delivery === "failed") job.status = "failed";
    return job;
  });
}
