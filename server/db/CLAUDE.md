# SQLite database guidance

The application uses a single local SQLite file selected by `DB_PATH`. Bun and the Rust engine share it. The startup path in `bun-db.ts` enables WAL, foreign keys and a five-second busy timeout before serving requests. Use a local disk and a single app instance per file.

## Schema and data access

- `schema.ts` holds the Drizzle tables and the process-local connection. The app initializes it once in `server/index.ts`.
- `repository/` contains domain-specific operations. Group dependent SQLite writes in a synchronous transaction. Do external work before or after it.
- `migrate-auth.ts` handles legacy user data. Local credential account IDs must equal their owners' stable user IDs. Preserve external identity subjects when changing auth.
- `restore.ts` loads trusted offline SQLite snapshots into new files. See [the restore guide](../../docs/restore.md) before testing real data. Keep backups private.

## Migrations

1. Append a numbered SQL file to `drizzle/` and an entry to `drizzle/meta/_journal.json`. Use a unique timestamp greater than all prior entries. Keep previously applied SQL immutable.
2. Separate **every** SQL statement with `--> statement-breakpoint`. The startup migrator executes one prepared statement per section in journal order and records each entry in `__drizzle_migrations`. Historical timestamps are out of order.
3. Prefer `ALTER TABLE ... ADD COLUMN` with a safe default. Avoid dropping a parent table such as `users`, `titles`, `providers` or `episode_comments`. SQLite can cascade a drop to dependent rows, and changing `PRAGMA foreign_keys` inside the migration transaction has no effect.
4. Keep application schema declarations, Rust queries and tests in sync. Exercise fresh creation, upgrade from a populated older file, and another startup with no changes. Cover data preservation and rollback on failure.

Build the Rust engine with `bun run native:build` before the database suite. Run `bun run eval:migrations` and `bun test server/db/` after schema changes. The restore suite includes an older schema and checks that identifiers, authentication records and user data survive. Never run schema push against a populated deployment.
