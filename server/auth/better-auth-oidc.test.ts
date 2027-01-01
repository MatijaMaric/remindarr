import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import { makeParsedTitle } from "../test-utils/fixtures";
import { eq } from "drizzle-orm";
import { withConfigGuard } from "../test-utils/config";
import { CONFIG } from "../config";
import { createAuth, checkAdminClaim } from "./better-auth";
import { getDb } from "../db/schema";
import { users, account } from "../db/schema";
import {
  createOidcState,
  consumeOidcState,
  createUser,
  getTrackedTitleIds,
  trackTitle,
  upsertTitles,
} from "../db/repository";
import type { Platform } from "../platform/types";
import { generateKeyPair, exportJWK, SignJWT } from "jose";

const signingKey = generateKeyPair("RS256", { extractable: true });
let authorizationNonce: string | undefined;

const platform: Platform = {
  hashPassword: async (password: string) => Bun.password.hash(password),
  verifyPassword: async (password: string, hash: string) =>
    Bun.password.verify(password, hash),
};

const MOCK_ISSUER = "https://auth.example.com";
const MOCK_CLIENT_ID = "test-client-id";
const MOCK_CLIENT_SECRET = "test-client-secret";

const MOCK_DISCOVERY = {
  issuer: MOCK_ISSUER,
  authorization_endpoint: `${MOCK_ISSUER}/authorize`,
  token_endpoint: `${MOCK_ISSUER}/token`,
  userinfo_endpoint: `${MOCK_ISSUER}/userinfo`,
  jwks_uri: `${MOCK_ISSUER}/.well-known/jwks`,
  response_types_supported: ["code"],
  subject_types_supported: ["public"],
  id_token_signing_alg_values_supported: ["RS256"],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Sign disposable IdP claims so the real issuer, audience and nonce checks run. */
async function makeIdToken(
  claims: Record<string, unknown>,
  expired = false,
): Promise<string> {
  return new SignJWT({ ...claims, nonce: authorizationNonce })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(MOCK_ISSUER)
    .setAudience(MOCK_CLIENT_ID)
    .setIssuedAt()
    .setExpirationTime(expired ? "-5m" : "5m")
    .sign((await signingKey).privateKey);
}

/** Build a standard mock fetch handler for the OIDC provider. */
function makeMockFetch(
  userinfoClaims: Record<string, unknown>,
  opts?: {
    tokenStatus?: number;
    userinfoStatus?: number;
    idTokenClaims?: Record<string, unknown>;
    expiredToken?: boolean;
  },
) {
  return async (
    input: RequestInfo | URL,
    _init?: RequestInit,
  ): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === MOCK_DISCOVERY.jwks_uri) {
      return jsonResponse({
        keys: [
          {
            ...(await exportJWK((await signingKey).publicKey)),
            kid: "test-key",
            alg: "RS256",
            use: "sig",
          },
        ],
      });
    }

    if (url.includes(".well-known/openid-configuration")) {
      return jsonResponse(MOCK_DISCOVERY);
    }

    if (url === MOCK_DISCOVERY.token_endpoint) {
      const status = opts?.tokenStatus ?? 200;
      if (status !== 200) {
        return jsonResponse(
          { error: "invalid_grant", error_description: "Code expired" },
          status,
        );
      }
      const idToken = await makeIdToken(
        opts?.idTokenClaims ?? userinfoClaims,
        opts?.expiredToken,
      );
      return jsonResponse({
        access_token: "mock-access-token",
        token_type: "Bearer",
        id_token: idToken,
        expires_in: 3600,
      });
    }

    if (url === MOCK_DISCOVERY.userinfo_endpoint) {
      const status = opts?.userinfoStatus ?? 200;
      if (status !== 200) {
        return new Response("Unauthorized", { status });
      }
      return jsonResponse(userinfoClaims);
    }

    throw new Error(`Unexpected fetch call: ${url}`);
  };
}

// ─── checkAdminClaim unit tests ───────────────────────────────────────────────

describe("checkAdminClaim", () => {
  test("returns true when scalar claim matches", () => {
    expect(checkAdminClaim({ role: "admin" }, "role", "admin")).toBe(true);
  });

  test("returns false when scalar claim does not match", () => {
    expect(checkAdminClaim({ role: "user" }, "role", "admin")).toBe(false);
  });

  test("returns true when array claim contains the value", () => {
    expect(
      checkAdminClaim({ groups: ["users", "admins"] }, "groups", "admins"),
    ).toBe(true);
  });

  test("returns false when array claim does not contain the value", () => {
    expect(
      checkAdminClaim({ groups: ["users", "viewers"] }, "groups", "admins"),
    ).toBe(false);
  });

  test("returns false when array claim is empty", () => {
    expect(checkAdminClaim({ groups: [] }, "groups", "admins")).toBe(false);
  });

  test("returns false when claim key is missing", () => {
    expect(checkAdminClaim({}, "role", "admin")).toBe(false);
  });

  test("returns false when claim value is null", () => {
    expect(checkAdminClaim({ role: null }, "role", "admin")).toBe(false);
  });

  test("returns false when claim value is undefined", () => {
    expect(checkAdminClaim({ role: undefined }, "role", "admin")).toBe(false);
  });

  test("returns false when claimName is empty string", () => {
    expect(checkAdminClaim({ role: "admin" }, "", "admin")).toBe(false);
  });

  test("returns false when claimValue is empty string", () => {
    expect(checkAdminClaim({ role: "admin" }, "role", "")).toBe(false);
  });

  test("coerces numeric scalar to string for comparison", () => {
    expect(checkAdminClaim({ level: 1 }, "level", "1")).toBe(true);
  });

  test("coerces numeric array element to string for comparison", () => {
    expect(checkAdminClaim({ levels: [1, 2, 3] }, "levels", "2")).toBe(true);
  });

  test("returns false when numeric value does not match string", () => {
    expect(checkAdminClaim({ level: 1 }, "level", "2")).toBe(false);
  });

  test("is case-sensitive", () => {
    expect(checkAdminClaim({ role: "Admin" }, "role", "admin")).toBe(false);
    expect(checkAdminClaim({ role: "admin" }, "role", "Admin")).toBe(false);
  });
});

