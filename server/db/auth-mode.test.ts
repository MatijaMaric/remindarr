import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { applyAuthMode } from "./auth-mode";
import { migrateDatabase } from "./bun-db";

function install() {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  migrateDatabase(db);
  db.exec(`
    INSERT INTO users (id,username,role) VALUES ('owner','alice','admin');
    INSERT INTO account (id,user_id,account_id,provider_id) VALUES
      ('local','owner','owner','credential'),('linked','owner','subject','pocketid');
  `);
  startLogin(db);
  return db;
}

function startLogin(db: Database) {
  db.exec(`
    INSERT INTO sessions (id,user_id,token,expires_at) VALUES ('s','owner','token','2040-01-01');
    INSERT INTO verification (id,identifier,value,expires_at) VALUES ('v','login','state','2040-01-01');
    INSERT INTO oidc_states (state,created_at) VALUES ('state',1);
  `);
}

function counts(db: Database) {
  return db
    .query(
      `SELECT
    (SELECT COUNT(*) FROM users),
    (SELECT COUNT(*) FROM account),
    (SELECT COUNT(*) FROM sessions),
    (SELECT COUNT(*) FROM verification),
    (SELECT COUNT(*) FROM oidc_states)`,
    )
    .values()[0];
}

describe("login policy changes", () => {
  test("a normal upgrade and same-mode restarts preserve sessions", () => {
    using db = install();
    expect(applyAuthMode(db, false)).toBe(false);
    expect(applyAuthMode(db, false)).toBe(false);
    expect(counts(db)).toEqual([1, 2, 1, 1, 1]);
  });

  test("cutover in either direction retires sessions and pending challenges together", () => {
    using db = install();
    expect(applyAuthMode(db, true)).toBe(true);
    expect(counts(db)).toEqual([1, 2, 0, 0, 0]);
    startLogin(db);
    expect(applyAuthMode(db, true)).toBe(false);
    expect(counts(db)).toEqual([1, 2, 1, 1, 1]);
    expect(applyAuthMode(db, false)).toBe(true);
    expect(counts(db)).toEqual([1, 2, 0, 0, 0]);
  });

  test("an error leaves the previous login mode and sessions intact", () => {
    using db = install();
    applyAuthMode(db, false);
    db.exec(`CREATE TRIGGER reject_update BEFORE UPDATE ON settings
      WHEN NEW.key = 'login_mode' BEGIN SELECT RAISE(ABORT,'blocked'); END`);
    expect(() => applyAuthMode(db, true)).toThrow("blocked");
    expect(counts(db)).toEqual([1, 2, 1, 1, 1]);
    expect(applyAuthMode(db, false)).toBe(false);
  });
});
