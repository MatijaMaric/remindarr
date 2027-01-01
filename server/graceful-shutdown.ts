import { logger } from "./logger";
import Sentry from "./sentry";

const log = logger.child({ module: "shutdown" });

const SHUTDOWN_TIMEOUT_MS = 10_000;

export interface ShutdownDeps {
  server: { stop: () => void | Promise<void> };
  stopWorker: () => void | Promise<void>;
  closeDb: () => void | Promise<void>;
  closeCache?: () => Promise<void>;
}

export function createShutdownHandler(
  deps: ShutdownDeps,
): (signal: string) => Promise<void> {
  async function shutdown(signal: string): Promise<void> {
    log.info("Shutting down", { signal });

    const timer = setTimeout(() => {
      log.warn("Graceful shutdown timed out, forcing exit");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref();

    // Both paths use the cache and database. Stop intake synchronously and
    // drain the outstanding work concurrently under one shutdown deadline.
    await Promise.all([deps.server.stop(), deps.stopWorker()]);

    // Close cache connections
    if (deps.closeCache) {
      await deps.closeCache();
    }

    // Flush Sentry events before exit
    await Sentry.flush(2000);

    // Close DB connection cleanly
    await deps.closeDb();

    clearTimeout(timer);
    log.info("Shutdown complete");
    process.exit(0);
  }

  // Repeated signals must not close resources under an in-flight drain.
  let stopping: Promise<void> | undefined;
  return (signal) => (stopping ??= shutdown(signal));
}
