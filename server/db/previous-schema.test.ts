import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createPreviousDatabase } from "../test-utils/previous-schema";
import { migrateDatabase } from "./bun-db";

describe("historical achievement progress", () => {
  test.each([
    { done: false, cursor: null, expected: "" },
    { done: false, cursor: "u", expected: "u" },
    { done: true, cursor: "u", expected: null },
    { done: true, cursor: null, expected: null },
  ])("retains only unfinished work (%j)", ({ done, cursor, expected }) => {
    using db = new Database(":memory:");
    createPreviousDatabase(db);
    db.run("INSERT INTO users (id, username) VALUES ('u', 'alice')");
    if (done)
      db.run(
        "INSERT INTO settings (key, value) VALUES ('achievements_backfill_done_v2', '1')",
      );
    if (cursor)
      db.run(
        "INSERT INTO settings (key, value) VALUES ('achievements_backfill_cursor', ?)",
        [cursor],
      );
    migrateDatabase(db);
    expect(
      db
        .query(
          "SELECT key, value FROM settings WHERE key LIKE 'achievements_backfill_%'",
        )
        .values(),
    ).toEqual(
      expected === null ? [] : [["achievements_backfill_cursor", expected]],
    );
    expect(db.query("SELECT name FROM jobs").all()).toEqual([]);
  });
});

function seedLegacyIdentities(db: Database) {
  createPreviousDatabase(db, 64);
  db.exec(`
    INSERT INTO settings (key, value) VALUES ('better_auth_migrated', '1');
    INSERT INTO users (id, username, role) VALUES ('u1', 'alice', 'admin'), ('u2', 'bob', 'user');
    UPDATE users SET password_hash='stale' WHERE id='u1';
    INSERT INTO users (id, username, password_hash, is_admin) VALUES ('u3', 'retired', 'removed', 1);
    INSERT INTO account (id, user_id, account_id, provider_id, password)
    VALUES ('a1', 'u1', 'alice', 'credential', 'legacy-hash'),
           ('a2', 'u2', 'u2', 'credential', 'new-hash'),
           ('a3', 'u1', 'subject', 'pocketid', NULL);
  `);
}

describe("previous credential account IDs", () => {
  test("repairs username keys even when the previous migration completed and preserves OAuth subjects", () => {
    using db = new Database(":memory:");
    seedLegacyIdentities(db);
    migrateDatabase(db);
    migrateDatabase(db);
    expect(db.query("SELECT role FROM users WHERE id = 'u3'").get()).toEqual({
      role: null,
    });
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
    expect(() => migrateDatabase(db)).toThrow(/Ambiguous/);
    expect(db.query("SELECT * FROM account ORDER BY id").all()).toEqual(before);
    expect(
      db.query("SELECT count(*) AS n FROM __drizzle_migrations").get(),
    ).toEqual({ n: 1 });
  });
});

describe("unconverted snapshot accounts", () => {
  test("uses stable credential IDs, retains roles and uses external subjects for OIDC", () => {
    using db = new Database(":memory:");
    createPreviousDatabase(db);
    db.exec(`
      INSERT INTO users (id, username, role, password_hash) VALUES ('u', 'alice', 'admin', 'legacy-hash');
      INSERT INTO users (id, username, auth_provider, provider_subject) VALUES ('v', 'bob', 'oidc', 'external');
    `);
    migrateDatabase(db);
    migrateDatabase(db);
    expect(
      db
        .query("SELECT account_id, provider_id FROM account ORDER BY user_id")
        .all(),
    ).toEqual([
      { account_id: "u", provider_id: "credential" },
      { account_id: "external", provider_id: "pocketid" },
    ]);
    expect(db.query("SELECT role, name FROM users WHERE id='u'").get()).toEqual(
      {
        role: "admin",
        name: "alice",
      },
    );
  });
});