// ─── OIDC state management (DB layer) ────────────────────────────────────────

describe("OIDC state management", () => {
  beforeEach(() => setupTestDb());
  afterEach(() => teardownTestDb());

  test("createOidcState stores state in DB", async () => {
    await createOidcState("test-state-abc");
    // consumeOidcState returns true if the state exists and is not expired
    const valid = await consumeOidcState("test-state-abc");
    expect(valid).toBe(true);
  });

  test("consumeOidcState removes the state after consumption", async () => {
    await createOidcState("one-time-state");
    const first = await consumeOidcState("one-time-state");
    const second = await consumeOidcState("one-time-state");
    expect(first).toBe(true);
    expect(second).toBe(false); // already consumed
  });

  test("consumeOidcState returns false for unknown state", async () => {
    const valid = await consumeOidcState("nonexistent-state");
    expect(valid).toBe(false);
  });
});

// ─── OIDC authorization redirect flow ────────────────────────────────────────

describe("OIDC authorize endpoint", () => {
  withConfigGuard();
  let fetchSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    setupTestDb();
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: RequestInfo | URL,
    ) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes(".well-known/openid-configuration")) {
        return jsonResponse(MOCK_DISCOVERY);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch);
  });

  afterEach(() => {
    fetchSpy?.mockRestore();
    teardownTestDb();
  });

  function makeAuth(extra?: { adminClaim?: string; adminValue?: string }) {
    return createAuth(getDb(), platform, {
      issuerUrl: MOCK_ISSUER,
      clientId: MOCK_CLIENT_ID,
      clientSecret: MOCK_CLIENT_SECRET,
      redirectUri: "",
      adminClaim: extra?.adminClaim ?? "",
      adminValue: extra?.adminValue ?? "",
    });
  }

  test("POST /api/auth/sign-in/social redirects to OIDC provider", async () => {
    const auth = makeAuth();

    const res = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "pocketid",
          callbackURL: "http://localhost:3000/",
        }),
      }),
    );

    // better-auth returns 302 redirect or 200 with { url } in body
    expect([200, 302]).toContain(res.status);

    let authUrl: URL;
    if (res.status === 302) {
      const location = res.headers.get("location") ?? "";
      expect(location).toBeTruthy();
      authUrl = new URL(location);
    } else {
      const body = (await res.json()) as { url?: string };
      expect(body.url).toBeTruthy();
      authUrl = new URL(body.url!);
    }

    expect(authUrl.href).toContain(MOCK_ISSUER);
  });

  test("authorization URL includes required OAuth parameters", async () => {
    const auth = makeAuth();

    const res = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "pocketid",
          callbackURL: "http://localhost:3000/",
        }),
      }),
    );

    let authUrl: URL;
    if (res.status === 302) {
      authUrl = new URL(res.headers.get("location") ?? "");
    } else {
      const body = (await res.json()) as { url?: string };
      authUrl = new URL(body.url!);
    }

    expect(authUrl.searchParams.get("client_id")).toBe(MOCK_CLIENT_ID);
    expect(authUrl.searchParams.get("state")).toBeTruthy();
    expect(authUrl.searchParams.get("response_type")).toBe("code");
  });

  test("uses the external HTTPS callback and secure cookies behind a local proxy", async () => {
    const external = "https://watch.example.com";
    CONFIG.BASE_URL = `${external}/`;
    const auth = makeAuth();
    const res = await auth.handler(
      new Request("http://remindarr:3000/api/auth/sign-in/social", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: external },
        body: JSON.stringify({ provider: "pocketid", callbackURL: "/" }),
      }),
    );

    expect(res.status).toBe(200);
    const authUrl = new URL((await res.json()).url);
    expect(authUrl.origin).toBe(MOCK_ISSUER);
    expect(authUrl.searchParams.get("redirect_uri")).toBe(
      `${external}/api/auth/callback/pocketid`,
    );
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("nonce")).toBeTruthy();
    expect(authUrl.searchParams.get("scope")?.split(" ")).toEqual(
      expect.arrayContaining(["openid", "profile", "email", "groups"]),
    );
    expect(
      res.headers.getSetCookie().some((cookie) => /; Secure/i.test(cookie)),
    ).toBe(true);
  });

  test("authorization URL includes openid scope", async () => {
    const auth = makeAuth();

    const res = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "pocketid",
          callbackURL: "http://localhost:3000/",
        }),
      }),
    );

    let authUrl: URL;
    if (res.status === 302) {
      authUrl = new URL(res.headers.get("location") ?? "");
    } else {
      const body = (await res.json()) as { url?: string };
      authUrl = new URL(body.url!);
    }

    const scope = authUrl.searchParams.get("scope") ?? "";
    expect(scope).toContain("openid");
  });

  test("returns error for unknown provider ID", async () => {
    const auth = makeAuth();

    const res = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "nonexistent-provider",
          callbackURL: "http://localhost:3000/",
        }),
      }),
    );

    expect(res.status).not.toBe(200);
  });

  test("OIDC plugin is not added when issuerUrl is empty", () => {
    // createAuth without OIDC config should not register the genericOAuth plugin
    const auth = createAuth(getDb(), platform);
    expect(auth).toBeDefined();
    // No error thrown — auth instance is valid without OIDC
  });

  test("Pocket ID only rejects all alternative sign-in, signup, reset and enrollment endpoints", async () => {
    CONFIG.OIDC_ONLY = true;
    const auth = makeAuth();
    for (const [method, path] of [
      ["POST", "sign-up/email"],
      ["POST", "sign-in/email"],
      ["POST", "sign-in/username"],
      ["POST", "request-password-reset"],
      ["GET", "reset-password/test-token"],
      ["POST", "reset-password"],
      ["POST", "change-password"],
      ["POST", "set-password"],
      ["POST", "change-email"],
      ["POST", "link-social"],
      ["POST", "unlink-account"],
      ["POST", "admin/set-user-password"],
      ["POST", "admin/impersonate-user"],
      ["POST", "admin/create-user"],
      ["GET", "passkey/generate-authenticate-options"],
      ["GET", "passkey/generate-register-options"],
      ["POST", "passkey/verify-registration"],
      ["POST", "passkey/verify-authentication"],
      ["GET", "callback/another-provider"],
      ["POST", "sign-in/oauth2"],
    ]) {
      const result = await auth.handler(
        new Request(`http://localhost:3000/api/auth/${path}`, { method }),
      );
      expect(result.status, path).toBe(403);
    }

    for (const body of [
      { provider: "another-provider" },
      { provider: "pocketid", idToken: { token: "unused" } },
      { provider: "pocketid", additionalData: { role: "admin" } },
    ]) {
      const result = await auth.handler(
        new Request("http://localhost:3000/api/auth/sign-in/social", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      expect(result.status).toBe(403);
    }
    expect(await getDb().select().from(users).all()).toHaveLength(0);
  });

  test("missing or unavailable Pocket ID cannot re-enable another sign-in method", async () => {
    CONFIG.OIDC_ONLY = true;
    fetchSpy.mockImplementation(
      async () => new Response(null, { status: 503 }),
    );
    for (const auth of [createAuth(getDb(), platform), makeAuth()]) {
      const social = await auth.handler(
        new Request("http://localhost:3000/api/auth/sign-in/social", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: "pocketid", callbackURL: "/" }),
        }),
      );
      expect(social.status).toBe(503);
      expect(await social.json()).toEqual({
        error: "Pocket ID is unavailable",
      });
      for (const path of [
        "callback/pocketid",
        "oauth2/callback/pocketid",
        "oidc/callback",
      ]) {
        expect(
          (
            await auth.handler(
              new Request(`http://localhost:3000/api/auth/${path}`),
            )
          ).status,
        ).toBe(503);
      }
      const local = await auth.handler(
        new Request("http://localhost:3000/api/auth/sign-in/username", {
          method: "POST",
        }),
      );
      expect(local.status).toBe(403);
      const session = await auth.handler(
        new Request("http://localhost:3000/api/auth/get-session"),
      );
      expect(await session.json()).toBeNull();
    }
  });
});

