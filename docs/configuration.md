# Configuration

The [standalone Compose service](../docker-compose.yml) starts with no settings. Copy [the template](../.env.example) to `.env` for overrides. Apply changes with `docker compose up -d --wait`. Configuration passed directly to the process takes effect when the server starts.

## Core

| Variable             | Default          | Description                                                                                                      |
| -------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| `REMINDARR_PORT`     | `3000`           | Compose host port, bound to loopback                                                                             |
| `BASE_URL`           | Localhost origin | Public origin including scheme and nonstandard port. Set the exact HTTPS origin behind a proxy.                  |
| `BETTER_AUTH_SECRET` | Generated        | Persistent random session signing key in `auth-secret` next to the database when unset. Keep this secret stable. |
| `PORT`               | `3000`           | HTTP port inside the process. Compose fixes this at 3000.                                                        |
| `BIND_ADDRESS`       | `127.0.0.1`      | Source run listen address. Docker sets `0.0.0.0` inside the container.                                           |
| `DB_PATH`            | `./remindarr.db` | SQLite file path. Compose uses `/app/data/remindarr.db`. Use a local disk and one instance per database.         |
| `LOG_LEVEL`          | `info`           | One of `debug`, `info`, `warn` or `error`                                                                        |
| `CORS_ORIGIN`        | _(empty)_        | Comma-separated allowed browser origins. Same-origin access needs no extra setting.                              |

## Rate limits and proxies

The server limits clients by the network peer address. Trust only explicit proxy IPs that replace or append the real client address in `X-Forwarded-For`. The server walks the chain from the trusted peer to the first untrusted IP. Leave the list empty for direct access. Rate limits use process-local counters and reset when the server restarts.

| Variable                       | Default   | Description                                 |
| ------------------------------ | --------- | ------------------------------------------- |
| `TRUSTED_PROXIES`              | _(empty)_ | Trusted Bun proxy IPs, e.g. `127.0.0.1,::1` |
| `GLOBAL_RATE_LIMIT_PER_MINUTE` | `300`     | Aggregate API requests per client           |
| `AUTH_RATE_LIMIT_PER_MINUTE`   | `20`      | Authentication requests per client          |

## TMDB

