import { CONFIG } from "../config";
import { RestoreError, restoreDatabase } from "../db/restore";
import { logger } from "../logger";

const log = logger.child({ module: "restore" });
const args = process.argv.slice(2);
if (args.length < 1 || args.length > 2 || args[0].startsWith("-")) {
  log.error("Usage: bun run db:restore <backup.sqlite> [new-destination.db]");
  process.exitCode = 2;
} else {
  try {
    const counts = restoreDatabase(args[0], args[1] ?? CONFIG.DB_PATH);
    log.info("Database restored and verified. Users must sign in again.", {
      tables: Object.keys(counts).length,
      users: counts.users,
      titles: counts.titles,
      episodes: counts.episodes,
      tracked: counts.tracked,
      watchHistory: counts.watch_history,
    });
  } catch (error) {
    // SQLite errors can contain private values. Only report controlled messages.
    const code =
      error instanceof Error && "code" in error ? error.code : "UNKNOWN";
    log.error(
      error instanceof RestoreError
        ? error.message
        : "Restore failed. Check source format, permissions and free space.",
      { code },
    );
    process.exitCode = 1;
  }
}
