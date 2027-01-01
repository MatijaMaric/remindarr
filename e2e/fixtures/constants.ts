/**
 * Shared constants used across e2e specs, fixtures, and playwright config.
 * The backend and browser tests need the same issuer URL before discovery.
 */
export const MOCK_OIDC_PORT = Number(process.env.E2E_MOCK_OIDC_PORT || 4321);
export const MOCK_WEBHOOK_PORT = 4322;
export const MOCK_OIDC_URL = `http://127.0.0.1:${MOCK_OIDC_PORT}`;
export const MOCK_WEBHOOK_URL = `http://127.0.0.1:${MOCK_WEBHOOK_PORT}`;

// The regular suite resets only its own directory. Independent production
// suites keep their SQLite databases in sibling directories under .e2e/.
export const E2E_DB_DIR = ".e2e/default";
export const E2E_DB_PATH = `${E2E_DB_DIR}/remindarr.sqlite`;
export const MOCK_WEBHOOK_STATE_FILE = `${E2E_DB_DIR}/webhook.json`;

export const OIDC_PROVIDER_ID = "pocketid";
export const OIDC_CALLBACK_PATH = `/api/auth/callback/${OIDC_PROVIDER_ID}`;
