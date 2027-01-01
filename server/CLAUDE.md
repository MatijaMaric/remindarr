# Server guide

## Startup and persistence

- Register routes and access control in `server/index.ts`. Preserve the existing order of public, optional-auth, authenticated and admin middleware. See [route guidelines](routes/CLAUDE.md).
- Startup resolves persistent secrets, opens and migrates a single file-backed SQLite database, verifies the Rust engine, initializes the cache, migrates legacy credentials and configures Better Auth. Bootstrap a local administrator only for an empty installation with local login enabled. Switching login modes retires existing sessions and pending challenges together.
- Use the repository layer for data access. Read [migration rules](db/CLAUDE.md) before changing tables. Keep applied migrations intact.
- Use [server/native.ts](native.ts) for named Rust operations. An operation that writes related tables owns one transaction. Keep external I/O outside transactions and never hold a Bun write lock across IPC.
- The memory cache is the default. Redis is optional. Include the region, language and user identity in cache keys whenever they affect the response. Private responses and revocable share HTML must stay out of public caches.

## Requests and authentication

Validate inputs at the route boundary. Derive account identity from the authenticated session. Rate limiting uses the network peer, or a forwarded chain from explicitly trusted addresses. Test both authorized and denied access. External integrations follow the origin controls in [configuration](../docs/configuration.md).

Use the structured logger from `server/logger.ts` with a module name. Keep raw tokens, secrets, backups and private response data out of errors, telemetry and log messages.

## Jobs and shutdown

The queue is persisted in SQLite. `server/jobs/worker.ts` claims due rows, retries failed work and recovers interrupted jobs. The scheduler uses five-field cron expressions. `ENABLE_BACKGROUND_JOBS=false` pauses job processing during restores. Keep handlers idempotent and test failures between batches.

On shutdown stop accepting requests and claiming work. Drain in-flight handlers, close cache connections and flush telemetry, then shut down the native engine before closing SQLite.

## Testing

Read [test fixtures](test-utils/README.md). Run `bun run native:build` before focused tests. Pair calls to `setupTestDb()` and `teardownTestDb()`. Use an isolated cache for cached routes. Restore configuration and spies after each test. Stub identity, metadata and delivery providers.
