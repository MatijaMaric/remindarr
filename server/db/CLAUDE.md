# SQLite database guidance

The application uses a single local SQLite file selected by `DB_PATH`. Bun and the Rust engine share it. The startup path in `bun-db.ts` enables WAL, foreign keys and a five-second busy timeout before serving requests. Use a local disk and a single app instance per file.

## Schema and data access

- `schema.ts` holds the Drizzle tables and the process-local connection. The app initializes it once in `server/index.ts`.
- `repository/` contains domain-specific operations. Group dependent SQLite writes in a synchronous transaction. Do external work before or after it.
- Local credentials live in `account`. Their account IDs must equal their owners' stable user IDs. Preserve external identity subjects when changing auth. Use `users.role` and `users.profile_visibility` for permissions and visibility.
- `restore.ts` loads trusted offline SQLite snapshots into new files. See [the restore guide](../../docs/restore.md) before testing real data. Keep backups private.

## Migrations

Fresh installations start at `drizzle/0000_baseline.sql`. The previous journal ended at 0066. For recognized versions 0062–0066, `previous-schema.ts` applies only the changes needed to reach the baseline. Local upgrades retain their previous ledger entries. Offline restore rebuilds the journal in a new file.

In-place upgrades keep SQLite's original inline unique constraints on `wrapped_share_tokens` and `streaming_alerts`. Fresh and restored files use named indexes for the same keys. Account for both forms when changing those constraints. Always supply IDs for `watch_history` and `streaming_alerts`. The baseline enforces this explicitly.

1. Append a numbered SQL file to `drizzle/` and an entry to `drizzle/meta/_journal.json`. Use a unique timestamp greater than all prior entries. Keep the baseline and previously applied SQL immutable.
2. Separate **every** SQL statement with `--> statement-breakpoint`. The startup migrator executes one prepared statement per section in journal order and records each entry in `__drizzle_migrations`. Check generated SQL for expression indexes such as `idx_jobs_pending_order`.
3. Prefer `ALTER TABLE ... ADD COLUMN` with a safe default. Avoid dropping a parent table such as `users`, `titles`, `providers` or `episode_comments`. SQLite can cascade a drop to dependent rows, and changing `PRAGMA foreign_keys` inside the migration transaction has no effect.
4. Keep application schema declarations, Rust queries and tests in sync. Exercise fresh creation, upgrade from a populated older file, and another startup with no changes. Cover data preservation and rollback on failure.

Build the Rust engine with `bun run native:build` before the database suite. Run `bun run eval:migrations` and `bun test server/db/` after schema changes. The restore suite includes an older schema and checks that identifiers, authentication records and user data survive. Never run schema push against a populated deployment.
