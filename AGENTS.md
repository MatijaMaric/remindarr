# Remindarr contributor guide

## Start with the user outcome

Describe one reproducible example, the expected result and what must remain unchanged. Find the closest test and run it first. Read the [glossary](GLOSSARY.md) for user-facing behavior and [software factory guide](docs/software-factory.md) for parallel work, review and benchmarks.

- One checkout can serve one isolated change. When delegating, agree on file ownership, the base commit and the test for each change. Keep schema, shared contracts and lockfile edits with a single owner.
- Use synthetic users and temporary databases for tests. Keep personal snapshots, secrets, cookies, integration tokens and generated login files out of commits, cloud tasks, logs and images.
- Verify changes in the combined worktree. Record the commands, results, risks and rollback steps. A remote patch still needs local review and execution.
- Keep homelab names, credentials and network choices in private deployment settings. The base app must work without the optional proxy or identity provider.

## Source map

| Area                                                 | Start here                                                                                                               |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| HTTP routing, auth, cache and startup                | [server/index.ts](server/index.ts), [server guide](server/CLAUDE.md)                                                     |
| Route validation and authorization                   | [routes guide](server/routes/CLAUDE.md)                                                                                  |
| Schema, migrations and SQL                           | [database guide](server/db/CLAUDE.md), `drizzle/`, `server/db/repository/`                                               |
| Catalog, statistics, batch writes, CSV and snapshots | [engine protocol](native/src/main.rs), [Bun client](server/native.ts), [design decision](docs/adr/0001-local-runtime.md) |
| Jobs and notifications                               | `server/jobs/`, [notification guide](server/notifications/CLAUDE.md)                                                     |
| Browser UI and service worker                        | [frontend guide](frontend/CLAUDE.md), `frontend/src/`                                                                    |
| Browser and Docker checks                            | [browser guide](e2e/CLAUDE.md), [offline acceptance](scripts/acceptance.ts)                                              |

## Run the checks

Use Bun 1.4.2 and Rust with rustfmt and Clippy. Install the workspace once with `bun install --frozen-lockfile`. Build the engine with `bun run native:build` before focused server tests. Use `bun test ./server/routes/owned.test.ts` or run `bun test --isolate ./src/` in `frontend/`. Test Rust changes with `bun run native:check`.

Use `bun run check:fast` for feedback. Run `bun run check` before a pull request, or `bun run factory` to include the Docker lifecycle. For user journeys install the Playwright browsers and run `bun run test:e2e:core`. Isolate development and test ports. Investigate failures before changing expected outputs, budget limits or coverage.
