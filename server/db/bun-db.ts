import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import fs from "node:fs";
import path from "node:path";
import { CONFIG } from "../config";
import { logger } from "../logger";
import { schemaExports, setDbSingleton } from "./schema";
import { isPreviousSchema, upgradePreviousSchema } from "./previous-schema";
import type { DrizzleDb } from "../platform/types";

const log = logger.child({ module: "migration" });
export const migrationsFolder = path.resolve(import.meta.dir, "../../drizzle");

let drizzleDb: DrizzleDb | undefined;
let rawDb: Database | undefined;

/** Apply the ordered journal and its ledger in a single write transaction. */
export function migrateDatabase(
  db: Database,
  migrations = readMigrationFiles({ migrationsFolder }),
): void {
  db.transaction(() => {
    db.run(`CREATE TABLE IF NOT EXISTS __drizzle_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at NUMERIC
    )`);
    const { version } = db
      .query<
        { version: number | null },
        []
      >("SELECT MAX(created_at) AS version FROM __drizzle_migrations")
      .get()!;
    const last = migrations.findIndex(
      (entry) => entry.folderMillis === version,
    );
    if (version !== null && version > migrations.at(-1)!.folderMillis) {
      throw new Error("Database was migrated by a newer version of Remindarr.");
    }
    const previous = version !== null && isPreviousSchema(version);
    if (version !== null && last < 0 && !previous) {
      throw new Error("Unsupported Remindarr database version.");
    }

    for (const [index, migration] of migrations.entries()) {
      if (index <= last) continue;
      if (index === 0 && previous) {
        // An existing catalog needs only the delta to the new baseline.
        upgradePreviousSchema(db);
      } else {
        for (const statement of migration.sql) {
          if (!statement.trim()) continue;
          using prepared = db.prepare(statement);
          prepared.run();
        }
      }
      db.run(
        "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
        [migration.hash, migration.folderMillis],
      );
    }
  }).immediate();
}

/**
 * Initialize the Bun SQLite database singleton.
 * Sets up WAL mode, foreign keys, and runs Drizzle migrations,
 * then registers the Drizzle instance as the global singleton.
 */
export function initBunDb(): DrizzleDb {
  if (drizzleDb) return drizzleDb;
  return openDb(new Database(CONFIG.DB_PATH, { create: true }), false);
}

function openDb(db: Database, fromSnapshot: boolean): DrizzleDb {
  try {
    // Independent connections may take turns writing to the local file.
    db.run("PRAGMA busy_timeout = 5000");
    // Unjournaled exports must never be treated as an empty database or
    // upgraded in place. The restore command checks them before publication.
    if (
      !fromSnapshot &&
      db
        .query(
          `SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*'
           AND NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name = '__drizzle_migrations')`,
        )
        .get()
    ) {
      throw new Error(
        "Unjournaled database. Use bun run db:restore with a new destination.",
      );
    }
    db.run("PRAGMA journal_mode = WAL");
    db.run("PRAGMA foreign_keys = ON");

    const connection = drizzle(db, { schema: schemaExports });
    if (!fromSnapshot) {
      migrateDatabase(db);
      log.info("Database migrations applied");
    }

    rawDb = db;
    drizzleDb = connection;
    setDbSingleton(drizzleDb);
    return drizzleDb;
  } catch (error) {
    db.close(true);
    throw error;
  }
}

/** Get the underlying SQLite connection, initializing it on first use. */
export function getRawDb(): Database {
  if (!rawDb) initBunDb();
  return rawDb!;
}

/** Finalize all statements so file-backed tests can delete the DB immediately. */
export function resetDb() {
  rawDb?.close(true);
  drizzleDb = undefined;
  rawDb = undefined;
  setDbSingleton(undefined);
}

/** Restore a DB from a serialized snapshot (test use only — skips migration replay). */
export function initBunDbFromSnapshot(snapshot: Uint8Array): DrizzleDb {
  if (drizzleDb) return drizzleDb;
  if (CONFIG.DB_PATH === ":memory:") {
    return openDb(Database.deserialize(snapshot), true);
  }
  fs.writeFileSync(CONFIG.DB_PATH, snapshot, { flag: "wx", mode: 0o600 });
  return openDb(new Database(CONFIG.DB_PATH, { readwrite: true }), true);
}

/** Serialize the current raw DB to a buffer (test use only). */
export function snapshotDb(): Uint8Array {
  return getRawDb().serialize();
}
