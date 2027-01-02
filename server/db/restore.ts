import { Database, constants } from "bun:sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { migrateDatabase, migrationsFolder } from "./bun-db";
import {
  exportVersion,
  isPreviousSchema,
  preparePreviousRestore,
  upgradePreviousSchema,
} from "./previous-schema";

// Only state tied to the previous runtime or a short-lived sign-in is discarded.
const transient = new Set([
  "sessions",
  "verification",
  "oidc_states",
  "rate_limit_buckets",
]);
const sidecars = ["-wal", "-shm", "-journal"];
const legacyLedger = "d1_migrations";

type Schema = "main" | "backup";
export class RestoreError extends Error {}

function assertOffline(file: string) {
  if (sidecars.some((suffix) => fs.existsSync(file + suffix))) {
    throw new RestoreError(
      "SQLite sidecar found. Stop the app and use a standalone snapshot.",
    );
  }
}

function assertVacant(file: string) {
  if (fs.existsSync(file)) {
    throw new RestoreError("Destination exists. Choose a new database path.");
  }
  assertOffline(file);
}

function checkDatabase(db: Database, schema: Schema) {
  const result = db
    .query<
      { integrity_check: string },
      []
    >(`PRAGMA ${schema}.integrity_check(1)`)
    .get();
  if (result?.integrity_check !== "ok") {
    throw new RestoreError(`SQLite integrity check failed for ${schema}.`);
  }
  if (db.query(`PRAGMA ${schema}.foreign_key_check`).get()) {
    throw new RestoreError(`Foreign key check failed for ${schema}.`);
  }
}

function tables(db: Database, schema: Schema): Set<string> {
  const rows = db
    .query<{ name: string }, []>(
      `SELECT name FROM ${schema}.sqlite_schema
     WHERE type = 'table' AND name NOT GLOB 'sqlite_*'`,
    )
    .all();
  return new Set(rows.map(({ name }) => name));
}

function sourceVersion(db: Database, names: Set<string>) {
  const legacy = names.has(legacyLedger);
  if (legacy === names.has("__drizzle_migrations")) {
    throw new RestoreError("Expected one Remindarr migration ledger.");
  }
  if (legacy) {
    if (
      !db
        .query(
          `SELECT 1 FROM backup.${legacyLedger}
                   WHERE name = '0062_users_deletion_requested_at.sql'`,
        )
        .get()
    ) {
      throw new RestoreError("Legacy export must include migration 0062.");
    }
    return exportVersion;
  }
  const row = db
    .query<
      { version: number },
      []
    >("SELECT MAX(created_at) AS version FROM backup.__drizzle_migrations")
    .get();
  return row?.version;
}

function columns(db: Database, schema: Schema, table: string) {
  return db
    .query<{ name: string; type: string }, []>(
      `PRAGMA ${schema}.table_xinfo("${table}")`,
    )
    .all()
    .map(({ name, type }) => [name, type.toUpperCase()])
    .sort();
}

/** Derive identifiers and constraints from local migrations, never backup SQL. */
function copyTables(db: Database, source: Set<string>) {
  const destination = tables(db, "main");
  source.delete(legacyLedger);
  source.delete("__drizzle_migrations");
  destination.delete("__drizzle_migrations");
  const counts: Record<string, number> = {};
  for (const table of destination) {
    if (!source.delete(table)) {
      throw new RestoreError(`Backup is missing the ${table} table.`);
    }
    const fields = columns(db, "main", table);
    if (
      JSON.stringify(fields) !== JSON.stringify(columns(db, "backup", table))
    ) {
      throw new RestoreError(`Incompatible columns in ${table}.`);
    }
    if (transient.has(table)) continue;
    const names = fields.map(([name]) => `"${name}"`).join(", ");
    const expected = db
      .query<{ n: number }, []>(`SELECT count(*) AS n FROM backup."${table}"`)
      .get()!.n;
    const result = db.run(
      `INSERT INTO main."${table}" (${names}) SELECT ${names} FROM backup."${table}"`,
    );
    if (result.changes !== expected) {
      throw new RestoreError(`Row count mismatch for ${table}.`);
    }
    counts[table] = expected;
  }
  if (source.size) {
    throw new RestoreError(
      "Backup contains unknown tables. Check its version.",
    );
  }
  // An AUTOINCREMENT table can have deleted rows above its current maximum.
  // Keep the original high-water marks without replacing the new journal's.
  db.run(
    "DELETE FROM main.sqlite_sequence WHERE name <> '__drizzle_migrations'",
  );
  db.run(`INSERT INTO main.sqlite_sequence (name, seq)
          SELECT name, seq FROM backup.sqlite_sequence
          WHERE name IN (SELECT name FROM main.sqlite_schema WHERE type = 'table')
            AND name <> '__drizzle_migrations'`);
  return counts;
}

