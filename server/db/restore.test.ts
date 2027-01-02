import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { pbkdf2Sync, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONFIG } from "../config";
import { createAuth } from "../auth/better-auth";
import { BunPlatform } from "../platform/bun";
import { withConfigGuard } from "../test-utils/config";
import { createPreviousDatabase } from "../test-utils/previous-schema";
import { getRawDb, initBunDb, migrationsFolder, resetDb } from "./bun-db";
import { restoreDatabase } from "./restore";

const migrations = readMigrationFiles({ migrationsFolder });
let folder: string;
let source: string;
let destination: string;

function makeExport() {
  using db = new Database(source, { create: true });
  // A 0062 snapshot with duplicate/renamed entries in its old ledger.
  createPreviousDatabase(db, "d1");
  db.transaction(() => {
    db.exec(`
      INSERT INTO users (id, username, role, feed_token) VALUES ('u', 'alice', 'admin', 'feed-secret');
      INSERT INTO account (id, user_id, account_id, provider_id, password)
        VALUES ('a', 'u', 'alice', 'credential', 'pbkdf2:dummy');
      INSERT INTO passkey (id, user_id, public_key, counter, credential_id)
        VALUES ('p', 'u', 'key', 11, 'credential');
      INSERT INTO sessions (id, user_id, token, expires_at) VALUES ('s', 'u', 'session-secret', '2030-01-01');
      INSERT INTO verification (id, identifier, value, expires_at) VALUES ('v', 'token', 'secret', '2030-01-01');
      INSERT INTO oidc_states (state, created_at) VALUES ('state', 1);
      INSERT INTO settings (key, value) VALUES ('better_auth_migrated', '1');
      INSERT INTO integrations (id, user_id, provider, name, config)
        VALUES ('i', 'u', 'plex', 'test', '{"token":"fixture"}');
      INSERT INTO titles (id, title, object_type) VALUES ('movie', 'Test', 'MOVIE');
      INSERT INTO tracked (user_id, title_id, notes) VALUES ('u', 'movie', 'Keep me');
      INSERT INTO jobs (id, name, status) VALUES (9, 'sync-episodes', 'completed'), (14, 'sync-episodes', 'failed');
      DELETE FROM jobs WHERE id = 14;
      INSERT INTO rate_limit_buckets (key, count, expires_at) VALUES ('bucket', 2, 0);
    `);
  })();
}

withConfigGuard();
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "remindarr-restore-test-"));
  source = path.join(folder, "old user #1's 100% snapshot.sqlite");
  destination = path.join(folder, "new.db");
});

afterEach(() => {
  resetDb();
  fs.rmSync(folder, { recursive: true, force: true });
});

