import { getRawDb } from "../db/bun-db";
import { enqueueJob, hasActiveJob } from "./queue";

/** Route and achievement callers await persistence, never the job itself. */
export async function enqueueAdhoc(
  name: string,
  data?: Record<string, unknown>,
  options?: { runAt?: Date; maxAttempts?: number },
): Promise<void> {
  enqueueJob(name, data, options);
}

/** An already-running reminder checks the tracking flag again before sending. */
export async function cancelReleaseReminder(
  userId: string,
  titleId: string,
): Promise<void> {
  getRawDb()
    .query(
      `DELETE FROM jobs
       WHERE name = 'release-reminder' AND status = 'pending'
         AND json_valid(data)
         AND json_extract(data, '$.userId') = ?
         AND json_extract(data, '$.titleId') = ?`,
    )
    .run(userId, titleId);
}

/** The check and insert run synchronously on the instance's SQLite connection. */
export async function enqueueOnce(name: string): Promise<void> {
  if (!hasActiveJob(name)) enqueueJob(name, undefined, { maxAttempts: 1 });
}
