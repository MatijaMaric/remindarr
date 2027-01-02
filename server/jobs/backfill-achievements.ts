import { sql } from "drizzle-orm";
import { getDb } from "../db/schema";
import { BACKFILL_CURSOR_KEY } from "../achievements/sync";
import {
  deleteSetting,
  getSetting,
  setSetting,
} from "../db/repository/settings";
import { enqueueJob } from "./queue";
import { logger } from "../logger";
import { registerHandler } from "./worker";
import { backfillUserAchievements } from "./achievement-handlers";

const log = logger.child({ module: "backfill-achievements" });
const PAGE_SIZE = 50;

export async function runBackfillAchievements(): Promise<void> {
  const cursor = await getSetting(BACKFILL_CURSOR_KEY);
  if (cursor === null) return;

  const rows = await getDb().all<{ id: string }>(sql`
    SELECT id FROM users
    WHERE id > ${cursor}
    ORDER BY id ASC
    LIMIT ${PAGE_SIZE}
  `);

  log.info("Backfill: processing page", { count: rows.length, cursor });

  for (const row of rows) {
    const userId = row.id;
    try {
      await backfillUserAchievements(userId);
    } catch (err) {
      log.warn("Backfill: error processing user", {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (rows.length === PAGE_SIZE) {
    const lastUserId = rows[rows.length - 1].id;
    await setSetting(BACKFILL_CURSOR_KEY, lastUserId);
    enqueueJob(
      "backfill-achievements",
      {},
      { runAt: new Date(Date.now() + 5000) },
    );
    log.info("Backfill: enqueued next batch", { nextCursor: lastUserId });
  } else {
    await deleteSetting(BACKFILL_CURSOR_KEY);
    log.info("Backfill: complete", { totalProcessed: rows.length });
  }
}

registerHandler("backfill-achievements", runBackfillAchievements);
