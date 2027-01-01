import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG } from "../config";
import { closeNative } from "../native";
import {
  initBunDb,
  initBunDbFromSnapshot,
  resetDb,
  snapshotDb,
} from "../db/bun-db";

CONFIG.DB_PATH = ":memory:";
let cachedSnapshot: Uint8Array | undefined;
let directory: string | undefined;

export function setupTestDb() {
  teardownTestDb();
  if (!cachedSnapshot) {
    // Migrate once in memory. Give each test its own copy so both SQLite
    // clients see the same data, even while a previous engine is exiting.
    initBunDb();
    cachedSnapshot = snapshotDb();
    resetDb();
  }
  directory = mkdtempSync(join(tmpdir(), "remindarr-test-"));
  CONFIG.DB_PATH = join(directory, "test.db");
  initBunDbFromSnapshot(cachedSnapshot);
}

export function teardownTestDb() {
  resetDb();
  CONFIG.DB_PATH = ":memory:";
  const disposable = directory;
  directory = undefined;
  if (disposable) {
    return closeNative().then(() => {
      rmSync(disposable, { recursive: true, force: true, maxRetries: 3 });
    });
  }
}
