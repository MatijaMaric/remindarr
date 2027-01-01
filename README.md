# Remindarr

Track movies and TV shows, see where they stream, and get notified when something on your watchlist becomes available. One self-hosted container serves the app, stores data in SQLite, and runs its own background jobs. Local accounts work out of the box.

**Restoring an existing installation?** Follow the [restore guide](docs/restore.md) before the first start. The importer requires an unused destination and never overwrites an existing library.

## Quick start

For a fresh installation, run these commands in the repository root with Docker and Compose 2.24.0 or later. This version supports the [optional `.env` file](https://docs.docker.com/compose/how-tos/environment-variables/set-environment-variables/#additional-information). The first build downloads dependencies.

```sh
docker compose up -d --build --wait
docker compose exec remindarr cat /app/data/admin-password.txt
```

Open [localhost:3000](http://localhost:3000) and sign in as **admin**. Change the password and remove the bootstrap file after verifying the new password. A restored instance keeps its existing users and does not create that file.

The default port is bound to the local machine. The named volume at `/app/data` holds the database, its WAL and the generated `auth-secret`. Keep that volume on a local disk, run one instance per database, and keep a separate backup. `docker compose down` retains the volume. Adding `-v` deletes it.

- **Existing catalog**. Browse, search and track saved titles, view history and use local statistics without a TMDB key. Popular falls back to recent releases. Live discovery, new metadata, people search and synchronization need a [TMDB key](https://www.themoviedb.org/settings/api). A fresh catalog starts empty.
- **Configuration**. Copy [.env.example](.env.example) to `.env`, set only the values you need and run `docker compose up -d --wait` again. See the [configuration reference](docs/configuration.md) for all settings. Use `REMINDARR_PORT` to change the host port.
- **Homelab**. The optional [Traefik and Pocket ID guide](docs/homelab.md) covers LAN routing, account linking and Pocket ID-only sign-in with `OIDC_ONLY=true`. You can also use any reverse proxy or run just the base Compose service.
- **Recovery**. See [scheduled SQLite backups](docs/backups.md) and [verified restore](docs/restore.md). Keep jobs paused with `ENABLE_BACKGROUND_JOBS=false` while checking migrated data.

![Remindarr browse page](docs/screenshot.png)

## Deploy

Use the same Compose project name and data volume when upgrading. Back up the database, configuration and authentication secret first. Build the new image, run `docker compose up -d --wait` and check `docker compose ps` and `docker compose logs --tail 50 remindarr`. The app migrates the database before accepting requests. To roll back a schema change, restore the previous snapshot into a fresh volume and use its matching image.

For a host without internet access, build on a connected machine with the same CPU architecture and save the image.

```sh
docker compose build remindarr
docker image save -o remindarr-local.tar remindarr:local
```

Transfer the archive, [docker-compose.yml](docker-compose.yml), and any overlay you use. Keep the environment file and data private. On the destination, load the image. For an existing library, complete the restore before running the last command.

```sh
docker image load -i remindarr-local.tar
docker compose up -d --no-build --pull never --wait
```

## Streaming region

Streaming services and offers use the instance's `TMDB_COUNTRY`, a two-letter code such as `HR` or `US`. Changing it requires recreating the service and running a title sync. Provider lists may stay cached for 24 hours. The country on your profile is biographical.

## Features

- **Browse and discovery** — Movies, shows and people with provider, genre and language filters, recommendations and Reels.
- **Library** — Tracking, title status, tags, owned copies, watched episodes, watch history and ratings.
- **Calendar and stats** — Release calendar, calendar subscription feeds, viewing statistics, achievements and yearly Wrapped reviews. Watchlist links and year-specific review links can be revoked separately.
- **Social** — Follow people and other users, recommend titles, and control profile/activity visibility. Private profiles hide pinned favorites and named ratings. Friends-only means mutual following. Anonymous rating totals remain public.
- **Notifications** — Discord, Telegram, ntfy, Gotify, webhooks, browser push and [Apprise](docs/configuration.md#apprise) (email, Matrix, Slack, Pushover and 100+ more), with timezone, schedule, digest and streaming-alert settings. Test delivery at the destination.
- **Integrations and data** — Plex connection/sync, JSON watchlist export/import and CSV imports. A watchlist export is not a full instance backup.
- **Authentication** — Local accounts, configurable OIDC and passkeys. External IdP/device combinations still require deployment validation ([#1173](https://github.com/MatijaMaric/remindarr/issues/1173)).
- **PWA** — Installable app with account-scoped cached pages and a durable offline queue for tracking and untracking titles. Episode updates need a connection.

## First successful setup

1. Set the instance region with `TMDB_COUNTRY` and configure the TMDB key. Your profile country does not change availability.
2. Sign in and open the resumable setup guide on Home. Choose services in **Settings → Subscriptions**.
3. Use **Browse** to find a title and **Track** it. Rate a few titles to give discovery useful input.
4. Open **Settings → Notifications**, configure and enable a destination, and check its timezone and schedule.
5. Press **Test** for that destination, inspect delivery history, and confirm the message arrived. A successful save or browser permission grant alone is not delivery verification.

The guide can be skipped and resumed on Home. It never sends a notification automatically.

## Development

Use Bun 1.4.2 and a Rust toolchain with Cargo, rustfmt and Clippy. The image builds with Rust 1.95 and includes its own SQLite library. Source builds also need a C compiler and linker for bundled SQLite.

```sh
bun install --frozen-lockfile
bun run dev
```

The Vite development server proxies the API to Bun. The server builds the native engine first. For a production-style source run, use `bun run build` then `bun run start`. Preserve the same working directory or specify an absolute `DB_PATH`. Rebuild Rust with `bun run native:build` after changing the engine. Stop the local server first on platforms that lock running executables.

### Verification

| Command                  | What it checks                                                                                     |
| ------------------------ | -------------------------------------------------------------------------------------------------- |
| `bun run check:fast`     | Toolchain, formatting, types and lint                                                              |
| `bun run check`          | Fast checks, Rust, scripts, server, frontend, evaluations, build and bundle budgets                |
| `bun run factory`        | Full checks plus an isolated Docker install, restart and restore with synthetic users              |
| `bun run test:e2e:core`  | Production UI, account isolation, offline behavior and a 500-title watchlist across three browsers |
| `bun run benchmark:sync` | Timed synthetic writes, counts and a deterministic data comparison                                 |
| `bun run storybook`      | Interactive component development                                                                  |

Install the browser engines once with `bunx playwright install chromium firefox webkit`. Use the [software factory guide](docs/software-factory.md) to divide work among agents and verify the combined result. [AGENTS.md](AGENTS.md) maps the repository and its checks.

## Stack

React, Vite and Tailwind render the browser app. Bun runs the Hono API, Better Auth, SQLite migrations, background queue and integrations. A persistent Rust engine handles catalog queries, batch writes, statistics, CSV processing and snapshots. See the [runtime decision](docs/adr/0001-local-runtime.md) for the process boundary and deployment constraints.
