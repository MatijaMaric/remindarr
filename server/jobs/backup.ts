import path from "node:path";
import { nativeQuery } from "../native";
import { logger } from "../logger";
import { CONFIG } from "../config";
import { registerHandler } from "./worker";
import { registerCron, unregisterCron } from "./queue";

const log = logger.child({ module: "backup" });
export const BACKUP_JOB_NAME = "backup-db";

interface BackupResult {
  path: string;
  pruned: number;
}

/** The engine snapshots a consistent WAL view without blocking the HTTP loop. */
export async function runBackup(): Promise<BackupResult> {
  const backupDir = CONFIG.BACKUP_DIR;
  if (!backupDir) {
    log.info("Skipping backup", { reason: "BACKUP_DIR not configured" });
    return { path: "", pruned: 0 };
  }

  const retain = CONFIG.BACKUP_RETAIN;
  if (!Number.isSafeInteger(retain) || retain < 1) {
    throw new Error("BACKUP_RETAIN must be a positive integer");
  }
  return nativeQuery<BackupResult>("backup.snapshot", {
    directory: path.resolve(backupDir),
    retain,
  });
}

export function registerBackupJob() {
  if (!CONFIG.BACKUP_DIR) {
    unregisterCron(BACKUP_JOB_NAME);
    log.info("Backup job disabled", { reason: "BACKUP_DIR not configured" });
    return;
  }

  registerHandler(BACKUP_JOB_NAME, async () => {
    const result = await runBackup();
    log.info("Backup complete", { path: result.path, pruned: result.pruned });
  });

  registerCron(BACKUP_JOB_NAME, CONFIG.BACKUP_CRON);
}
