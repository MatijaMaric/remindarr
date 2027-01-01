import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import { getRawDb, migrateDatabase, migrationsFolder } from "./bun-db";
import { migrateAuthData, resetMigrationState } from "./migrate-auth";

const migrations = readMigrationFiles({ migrationsFolder });
function seedLegacyIdentities(db: Database) {
  db.run("PRAGMA foreign_keys = ON");
  migrateDatabase(db, migrations.slice(0, 65));
  db.exec(`
    INSERT INTO settings (key, value) VALUES ('better_auth_migrated', '1');
    INSERT INTO users (id, username, role) VALUES ('u1', 'alice', 'admin'), ('u2', 'bob', 'user');
    INSERT INTO account (id, user_id, account_id, provider_id, password)
    VALUES ('a1', 'u1', 'alice', 'credential', 'legacy-hash'),
           ('a2', 'u2', 'u2', 'credential', 'new-hash'),
           ('a3', 'u1', 'subject', 'pocketid', NULL);
  `);
}

describe("credential account IDs", () => {
  test("repairs username keys even when the previous migration completed and preserves OAuth subjects", () => {
    using db = new Database(":memory:");
    seedLegacyIdentities(db);
    migrateDatabase(db);
    migrateDatabase(db);
    expect(
      db
        .query(
          "SELECT user_id, account_id, provider_id, password FROM account ORDER BY id",
        )
        .all(),
    ).toEqual([
      {
        user_id: "u1",
        account_id: "u1",
        provider_id: "credential",
        password: "legacy-hash",
      },
      {
        user_id: "u2",
        account_id: "u2",
        provider_id: "credential",
        password: "new-hash",
      },
      {
        user_id: "u1",
        account_id: "subject",
        provider_id: "pocketid",
        password: null,
      },
    ]);
  });

  test.each([
    "INSERT INTO account (id, user_id, account_id, provider_id) VALUES ('duplicate', 'u1', 'u1', 'credential')",
    "UPDATE account SET account_id = 'u2' WHERE id = 'a1'",
    "UPDATE account SET account_id = 'other' WHERE id = 'a1'",
  ])("aborts ambiguous credential mappings without data loss (%s)", (sql) => {
    using db = new Database(":memory:");
    seedLegacyIdentities(db);
    db.exec(sql);
    const before = db.query("SELECT * FROM account ORDER BY id").all();
    expect(() => migrateDatabase(db)).toThrow();
    expect(db.query("SELECT * FROM account ORDER BY id").all()).toEqual(before);
    expect(
      db.query("SELECT count(*) AS n FROM __drizzle_migrations").get(),
    ).toEqual({ n: 65 });
  });
});

describe("legacy account creation", () => {
  beforeEach(() => {
    setupTestDb();
    resetMigrationState();
  });
  afterEach(() => {
    resetMigrationState();
    teardownTestDb();
  });

  test("uses stable credential IDs, retains roles and uses external subjects for OIDC", async () => {
    const db = getRawDb();
    db.exec(`
      INSERT INTO users (id, username, role, password_hash) VALUES ('u', 'alice', 'admin', 'legacy-hash');
      INSERT INTO users (id, username, auth_provider, provider_subject) VALUES ('v', 'bob', 'oidc', 'external');
    `);
    await migrateAuthData();
    resetMigrationState();
    await migrateAuthData();
    expect(
      db
        .query("SELECT account_id, provider_id FROM account ORDER BY user_id")
        .all(),
    ).toEqual([
      { account_id: "u", provider_id: "credential" },
      { account_id: "external", provider_id: "pocketid" },
    ]);
    expect(db.query("SELECT role FROM users WHERE id='u'").get()).toEqual({
      role: "admin",
    });
  });
});
