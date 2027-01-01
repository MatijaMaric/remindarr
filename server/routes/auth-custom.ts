import { Hono } from "hono";
import { CONFIG } from "../config";
import { getSetting, isOidcConfigured } from "../db/repository";
import { logger } from "../logger";
import Sentry from "../sentry";
import type { AppEnv } from "../types";

const app = new Hono<AppEnv>();
const log = logger.child({ module: "auth-custom" });

// GET /api/auth/custom/providers
app.get("/providers", async (c) => {
  const local = !CONFIG.OIDC_ONLY;
  let oidcConfigured = false;
  try {
    oidcConfigured = await isOidcConfigured();
  } catch (err: unknown) {
    Sentry.captureException(err);
    log.error("oidc config lookup failed; serving safe defaults", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return c.json({
    local,
    passkey: local,
    signupInviteOnly: (await getSetting("signup_invite_only")) === "true",
    oidc: oidcConfigured
      ? { name: local ? "OpenID Connect" : "Pocket ID", providerId: "pocketid" }
      : null,
  });
});

export default app;
