import Sentry from "../sentry";
import { logger } from "../logger";
import { jobsTotal, jobDurationSeconds } from "../metrics";
import { CONFIG } from "../config";

const log = logger.child({ module: "jobs" });

import {
  claimNextJob,
  completeJob,
  failJob,
  tickCrons,
  recoverStaleJobs,
  getCronExpression,
  type JobHandler,
} from "./queue";

const POLL_INTERVAL_MS = 30_000; // Check for jobs every 30s
const CRON_TICK_INTERVAL_MS = 60_000; // Check cron schedules every 60s
// Per name, keep claiming jobs until the queue is empty or this much time has
// passed, so fan-out jobs drain in one tick without starving other names (#1442).
const NAME_BUDGET_MS = 10_000;

const handlers = new Map<
  string,
  { handler: JobHandler; ready?: () => boolean }
>();
let pollTimer: ReturnType<typeof setInterval> | null = null;
let cronTimer: ReturnType<typeof setInterval> | null = null;
// Guards: a tick never overlaps the previous one, and a name whose handler has
// not settled (e.g. it lost the withTimeout race and is still running) is not
// claimed again until it does.
let processing: Promise<void> | undefined;
const unsettled = new Map<string, ReturnType<JobHandler>>();
// Bumped by stopWorker so an in-flight tick stops claiming new jobs.
let generation = 0;

export function registerHandler(
  name: string,
  handler: JobHandler,
  ready?: () => boolean,
) {
  handlers.set(name, { handler, ready });
}

export function getHandler(name: string): JobHandler | undefined {
  const entry = handlers.get(name);
  return entry?.ready && !entry.ready() ? undefined : entry?.handler;
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  jobName: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `Job "${jobName}" exceeded handler timeout of ${timeoutMs}ms`,
              ),
            ),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function processJobs(budgetMs = NAME_BUDGET_MS) {
  if (processing) return;
  const tick = Promise.withResolvers<void>();
  processing = tick.promise;
  const gen = generation;
  try {
    for (const name of handlers.keys()) {
      // Leave queued imports and backfills pending if their integration is
      // temporarily unavailable. Completing a no-op would discard that work.
      const handler = getHandler(name);
      if (!handler) continue;
      const start = performance.now();
      while (
        gen === generation &&
        !unsettled.has(name) &&
        performance.now() - start < budgetMs &&
        (await runNext(name, handler))
      ) {
        // Yield to the event loop between jobs so timers and HTTP callbacks
        // are not starved by a long drain of microtask-only handlers.
        await new Promise((r) => setImmediate(r));
      }
    }
  } finally {
    processing = undefined;
    tick.resolve();
  }
}

/** Claim and run one job for `name`. Returns false when none was pending. */
async function runNext(name: string, handler: JobHandler): Promise<boolean> {
  const job = claimNextJob(name);
  if (!job) return false;

  const cronExpr = getCronExpression(name);
  const monitorConfig = cronExpr
    ? {
        schedule: { type: "crontab" as const, value: cronExpr },
        maxRuntime: 30,
      }
    : undefined;

  const jobStart = performance.now();
  try {
    const exec = () => {
      // Call synchronously before arming the timer. A synchronous exception
      // leaves no promise to drain.
      const run = Promise.resolve(handler(job)).finally(() =>
        unsettled.delete(name),
      );
      unsettled.set(name, run);
      return withTimeout(run, CONFIG.JOB_HANDLER_TIMEOUT_MS, name);
    };
    const result = cronExpr
      ? await Sentry.withMonitor(name, exec, monitorConfig)
      : await exec();
    completeJob(job.id, result);
    const duration = (performance.now() - jobStart) / 1000;
    jobsTotal.inc({ name, status: "completed" });
    jobDurationSeconds.observe({ name }, duration);
    log.info("Completed job", { name, jobId: job.id });
  } catch (err) {
    Sentry.captureException(err);
    const message = err instanceof Error ? err.message : String(err);
    failJob(job.id, message);
    const duration = (performance.now() - jobStart) / 1000;
    jobsTotal.inc({ name, status: "failed" });
    jobDurationSeconds.observe({ name }, duration);
    log.error("Failed job", {
      name,
      jobId: job.id,
      attempt: job.attempts,
      maxAttempts: job.max_attempts,
      err,
    });
  }
  return true;
}

export function startWorker() {
  if (pollTimer) return;
  // Cron runs missed during downtime are not backfilled: `recoverStaleJobs`
  // only re-queues jobs that were already claimed when the process died, and
  // `tickCrons` computes the next run from "now" rather than "last run".
  // This is intentional — it prevents restart storms after long outages.
  recoverStaleJobs(0);

  // Poll for pending jobs
  const poll = () => {
    void processJobs().catch((err) => log.error("Job polling failed", { err }));
  };
  pollTimer = setInterval(poll, POLL_INTERVAL_MS);

  // Tick cron schedules
  cronTimer = setInterval(() => {
    try {
      tickCrons();
    } catch (err) {
      log.error("Scheduling jobs failed", { err });
    }
  }, CRON_TICK_INTERVAL_MS);

  // Run an initial tick immediately
  tickCrons();
  poll();

  log.info("Worker started");
}

export async function stopWorker() {
  generation++;
  if (pollTimer) clearInterval(pollTimer);
  if (cronTimer) clearInterval(cronTimer);
  pollTimer = null;
  cronTimer = null;
  // Keep the database and cache open until the tick records its result.
  // A timed-out handler can outlive that tick and still use either service.
  // The process shutdown deadline bounds the wait if a handler hangs.
  await processing;
  await Promise.allSettled(unsettled.values());
  log.info("Worker stopped");
}
