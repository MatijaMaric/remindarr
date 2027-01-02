import type { Database } from "bun:sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrateDatabase, migrationsFolder } from "../db/bun-db";

const [baseline] = readMigrationFiles({ migrationsFolder });
const versions = {
  62: 1791158400000,
  63: 1798818960000,
  64: 1798818960001,
  65: 1798819320000,
  66: 1798819320001,
};

/** Recreate the differences between the frozen baseline and its predecessors. */
export function createPreviousDatabase(
  db: Database,
  source: keyof typeof versions | "d1" = 66,
) {
  const version = source === "d1" ? 62 : source;
  db.run("PRAGMA foreign_keys = ON");
  migrateDatabase(db, [baseline]);
  db.exec(`
    ALTER TABLE titles ADD COLUMN offers_checked INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE titles ADD COLUMN backdrop_checked INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN password_hash TEXT;
    ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN profile_public INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE oidc_states (state TEXT PRIMARY KEY NOT NULL, created_at INTEGER NOT NULL);
  `);
  if (version < 66) db.run("DROP INDEX users_kiosk_token_idx");
  if (version < 64) db.run("DROP INDEX idx_jobs_pending_order");
  if (version === 62) {
    db.exec(`
      CREATE TABLE rate_limit_buckets (key TEXT PRIMARY KEY NOT NULL, count INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      CREATE INDEX idx_rate_limit_expiry ON rate_limit_buckets(expires_at);
    `);
  }
  if (source === "d1") {
    db.exec(`
      DROP TABLE __drizzle_migrations;
      CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);
      INSERT INTO d1_migrations(name) VALUES ('0005_add_passkey.sql'), ('0006_add_passkey.sql'), ('0062_users_deletion_requested_at.sql');
    `);
  } else {
    db.run("UPDATE __drizzle_migrations SET hash='previous', created_at=?", [
      versions[version],
    ]);
  }
}
