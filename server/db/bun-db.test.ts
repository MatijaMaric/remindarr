import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import path from "node:path";
import os from "node:os";
import { createPreviousDatabase } from "../test-utils/previous-schema";
import fs from "node:fs";
import { CONFIG } from "../config";

// Force in-memory DB
CONFIG.DB_PATH = ":memory:";

import {
  getRawDb,
  initBunDb,
  initBunDbFromSnapshot,
  migrateDatabase,
  migrationsFolder,
  resetDb,
  snapshotDb,
} from "./bun-db";

const journal = readMigrationFiles({ migrationsFolder });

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

  test("fresh installs record the baseline once across restarts", () => {
    CONFIG.DB_PATH = path.join(directory, "fresh.db");
    for (let attempt = 0; attempt < 2; attempt++) {
      initBunDb();
      const db = getRawDb();
      expect(
        db
          .query(
            "SELECT hash, created_at FROM __drizzle_migrations ORDER BY id",
          )
          .all(),
      ).toEqual(
        journal.map(({ hash, folderMillis }) => ({
          hash,
          created_at: folderMillis,
        })),
      );
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
      resetDb();
    }
  });

  test.each([62, 63, 64, 65, 66] as const)(
    "upgrading local 00%i retires only the old migration jobs, even with no worker",
    (version) => {
      CONFIG.DB_PATH = path.join(directory, "previous.db");
      {
        using db = new Database(CONFIG.DB_PATH, { create: true });
        createPreviousDatabase(db, version);
        db.exec(`
        INSERT INTO jobs (name, status, data) VALUES
          ('migrate-offers', 'completed', NULL),
          ('send-notifications', 'completed', NULL),
          ('migrate-titles', 'failed', NULL),
          ('migrate-backdrops', 'running', NULL),
          ('backfill-title-offers', 'pending', '{"tmdbId":"5","objectType":"MOVIE"}'),
          ('migrate-offers', 'pending', NULL),
          ('migrate-other', 'pending', NULL);
        INSERT INTO cron_jobs (name, cron, next_run) VALUES
          ('migrate-offers', '* * * * *', '2027-01-03'),
          ('send-notifications', '* * * * *', '2027-01-03');
      `);
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        initBunDb();
        const db = getRawDb();
        expect(
          db
            .query(
              "SELECT name FROM sqlite_schema WHERE name IN ('idx_jobs_pending_order', 'users_kiosk_token_idx', 'rate_limit_buckets') ORDER BY name",
            )
            .values(),
        ).toEqual([["idx_jobs_pending_order"], ["users_kiosk_token_idx"]]);
        expect(
          db.query("SELECT id, name, status, data FROM jobs ORDER BY id").all(),
        ).toEqual([
          {
            id: 2,
            name: "send-notifications",
            status: "completed",
            data: null,
          },
          {
            id: 5,
            name: "backfill-title-offers",
            status: "pending",
            data: '{"tmdbId":"5","objectType":"MOVIE"}',
          },
          { id: 7, name: "migrate-other", status: "pending", data: null },
        ]);
        expect(
          db.query("SELECT name, cron, next_run FROM cron_jobs").values(),
        ).toEqual([["send-notifications", "* * * * *", "2027-01-03"]]);
        expect(
          db.query("SELECT COUNT(*) AS n FROM __drizzle_migrations").get(),
        ).toEqual({ n: 1 + journal.length });
        resetDb();
      }
    },
  );

  test.each([1, journal[0].folderMillis - 1, journal.at(-1)!.folderMillis + 1])(
    "refuses an unknown journal head (%i) without changing the data",
    (version) => {
      using db = new Database(":memory:");
      migrateDatabase(db, [journal[0]]);
      db.run("UPDATE __drizzle_migrations SET created_at = ?", [version]);
      db.run("INSERT INTO jobs (name) VALUES ('migrate-offers')");
      expect(() => migrateDatabase(db)).toThrow(/Unsupported|newer/);
      expect(db.query("SELECT name FROM jobs").get()).toEqual({
        name: "migrate-offers",
      });
      expect(
        db.query("SELECT created_at FROM __drizzle_migrations").get(),
      ).toEqual({ created_at: version });
    },
  );

  test("rolls back SQL and ledger entries together if a later migration fails", () => {
    using db = new Database(":memory:");
    migrateDatabase(db);
    const latest = journal.at(-1)!;
    const first = {
      ...latest,
      folderMillis: latest.folderMillis + 1,
      hash: "first",
      sql: ["CREATE TABLE pending_test (id INTEGER PRIMARY KEY)"],
    };
    const broken = {
      ...latest,
      folderMillis: latest.folderMillis + 2,
      hash: "second",
      sql: [
        "INSERT INTO pending_test VALUES (1)",
        "INSERT INTO pending_test VALUES (1);\n",
      ],
    };
    expect(() => migrateDatabase(db, [...journal, first, broken])).toThrow();
    expect(
      db.query("SELECT COUNT(*) AS n FROM __drizzle_migrations").get(),
    ).toEqual({ n: journal.length });
    expect(
      db
        .query("SELECT name FROM sqlite_schema WHERE name='pending_test'")
        .get(),
    ).toBeNull();
  });
});
