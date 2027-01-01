# Remindarr

Read the shared [AGENTS.md](AGENTS.md) for the source map, development commands and verification steps. The [software factory guide](docs/software-factory.md) describes how to scope work, verify a patch and benchmark changes.

## Branch naming

- Claude-authored branches: `claude/NNN-short-description` where NNN is the issue number (e.g. `claude/524-pinned-favorites`)
- Human-authored branches use `feat/`, `fix/`, or `refactor/` prefixes (e.g. `fix/498-semantic-button-chips`)
- Never create branches without a prefix — bare names like `pinned-favorites` or `notification-log` are non-standard

## Testing Rules

**Every change must include tests.** New features need unit tests. Bug fixes need regression tests.

- Test files are colocated: `foo.ts` → `foo.test.ts` in the same directory
- Use `bun:test` (built-in test runner) — no external test frameworks
- DB tests use isolated file-backed SQLite via `server/test-utils/setup.ts` (`setupTestDb()` / `teardownTestDb()`)
- Frontend tests use `@testing-library/react` with `happy-dom`
- External APIs (TMDB, OIDC, Discord) must be mocked — never make real HTTP calls in tests
- **Run `bun run check` before opening a PR** — use `bun run factory` to include the Docker lifecycle. Do not use `bun test` alone as it skips type checking and linting.
- Frontend code must pass ESLint with zero errors and zero warnings.
- Avoid `any` types in source files — use `unknown` for catch blocks and proper types elsewhere. Test files are exempt from `no-explicit-any`.

## Git hooks

The `pre-push` hook (via lefthook) runs two checks **in parallel** on every `git push`:

- **`bun run check:fast`** — formatting, toolchain validation, type checks and frontend lint
- **`bun run test:changed`** — only test files colocated with files changed vs `origin/master`

CI (`test.yml`) runs the full suite on every push and PR to `master`. The hook is a fast local filter; CI is the backstop for anything the heuristic misses.

To bypass: `git push --no-verify`
