Generate a safe Drizzle migration for remindarr (SQLite).

**Usage**: `/migration <table> <column> <type> <default>`

Example: `/migration users notification_mode text "email"`

**Safety check first — REJECT if:**

- `<table>` is `users`, `titles`, or `providers` AND the change is anything other than `ADD COLUMN`
- The column is `NOT NULL` without a `DEFAULT` (would fail on existing rows)

**Steps:**

1. Update the Drizzle schema and run `bun run db:generate` once. Inspect the new SQL and metadata in `drizzle/`.
2. Verify the generated SQL uses this pattern:
   ```sql
   ALTER TABLE <table> ADD COLUMN <column> <type> NOT NULL DEFAULT '<default>';
   ```
3. Run `bun run eval:migrations` and stop on any data loss or integrity failure.
4. Delegate the safety review to the `drizzle-migration-reviewer` subagent, passing the full path of the generated file. Surface the reviewer's verdict (✅ PASS / ❌ FAIL) and its complete output.
5. Print the full path of the generated file.

If a change would recreate a parent table, explain how dropping it can cascade to child rows. Propose adding a column and deprecating the old one.