describe("offline restore", () => {
  test("CLI restores to DB_PATH and a legacy admin can sign in with their existing password", async () => {
    makeExport();
    const password = "synthetic fixture";
    const salt = randomBytes(16);
    const derived = pbkdf2Sync(password, salt, 100000, 32, "sha256");
    const hash = `pbkdf2:100000:${salt.toString("base64")}:${derived.toString("base64")}`;
    {
      using db = new Database(source);
      db.run("UPDATE account SET password = ?", [hash]);
    }

    CONFIG.DB_PATH = destination;
    CONFIG.BASE_URL = "http://localhost:3000";
    CONFIG.BETTER_AUTH_SECRET = crypto.randomUUID();
    const result = Bun.spawnSync(
      [
        process.execPath,
        path.join(import.meta.dir, "../cli/restore.ts"),
        source,
      ],
      { env: { ...process.env, DB_PATH: destination, LOG_LEVEL: "info" } },
    );
    expect(result.exitCode).toBe(0);
    const logs = result.stdout.toString() + result.stderr.toString();
    expect(logs).toContain('"users":1');
    expect(logs).not.toContain(hash);
    expect(logs).not.toContain("feed-secret");

    const auth = createAuth(initBunDb(), new BunPlatform());
    const response = await auth.handler(
      new Request(CONFIG.BASE_URL + "/api/auth/sign-in/username", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "alice", password }),
      }),
    );
    expect(response.status).toBe(200);
    expect((await response.json()).user).toMatchObject({
      id: "u",
      role: "admin",
    });
  });

  test("preserves app data and sequences, invalidates sign-ins and reopens normally", () => {
    makeExport();
    const before = fs.readFileSync(source);
    expect(restoreDatabase(source, destination)).toMatchObject({
      users: 1,
      account: 1,
      passkey: 1,
      titles: 1,
      tracked: 1,
      jobs: 1,
      integrations: 1,
    });
    expect(fs.readFileSync(source).equals(before)).toBe(true);
    expect(fs.readdirSync(folder).length).toBe(2);

    CONFIG.DB_PATH = destination;
    initBunDb();
    const db = getRawDb();
    expect(db.query("SELECT role, feed_token FROM users").get()).toEqual({
      role: "admin",
      feed_token: "feed-secret",
    });
    expect(db.query("SELECT account_id, password FROM account").get()).toEqual({
      account_id: "u",
      password: "pbkdf2:dummy",
    });
    expect(db.query("SELECT counter FROM passkey").get()).toEqual({
      counter: 11,
    });
    expect(db.query("SELECT notes FROM tracked").get()).toEqual({
      notes: "Keep me",
    });
    expect(db.query("SELECT config FROM integrations").get()).toEqual({
      config: '{"token":"fixture"}',
    });
    expect(db.query("SELECT status FROM jobs").get()).toEqual({
      status: "completed",
    });
    expect(
      db.run("INSERT INTO jobs (name) VALUES ('sync-episodes')")
        .lastInsertRowid,
    ).toBe(15);
    expect(
      db
        .query("SELECT 1 FROM sessions UNION ALL SELECT 1 FROM verification")
        .all(),
    ).toEqual([]);
    expect(
      db
        .query(
          "SELECT name FROM sqlite_schema WHERE name IN ('d1_migrations', 'rate_limit_buckets', 'oidc_states')",
        )
        .all(),
    ).toEqual([]);
    expect(
      db.query("SELECT count(*) AS n FROM __drizzle_migrations").get(),
    ).toEqual({ n: migrations.length });
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.query("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });

    resetDb();
    expect(
      restoreDatabase(destination, path.join(folder, "again.db")),
    ).toMatchObject({ users: 1, tracked: 1, jobs: 2 });
  });

  test.each([62, 63, 64, 65, 66] as const)(
    "restores a local 00%i snapshot with active import work and no obsolete catalog batches",
    (version) => {
      {
        using db = new Database(source, { create: true });
        createPreviousDatabase(db, version);
        db.exec(`
        INSERT INTO jobs (name, status) VALUES ('backfill-title-offers', 'pending'), ('migrate-offers', 'pending'), ('migrate-titles', 'completed');
        INSERT INTO cron_jobs (name, cron, next_run) VALUES ('migrate-backdrops', '* * * * *', '2027-01-03');
        INSERT INTO settings (key, value) VALUES ('better_auth_migrated', '1');
      `);
      }
      const before = fs.readFileSync(source);
      expect(restoreDatabase(source, destination)).toMatchObject({
        jobs: 1,
        cron_jobs: 0,
        settings: 0,
      });
      expect(fs.readFileSync(source).equals(before)).toBe(true);
      using db = new Database(destination);
      expect(db.query("SELECT name, status FROM jobs").all()).toEqual([
        { name: "backfill-title-offers", status: "pending" },
      ]);
      expect(
        db.run("INSERT INTO jobs (name) VALUES ('sync-titles')")
          .lastInsertRowid,
      ).toBe(4);
    },
  );

  test("rejects a snapshot newer than the app without publishing a destination", () => {
    {
      using db = new Database(source, { create: true });
      createPreviousDatabase(db);
      db.run("UPDATE __drizzle_migrations SET created_at = ?", [
        migrations.at(-1)!.folderMillis + 1,
      ]);
    }
    const before = fs.readFileSync(source);
    expect(() => restoreDatabase(source, destination)).toThrow(
      /Unsupported backup/,
    );
    expect(fs.readFileSync(source).equals(before)).toBe(true);
    expect(fs.existsSync(destination)).toBe(false);
  });

  test("refuses direct startup against an unjournaled backup", () => {
    makeExport();
    const before = fs.readFileSync(source);
    CONFIG.DB_PATH = source;
    expect(() => initBunDb()).toThrow(/db:restore/);
    expect(fs.readFileSync(source).equals(before)).toBe(true);
    expect(fs.readdirSync(folder)).toEqual([path.basename(source)]);
  });

  test("does not overwrite the source, destination, or a sidecar", () => {
    makeExport();
    expect(() => restoreDatabase(source, source)).toThrow(/exists/);
    fs.writeFileSync(destination, "keep");
    expect(() => restoreDatabase(source, destination)).toThrow(/exists/);
    expect(fs.readFileSync(destination, "utf8")).toBe("keep");
    fs.unlinkSync(destination);
    for (const sidecar of [
      source + "-wal",
      destination + "-journal",
      source + "-shm",
    ]) {
      fs.writeFileSync(sidecar, "keep");
      expect(() => restoreDatabase(source, destination)).toThrow(/sidecar/);
      expect(fs.readFileSync(sidecar, "utf8")).toBe("keep");
      fs.unlinkSync(sidecar);
    }
  });

  test.each([
    ["DELETE FROM d1_migrations", "must include migration 0062"],
    ["DROP TABLE d1_migrations", "Expected one Remindarr migration ledger"],
    [
      "ALTER TABLE users ADD COLUMN future_setting TEXT",
      "Incompatible columns",
    ],
    ["CREATE TABLE future_state (value TEXT)", "unknown tables"],
    ["CREATE VIEW saved AS SELECT id FROM users", "Unexpected triggers"],
    [
      "PRAGMA foreign_keys = OFF; UPDATE tracked SET user_id = 'missing'",
      "Foreign key check failed",
    ],
  ])(
    "rejects incompatible or corrupt data (%s) before publication",
    (sql, error) => {
      makeExport();
      {
        using db = new Database(source);
        db.exec(sql);
      }
      expect(() => restoreDatabase(source, destination)).toThrow(error);
      expect(fs.readdirSync(folder)).toEqual([path.basename(source)]);
    },
  );

  test("rejects SQL text and never executes it", () => {
    fs.writeFileSync(source, "CREATE TABLE wrong(name TEXT);");
    expect(() => restoreDatabase(source, destination)).toThrow();
    expect(fs.readdirSync(folder)).toEqual([path.basename(source)]);
  });
});
