import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { getTableName, is } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import fs from "node:fs";
import path from "node:path";
import { createPreviousDatabase } from "../test-utils/previous-schema";
import { migrateDatabase, migrationsFolder } from "./bun-db";
import { schemaExports } from "./schema";

const journal = readMigrationFiles({ migrationsFolder });

describe("migration journal", () => {
  test("starts with the baseline and lists every SQL file once in increasing version order", () => {
    const { entries } = JSON.parse(
      fs.readFileSync(
        path.join(migrationsFolder, "meta/_journal.json"),
        "utf8",
      ),
    ) as {
      entries: { idx: number; tag: string; when: number }[];
    };
    expect(entries[0].tag).toBe("0000_baseline");
    expect(entries[0].when).toBeGreaterThan(1798819320001);
    expect(entries.map((entry) => entry.tag + ".sql")).toEqual(
      fs
        .readdirSync(migrationsFolder)
        .filter((name) => name.endsWith(".sql"))
        .sort(),
    );
    for (const [index, entry] of entries.entries()) {
      expect(entry.idx).toBe(index);
      if (index > 0)
        expect(entry.when).toBeGreaterThan(entries[index - 1].when);
    }
    expect(new Set(journal.map((entry) => entry.hash)).size).toBe(
      journal.length,
    );
  });

  test("fresh installs match the declared columns, indexes and foreign keys", () => {
    using db = new Database(":memory:");
    db.run("PRAGMA foreign_keys=ON");
    migrateDatabase(db);
    const tables = Object.values<unknown>(schemaExports).filter((value) =>
      is(value, SQLiteTable),
    );
    const actual = db
      .query(
        `SELECT name FROM sqlite_schema WHERE type='table'
      AND name NOT GLOB 'sqlite_*' AND name <> '__drizzle_migrations' ORDER BY name`,
      )
      .values()
      .flat();
    expect(actual).toEqual(tables.map((table) => getTableName(table)).sort());
    for (const table of tables) {
      const { name, columns, indexes, foreignKeys } = getTableConfig(table);
      const fields = db
        .query(
          "SELECT name, type, [notnull] FROM pragma_table_info(?) ORDER BY name",
        )
        .values(name);
      expect(fields, name).toEqual(
        columns
          .map((column) => [
            column.name,
            column.getSQLType().toUpperCase(),
            Number(column.notNull),
          ])
          .sort(),
      );

      const keys = db
        .query(
          "SELECT name, [unique] FROM pragma_index_list(?) WHERE origin='c' ORDER BY name",
        )
        .values(name);
      expect(keys, name).toEqual(
        [
          ...indexes.map((index) => [
            index.config.name,
            Number(index.config.unique),
          ]),
          ...columns
            .filter((column) => column.isUnique)
            .map((column) => [column.uniqueName!, 1]),
        ].sort(),
      );

      const references = db
        .query(
          "SELECT [from], [table], [to], on_delete, on_update FROM pragma_foreign_key_list(?) ORDER BY [from]",
        )
        .values(name);
      expect(references, name).toEqual(
        foreignKeys
          .flatMap((key) => {
            const ref = key.reference();
            return ref.columns.map((column, i) => [
              column.name,
              getTableName(ref.foreignTable),
              ref.foreignColumns[i].name,
              (key.onDelete ?? "no action").toUpperCase(),
              (key.onUpdate ?? "no action").toUpperCase(),
            ]);
          })
          .sort(),
      );
    }
    expect(db.query("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
  });
});

describe("baseline upgrade", () => {
  test("keeps explicit role and visibility, falling back only when missing", () => {
    using db = new Database(":memory:");
    createPreviousDatabase(db);
    db.exec(`
      INSERT INTO users (id, username, role, is_admin, profile_visibility, profile_public) VALUES
        ('a', 'alice', 'user', 1, 'friends_only', 1),
        ('b', 'bob', 'admin', 0, 'private', 1),
        ('c', 'carla', NULL, 1, '', 1);
    `);
    migrateDatabase(db);
    expect(
      db
        .query("SELECT role, profile_visibility FROM users ORDER BY id")
        .values(),
    ).toEqual([
      ["user", "friends_only"],
      ["admin", "private"],
      ["admin", "public"],
    ]);
    expect(
      db
        .query(
          "SELECT name FROM pragma_table_info('users') WHERE name IN ('is_admin','profile_public','password_hash')",
        )
        .all(),
    ).toEqual([]);
  });

  test("a failed upgrade restores dropped columns, queued jobs and the previous journal", () => {
    using db = new Database(":memory:");
    createPreviousDatabase(db, 64);
    db.exec(`
      INSERT INTO users (id, username, kiosk_token) VALUES ('a','alice','same'),('b','bob','same');
      INSERT INTO jobs (name) VALUES ('migrate-offers');
      INSERT INTO titles (id, title, object_type, offers_checked) VALUES ('movie-1','Movie','MOVIE',1);
    `);
    const before = db.query("SELECT * FROM __drizzle_migrations").all();
    expect(() => migrateDatabase(db)).toThrow(/UNIQUE/);
    expect(db.query("SELECT * FROM __drizzle_migrations").all()).toEqual(
      before,
    );
    expect(db.query("SELECT name FROM jobs").get()).toEqual({
      name: "migrate-offers",
    });
    expect(db.query("SELECT offers_checked FROM titles").get()).toEqual({
      offers_checked: 1,
    });
    db.run("UPDATE users SET kiosk_token = NULL WHERE id='b'");
    migrateDatabase(db);
    expect(db.query("SELECT name FROM jobs").all()).toEqual([]);
    expect(
      db
        .query(
          "SELECT name FROM pragma_table_info('titles') WHERE name IN ('offers_checked','backdrop_checked')",
        )
        .all(),
    ).toEqual([]);
  });
});
