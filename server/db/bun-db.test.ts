import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import fs from "node:fs";
import { CONFIG } from "../config";

// Force in-memory DB
CONFIG.DB_PATH = ":memory:";

import {
  getRawDb,
  initBunDb,
  initBunDbFromSnapshot,
  migrateDatabase,
  resetDb,
  snapshotDb,
} from "./bun-db";

const migrationsFolder = path.resolve(import.meta.dir, "../../drizzle");

describe("SQLite initialization", () => {
  let directory: string;

  beforeEach(() => {
    resetDb();
    CONFIG.DB_PATH = ":memory:";
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "remindarr-db-"));
  });

  afterEach(() => {
    resetDb();
    CONFIG.DB_PATH = ":memory:";
    fs.rmSync(directory, { recursive: true, force: true });
  });

  test("applies skipped migrations when title_genres is missing", () => {
    // Simulate the broken state: create a DB with only migrations 0000/0001
    // applied (with old high timestamps), but 0002/0003 skipped.
    CONFIG.DB_PATH = path.join(directory, "skipped.db");
    const db = new Database(CONFIG.DB_PATH, { create: true });
    db.run("PRAGMA journal_mode = WAL");
    db.run("PRAGMA foreign_keys = ON");

    // Apply migration 0000 SQL directly
    const m0000sql = fs.readFileSync(
      path.join(migrationsFolder, "0000_skinny_vulcan.sql"),
      "utf-8",
    );
    for (const stmt of m0000sql.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) db.exec(trimmed);
    }

    // Apply migration 0001 SQL directly
    const m0001sql = fs.readFileSync(
      path.join(migrationsFolder, "0001_open_drax.sql"),
      "utf-8",
    );
    for (const stmt of m0001sql.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) db.exec(trimmed);
    }

    // Set up __drizzle_migrations with old timestamps (simulating the bug)
    db.exec(`
      CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        hash TEXT NOT NULL,
        created_at NUMERIC
      )
    `);
    const hash0000 = crypto.createHash("sha256").update(m0000sql).digest("hex");
    const hash0001 = crypto.createHash("sha256").update(m0001sql).digest("hex");
    // Use the old high timestamps that caused the bug
    db.prepare(
      'INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)',
    ).run(hash0000, 1774088927594);
    db.prepare(
      'INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)',
    ).run(hash0001, 1774106864601);

    // Verify title_genres does NOT exist yet
    const before = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='title_genres'",
      )
      .get();
    expect(before).toBeNull();

    // Verify genres column exists on titles (migration 0003 hasn't run)
    const cols = db.prepare("PRAGMA table_info(titles)").all() as Array<{
      name: string;
    }>;
    expect(cols.some((c) => c.name === "genres")).toBe(true);

    // Reopen the same file with the real startup path.
    db.close(true);
    initBunDb();
    const rawDb = getRawDb();

    // The previously skipped migrations have run.
    const titleGenresExists = rawDb
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='title_genres'",
      )
      .get();
    expect(titleGenresExists).not.toBeNull();

    // Verify genres column was dropped from titles
    const titleCols = rawDb
      .prepare("PRAGMA table_info(titles)")
      .all() as Array<{
      name: string;
    }>;
    expect(titleCols.some((c) => c.name === "genres")).toBe(false);
  });

  test("file-backed snapshots retain rows, enforce SQLite settings and never overwrite", () => {
    initBunDb();
    getRawDb().run("INSERT INTO users (id, username) VALUES ('u', 'alice')");
    const snapshot = snapshotDb();
    resetDb();
    CONFIG.DB_PATH = path.join(directory, "snapshot.db");
    initBunDbFromSnapshot(snapshot);
    const file = getRawDb();
    expect(file.query("PRAGMA journal_mode").get()).toEqual({
      journal_mode: "wal",
    });
    expect(file.query("PRAGMA foreign_keys").get()).toEqual({
      foreign_keys: 1,
    });
    expect(file.query("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    expect(file.prepare("SELECT id FROM users").get()).toEqual({ id: "u" });
    resetDb();
    expect(() => initBunDbFromSnapshot(snapshot)).toThrow(/EEXIST/);
    fs.unlinkSync(CONFIG.DB_PATH);
  });

  test("fresh database applies all migrations correctly", () => {
    initBunDb();
    const rawDb = getRawDb();

    // title_genres should exist
    const titleGenresExists = rawDb
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='title_genres'",
      )
      .get();
    expect(titleGenresExists).not.toBeNull();

    // genres column should NOT exist on titles
    const titleCols = rawDb
      .prepare("PRAGMA table_info(titles)")
      .all() as Array<{
      name: string;
    }>;
    expect(titleCols.some((c) => c.name === "genres")).toBe(false);

    // All migrations should be recorded
    const migrations = rawDb
      .prepare("SELECT COUNT(*) as cnt FROM __drizzle_migrations")
      .get() as { cnt: number };
    const journal = JSON.parse(
      fs.readFileSync(
        path.join(migrationsFolder, "meta/_journal.json"),
        "utf-8",
      ),
    );
    expect(migrations.cnt).toBe(journal.entries.length);
    expect(
      rawDb
        .query(
          "SELECT name FROM sqlite_schema WHERE name='users_kiosk_token_idx'",
        )
        .get(),
    ).toEqual({ name: "users_kiosk_token_idx" });
  });

  test("upgrades an old journal across every out-of-order date and preserves rows", () => {
    const journal = readMigrationFiles({ migrationsFolder });
    CONFIG.DB_PATH = path.join(directory, "old.db");
    {
      using db = new Database(CONFIG.DB_PATH, { create: true });
      db.run("PRAGMA foreign_keys=ON");
      migrateDatabase(db, journal.slice(0, 17));
      db.run(
        "INSERT INTO users (id, username, role) VALUES ('old', 'alice', 'admin')",
      );
      db.run(
        "INSERT INTO account (id, user_id, account_id, provider_id) VALUES ('account', 'old', 'old', 'credential')",
      );
      // Earlier releases recorded different dates for 0002/0003 and older
      // SQL file hashes for other entries. Both cases must remain readable.
      db.run(
        "UPDATE __drizzle_migrations SET created_at=1742600000000 WHERE hash=?",
        [journal[2].hash],
      );
      db.run(
        "UPDATE __drizzle_migrations SET created_at=1742600000001 WHERE hash=?",
        [journal[3].hash],
      );
      db.run(
        "UPDATE __drizzle_migrations SET hash='historical' WHERE created_at=?",
        [journal[1].folderMillis],
      );
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      initBunDb();
      const db = getRawDb();
      expect(db.query("SELECT user_id FROM account").get()).toEqual({
        user_id: "old",
      });
      expect(
        db.query("SELECT role, locale, theme_variant FROM users").get(),
      ).toMatchObject({ role: "admin", theme_variant: "dark" });
      expect(
        db.query("SELECT COUNT(*) AS n FROM __drizzle_migrations").get(),
      ).toEqual({ n: journal.length });
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
      resetDb();
    }
  });

  test("rolls back SQL and ledger entries together if migration fails", () => {
    using db = new Database(":memory:");
    const journal = readMigrationFiles({ migrationsFolder });
    migrateDatabase(db, journal.slice(0, 2));
    const broken = {
      ...journal[3],
      sql: [
        "CREATE TABLE failed_test (id INTEGER)",
        "SELECT * FROM missing_table",
      ],
    };
    expect(() =>
      migrateDatabase(db, [...journal.slice(0, 3), broken]),
    ).toThrow();
    expect(
      db.query("SELECT count(*) AS n FROM __drizzle_migrations").get(),
    ).toEqual({ n: 2 });
    expect(
      db
        .query(
          "SELECT name FROM sqlite_schema WHERE name IN ('failed_test', 'idx_providers_technical_name')",
        )
        .all(),
    ).toEqual([]);
  });
});
