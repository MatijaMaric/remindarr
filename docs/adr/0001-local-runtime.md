# 0001. One local service with SQLite and a Rust engine

**Status** Accepted for the self-hosted release

## Constraints

Remindarr should boot with an empty volume, keep an existing library intact, and continue to support the browser app and API. Login, data storage, scheduling and recovery need to work on a single machine. An external identity provider, reverse proxy, cache service and live metadata source are optional.

## Decision

- Ship a non-root container with Bun and a local Rust executable. Expose one HTTP port. Bun serves the Vite build, handles the Hono API, runs Better Auth and talks to external integrations. Local login is the default. Operators can require Pocket ID using `OIDC_ONLY=true`. See [homelab setup](../homelab.md) for the login policy and proxy settings.
- Give Bun ownership of startup, the Drizzle migration ledger and the SQLite job queue. A successful health check exercises both database clients. Attach the scheduler only when enabled. Recover interrupted work at startup and stop claiming new jobs before draining on shutdown.
- Keep the data and generated login secret together on a persistent local volume. Use one server instance per database. SQLite WAL relies on local file locking. Do not mount the live database over a network filesystem or scale out replicas against one volume.
- Send named operations to a persistent Rust process through stdin and stdout. It receives the database path from the server at startup and opens existing files only. Each line is a JSON request or response with an ID. The server correlates out-of-order replies and limits outstanding work. There is no public SQL endpoint or extra TCP port.
- Use two read-only SQLite connections and one ordered writer. Keep a complete write batch in one transaction on one connection. Avoid holding a Bun write lock across a call to Rust. After losing a response to an accepted write, inspect the database before retrying.
- Run catalog and statistics queries, bulk sync and imports, CSV parsing and formatting, and consistent SQLite backups in Rust. Keep low-volume CRUD next to the existing TypeScript schemas. Moving an individual lookup across the process boundary can increase its latency. Measure end-to-end before expanding the boundary.

## Recovery

Use [offline restore](../restore.md) before the first normal launch. It recognizes the old migration ledger solely to upgrade trusted snapshots. The command stages a new SQLite file, verifies the data and refuses to replace an existing destination. Rehearse with jobs disabled to prevent duplicate deliveries. [Scheduled backups](../backups.md) need a separate copy on another disk for disaster recovery.

## Verification

Run `bun run factory` for the integrated test and `bun run test:e2e:core` for browser journeys. Use `bun run benchmark:sync` and `bun run benchmark:watchlist` with the same machine and fixtures on both revisions. Check the returned values as well as timings. The browser, auth and integration layers remain TypeScript, so each comparison measures the combined implementation.