The local catalog works without a key. Configure a [TMDB API key](https://www.themoviedb.org/settings/api) to populate a new library or refresh imported data. The local database retains titles and metadata. Poster URLs can still point to external image hosts.

| Variable                  | Default   | Description                                                              |
| ------------------------- | --------- | ------------------------------------------------------------------------ |
| `TMDB_API_KEY`            | _(empty)_ | Live metadata, discovery, CSV title resolution and sync                  |
| `TMDB_COUNTRY`            | `HR`      | Primary country code for streaming availability (`US`, `GB`, `DE`, etc.) |
| `TMDB_LANGUAGE`           | `en`      | Language for titles and metadata                                         |
| `TMDB_FALLBACK_COUNTRIES` | _(empty)_ | Comma-separated fallback country codes                                   |
| `TMDB_API_TIMEOUT_MS`     | `5000`    | TMDB API request timeout in milliseconds                                 |

## Sync

Set `ENABLE_BACKGROUND_JOBS=false` before rehearsing a [restore](restore.md). This keeps scheduled and queued work paused, including notification delivery, syncs, cleanup and backups. It does not sandbox manual requests or sign-ins. Review imported jobs and notification destinations before enabling them.

Starting Remindarr with a TMDB key schedules regular syncs. It no longer scans the whole catalog for missing offers, original titles or backdrops. **Sync Titles** fetches details for recent releases. **Backfill Title Offers** looks up one title from a watchlist import.

**Send Notifications** checks for due deliveries every minute when a destination is enabled. **Recent history** shows one row when a check sends a message or fails. If any destination fails, the row shows **failed**, even when other destinations received their messages. The schedule and queue totals still include quiet checks. Older completed checks without a recorded outcome stay out of recent history. Per-destination delivery logs are unchanged.

| Variable                 | Default      | Description                            |
| ------------------------ | ------------ | -------------------------------------- |
| `ENABLE_BACKGROUND_JOBS` | `true`       | Enables the local worker and scheduler |
| `JOB_HANDLER_TIMEOUT_MS` | `300000`     | Timeout for a job attempt              |
| `SYNC_TRENDING_CRON`     | `0 5 * * *`  | Refresh trending metadata              |
| `TRENDING_TIME_WINDOW`   | `week`       | Trending window, `day` or `week`       |
| `SYNC_TITLES_CRON`       | `0 3 * * *`  | Cron schedule for title sync           |
| `SYNC_EPISODES_CRON`     | `30 3 * * *` | Cron schedule for episode sync         |

## Authentication

### OIDC

Local sign-in is enabled by default. Configure OpenID Connect through the admin UI or environment. Register `${BASE_URL}/api/auth/callback/pocketid` with the provider. Before turning on exclusive login, link existing users in **Settings → Account** and verify that an administrator can log in through the provider. See [homelab setup](homelab.md) for the exact callback, proxy and role settings.

| Variable             | Default   | Description                                                                               |
| -------------------- | --------- | ----------------------------------------------------------------------------------------- |
| `OIDC_ONLY`          | `false`   | Require Pocket ID for every interactive login. Switching this setting signs everyone out. |
| `OIDC_ISSUER_URL`    | _(empty)_ | OIDC provider issuer URL                                                                  |
| `OIDC_CLIENT_ID`     | _(empty)_ | OIDC client ID                                                                            |
| `OIDC_CLIENT_SECRET` | _(empty)_ | OIDC client secret                                                                        |
| `OIDC_REDIRECT_URI`  | _(empty)_ | OIDC callback URL                                                                         |
| `OIDC_ADMIN_CLAIM`   | _(empty)_ | JWT claim used to determine admin role                                                    |
| `OIDC_ADMIN_VALUE`   | _(empty)_ | Expected value of the admin claim                                                         |

### Passkeys (WebAuthn)

| Variable          | Default   | Description                                                   |
| ----------------- | --------- | ------------------------------------------------------------- |
| `PASSKEY_RP_ID`   | _(empty)_ | Relying Party ID — typically your domain (e.g. `example.com`) |
| `PASSKEY_RP_NAME` | _(empty)_ | Relying Party display name                                    |
| `PASSKEY_ORIGIN`  | _(empty)_ | WebAuthn origin — must match your deployment URL              |

## Notifications

### Web Push (VAPID)

Generate VAPID keys with `npx web-push generate-vapid-keys`

| Variable            | Default   | Description                                                        |
| ------------------- | --------- | ------------------------------------------------------------------ |
| `VAPID_PUBLIC_KEY`  | _(empty)_ | VAPID public key                                                   |
| `VAPID_PRIVATE_KEY` | _(empty)_ | VAPID private key                                                  |
| `VAPID_SUBJECT`     | _(empty)_ | Contact URI for the push service (e.g. `mailto:admin@example.com`) |

## Database Backups

See [backup setup and verification](backups.md). Backups require a writable local directory and an enabled worker.

| Variable        | Default     | Description                                                |
| --------------- | ----------- | ---------------------------------------------------------- |
| `BACKUP_DIR`    | _(empty)_   | Directory to store backups — backups are disabled if empty |
| `BACKUP_CRON`   | `0 2 * * *` | Cron schedule for backups                                  |
| `BACKUP_RETAIN` | `7`         | Number of backups to keep                                  |

## Deep Links (Streaming Availability API)

Enables direct "Watch on Netflix/Disney+" links. Requires a [RapidAPI](https://rapidapi.com) key with access to the Streaming Availability API.

| Variable                         | Default     | Description                      |
| -------------------------------- | ----------- | -------------------------------- |
| `STREAMING_AVAILABILITY_API_KEY` | _(empty)_   | RapidAPI key                     |
| `SYNC_DEEP_LINKS_CRON`           | `0 4 * * *` | Cron schedule for deep link sync |

## Plex

| Variable                 | Default                 | Description                       |
| ------------------------ | ----------------------- | --------------------------------- |
| `PLEX_CLIENT_ID`         | `remindarr-plex-client` | Client identity for Plex requests |
| `SYNC_PLEX_CRON`         | `0 5 * * *`             | Watched state sync                |
| `SYNC_PLEX_LIBRARY_CRON` | `0 6 * * *`             | Library sync                      |

## Outbound integration destinations

Custom webhook, ntfy, Gotify, Apprise, Plex and push-service origins must be approved by
the operator. Include the port for non-default ports and use comma-separated **exact origins**.

```dotenv
OUTBOUND_ALLOWED_ORIGINS=https://hooks.example.com,https://notify.example.com
OUTBOUND_PRIVATE_ORIGINS=http://192.168.1.20:32400,http://gotify.internal:8080
```

The first setting permits public destinations only. DNS answers containing
loopback, private, link-local or reserved addresses are rejected. The second
explicitly permits the named internal services. These settings come from the
process environment. Users cannot change these settings through the integration form.
No wildcards, paths, URL credentials or redirects are accepted. Requests time
out after 10 seconds and response bodies are limited to 8 MiB. Provider response
bodies are not returned by the notifier test API.

Standard Discord, Telegram, ntfy.sh, Plex cloud and browser push service origins
are included by the application. Existing custom integrations need an operator
allowlist entry after upgrading. Allow only origins and DNS zones you trust:
the public-address check is a DNS preflight, not connection-level DNS pinning.
Use network egress controls when untrusted DNS or compromised allowed services
are in the deployment's threat model.

## Apprise

The Apprise notifier posts to your own
[Apprise API](https://github.com/caronc/apprise-api) server, which forwards to
email, Matrix, Slack, Pushover, Signal and 100+ other services. Add the server's
origin to one of the settings above, then use either:

- a **configuration key** saved on the Apprise server (`/notify/<key>`), with
  optional **tags**: `family, admin` means either tag, `family admin` means both.
  Without tags, Apprise only notifies services that have no tag; use `all` for
  every service.
- **service URLs** (`/notify`), such as `mailto://user:password@example.com`,
  stored in Remindarr like any other notifier credential.

If Apprise reports that some services failed (HTTP 424), the delivery history
shows a failure, but that message is not retried, because a retry would notify
the working services again. The notifier stays on and sends the next one as usual.

## Offline access

After an authenticated online visit, the browser may retain the current account's
library, calendar and visited title details in IndexedDB. Access expires at the
earlier of 24 hours or the server session's expiry. The cache holds at most 100
responses, each limited to 2 million serialized characters. Logout, account
changes, rejected sessions and expiry clear private offline state.

Watchlist adds/removes are durably queued before the UI says “Queued for sync”.
Reopening the app online verifies the session before replay; requests include
the intended account ID, which the backend checks against the authenticated
account. Replay is serialized across tabs where Web Locks are available. Retries
set the desired tracked/untracked state idempotently; they are not a guarantee
of exactly one HTTP request after a crash. Queued work expires with offline
access and is deliberately discarded by logout. Episode changes require an
online connection. Browser storage must be enabled.

## Caching

| Variable                   | Default   | Description                                                |
| -------------------------- | --------- | ---------------------------------------------------------- |
| `CACHE_BACKEND`            | `memory`  | Use `memory` or `redis`                                    |
| `REDIS_URL`                | _(empty)_ | Redis connection URL (required when using `redis` backend) |
| `CACHE_MAX_MEMORY_ENTRIES` | `1000`    | Max entries in the memory cache                            |
| `CACHE_TTL_GENRES`         | `86400`   | Genre cache TTL in seconds                                 |
| `CACHE_TTL_PROVIDERS`      | `86400`   | Provider cache TTL in seconds                              |
| `CACHE_TTL_LANGUAGES`      | `86400`   | Language cache TTL in seconds                              |
| `CACHE_TTL_SEARCH`         | `300`     | Search result cache TTL in seconds                         |
| `CACHE_TTL_DETAILS`        | `86400`   | Title details cache TTL in seconds                         |
| `CACHE_TTL_BROWSE`         | `900`     | Browse cache TTL in seconds                                |
| `CACHE_TTL_FEED_ICS`       | `300`     | Calendar feed cache TTL in seconds                         |
| `CACHE_TTL_STREAMING`      | `86400`   | Streaming availability cache TTL in seconds                |
| `CACHE_TTL_TRENDING`       | `86400`   | Trending cache TTL in seconds                              |

## Observability

| Variable     | Default   | Description                   |
| ------------ | --------- | ----------------------------- |
| `SENTRY_DSN` | _(empty)_ | Sentry DSN for error tracking |

`METRICS_TOKEN` enables Bun's `/metrics` endpoint and requires the scraper to
send `Authorization: Bearer <token>`. The endpoint is disabled (404) when unset.
For upgrades from versions that logged token-bearing URLs, follow the
[telemetry token remediation steps](telemetry-token-remediation.md).
