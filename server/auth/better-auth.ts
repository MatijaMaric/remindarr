import { AsyncLocalStorage } from "node:async_hooks";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { username } from "better-auth/plugins/username";
import { admin } from "better-auth/plugins/admin";
import { passkey as passkeyPlugin } from "@better-auth/passkey";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { canBindPocketId, checkPocketIdRequest } from "./oidc-only";
import { CONFIG } from "../config";
import {
  getOidcConfig,
  isOidcConfigured,
  updateUserAdmin,
} from "../db/repository";
import { cancelAccountDeletion } from "../db/repository/account-data";
import {
  users,
  account,
  sessions,
  verification,
  passkey as passkeyTable,
} from "../db/schema";
import { eq, and } from "drizzle-orm";
import { logger } from "../logger";
import type { Platform } from "../platform/types";
import type { DrizzleDb } from "../platform/types";

const log = logger.child({ module: "auth" });

/**
 * Derive the WebAuthn Relying Party ID from a base URL.
 * Strips the "www." prefix so the rpID is the registrable domain,
 * which is valid for both www and non-www origins per WebAuthn spec.
 */
export function getPasskeyRpId(baseUrl: string): string | undefined {
  if (!baseUrl) return undefined;
  try {
    let hostname = new URL(baseUrl).hostname;
    if (hostname.startsWith("www.")) {
      hostname = hostname.slice(4);
    }
    return hostname;
  } catch {
    return undefined;
  }
}

/**
 * Given a base URL, return an array of origins for WebAuthn validation.
 * Includes both www and non-www variants so passkeys work on either domain.
 */
export function buildPasskeyOrigins(baseUrl: string): string[] {
  const normalized = baseUrl.replace(/\/$/, "");
  if (!normalized) return [];
  try {
    const url = new URL(normalized);
    const origins = [url.origin];
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice(4);
      origins.push(url.origin);
    } else {
      url.hostname = `www.${url.hostname}`;
      origins.push(url.origin);
    }
    return origins;
  } catch {
    return [normalized];
  }
}

/** Check if OIDC claims grant admin status based on configured claim/value. */
export function checkAdminClaim(
  claims: Record<string, unknown>,
  claimName: string,
  claimValue: string,
): boolean {
  if (!claimName || !claimValue) return false;
  const value = claims[claimName];
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) {
    return value.some((v) => String(v) === claimValue);
  }
  return String(value) === claimValue;
}

export type BetterAuthInstance = ReturnType<typeof createAuth>;

// A provider's preferred username and email prefix are suggestions only.
// In particular, "admin" often already belongs to the local bootstrap account.
function oidcUsername(
  db: DrizzleDb,
  preferred: unknown,
  email?: string | null,
) {
  const raw =
    (typeof preferred === "string" && preferred.trim()) ||
    email?.split("@")[0] ||
    "member";
  const username = raw
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "_")
    .slice(0, 50);
  const taken = db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, username))
    .get();
  if (!taken && /[a-z0-9]/.test(username)) return username;
  const prefix = /[a-z0-9]/.test(username) ? username.slice(0, 41) : "member";
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

