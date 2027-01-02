# Restore an offline SQLite snapshot

Use **the standalone restored SQLite file** if you have both an SQL dump and a `*-restored.sqlite` file. The restore command accepts the migration 0062 export, local SQLite snapshots at 0062–0066 and snapshots from the new baseline onward through the installed version. Earlier schemas and unknown versions are rejected. It never executes a text dump.

Keep the original offline and outside the repository. It contains credentials, sharing tokens and integration settings. For a live local installation, take a snapshot with the built-in backup job or SQLite's `VACUUM INTO`. A copy of the main file alone can be missing recent writes while WAL is active. The restore command rejects snapshots with journal, WAL or shared-memory sidecars. Keep the sidecars with the original if you see that error and create a fresh standalone snapshot.

## Restore into a new Compose volume

1. Configure the instance as described in the [README](../README.md). Set the final `BASE_URL` and initially set `ENABLE_BACKGROUND_JOBS=false` in `.env`. Use a fresh local volume for this instance. Restore **before the first app start**, since normal startup creates an empty database.
2. Put the snapshot in a private directory readable by the container's service user. Mount that directory read-only for the one-off restore. Replace the example paths and filename with your own.

   ```sh
   docker compose build remindarr
   docker compose run --rm --no-deps --entrypoint bun \
     -v "/srv/backups/remindarr:/restore:ro" \
     remindarr run db:restore /restore/remindarr-restored.sqlite
   ```

   On Windows with Docker Desktop, run this PowerShell command after building the image.

   ```powershell
   docker compose run --rm --no-deps --entrypoint bun -v "D:\backups\remindarr:/restore:ro" remindarr run db:restore /restore/remindarr-restored.sqlite
   ```

3. Check the exit status and reported counts. A successful run publishes the new file at the service's `DB_PATH`. The command runs offline. It starts neither the server nor the background scheduler.
4. Start the service and sign in with an **existing account**. An instance with restored users does not create a new admin password. Check your library, tracked titles and watch history. Confirm the configured public URL and review integrations, notification schedules, stale queued jobs and pending account deletions before enabling jobs.

   ```sh
   docker compose up -d remindarr
   docker compose ps remindarr
   ```

5. Stop the previous instance before enabling delivery or sync on the new one. Set `ENABLE_BACKGROUND_JOBS=true` and run `docker compose up -d remindarr` again. Keep the original backup until you have tested a fresh backup and restore.

If the destination already exists, stop the service and select a fresh data volume. Keep the existing volume intact for rollback. To roll back, stop the new instance and restore the old volume selection and its original app configuration.

## Restore without Docker

After installing the project dependencies, run the command from the repository root. The optional second argument overrides `DB_PATH` for this restore only.

```sh
bun run db:restore /mnt/private/remindarr-restored.sqlite ./data/remindarr.db
```

Point the app at that same destination when starting it. If deploying with Compose later, ensure the restored database is on its mounted data volume.

## What changes during restore

The command opens the source read-only, checks SQLite integrity and foreign keys, and builds a temporary database beside the destination. It uses the repository's migrations to recreate the expected schema, checks table and column compatibility, and copies application rows by name. It verifies row counts, preserves auto-increment counters, applies pending migrations and checks the result before publishing. The destination must be new. Leave free space for the staged file and SQLite journals, plus a second copy of the file on Windows.

- Accounts, roles, password hashes, passkeys, history, sharing tokens, integration settings and notifier destinations are retained. Earlier username-based local credential keys are reconciled to their owners' stable user IDs. Ambiguous credentials stop migration.
- Upgrading or restoring a pre-baseline database removes queued work, history and schedules for `migrate-titles`, `migrate-backdrops` and `migrate-offers`. This happens even with background jobs paused. Saved titles, offers, artwork, watchlist imports, reminders and other jobs stay in place. Older titles with missing metadata will no longer trigger a catalog-wide lookup on startup.
- An unfinished achievement recalculation resumes from its saved position when background jobs are enabled. Fresh installations skip this historical work.
- Session rows, pending verification challenges, OIDC states and obsolete rate-limit counters are discarded. The local migration journal replaces the old one. Let the server generate a new signing key in the fresh volume or provide a new `BETTER_AUTH_SECRET` to require immediate sign-in. Reusing the previous signing key can allow cached sessions for up to 60 seconds.
- Environment secrets and external identity-provider registrations are separate from SQLite. Verify any configured sign-in callback and existing account links. Passkeys remain bound to the relying party they were registered with. Keep a working local admin login available if the domain changes.
- Pausing background jobs prevents automated delivery and sync. Normal interactive actions and configured integrations may still make network requests. Use only the restore command for a fully offline rehearsal.

A failure leaves the original snapshot untouched. For an incompatible schema, integrity error or ambiguous credential mapping, retain the source and resolve the issue on a separate copy. Avoid editing the migration journal or bypassing the checks.
