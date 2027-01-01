import { deleteExpiredSessions } from "../db/repository";
import { purgeDeletedAccounts } from "../db/repository/account-data";
import { logger } from "../logger";
import { cleanupOldJobs, registerCron } from "./queue";
import { registerHandler } from "./worker";

const log = logger.child({ module: "cleanup" });

/** Keep maintenance visible in the same scheduler as sync and backup jobs. */
export function registerCleanupJob() {
  registerHandler("cleanup", async () => {
    await deleteExpiredSessions();
    const accounts = await purgeDeletedAccounts();
    const jobs = cleanupOldJobs();
    log.info("Database cleanup complete", { accounts, jobs });
  });
  registerCron("cleanup", "0 0 * * *");
}
