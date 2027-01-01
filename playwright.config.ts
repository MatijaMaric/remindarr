import { defineConfig, devices } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import {
  MOCK_OIDC_URL,
  MOCK_WEBHOOK_URL,
  E2E_DB_DIR,
  E2E_DB_PATH,
} from "./e2e/fixtures/constants";

// Playwright starts the webServer BEFORE globalSetup, so the DB directory
// must exist by the time the backend's startup validation runs. This config
// file is re-loaded in every worker process too — so we only wipe state the
// first time it loads in a given CLI invocation, guarded by an env sentinel.
const absDbDir = path.resolve(E2E_DB_DIR);
if (!process.env.__PW_E2E_DB_READY) {
  if (fs.existsSync(absDbDir)) {
    try {
      fs.rmSync(absDbDir, { recursive: true, force: true });
    } catch {
      // If a stale process still holds the SQLite file open, fall back to
      // leaving it in place — the backend is fine re-opening an existing DB.
    }
  }
  fs.mkdirSync(absDbDir, { recursive: true });
  process.env.__PW_E2E_DB_READY = "1";
} else {
  fs.mkdirSync(absDbDir, { recursive: true });
}

// Environment the backend webServer needs so OIDC + deterministic paths work.
const backendEnv: Record<string, string> = {
  // The mock server starts first so discovery is ready at backend startup.
  OIDC_ONLY: "false",
  OIDC_ISSUER_URL: MOCK_OIDC_URL,
  OIDC_CLIENT_ID: "test",
  OIDC_CLIENT_SECRET: "test-secret",
  // Derive the registered callback from BASE_URL, as in a local installation.
  OIDC_REDIRECT_URI: "",
  OIDC_ADMIN_CLAIM: "groups",
  OIDC_ADMIN_VALUE: "admins",

  // The bootstrap admin password file lives beside the test database.
  DB_PATH: E2E_DB_PATH,

  // Browser hits the Vite proxy, which forwards to the backend. BASE_URL
  // must match the frontend origin so better-auth's issued URLs (OIDC
  // redirect_uri, passkey RP ID/origin) line up.
  BASE_URL: "http://localhost:5173",
  // Use the per-install signing key beside the temporary database.
  BETTER_AUTH_SECRET: "",

  // An API key, even a placeholder, makes browse and trending call TMDB.
  // Use the local catalog and keep any developer integrations out of CI.
  ENABLE_BACKGROUND_JOBS: "false",
  SENTRY_DSN: "",
  TMDB_API_KEY: "",
  STREAMING_AVAILABILITY_API_KEY: "",
  CACHE_BACKEND: "memory",
  OUTBOUND_PRIVATE_ORIGINS: MOCK_WEBHOOK_URL,

  // Raise the auth rate-limit so high-volume flows (passkey enrol +
  // challenge + assertion + sign-out + session check) don't 429.
  AUTH_RATE_LIMIT_PER_MINUTE: "1000",

  LOG_LEVEL: "warn",
};

export default defineConfig({
  testDir: "./e2e",
  // These security regressions have dedicated configs and isolated production servers.
  testIgnore: [
    "**/fixtures/**",
    "**/*.test.ts",
    "**/share-security.spec.ts",
    "**/identity-isolation.spec.ts",
    "**/core-journey.spec.ts",
  ],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // E2E specs talk to a real backend with rate limiting and persistent
  // state, so retries cause more flake than they save. Keep retries off.
  retries: 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? "github" : "html",
  globalSetup: "./e2e/fixtures/global-setup.ts",
  globalTeardown: "./e2e/fixtures/global-teardown.ts",
  use: {
    baseURL: "http://localhost:5173",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "firefox",
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"] },
    },
  ],
  webServer: [
    {
      command: "bun run e2e/fixtures/oidc-server.ts",
      url: `${MOCK_OIDC_URL}/.well-known/openid-configuration`,
      reuseExistingServer: false,
    },
    {
      command: "bun run dev:server",
      url: "http://localhost:3000/api/health",
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: "pipe",
      stderr: "pipe",
      env: backendEnv,
    },
    {
      command: "cd frontend && bun run dev",
      url: "http://localhost:5173",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
