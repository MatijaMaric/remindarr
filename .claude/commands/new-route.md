Scaffold a new Hono route with zod validation and colocated tests.

**Canonical reference**: `server/routes/CLAUDE.md` — validation pattern and test block requirements.

**Usage**: `/new-route <name>`

Example: `/new-route watchlist-export`

**What to generate:**

1. **`server/routes/<name>.ts`** — typed Hono app with:
   - Import of `zValidator` from `server/lib/validator.ts`
   - A schema defined at the top (or delegate to `<name>-schemas.ts` if the surface is large)
   - At least one placeholder route handler (`GET /api/<name>` returning `{ ok: true }`)
   - Auth middleware composing pattern from CLAUDE.md: `requireAuth` or `optionalAuth` as appropriate

2. **`server/routes/<name>-schemas.ts`** (optional, for large surfaces) — exports named zod schemas

3. **`server/routes/<name>.test.ts`** — colocated test with:
   - `setupTestDb` / `teardownTestDb` from `server/test-utils/setup.ts`
   - A `describe("validation", ...)` block with at least one rejection case (`res.status === 400`, `body.issues` is array)
   - A happy-path case (`res.status === 200`) using the smallest realistic body
   - Auth fixtures from `server/test-utils/auth.ts`

4. Import the router in `server/index.ts` and register it with `app.route("/api/<name>", <name>Route)`. Test that the mounted path reaches the handler.

**After generating:** run `bun run check` and report pass/fail. If it fails, fix before reporting done.
