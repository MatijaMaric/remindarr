import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import fs from "node:fs";
import path from "node:path";
import { CONFIG } from "../config";
import { logger } from "../logger";
import { schemaExports, setDbSingleton } from "./schema";
import type { DrizzleDb } from "../platform/types";

const log = logger.child({ module: "migration" });
export const migrationsFolder = path.resolve(import.meta.dir, "../../drizzle");

let drizzleDb: DrizzleDb | undefined;
let rawDb: Database | undefined;

/**
 * Detect and transform a legacy (pre-Drizzle) database so that the
 * Drizzle migration 0000 can run without errors.
 *
 * The old schema had a different `sessions` table (no `token` column)
 * and `users` table (missing better-auth columns). Migration 0000 uses
 * IF NOT EXISTS, so existing tables are kept — but indexes on missing
 * columns would fail.
 *
 * This function:
 * 1. Drops the old sessions table (ephemeral; users re-login)
 * 2. Adds missing columns to users
 * 3. Creates new tables (sessions, account, verification)
 * 4. Signals the caller to record migration 0000 without replaying it
 */
function migrateLegacyDb(db: Database): boolean {
  // Check what needs fixing. We look at concrete schema details rather than
  // __drizzle_migrations (Drizzle creates that table before running any SQL,
  // so after a failed attempt it exists but is empty/stale).
  const sessionsInfo = db
    .prepare("PRAGMA table_info(sessions)")
    .all() as Array<{
    name: string;
  }>;
  const usersInfo = db.prepare("PRAGMA table_info(users)").all() as Array<{
    name: string;
  }>;
  const existingCols = new Set(usersInfo.map((c) => c.name));

  const needsSessionsFix =
    sessionsInfo.length > 0 && !sessionsInfo.some((c) => c.name === "token");
  const needsUsersFix =
    existingCols.size > 0 && !existingCols.has("updated_at");

  if (!needsSessionsFix && !needsUsersFix) return false;

  log.info("Legacy/partial database detected — transforming schema");

  // Drop old sessions table if it has wrong schema (no token column)
  if (needsSessionsFix) {
    db.exec("DROP TABLE IF EXISTS sessions");
    log.info("Dropped legacy sessions table (users will need to re-login)");
  }

  const missingColumns: [string, string][] = [
    ["email", "TEXT"],
    ["email_verified", "INTEGER NOT NULL DEFAULT 0"],
    ["name", "TEXT"],
    ["image", "TEXT"],
    ["role", "TEXT"],
    ["banned", "INTEGER DEFAULT 0"],
    ["ban_reason", "TEXT"],
    ["ban_expires", "INTEGER"],
    ["updated_at", "TEXT"],
  ];

  for (const [col, type] of missingColumns) {
    if (!existingCols.has(col)) {
      db.exec(`ALTER TABLE users ADD COLUMN \`${col}\` ${type}`);
      log.info("Added column to users", { column: col });
    }
  }

  if (existingCols.has("display_name") && !existingCols.has("name")) {
    db.exec(
      "UPDATE users SET name = display_name WHERE display_name IS NOT NULL",
    );
  }

  // Create new tables that the old schema didn't have
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      impersonated_by TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    )
  `);
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS sessions_token_unique ON sessions(token)",
  );
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at)",
  );

  db.exec(`
    CREATE TABLE IF NOT EXISTS account (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      access_token TEXT,
      refresh_token TEXT,
      access_token_expires_at TEXT,
      refresh_token_expires_at TEXT,
      scope TEXT,
      password TEXT,
      id_token TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_account_user_id ON account(user_id)");

  db.exec(`
    CREATE TABLE IF NOT EXISTS verification (
      id TEXT PRIMARY KEY NOT NULL,
      identifier TEXT NOT NULL,
      value TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    )
  `);

  db.exec("DROP TABLE IF EXISTS schema_version");

  log.info("Legacy database transformation complete");
  return true;
}

/**
 * Some historical migrations are dated earlier than their predecessors.
 * Drizzle's MAX(created_at) watermark skips those when upgrading an existing
 * file. Apply its journal in order, matching each entry separately. Hashes
 * also identify 0002/0003 in files created before their timestamps changed.
 */
export function migrateDatabase(
  db: Database,
  migrations = readMigrationFiles({ migrationsFolder }),
): void {
  db.transaction(() => {
    const transformed = migrateLegacyDb(db);
    db.run(`CREATE TABLE IF NOT EXISTS __drizzle_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at NUMERIC
    )`);
    const applied = db
      .query<
        { created_at: number; hash: string },
        []
      >("SELECT created_at, hash FROM __drizzle_migrations")
      .all();
    const dates = new Set(applied.map((row) => row.created_at));
    const hashes = new Set(applied.map((row) => row.hash));
    const newest = Math.max(...migrations.map((entry) => entry.folderMillis));
    if (applied.some((row) => row.created_at > newest)) {
      throw new Error("Database was migrated by a newer version of Remindarr.");
    }

    for (const [index, migration] of migrations.entries()) {
      if (dates.has(migration.folderMillis) || hashes.has(migration.hash))
        continue;
      if (!(index === 0 && transformed)) {
        for (const statement of migration.sql) {
          // A prepared statement propagates constraint errors even when the
          // migration file ends with whitespace after its semicolon.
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
          `SELECT 1 FROM pragma_table_info('users')
         WHERE name = 'deletion_requested_at'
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

/** Migrate old tracked data to the admin user. Called from index.ts after admin creation. */
export function migrateTrackedData(adminUserId: string) {
  const d = getRawDb();
  const oldTable = d
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='tracked_old'",
    )
    .get();

  if (oldTable) {
    d.prepare(
      `INSERT OR IGNORE INTO tracked (title_id, user_id, tracked_at, notes)
       SELECT title_id, ?, tracked_at, notes FROM tracked_old`,
    ).run(adminUserId);
    d.run("DROP TABLE tracked_old");
    log.info("Migrated existing tracked titles to admin user");
  }
}