// ─── OIDC callback flow ───────────────────────────────────────────────────────

describe("OIDC callback flow", () => {
  withConfigGuard();
  let fetchSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    setupTestDb();
    fetchSpy = spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    fetchSpy?.mockRestore();
    teardownTestDb();
  });

  function makeAuth(opts?: { adminClaim?: string; adminValue?: string }) {
    return createAuth(getDb(), platform, {
      issuerUrl: MOCK_ISSUER,
      clientId: MOCK_CLIENT_ID,
      clientSecret: MOCK_CLIENT_SECRET,
      redirectUri: "",
      adminClaim: opts?.adminClaim ?? "",
      adminValue: opts?.adminValue ?? "",
    });
  }

  /**
   * Runs the full authorize → callback flow.
   * Returns the callback response and the auth instance.
   */
  async function runOidcFlow(
    userinfoClaims: Record<string, unknown>,
    opts?: {
      adminClaim?: string;
      adminValue?: string;
      tokenStatus?: number;
      userinfoStatus?: number;
      idTokenClaims?: Record<string, unknown>;
      callbackPath?: string;
      expiredToken?: boolean;
      auth?: ReturnType<typeof makeAuth>;
      linkCookie?: string;
    },
  ): Promise<{ callbackRes: Response }> {
    fetchSpy.mockImplementation(
      makeMockFetch(userinfoClaims, {
        tokenStatus: opts?.tokenStatus,
        userinfoStatus: opts?.userinfoStatus,
        idTokenClaims: opts?.idTokenClaims,
        expiredToken: opts?.expiredToken,
      }),
    );

    const auth =
      opts?.auth ??
      makeAuth({
        adminClaim: opts?.adminClaim,
        adminValue: opts?.adminValue,
      });

    // Step 1: initiate the OAuth flow to obtain a valid state
    const linking = !!opts?.linkCookie;
    const authorizeRes = await auth.handler(
      new Request(
        `http://localhost:3000/api/auth/${linking ? "link-social" : "sign-in/social"}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(opts?.linkCookie
              ? { Cookie: opts.linkCookie, Origin: "http://localhost:3000" }
              : {}),
          },
          body: JSON.stringify({
            provider: "pocketid",
            callbackURL: linking
              ? "/settings?tab=account"
              : "http://localhost:3000/",
            ...(linking
              ? { errorCallbackURL: "/settings?tab=account&linkError=1" }
              : {}),
          }),
        },
      ),
    );
    expect([200, 302]).toContain(authorizeRes.status);

    let state: string;
    if (authorizeRes.status === 302) {
      const location = authorizeRes.headers.get("location") ?? "";
      state = new URL(location).searchParams.get("state") ?? "";
      authorizationNonce =
        new URL(location).searchParams.get("nonce") ?? undefined;
    } else {
      const body = (await authorizeRes.json()) as { url?: string };
      state = new URL(body.url!).searchParams.get("state") ?? "";
      authorizationNonce =
        new URL(body.url!).searchParams.get("nonce") ?? undefined;
    }
    expect(state).toBeTruthy();

    // Forward cookies from authorize response to callback request
    const setCookies = authorizeRes.headers.getSetCookie?.() ?? [];
    const cookieHeader = [
      opts?.linkCookie,
      ...setCookies.map((c) => c.split(";")[0]),
    ]
      .filter(Boolean)
      .join("; ");

    // Step 2: simulate the provider redirecting back with code + state
    const callbackRes = await auth.handler(
      new Request(
        `http://localhost:3000/api/auth/${opts?.callbackPath ?? "callback/pocketid"}?code=test-auth-code&state=${state}`,
        {
          method: "GET",
          headers: cookieHeader ? { Cookie: cookieHeader } : {},
        },
      ),
    );

    return { callbackRes };
  }

  test("successful callback creates a new user in the database", async () => {
    await runOidcFlow({
      sub: "oidc-user-001",
      name: "Alice OIDC",
      email: "alice@example.com",
      email_verified: true,
    });

    const db = getDb();
    const allUsers = await db.select().from(users).all();
    expect(allUsers.some((u) => u.name === "Alice OIDC")).toBe(true);
  });

  describe("Pocket ID only", () => {
    const member = {
      sub: "member-subject",
      email: "restored@example.com",
      email_verified: true,
      preferred_username: "different.provider.name",
      name: "Provider profile",
    };
    beforeEach(() => {
      CONFIG.OIDC_ONLY = true;
    });

    async function restoreLocal(
      username = "restored",
      admin = true,
      verified = true,
    ) {
      const userId = await createUser(
        username,
        "disabled-password-hash",
        "Restored",
        "local",
        undefined,
        admin,
      );
      await getDb()
        .update(users)
        .set({ email: member.email, emailVerified: verified })
        .where(eq(users.id, userId))
        .run();
      return userId;
    }

    test.each([
      "callback/pocketid",
      "oauth2/callback/pocketid",
      "oidc/callback",
    ])(
      "preserves the matching restored user, library and admin rights via %s",
      async (callbackPath) => {
        const userId = await restoreLocal();
        await upsertTitles([
          makeParsedTitle({ id: "movie-1", title: "Test title" }),
        ]);
        await trackTitle("movie-1", userId);
        fetchSpy.mockImplementation(makeMockFetch(member));
        const auth = makeAuth();
        const { callbackRes } = await runOidcFlow(member, {
          auth,
          callbackPath,
        });
        expect(callbackRes.headers.get("location")).not.toContain("error=");
        const cookie = callbackRes.headers
          .getSetCookie()
          .map((c) => c.split(";")[0])
          .join("; ");
        expect(cookie.includes("remindarr-pocketid.session_token=")).toBe(true);
        const call = (path: string, method = "GET") =>
          auth.handler(
            new Request(`http://localhost:3000/api/auth/${path}`, {
              method,
              headers: { Cookie: cookie, Origin: "http://localhost:3000" },
            }),
          );
        const session = await (await call("get-session")).json();
        expect(session.user.id).toBe(userId);
        expect(session.user.username).toBe("restored");
        expect(session.user.role).toBe("admin");
        expect(await getTrackedTitleIds(session.user.id)).toEqual(
          new Set(["movie-1"]),
        );
        const accounts = await (await call("list-accounts")).json();
        expect(
          accounts
            .map((item: { providerId: string }) => item.providerId)
            .sort(),
        ).toEqual(["credential", "pocketid"]);
        expect((await call("passkey/generate-register-options")).status).toBe(
          403,
        );
        expect((await call("sign-out", "POST")).status).toBe(200);
        expect(await (await call("get-session")).json()).toBeNull();
        expect(await getDb().select().from(users).all()).toHaveLength(1);
      },
    );

    test("only explicit group mapping overrides the restored admin role", async () => {
      const id = await restoreLocal();
      const mapping = { adminClaim: "groups", adminValue: "admins" };
      await runOidcFlow({ ...member, groups: [] }, mapping);
      expect(await getDb().select().from(users).get()).toMatchObject({
        id,
        role: "user",
        isAdmin: 0,
      });
      await runOidcFlow({ ...member, groups: ["admins"] }, mapping);
      expect(await getDb().select().from(users).get()).toMatchObject({
        id,
        role: "admin",
        isAdmin: 1,
      });
    });

    test("preserves an explicitly migrated username and Better Auth role on subject login", async () => {
      const id = await createUser(
        "renamed-member",
        null,
        "Migrated",
        "oidc",
        member.sub,
        true,
      );
      await getDb()
        .update(users)
        .set({ email: member.email, emailVerified: true, isAdmin: 0 })
        .where(eq(users.id, id))
        .run();
      const { callbackRes } = await runOidcFlow(member);
      expect(callbackRes.headers.get("location")).not.toContain("error=");
      const rows = await getDb().select().from(users).all();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id,
        username: "renamed-member",
        role: "admin",
      });
      expect(await getDb().select().from(account).all()).toHaveLength(1);
    });

    test("new Pocket ID members can return with the exact same mixed-case email", async () => {
      const profile = { ...member, email: "NewMember@example.com" };
      for (let i = 0; i < 2; i++) {
        const { callbackRes } = await runOidcFlow(profile);
        expect(callbackRes.headers.get("location")).not.toContain("error=");
      }
      const rows = await getDb().select().from(users).all();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.email).toBe(profile.email);
    });

    test.each([true, false])(
      "cannot bind a verified provider to an unverified local email (admin=%s)",
      async (admin) => {
        const id = await restoreLocal("restored", admin, false);
        const { callbackRes } = await runOidcFlow(
          {
            ...member,
            preferred_username: "restored",
            groups: ["admins"],
          },
          { adminClaim: "groups", adminValue: "admins" },
        );
        expect(callbackRes.headers.get("location")).toContain("error=");
        expect(
          callbackRes.headers
            .getSetCookie()
            .some((cookie) => cookie.includes("session_token=")),
        ).toBe(false);
        const rows = await getDb().select().from(users).all();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          id,
          username: "restored",
          emailVerified: false,
          role: admin ? "admin" : "user",
        });
        const providers = await getDb()
          .select({ id: account.providerId })
          .from(account)
          .all();
        expect(providers).toEqual([{ id: "credential" }]);
      },
    );

    test("does not adopt a local account on a case-insensitive email match alone", async () => {
      await restoreLocal();
      const { callbackRes } = await runOidcFlow({
        ...member,
        email: "Restored@example.com",
      });
      expect(callbackRes.headers.get("location")).toContain("error=");
      expect(await getDb().select().from(account).all()).toHaveLength(1);
    });

    test("refuses unverified, ambiguous or competing identities without changing a local account", async () => {
      const id = await restoreLocal();
      for (const email_verified of [false, undefined, "true"]) {
        const { callbackRes } = await runOidcFlow({
          ...member,
          email_verified,
        });
        expect(callbackRes.headers.get("location")).toContain("error=");
      }
      expect(await getDb().select().from(account).all()).toHaveLength(1);
      await runOidcFlow(member);
      const replaced = await runOidcFlow({
        ...member,
        sub: "different-subject",
      });
      expect(replaced.callbackRes.headers.get("location")).toContain("error=");
      expect(await getDb().select().from(account).all()).toHaveLength(2);
      expect(await getDb().select().from(users).get()).toMatchObject({
        id,
        role: "admin",
      });

      await restoreLocal("duplicate", false);
      const ambiguous = await runOidcFlow(member);
      expect(ambiguous.callbackRes.headers.get("location")).toContain("error=");
      expect(await getDb().select().from(account).all()).toHaveLength(3);
    });

    test("registers a distinct non-admin for a verified email with a taken username", async () => {
      const originalId = await restoreLocal();
      const { callbackRes } = await runOidcFlow({
        ...member,
        email: "another@example.com",
        preferred_username: "restored",
      });
      expect(callbackRes.headers.get("location")).not.toContain("error=");
      const rows = await getDb().select().from(users).all();
      expect(rows).toHaveLength(2);
      const created = rows.find((row) => row.id !== originalId);
      expect(created?.username).toMatch(/^restored-[a-z0-9]{8}$/);
      expect(created?.role).toBe("user");
      expect(created?.authProvider).toBe("oidc");
    });
  });

  test("accepts groups provided only by UserInfo for the same subject", async () => {
    await runOidcFlow(
      { sub: "member", groups: ["admins"] },
      {
        idTokenClaims: {
          sub: "member",
          name: "Željka",
          email: "member@example.com",
        },
        adminClaim: "groups",
        adminValue: "admins",
      },
    );
    expect(await getDb().select().from(users).get()).toMatchObject({
      name: "Željka",
      role: "admin",
    });
  });

  test("declines a UserInfo profile for a different subject", async () => {
    const { callbackRes } = await runOidcFlow(
      {
        sub: "another-member",
        email: "another@example.com",
        groups: ["admins"],
      },
      {
        idTokenClaims: { sub: "member", email: "member@example.com" },
        adminClaim: "groups",
        adminValue: "admins",
      },
    );
    expect(callbackRes.headers.get("location")).toContain("error=");
    expect(await getDb().select().from(users).all()).toHaveLength(0);
  });

  test("a new OIDC user can sign in when the bootstrap admin owns the email prefix", async () => {
    const adminId = await createUser(
      "admin",
      "local-hash",
      "Admin",
      "local",
      undefined,
      true,
    );
    const { callbackRes } = await runOidcFlow({
      sub: "new-member",
      email: "admin@example.com",
      name: "Member",
      preferred_username: "member",
      email_verified: true,
    });
    expect(callbackRes.headers.get("location")).not.toContain("error=");
    const members = await getDb().select().from(users).all();
    expect(members).toHaveLength(2);
    expect(members.find((u) => u.id === adminId)?.role).toBe("admin");
    const member = members.find((u) => u.id !== adminId);
    expect(member?.username).toBe("member");
    expect(member?.role).toBe("user");
    expect(member?.authProvider).toBe("oidc");
    expect(member?.providerSubject).toBe("new-member");
  });

  test("a taken OIDC username gets a unique name only on first registration", async () => {
    await createUser("admin", "local-hash", "Admin", "local", undefined, true);
    const claims = {
      sub: "second-member",
      preferred_username: "Admin",
      email: "admin@example.com",
      email_verified: true,
      name: "Member",
    };
    const first = await runOidcFlow(claims);
    expect(first.callbackRes.headers.get("location")).not.toContain("error=");
    const username = (await getDb().select().from(users).all()).find(
      (u) => u.name === "Member",
    )?.username;
    expect(username).toMatch(/^admin-[a-f0-9]{8}$/);
    const second = await runOidcFlow(claims);
    expect(second.callbackRes.headers.get("location")).not.toContain("error=");
    const members = await getDb().select().from(users).all();
    expect(members).toHaveLength(2);
    expect(members.find((u) => u.name === "Member")?.username).toBe(username);
  });

  test("an expired signed identity token cannot create an account", async () => {
    const { callbackRes } = await runOidcFlow(
      { sub: "expired", email: "expired@example.com", name: "Expired" },
      { expiredToken: true },
    );
    expect(callbackRes.headers.get("location")).toContain("error=");
    expect(await getDb().select().from(account).all()).toHaveLength(0);
  });

  test.each(["oauth2/callback/pocketid", "oidc/callback"])(
    "accepts the previous callback URL %s",
    async (callbackPath) => {
      const { callbackRes } = await runOidcFlow(
        { sub: "legacy", email: "legacy@example.com", name: "Legacy" },
        { callbackPath },
      );
      expect(callbackRes.headers.get("location")).not.toContain("error=");
      expect(
        callbackRes.headers
          .getSetCookie()
          .some((cookie) => cookie.includes("session_token")),
      ).toBe(true);
    },
  );

  test("links a verified identity explicitly and keeps the local user and password", async () => {
    const claims = {
      sub: "pocket-id-subject",
      email: "member@example.com",
      name: "Member at provider",
      email_verified: true,
      groups: ["admins"],
    };
    fetchSpy.mockImplementation(makeMockFetch(claims));
    const auth = makeAuth({ adminClaim: "groups", adminValue: "admins" });
    const localSignup = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: claims.email,
          name: "Existing member",
          username: "localname",
          password: "example-password",
        }),
      }),
    );
    expect(localSignup.status).toBe(200);
    const localUser = (await localSignup.json()).user;
    const linkCookie = localSignup.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");

    const mismatch = await runOidcFlow(
      { ...claims, email: "another@example.com" },
      { auth, linkCookie },
    );
    expect(mismatch.callbackRes.headers.get("location")).toContain(
      "linkError=1",
    );
    expect(await getDb().select().from(account).all()).toHaveLength(1);

    const unverified = await runOidcFlow(
      { ...claims, email_verified: false },
      { auth, linkCookie },
    );
    expect(unverified.callbackRes.headers.get("location")).toContain(
      "linkError=1",
    );
    expect(await getDb().select().from(account).all()).toHaveLength(1);

    const changedAddress = await runOidcFlow(
      { sub: claims.sub, email: claims.email },
      {
        auth,
        linkCookie,
        idTokenClaims: { ...claims, email: "another@example.com" },
      },
    );
    expect(changedAddress.callbackRes.headers.get("location")).toContain(
      "linkError=1",
    );
    expect(await getDb().select().from(account).all()).toHaveLength(1);

    const link = await runOidcFlow(claims, { auth, linkCookie });
    expect(link.callbackRes.headers.get("location")).toEndWith(
      "/settings?tab=account",
    );
    const accounts = await getDb().select().from(account).all();
    expect(accounts.map((a) => a.providerId).sort()).toEqual([
      "credential",
      "pocketid",
    ]);
    expect(accounts.every((a) => a.userId === localUser.id)).toBe(true);
    expect((await getDb().select().from(users).get())?.role).toBe("user");

    const login = await runOidcFlow(claims, { auth });
    expect(login.callbackRes.headers.get("location")).not.toContain("error=");
    const members = await getDb().select().from(users).all();
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({
      id: localUser.id,
      username: "localname",
      name: "Existing member",
      role: "admin",
      isAdmin: 1,
      authProvider: "local",
    });

    const passwordLogin = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/username", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "localname",
          password: "example-password",
        }),
      }),
    );
    expect(passwordLogin.status).toBe(200);
    expect((await passwordLogin.json()).user.id).toBe(localUser.id);

    await runOidcFlow({ ...claims, groups: [] }, { auth });
    expect(await getDb().select().from(users).get()).toMatchObject({
      id: localUser.id,
      role: "user",
      isAdmin: 0,
    });
  });

  test("a rejected login cannot leave an admin grant for a later explicit link", async () => {
    const claims = {
      sub: "local-member",
      name: "Existing member",
      email: "existing@example.com",
      email_verified: true,
    };
    fetchSpy.mockImplementation(makeMockFetch(claims));
    // Keep a single server instance across all callbacks. A second instance
    // would mask stale authorization decisions from the rejected login.
    const auth = makeAuth({ adminClaim: "groups", adminValue: "admins" });
    const response = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Pre-registered",
          username: "preregistered",
          email: claims.email,
          password: "test-password-123",
        }),
      }),
    );
    expect(response.status).toBe(200);
    const { callbackRes } = await runOidcFlow(
      { ...claims, groups: ["admins"] },
      { auth },
    );
    expect(callbackRes.headers.get("location")).toContain(
      "error=account_not_linked",
    );
    const accounts = await getDb().select().from(account).all();
    expect(accounts.some((a) => a.providerId === "pocketid")).toBe(false);
    const localUser = (await getDb().select().from(users).all()).find(
      (u) => u.email === claims.email,
    );
    expect(localUser?.emailVerified).toBe(false);
    expect(localUser?.role).toBe("user");

    const linkCookie = response.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
    const currentProfile = { ...claims, groups: [] };
    const linked = await runOidcFlow(currentProfile, { auth, linkCookie });
    expect(linked.callbackRes.headers.get("location")).toEndWith(
      "/settings?tab=account",
    );
    expect(await getDb().select().from(account).all()).toHaveLength(2);
    const expected = { id: localUser?.id, role: "user", isAdmin: 0 };
    expect(await getDb().select().from(users).get()).toMatchObject(expected);

    const login = await runOidcFlow(currentProfile, { auth });
    expect(login.callbackRes.headers.get("location")).not.toContain("error=");
    expect(await getDb().select().from(users).get()).toMatchObject(expected);
  });

  test("successful callback creates an account record linked to pocketid provider", async () => {
    await runOidcFlow({
      sub: "oidc-user-002",
      name: "Bob OIDC",
      email: "bob@example.com",
    });

    const db = getDb();
    const accounts = await db.select().from(account).all();
    expect(
      accounts.some(
        (a) => a.providerId === "pocketid" && a.accountId === "oidc-user-002",
      ),
    ).toBe(true);
  });

  test("successful callback sets a session cookie", async () => {
    const { callbackRes } = await runOidcFlow({
      sub: "oidc-user-session",
      name: "Session User",
      email: "session@example.com",
    });

    // On success, better-auth sets a session cookie and redirects (302)
    const cookies = callbackRes.headers.getSetCookie?.() ?? [];
    const hasBetterAuthCookie = cookies.some((c) =>
      c.includes("better-auth.session_token"),
    );
    expect(hasBetterAuthCookie).toBe(true);
  });

  test("callback with admin array claim grants admin role", async () => {
    await runOidcFlow(
      {
        sub: "oidc-admin-001",
        name: "Admin User Array",
        email: "admin-array@example.com",
        groups: ["users", "admins"],
      },
      { adminClaim: "groups", adminValue: "admins" },
    );

    const db = getDb();
    const allUsers = await db.select().from(users).all();
    const adminUser = allUsers.find((u) => u.name === "Admin User Array");
    expect(adminUser).toBeDefined();
    expect(adminUser?.role).toBe("admin");
  });

  test("callback without admin claim grants user role", async () => {
    await runOidcFlow(
      {
        sub: "oidc-regular-001",
        name: "Regular User",
        email: "regular@example.com",
        groups: ["users"],
      },
      { adminClaim: "groups", adminValue: "admins" },
    );

    const db = getDb();
    const allUsers = await db.select().from(users).all();
    const regularUser = allUsers.find((u) => u.name === "Regular User");
    expect(regularUser).toBeDefined();
    expect(regularUser?.role).toBe("user");
  });

  test("callback with admin scalar claim grants admin role", async () => {
    await runOidcFlow(
      {
        sub: "oidc-scalar-admin",
        name: "Scalar Admin User",
        email: "scalar-admin@example.com",
        role: "superadmin",
      },
      { adminClaim: "role", adminValue: "superadmin" },
    );

    const db = getDb();
    const allUsers = await db.select().from(users).all();
    const adminUser = allUsers.find((u) => u.name === "Scalar Admin User");
    expect(adminUser?.role).toBe("admin");
  });

  test("callback with no admin config assigns user role by default", async () => {
    await runOidcFlow({
      sub: "oidc-default-role",
      name: "Default Role User",
      email: "default-role@example.com",
      role: "superadmin", // claim present but no claim config
    });

    const db = getDb();
    const allUsers = await db.select().from(users).all();
    const user = allUsers.find((u) => u.name === "Default Role User");
    expect(user).toBeDefined();
    // With no adminClaim configured, role should be 'user'
    expect(user?.role).toBe("user");
  });

  test("second login with same sub syncs returning user role", async () => {
    // First login — no admin
    await runOidcFlow(
      {
        sub: "returning-user",
        name: "Returning User",
        email: "returning@example.com",
        groups: ["users"],
      },
      { adminClaim: "groups", adminValue: "admins" },
    );

    // Verify not admin after first login
    const db = getDb();
    let allUsers = await db.select().from(users).all();
    const userAfterFirst = allUsers.find((u) => u.name === "Returning User");
    expect(userAfterFirst?.role).toBe("user");

    // Second login — now has admin claim
    await runOidcFlow(
      {
        sub: "returning-user",
        name: "Returning User",
        email: "returning@example.com",
        groups: ["users", "admins"],
      },
      { adminClaim: "groups", adminValue: "admins" },
    );

    allUsers = await db.select().from(users).all();
    const userAfterSecond = allUsers.find((u) => u.name === "Returning User");
    expect(userAfterSecond?.role).toBe("admin");
  });

  test("callback with invalid state returns an error response", async () => {
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes(".well-known/openid-configuration")) {
        return jsonResponse(MOCK_DISCOVERY);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const auth = makeAuth();

    const res = await auth.handler(
      new Request(
        "http://localhost:3000/api/auth/callback/pocketid?code=some-code&state=invalid-state-xyz",
        { method: "GET" },
      ),
    );

    // Unknown/expired state lands back on the app login page with an error
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location") ?? "");
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("error")).toBeTruthy();
  });

  test("callback after the user cancels at the IdP returns to /login with the IdP error", async () => {
    fetchSpy.mockImplementation(makeMockFetch({ sub: "x", name: "X" }));
    const auth = makeAuth();
    const authorizeRes = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "pocketid",
          callbackURL: "http://localhost:3000/",
        }),
      }),
    );
    const { url } = (await authorizeRes.json()) as { url: string };
    const state = new URL(url).searchParams.get("state");
    const cookie = (authorizeRes.headers.getSetCookie?.() ?? [])
      .map((c) => c.split(";")[0])
      .join("; ");

    const res = await auth.handler(
      new Request(
        `http://localhost:3000/api/auth/callback/pocketid?error=access_denied&error_description=User+cancelled&state=${state}`,
        { headers: { Cookie: cookie } },
      ),
    );

    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location") ?? "");
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(res.headers.getSetCookie?.().join(";") ?? "").not.toContain(
      "session_token=",
    );
    expect(await getDb().select().from(users).all()).toHaveLength(0);
  });

  test("callback with failed token exchange returns an error response", async () => {
    const { callbackRes } = await runOidcFlow(
      { sub: "token-fail-user", name: "Token Fail User" },
      { tokenStatus: 400 },
    );

    // The provider returned an error; better-auth should return non-200
    expect(callbackRes.status).not.toBe(200);
  });

  test("unavailable discovery leaves local admin sign-in working", async () => {
    fetchSpy.mockImplementation(async () => {
      return new Response("Service Unavailable", { status: 503 });
    });

    const auth = makeAuth();

    const res = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "pocketid",
          callbackURL: "http://localhost:3000/",
        }),
      }),
    );
    expect(res.status).toBeGreaterThanOrEqual(400);

    const password = "test-admin-password";
    await createUser(
      "admin",
      await platform.hashPassword(password),
      "Admin",
      "local",
      undefined,
      true,
    );
    const localLogin = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/username", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password }),
      }),
    );
    expect(localLogin.status).toBe(200);
    expect((await localLogin.json()).user.role).toBe("admin");
  });

  test("callback missing code parameter returns an error response", async () => {
    fetchSpy.mockImplementation(makeMockFetch({ sub: "x", name: "X" }));

    const auth = makeAuth();

    // Initiate authorize to get a valid state
    const authorizeRes = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "pocketid",
          callbackURL: "http://localhost:3000/",
        }),
      }),
    );

    let state: string;
    const setCookies = authorizeRes.headers.getSetCookie?.() ?? [];
    const cookieHeader = setCookies.map((c) => c.split(";")[0]).join("; ");
    if (authorizeRes.status === 302) {
      state =
        new URL(authorizeRes.headers.get("location") ?? "").searchParams.get(
          "state",
        ) ?? "";
    } else {
      const body = (await authorizeRes.json()) as { url?: string };
      state = new URL(body.url!).searchParams.get("state") ?? "";
    }

    // Callback without a code
    const res = await auth.handler(
      new Request(
        `http://localhost:3000/api/auth/callback/pocketid?state=${state}`,
        {
          method: "GET",
          headers: cookieHeader ? { Cookie: cookieHeader } : {},
        },
      ),
    );

    expect(res.status).not.toBe(200);
  });
});
