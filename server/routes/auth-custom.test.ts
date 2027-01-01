import { afterAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Hono } from "hono";
import { CONFIG } from "../config";
import { withConfigGuard } from "../test-utils/config";
import * as repository from "../db/repository";
import Sentry from "../sentry";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import authCustomApp from "./auth-custom";

describe("GET /providers", () => {
  withConfigGuard();
  const app = new Hono();
  app.route("/", authCustomApp);

  beforeEach(() => {
    CONFIG.OIDC_ONLY = false;
    setupTestDb();
  });

  afterAll(() => {
    teardownTestDb();
  });

  it("returns passkey: true in providers response", async () => {
    const res = await app.request("/providers");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.local).toBe(true);
    expect(body.passkey).toBe(true);
    expect(body.signupInviteOnly).toBe(false);
    expect(body.oidc).toBeNull();
  });

  it("only advertises OIDC when all settings exist and keeps local login", async () => {
    await repository.setSetting("oidc_issuer_url", "https://id.example.com");
    await repository.setSetting("oidc_client_id", "client");
    expect((await (await app.request("/providers")).json()).oidc).toBeNull();
    await repository.setSetting("oidc_client_secret", "test-value");
    const response = await app.request("/providers");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      local: true,
      passkey: true,
      signupInviteOnly: false,
      oidc: { providerId: "pocketid", name: "OpenID Connect" },
    });
    await repository.setSetting("signup_invite_only", "true");
    expect(
      (await (await app.request("/providers")).json()).signupInviteOnly,
    ).toBe(true);
  });

  it("only offers Pocket ID in exclusive mode and never falls back to local sign-in", async () => {
    CONFIG.OIDC_ONLY = true;
    const disabled = {
      local: false,
      passkey: false,
      signupInviteOnly: false,
      oidc: null,
    };
    expect(await (await app.request("/providers")).json()).toEqual(disabled);
    await repository.setSetting("oidc_issuer_url", "https://id.example.com");
    await repository.setSetting("oidc_client_id", "client");
    await repository.setSetting("oidc_client_secret", "test-value");
    expect(await (await app.request("/providers")).json()).toEqual({
      local: false,
      passkey: false,
      signupInviteOnly: false,
      oidc: { providerId: "pocketid", name: "Pocket ID" },
    });
    const lookup = spyOn(repository, "isOidcConfigured").mockRejectedValueOnce(
      new Error("SQLITE_BUSY"),
    );
    try {
      expect(await (await app.request("/providers")).json()).toEqual(disabled);
    } finally {
      lookup.mockRestore();
    }
  });

  it("returns safe defaults and captures to Sentry when SQLite lookup fails", async () => {
    const oidcSpy = spyOn(repository, "isOidcConfigured").mockRejectedValueOnce(
      new Error("SQLITE_BUSY"),
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const capSpy = spyOn(Sentry, "captureException").mockReturnValue(
      "evt" as any,
    );
    capSpy.mockClear();

    const res = await app.request("/providers");

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      local: true,
      oidc: null,
      passkey: true,
      signupInviteOnly: false,
    });
    expect(capSpy).toHaveBeenCalledTimes(1);

    oidcSpy.mockRestore();
    capSpy.mockRestore();
  });
});
