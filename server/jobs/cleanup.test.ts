import { afterEach, beforeEach, expect, it } from "bun:test";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import { getRawDb } from "../db/bun-db";
import { createSession, createUser } from "../db/repository";
import { requestAccountDeletion } from "../db/repository/account-data";
import { registerCleanupJob } from "./cleanup";
import { enqueueJob, getCronExpression, getRecentJobs } from "./queue";
import { processJobs } from "./worker";

beforeEach(setupTestDb);
afterEach(teardownTestDb);

it("cleans expired sessions, old job history and only accounts past the grace period", async () => {
  const db = getRawDb();
  const keep = await createUser("active", "hash");
  const pending = await createUser("pending", "hash");
  const expired = await createUser("expired", "hash");
  await requestAccountDeletion(pending);
  await requestAccountDeletion(expired, new Date(Date.now() - 31 * 86_400_000));
  const current = await createSession(keep);
  const old = await createSession(keep);
  db.query(
    "UPDATE sessions SET expires_at = datetime('now', '-1 day') WHERE token = ?",
  ).run(old);
  db.query(
    "UPDATE jobs SET status = 'completed', completed_at = datetime('now', '-31 days') WHERE id = ?",
  ).run(enqueueJob("old"));
  registerCleanupJob();
  expect(getCronExpression("cleanup")).toBe("0 0 * * *");
  enqueueJob("cleanup");
  await processJobs();
  expect(db.query("SELECT token FROM sessions").all()).toEqual([
    { token: current },
  ]);
  expect(
    db.query("SELECT username FROM users ORDER BY username").all(),
  ).toEqual([{ username: "active" }, { username: "pending" }]);
  expect(getRecentJobs()).toMatchObject([
    { name: "cleanup", status: "completed" },
  ]);
});