function populate(file: string, source: string) {
  using db = new Database(
    file,
    constants.SQLITE_OPEN_READWRITE | constants.SQLITE_OPEN_URI,
  );
  db.run("PRAGMA trusted_schema = OFF");
  db.run("PRAGMA foreign_keys = ON");
  db.run("PRAGMA main.cache_size = -32768");
  // An immutable URI cannot create journals or attempt recovery at the source.
  const uri = pathToFileURL(source).href + "?mode=ro&immutable=1";
  db.run("ATTACH DATABASE ? AS backup", [uri]);
  db.run("PRAGMA backup.cache_size = -32768");
  if (
    db
      .query(
        `SELECT 1 FROM backup.sqlite_schema
                WHERE type IN ('trigger', 'view') OR sql LIKE 'CREATE VIRTUAL TABLE%'`,
      )
      .get()
  ) {
    throw new RestoreError(
      "Unexpected triggers, views or virtual tables in backup.",
    );
  }
  checkDatabase(db, "backup");
  const names = tables(db, "backup");
  const journal = readMigrationFiles({ migrationsFolder });
  // Rebuild a known schema, without importing or guessing the migration ledger.
  // Apply any data migrations after loading the snapshot's rows.
  const version = sourceVersion(db, names);
  const previous = version != null && isPreviousSchema(version);
  const last = previous
    ? 0
    : journal.findIndex((entry) => entry.folderMillis === version);
  if (!version || last < 0) {
    throw new RestoreError("Unsupported backup. Check the Remindarr version.");
  }
  db.run("DETACH DATABASE backup");
  migrateDatabase(db, journal.slice(0, last + 1));
  db.run("ATTACH DATABASE ? AS backup", [uri]);
  const counts = db.transaction(() => {
    db.run("PRAGMA defer_foreign_keys = ON");
    if (previous) preparePreviousRestore(db, version);
    const copied = copyTables(db, names);
    if (previous) {
      upgradePreviousSchema(db);
      // Report retained rows after credential conversion and queue cleanup.
      for (const table of ["account", "jobs", "cron_jobs", "settings"]) {
        copied[table] = db
          .query<{ n: number }, []>(`SELECT count(*) AS n FROM main.${table}`)
          .get()!.n;
      }
    }
    return copied;
  })();
  db.run("DETACH DATABASE backup");
  if (last + 1 < journal.length) migrateDatabase(db, journal);
  checkDatabase(db, "main");
  return counts;
}

/** Restore an offline snapshot into a new file without starting the app. */
export function restoreDatabase(source: string, destination: string) {
  if (!source || !destination || destination === ":memory:") {
    throw new RestoreError(
      "A source file and a new destination file are required.",
    );
  }
  source = fs.realpathSync(source);
  destination = path.resolve(destination);
  const before = fs.statSync(source, { bigint: true });
  if (!before.isFile()) {
    throw new RestoreError("Source must be a standalone SQLite file.");
  }
  assertOffline(source);
  assertVacant(destination);
  const parent = path.dirname(destination);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const dir = fs.mkdtempSync(path.join(parent, ".remindarr-restore-"));
  const file = path.join(dir, "restored.db");
  try {
    fs.writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    const counts = populate(file, source);
    assertOffline(source);
    const after = fs.statSync(source, { bigint: true });
    if (
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs
    ) {
      throw new RestoreError(
        "Source changed during restore. Use an offline snapshot.",
      );
    }
    assertVacant(destination);
    // Atomic no-clobber publication on local Linux volumes. Windows sandboxed
    // filesystems may prohibit hard links, so request an exclusive copy there.
    if (process.platform === "win32") {
      fs.copyFileSync(file, destination, fs.constants.COPYFILE_EXCL);
    } else {
      fs.linkSync(file, destination);
    }
    return counts;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
