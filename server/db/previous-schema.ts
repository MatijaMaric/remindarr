import type { Database } from "bun:sqlite";

// The supported export and the local releases that followed it share a
// catalog schema. Only 0062 still had persistent rate-limit buckets.
export const exportVersion = 1791158400000; // 0062
const previousVersions = new Set([
  exportVersion,
  1798818960000, // 0063
  1798818960001, // 0064
  1798819320000, // 0065
  1798819320001, // 0066
]);

export function isPreviousSchema(version: number): boolean {
  return previousVersions.has(version);
}

const retiredColumns = [
  ["titles", "offers_checked", "INTEGER"],
  ["titles", "backdrop_checked", "INTEGER"],
  ["users", "password_hash", "TEXT"],
  ["users", "is_admin", "INTEGER"],
  ["users", "profile_public", "INTEGER"],
] as const;

/**
 * Only used in a private restore file. Match the old columns by name and
 * type so the same strict copy and upgrade work for both kinds of backups.
 * Never take schema definitions from the backup.
 */
export function preparePreviousRestore(db: Database, version: number) {
  for (const [table, column, type] of retiredColumns) {
    db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
  db.run("CREATE TABLE oidc_states (state TEXT, created_at INTEGER)");
  if (version === exportVersion) {
    db.run(
      "CREATE TABLE rate_limit_buckets (key TEXT, count INTEGER, expires_at INTEGER)",
    );
  }
}

function completed(db: Database, key: string) {
  return (
    db
      .query("SELECT 1 FROM settings WHERE key = ? AND value = '1'")
      .get(key) !== null
  );
}

function reconcileAccounts(db: Database) {
  // Before 0065 a local credential could be keyed by username. Never guess
  // if owners collide, an ID belongs to another user, or the key is unknown.
  const ambiguous = db
    .query(
      `WITH credentials AS (
         SELECT user_id, account_id FROM account WHERE provider_id = 'credential'
       )
       SELECT 1 FROM credentials c LEFT JOIN users u ON u.id = c.user_id
       WHERE u.id IS NULL OR (c.account_id <> c.user_id AND (
         c.account_id <> u.username OR EXISTS (SELECT 1 FROM users WHERE id = c.account_id)
       ))
       UNION ALL SELECT 1 FROM credentials GROUP BY user_id HAVING COUNT(*) > 1
       UNION ALL SELECT 1 FROM credentials GROUP BY account_id HAVING COUNT(*) > 1
       LIMIT 1`,
    )
    .get();
  if (ambiguous) throw new Error("Ambiguous local credential mapping.");
  db.run(
    "UPDATE account SET account_id = user_id WHERE provider_id = 'credential' AND account_id <> user_id",
  );

  // After conversion, the old password and admin flag can be stale.
  if (completed(db, "better_auth_migrated")) return;
  db.run(`INSERT INTO account (id, user_id, account_id, provider_id, password)
    SELECT lower(hex(randomblob(16))), id,
           CASE auth_provider WHEN 'local' THEN id ELSE provider_subject END,
           CASE auth_provider WHEN 'local' THEN 'credential' ELSE 'pocketid' END,
           CASE auth_provider WHEN 'local' THEN password_hash END
    FROM users u
    WHERE NOT EXISTS (SELECT 1 FROM account WHERE user_id = u.id)
      AND ((auth_provider = 'local' AND password_hash <> '')
        OR (auth_provider = 'oidc' AND provider_subject <> ''))`);
  db.run(`UPDATE users SET
    role = coalesce(role, CASE WHEN is_admin = 1 THEN 'admin' ELSE 'user' END),
    name = coalesce(nullif(name, ''), username)
    WHERE role IS NULL OR name IS NULL OR name = ''`);
}

/** Run once inside the caller's transaction, after all rows are available. */
export function upgradePreviousSchema(db: Database) {
  reconcileAccounts(db);
  db.run(
    "UPDATE users SET profile_visibility = CASE WHEN profile_public = 1 THEN 'public' ELSE 'private' END WHERE profile_visibility = ''",
  );
  // Only unfinished historical backfills need a cursor. Keep partial
  // progress and leave the queue untouched while background jobs are off.
  if (completed(db, "achievements_backfill_done_v2")) {
    db.run("DELETE FROM settings WHERE key = 'achievements_backfill_cursor'");
  } else {
    db.run(`INSERT OR IGNORE INTO settings (key, value)
      SELECT 'achievements_backfill_cursor', '' WHERE EXISTS (SELECT 1 FROM users)`);
  }
  db.run(`DELETE FROM settings WHERE key IN
    ('better_auth_migrated', 'achievements_backfill_done', 'achievements_backfill_done_v2')`);

  for (const table of ["jobs", "cron_jobs"]) {
    db.run(
      `DELETE FROM ${table} WHERE name IN ('migrate-titles', 'migrate-backdrops', 'migrate-offers')`,
    );
  }
  for (const [table, column] of retiredColumns) {
    db.run(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
  db.run("DROP TABLE oidc_states");
  db.run("DROP TABLE IF EXISTS rate_limit_buckets");
  db.run(
    "CREATE UNIQUE INDEX IF NOT EXISTS users_kiosk_token_idx ON users(kiosk_token)",
  );
  db.run(`CREATE INDEX IF NOT EXISTS idx_jobs_pending_order
    ON jobs(name, strftime('%Y-%m-%dT%H:%M:%fZ', run_at)) WHERE status = 'pending'`);
}
