import { ACHIEVEMENTS, ACHIEVEMENT_META } from "./definitions";
import { upsertAchievementDefs } from "../db/repository/achievements";
import { getSetting } from "../db/repository/settings";
import { enqueueOnce } from "../jobs/backend";
import { CONFIG } from "../config";
import { logger } from "../logger";

const log = logger.child({ module: "achievements-sync" });

export const BACKFILL_CURSOR_KEY = "achievements_backfill_cursor";

/**
 * Sync the ACHIEVEMENTS registry into the `achievements` table.
 * One batched upsert — does NOT delete missing keys (orphan rows are tolerated).
 * Skips the write when every definition already matches. Safe to call multiple times.
 */
export async function syncAchievementRegistry(): Promise<void> {
  log.info("Syncing achievement registry", { count: ACHIEVEMENTS.length });

  await upsertAchievementDefs(
    ACHIEVEMENTS.map((achievement) => ({
      achievement,
      meta: ACHIEVEMENT_META.get(achievement.key),
    })),
  );

  log.info("Achievement registry sync complete");

  if (!CONFIG.ENABLE_BACKGROUND_JOBS) return;

  // Only an unfinished historical import has a cursor. An empty cursor
  // starts at the first user, while a fresh install has no cursor.
  if ((await getSetting(BACKFILL_CURSOR_KEY)) !== null) {
    await enqueueOnce("backfill-achievements");
  }
}
