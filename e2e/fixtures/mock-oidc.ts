/**
 * Minimal mock OIDC provider used by e2e tests.
 *
 * Exposes:
 *   GET  /.well-known/openid-configuration
 *   GET  /authorize      — immediately 302s back to the redirect_uri with a code
 *   POST /token          — issues access_token + id_token (RS256 JWT)
 *   GET  /userinfo       — returns the selected test profile
 *   GET  /jwks           — JWKS with the public half of the signing key
 *   POST /__test/deny-next — next /authorize returns error=access_denied
 *   POST /__test/profile — select a synthetic member and group membership
 *
 * Playwright starts this loopback-only server before the backend for discovery.
 */
import http from "node:http";
import { URL } from "node:url";
import { generateKeyPair, exportJWK, SignJWT } from "jose";

export interface MockOidcServer {
  url: string;
  port: number;
  stop: () => Promise<void>;
  /** The most-recently-issued authorization code (for assertions). */
  readonly lastCode: string | null;
}

export interface MockOidcOptions {
  /** sub claim returned in id_token / userinfo */
  sub?: string;
  /** preferred_username / name */
  username?: string;
  email?: string;
  /** Extra claims merged into id_token + userinfo */
  extraClaims?: Record<string, unknown>;
  port?: number;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

function parseForm(body: string): Record<string, string> {
  const params = new URLSearchParams(body);
  const out: Record<string, string> = {};
  params.forEach((v, k) => {
    out[k] = v;
  });
  return out;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Content-Length", Buffer.byteLength(body).toString());
  res.end(body);
}

export async function startMockOidcServer(
  options: MockOidcOptions = {},
): Promise<MockOidcServer> {
  const sub = options.sub ?? "oidc-user-1";
  const username = options.username ?? "oidcuser";
  const email = options.email ?? "oidcuser@example.com";
  const extraClaims = options.extraClaims ?? {};
  const port = options.port ?? 4321;

  const { publicKey, privateKey } = await generateKeyPair("RS256", {
    extractable: true,
  });
  const publicJwk = await exportJWK(publicKey);
  const kid = "mock-oidc-key-1";
  publicJwk.kid = kid;
  publicJwk.alg = "RS256";
  publicJwk.use = "sig";

  const issuer = `http://127.0.0.1:${port}`;
  const state: {
    lastCode: string | null;
    lastRedirectUri: string | null;
    nonce: string | null;
    denyNext: boolean;
    profile: "default" | "linked-admin" | "linked-member";
  } = {
    lastCode: null,
    lastRedirectUri: null,
    nonce: null,
    denyNext: false,
    profile: "default",
  };

  const buildClaims = () => {
    if (state.profile !== "default") {
      return {
        sub: "linked-member",
        name: "Linked member",
        preferred_username: "linkedmember",
        email: "linkedmember@example.test",
        email_verified: true,
        groups: state.profile === "linked-admin" ? ["admins"] : [],
      };
    }
    return {
      sub,
      name: username,
      preferred_username: username,
      email,
      email_verified: true,
      ...extraClaims,
    };
  };

  const mintIdToken = async (audience: string): Promise<string> => {
    return new SignJWT({ ...buildClaims(), nonce: state.nonce })
      .setProtectedHeader({ alg: "RS256", kid })
      .setIssuer(issuer)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", issuer);
      const pathname = url.pathname;

      if (
        req.method === "GET" &&
        pathname === "/.well-known/openid-configuration"
      ) {
        return sendJson(res, 200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          scopes_supported: ["openid", "profile", "email", "groups"],
          token_endpoint_auth_methods_supported: [
            "client_secret_post",
            "client_secret_basic",
          ],
          claims_supported: [
            "sub",
            "name",
            "preferred_username",
            "email",
            "email_verified",
            "groups",
          ],
        });
      }

      if (req.method === "GET" && pathname === "/jwks") {
        return sendJson(res, 200, { keys: [publicJwk] });
      }

      if (req.method === "POST" && pathname === "/__test/profile") {
        const profile = url.searchParams.get("name");
        if (
          profile !== "default" &&
          profile !== "linked-admin" &&
          profile !== "linked-member"
        ) {
          return sendJson(res, 400, { error: "Unknown test profile" });
        }
        state.profile = profile;
        res.writeHead(204).end();
        return;
      }

      // Test control: the next /authorize behaves as if the user hit "Cancel".
      if (req.method === "POST" && pathname === "/__test/deny-next") {
        state.denyNext = true;
        res.statusCode = 204;
        res.end();
        return;
      }

      if (req.method === "GET" && pathname === "/authorize") {
        const redirectUri = url.searchParams.get("redirect_uri");
        const authState = url.searchParams.get("state") ?? "";
        if (!redirectUri) {
          res.statusCode = 400;
          res.end("Missing redirect_uri");
          return;
        }
        if (state.denyNext) {
          state.denyNext = false;
          const redirect = new URL(redirectUri);
          redirect.searchParams.set("error", "access_denied");
          redirect.searchParams.set("error_description", "User cancelled");
          if (authState) redirect.searchParams.set("state", authState);
          res.statusCode = 302;
          res.setHeader("Location", redirect.toString());
          res.end();
          return;
        }
        const code = `mock-code-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        state.lastCode = code;
        state.lastRedirectUri = redirectUri;
        state.nonce = url.searchParams.get("nonce");
        const redirect = new URL(redirectUri);
        redirect.searchParams.set("code", code);
        if (authState) redirect.searchParams.set("state", authState);
        res.statusCode = 302;
        res.setHeader("Location", redirect.toString());
        res.end();
        return;
      }

      if (req.method === "POST" && pathname === "/token") {
        const body = await readBody(req);
        const form = parseForm(body);
        if (
          !state.lastCode ||
          form.code !== state.lastCode ||
          form.redirect_uri !== state.lastRedirectUri
        ) {
          return sendJson(res, 400, { error: "invalid_grant" });
        }
        state.lastCode = null;
        const clientId = form.client_id ?? "test";
        const accessToken = `mock-access-${Date.now()}`;
        const idToken = await mintIdToken(clientId);
        return sendJson(res, 200, {
          access_token: accessToken,
          id_token: idToken,
          token_type: "Bearer",
          expires_in: 300,
          scope: "openid profile email",
        });
      }

      if (req.method === "GET" && pathname === "/userinfo") {
        return sendJson(res, 200, buildClaims());
      }

      res.statusCode = 404;
      res.end("Not found");
    } catch (err) {
      res.statusCode = 500;
      res.end(err instanceof Error ? err.message : String(err));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });

  return {
    url: issuer,
    port,
    get lastCode() {
      return state.lastCode;
    },
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
