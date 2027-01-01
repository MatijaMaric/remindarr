import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import { cancelReleaseReminder, enqueueAdhoc, enqueueOnce } from "./backend";
import { claimNextJob, completeJob, failJob, getRecentJobs } from "./queue";

beforeEach(setupTestDb);
afterEach(teardownTestDb);

describe("SQLite job submission", () => {
  it("preserves delayed payloads and retry policy", async () => {
    const runAt = new Date(Date.now() + 60_000);
    await enqueueAdhoc(
      "release-reminder",
      { userId: "a" },
      { runAt, maxAttempts: 2 },
    );
    expect(claimNextJob("release-reminder")).toBeNull();
    expect(getRecentJobs()).toMatchObject([
      {
        name: "release-reminder",
        data: '{"userId":"a"}',
        max_attempts: 2,
        run_at: runAt.toISOString(),
      },
    ]);
  });

  it("only cancels pending reminders for the requested recipient and title", async () => {
    const target = { userId: "a", titleId: "movie-42" };
    await enqueueAdhoc("release-reminder", target);
    const runningId = claimNextJob("release-reminder")!.id;
    await enqueueAdhoc("release-reminder", target);
    await enqueueAdhoc("release-reminder", { ...target, userId: "b" });
    await enqueueAdhoc("release-reminder", { ...target, titleId: "movie-43" });
    await enqueueAdhoc("other", target);
    await cancelReleaseReminder(target.userId, target.titleId);
    expect(getRecentJobs()).toMatchObject([
      { name: "other" },
      { data: JSON.stringify({ ...target, titleId: "movie-43" }) },
      { data: JSON.stringify({ ...target, userId: "b" }) },
      { id: runningId, status: "running" },
    ]);
  });

  it("deduplicates pending, running, and completed one-time jobs", async () => {
    await Promise.all([enqueueOnce("migration"), enqueueOnce("migration")]);
    const job = claimNextJob("migration")!;
    expect(job.max_attempts).toBe(1);
    await enqueueOnce("migration");
    completeJob(job.id);
    await enqueueOnce("migration");
    expect(getRecentJobs()).toHaveLength(1);
  });

  it("allows a failed one-time job to restart", async () => {
    await enqueueOnce("migration");
    failJob(claimNextJob("migration")!.id, "interrupted");
    await enqueueOnce("migration");
    expect(getRecentJobs().map((job) => job.status)).toEqual([
      "pending",
      "failed",
    ]);
  });

  it("resumes a failed later page even when an earlier page succeeded", async () => {
    await enqueueOnce("migration");
    completeJob(claimNextJob("migration")!.id);
    await enqueueAdhoc("migration", { page: 2 }, { maxAttempts: 1 });
    failJob(claimNextJob("migration")!.id, "page two failed");
    await enqueueOnce("migration");
    expect(getRecentJobs().map((job) => job.status)).toEqual([
      "pending",
      "failed",
      "completed",
    ]);
  });
});
