import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CONFIG } from "./config";
import { logger } from "./logger";

const log = logger.child({ module: "startup" });

function mask(value: string): string {
  return value ? "(set)" : "(not set)";
}

function dataFile(dbPath: string, name: string) {
  return path.join(path.dirname(path.resolve(dbPath)), name);
}

/** Reuse the local signing key across restarts without requiring an env file. */
export function loadAuthSecret(dbPath: string): string {
  if (dbPath === ":memory:") return randomBytes(32).toString("hex");

  const file = dataFile(dbPath, "auth-secret");
  const generated = randomBytes(32).toString("hex");
  try {
    fs.writeFileSync(file, generated, { flag: "wx", mode: 0o600, flush: true });
    return generated;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  // Another process may have just acquired exclusive creation. Wait briefly
  // for its write, then fail closed on truncated keys instead of rotating them.
  let stat = fs.lstatSync(file);
  for (let i = 0; i < 10 && stat.isFile() && stat.size < 64; i++) {
    Bun.sleepSync(10);
    stat = fs.lstatSync(file);
  }
  if (!stat.isFile() || stat.size > 66) {
    throw new Error(`Invalid auth secret file at ${file}`);
  }
  const value = fs.readFileSync(file, "utf8").trim();
  if (!/^[\da-f]{64}$/.test(value)) {
    throw new Error(
      `Invalid auth secret file at ${file}. Restore it or set BETTER_AUTH_SECRET.`,
    );
  }
  return value;
}

/** Create the file before the account, so write failures cannot lock out the owner. */
export function writeAdminPassword(dbPath: string, password: string): string {
  const file = dataFile(dbPath, "admin-password.txt");
  try {
    fs.writeFileSync(
      file,
      `Default admin password: ${password}\nChange it after first login, then delete this file.\n`,
      {
        mode: 0o600,
        flag: "wx",
        flush: false,
      },
    );
  } catch {
    throw new Error(
      `Cannot create ${file}. Check directory permissions or move the existing password file aside before initializing a new instance.`,
    );
  }
  return file;
}

function checkDbWritable(dbPath: string): void {
  if (dbPath === ":memory:") return;
  const dir = path.dirname(path.resolve(dbPath));
  try {
    fs.accessSync(dir, fs.constants.W_OK);
  } catch {
    log.error("DB directory is not writable — database writes will fail", {
      dbPath,
      dir,
    });
    process.exit(1);
  }
}

function logActiveConfig(): void {
  log.info("Active configuration", {
    PORT: CONFIG.PORT,
    BIND_ADDRESS: CONFIG.BIND_ADDRESS,
    LOG_LEVEL: CONFIG.LOG_LEVEL,
    DB_PATH: CONFIG.DB_PATH,
    TMDB_API_KEY: mask(CONFIG.TMDB_API_KEY),
    TMDB_BASE_URL: CONFIG.TMDB_BASE_URL,
    TMDB_API_TIMEOUT_MS: CONFIG.TMDB_API_TIMEOUT_MS,
    COUNTRY: CONFIG.COUNTRY,
    FALLBACK_COUNTRIES: CONFIG.FALLBACK_COUNTRIES,
    LANGUAGE: CONFIG.LANGUAGE,
    ENABLE_BACKGROUND_JOBS: CONFIG.ENABLE_BACKGROUND_JOBS,
    SYNC_TITLES_CRON: CONFIG.SYNC_TITLES_CRON,
    SYNC_EPISODES_CRON: CONFIG.SYNC_EPISODES_CRON,
    BETTER_AUTH_SECRET: mask(CONFIG.BETTER_AUTH_SECRET),
    OIDC_ISSUER_URL: CONFIG.OIDC_ISSUER_URL || "(not set)",
    OIDC_CLIENT_ID: mask(CONFIG.OIDC_CLIENT_ID),
    OIDC_CLIENT_SECRET: mask(CONFIG.OIDC_CLIENT_SECRET),
    OIDC_REDIRECT_URI: CONFIG.OIDC_REDIRECT_URI || "(not set)",
    CORS_ORIGIN: CONFIG.CORS_ORIGIN || "(not set)",
    VAPID_PUBLIC_KEY: mask(CONFIG.VAPID_PUBLIC_KEY),
    VAPID_PRIVATE_KEY: mask(CONFIG.VAPID_PRIVATE_KEY),
    VAPID_SUBJECT: CONFIG.VAPID_SUBJECT || "(not set)",
    SENTRY_DSN: CONFIG.SENTRY_DSN ? "(set)" : "(not set)",
  });
}

export function validateStartup(): void {
  if (!CONFIG.TMDB_API_KEY) {
    log.warn(
      "TMDB_API_KEY is not set. Stored titles remain available. Configure a key to enable discovery and title sync.",
    );
  }

  checkDbWritable(CONFIG.DB_PATH);
  CONFIG.BETTER_AUTH_SECRET ||= loadAuthSecret(CONFIG.DB_PATH);
  logActiveConfig();
}
