import { logger } from "../logger";
import { fetchNewReleases } from "../tmdb/sync-titles";

const log = logger.child({ module: "cli" });
import { upsertTitles } from "../db/repository";
import { initBunDb, resetDb } from "../db/bun-db";
import { CONFIG } from "../config";
import { closeNative } from "../native";

const args = process.argv.slice(2);
const daysBack = Number(args[0]) || 30;
const type = args[1] as "MOVIE" | "SHOW" | undefined;

log.info("Syncing titles", { daysBack });
if (type) log.info("Filtering by type", { type });

if (!CONFIG.TMDB_API_KEY) {
  log.error("Set TMDB_API_KEY before running a title sync");
  process.exit(1);
}
initBunDb();

try {
  const titles = await fetchNewReleases({ daysBack, objectType: type });
  const count = await upsertTitles(titles);
  log.info("Sync complete", { count });
} catch (err) {
  log.error("Sync failed", { err });
  process.exitCode = 1;
} finally {
  await closeNative();
  resetDb();
}