export function createAuth(
  db: DrizzleDb,
  platform: Platform,
  oidcConfig?: {
    issuerUrl: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    adminClaim: string;
    adminValue: string;
  },
) {
  const oidcOnly = CONFIG.OIDC_ONLY;
  // Only an actual OIDC sign-in can change a role. Linking a provider to an
  // existing account and failed callbacks must leave no pending role change
  // for a later password login, even when requests share a subject.
  const oidcRequest = new AsyncLocalStorage<{
    subject?: string;
    verifiedEmail?: string;
    isAdmin?: boolean;
  }>();

  function linkedSubject(userId: string, subject: string) {
    return db
      .select({ accountId: account.accountId })
      .from(account)
      .where(
        and(
          eq(account.userId, userId),
          eq(account.providerId, "pocketid"),
          eq(account.accountId, subject),
        ),
      )
      .get();
  }

  if (!oidcOnly && !CONFIG.PASSKEY_RP_ID && !CONFIG.BASE_URL) {
    log.warn(
      "Passkey RP ID will fall back to localhost — set BASE_URL or PASSKEY_RP_ID for production deploys",
    );
  }

  const plugins: BetterAuthPlugin[] = [admin()];
  if (!oidcOnly)
    plugins.push(
      username({
        minUsernameLength: 1,
        maxUsernameLength: 100,
        usernameValidator: (value) => /^[a-zA-Z0-9_.-]+$/.test(value),
      }),
      passkeyPlugin({
        rpID: CONFIG.PASSKEY_RP_ID || getPasskeyRpId(CONFIG.BASE_URL),
        rpName: CONFIG.PASSKEY_RP_NAME || "Remindarr",
        origin: CONFIG.PASSKEY_ORIGIN
          ? CONFIG.PASSKEY_ORIGIN.split(",")
              .map((o) => o.trim())
              .filter(Boolean)
          : CONFIG.BASE_URL
            ? buildPasskeyOrigins(CONFIG.BASE_URL)
            : null,
      }),
    );

  if (
    oidcConfig?.issuerUrl &&
    oidcConfig?.clientId &&
    oidcConfig?.clientSecret
  ) {
    const discoveryUrl = `${oidcConfig.issuerUrl.replace(/\/$/, "")}/.well-known/openid-configuration`;
    plugins.push(
      genericOAuth({
        config: [
          {
            // Stable provider key for existing account links and callbacks.
            // The issuer can be any compatible OpenID Connect provider.
            providerId: "pocketid",
            clientId: oidcConfig.clientId,
            clientSecret: oidcConfig.clientSecret,
            discoveryUrl,
            requireIdTokenVerification: true,
            scopes: ["openid", "profile", "email", "groups"],
            redirectURI: oidcConfig.redirectUri || undefined,
            getUserInfo: async (tokens) => {
              // Better Auth verifies the ID token against discovery metadata
              // and the authorization nonce before invoking this callback.
              if (!tokens.idToken) return null;
              let claims: Record<string, unknown>;
              try {
                const payload = tokens.idToken.split(".")[1];
                claims = JSON.parse(
                  Buffer.from(payload, "base64url").toString("utf8"),
                );
              } catch {
                return null;
              }

              // Some issuers only include groups in UserInfo. Check that the
              // profile belongs to the subject of the verified ID token.
              const discoResp = await fetch(discoveryUrl);
              const disco = (await discoResp.json()) as {
                userinfo_endpoint?: string;
              };
              if (disco.userinfo_endpoint && tokens.accessToken) {
                try {
                  const resp = await fetch(disco.userinfo_endpoint, {
                    headers: { Authorization: `Bearer ${tokens.accessToken}` },
                  });
                  if (resp.ok) {
                    const userinfo = (await resp.json()) as Record<
                      string,
                      unknown
                    >;
                    if (userinfo.sub !== claims.sub) return null;
                    if (userinfo.email && userinfo.email !== claims.email) {
                      // Verification applies to the address it came with.
                      claims.email_verified = false;
                    }
                    claims = { ...claims, ...userinfo };
                  }
                } catch {
                  // A complete, verified ID token can supply the profile.
                }
              }

              if (
                typeof claims.sub !== "string" ||
                !claims.sub ||
                typeof claims.email !== "string" ||
                !claims.email
              )
                return null;

              if (
                oidcOnly &&
                (claims.email_verified !== true ||
                  !canBindPocketId(db, claims.email, claims.sub))
              )
                return null;

              const request = oidcRequest.getStore();
              if (request) {
                request.subject = String(claims.sub);
                if (oidcOnly) request.verifiedEmail = claims.email;
                if (oidcConfig.adminClaim && oidcConfig.adminValue) {
                  request.isAdmin = checkAdminClaim(
                    claims,
                    oidcConfig.adminClaim,
                    oidcConfig.adminValue,
                  );
                }
              }

              return {
                sub: String(claims.sub),
                id: String(claims.sub),
                preferred_username: claims.preferred_username,
                name: String(
                  claims.name || claims.preferred_username || claims.sub,
                ),
                email: claims.email,
                emailVerified: claims.email_verified === true,
                image:
                  typeof claims.picture === "string"
                    ? claims.picture
                    : undefined,
              };
            },
            mapProfileToUser: (profile) => ({
              name: profile.name,
              email: profile.email || undefined,
              image: profile.image,
              username: oidcUsername(
                db,
                profile.preferred_username,
                profile.email,
              ),
            }),
          },
        ],
      }),
    );
  }

  const secret = CONFIG.BETTER_AUTH_SECRET || crypto.randomUUID();
  if (!CONFIG.BETTER_AUTH_SECRET) {
    log.warn(
      "BETTER_AUTH_SECRET not set — using random secret. Sessions will not persist across restarts.",
    );
  }

  const baseURL =
    CONFIG.BASE_URL.replace(/\/$/, "") || `http://localhost:${CONFIG.PORT}`;
  const auth = betterAuth({
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema: {
        user: users,
        session: sessions,
        account,
        verification,
        passkey: passkeyTable,
      },
    }),
    secret,
    baseURL,
    basePath: "/api/auth",
    // A cancelled IdP prompt, expired/unknown state or failed token exchange
    // redirects here. LoginPage renders `?error=`; better-auth's default is a
    // bare /api/auth/error page with no way back into the app.
    onAPIError: { errorURL: `${baseURL}/login` },
    trustedOrigins: [
      ...(CONFIG.CORS_ORIGIN
        ? CONFIG.CORS_ORIGIN.split(",")
            .map((o) => o.trim())
            .filter(Boolean)
            .flatMap(buildPasskeyOrigins)
        : []),
      ...(CONFIG.BASE_URL ? buildPasskeyOrigins(CONFIG.BASE_URL) : []),
      // Local dev: `bun run dev` serves the SPA from the Vite proxy on :5173, so the
      // browser's Origin is http://localhost:5173 — not derivable from BASE_URL (unset
      // locally). Trust it only when BASE_URL is unset; production always sets BASE_URL.
      ...(CONFIG.BASE_URL ? [] : ["http://localhost:5173"]),
    ].filter((v, i, a) => a.indexOf(v) === i),
    advanced: {
      ...(oidcOnly ? { cookiePrefix: "remindarr-pocketid" } : {}),
      ipAddress: {
        // The HTTP entry point replaces this with the resolved client address.
        ipAddressHeaders: ["x-forwarded-for"],
      },
    },
    emailAndPassword: {
      enabled: !oidcOnly,
      password: {
        hash: (password) => platform.hashPassword(password),
        verify: ({ password, hash }) => platform.verifyPassword(password, hash),
      },
    },
    user: {
      modelName: "user",
      fields: {
        name: "name",
      },
      additionalFields: {
        username: {
          type: "string",
          required: false,
          unique: true,
          fieldName: "username",
        },
      },
    },
    session: {
      modelName: "session",
      cookieCache: {
        enabled: !oidcOnly,
        maxAge: 60, // seconds — cached session lasts 60s, skipping per-request DB lookup
        // 60-second cache: role/ban changes take up to 60s to propagate to normal routes.
        // Admin routes bypass this via requireAdmin's fresh DB check.
      },
    },
    account: {
      modelName: "account",
      // Keep Better Auth's local email verification requirement. Pocket
      // ID-only deployments also check both addresses and subject ownership
      // in canBindPocketId. Other deployments require a signed-in owner.
      accountLinking: { disableImplicitLinking: !oidcOnly },
    },
    plugins,
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            // The admin user list uses these columns to decide whether to
            // offer password reset. Explicit links retain the local identity.
            const identity = oidcRequest.getStore();
            if (identity?.subject) {
              await db
                .update(users)
                .set({
                  authProvider: "oidc",
                  providerSubject: identity.subject,
                  // Better Auth lowercases new addresses. Preserve the exact
                  // verified spelling for subsequent Pocket ID-only logins.
                  ...(identity.verifiedEmail
                    ? { email: identity.verifiedEmail }
                    : {}),
                })
                .where(eq(users.id, user.id))
                .run();
            }
          },
        },
      },
      session: {
        create: {
          before: async (sess) => {
            if (!oidcOnly) return;
            const subject = oidcRequest.getStore()?.subject;
            if (!subject || !linkedSubject(sess.userId, subject)) return false;
          },
          after: async (sess) => {
            // Signing in during the deletion grace period keeps the account.
            if (await cancelAccountDeletion(sess.userId)) {
              log.info("Account deletion cancelled by sign-in", {
                userId: sess.userId,
              });
            }

            const role = oidcRequest.getStore();
            if (!role?.subject || role.isAdmin === undefined) return;
            if (linkedSubject(sess.userId, role.subject)) {
              await updateUserAdmin(sess.userId, role.isAdmin);
            }
          },
        },
      },
    },
  });

  // Better Auth 1.7 consolidated generic OAuth callbacks. Keep existing IdP
  // registrations working while operators migrate their registered URI.
  const handler = auth.handler;
  auth.handler = async (request: Request) => {
    const url = new URL(request.url);
    if (
      url.pathname === "/api/auth/oauth2/callback/pocketid" ||
      url.pathname === "/api/auth/oidc/callback"
    ) {
      url.pathname = "/api/auth/callback/pocketid";
      request = new Request(url, request);
    }
    if (oidcOnly) {
      const rejection = await checkPocketIdRequest(
        request,
        url.pathname,
        async () =>
          (await auth.$context).socialProviders.some(
            (provider) =>
              provider.id === "pocketid" &&
              !!provider.issuer &&
              provider.issuer.replace(/\/$/, "") ===
                oidcConfig?.issuerUrl.replace(/\/$/, ""),
          ),
      );
      if (rejection) return rejection;
    }
    return oidcConfig
      ? oidcRequest.run({}, () => handler(request))
      : handler(request);
  };
  return auth;
}

/**
 * Create auth instance with OIDC config resolved from DB/env.
 * Used by entry points that need async OIDC config resolution.
 */
export async function createAuthWithOidc(db: DrizzleDb, platform: Platform) {
  let oidcConfig: Parameters<typeof createAuth>[2] | undefined;

  if (await isOidcConfigured()) {
    const config = await getOidcConfig();
    oidcConfig = {
      issuerUrl: config.issuerUrl,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      redirectUri: config.redirectUri,
      adminClaim: config.adminClaim,
      adminValue: config.adminValue,
    };
  }

  return createAuth(db, platform, oidcConfig);
}
