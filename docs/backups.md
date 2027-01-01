# SQLite backups

Set `BACKUP_DIR` to a private, persistent directory writable by the app. In a container, use a path **inside the container** and mount storage there. For example, a Compose service can use these settings.

```yaml
services:
  remindarr:
    environment:
      ENABLE_BACKGROUND_JOBS: "true"
      BACKUP_DIR: /app/data/backups
      BACKUP_CRON: "0 2 * * *"
      BACKUP_RETAIN: "7"
```

The schedule uses the server's time zone. These defaults run daily at 02:00 and keep seven snapshots. An empty `BACKUP_DIR` disables the backup job. Setting `ENABLE_BACKGROUND_JOBS=false` pauses all scheduling, including manual backup requests.

The example stores snapshots on the data volume. For protection against a failed disk, copy completed snapshots to separate storage. Treat them as private. They include account data, sessions, integration settings, and notification destinations. Keep deployment secrets and configuration separately so you can also recover authentication and integrations.

## Verify a backup

1. In the admin settings, request a backup. The request returns once the job is queued.
2. Confirm `backup-db` completed in the job history. Repeated triggers share a pending or running job.
3. Find the new `remindarr-YYYY-MM-DDTHH-MM-SS-mmmZ.db` file. Use the [restore guide](restore.md) to rehearse recovery into a **new** database with background jobs disabled. The restore command checks integrity and foreign keys, and clears transient sign-in state.

The Rust engine uses SQLite's online backup API to include committed data from the write-ahead log. It copies in batches on a reader thread, closes the snapshot journal and runs `PRAGMA quick_check` before publishing a standalone file. A new backup must be published before older ones can be pruned. Retention considers only regular files matching the timestamped filename format. Use a separate directory for each instance.

On Linux, use a local filesystem with hard-link support for atomic publication. On Windows, an exclusive file copy is used if hard links are unavailable. Wait for the job to complete before copying a snapshot. Ignore `.partial` files. An interrupted Windows copy can also leave an incomplete `.db` file, so verify recovery before relying on it.

The SQLite copy has a 45-second deadline. If a job fails, check the volume's permissions, available space, filesystem capabilities and the job log. Prefer a local volume for the initial snapshot and replicate completed files from there.
