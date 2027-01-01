import { test, expect } from "@playwright/test";
import { registerUser } from "./fixtures/auth";
import {
  MOCK_OIDC_URL,
  OIDC_CALLBACK_PATH,
  OIDC_PROVIDER_ID,
} from "./fixtures/constants";

test.describe("OIDC login flow", () => {
  // The mock IdP's profile and deny-next switch are shared state.
  test.describe.configure({ mode: "serial" });
  // Conditional UI + virtual authenticators + social login all behave most
  // consistently on chromium. We only need the coverage once.
  test.skip(
    ({ browserName }) => browserName !== "chromium",
    "OIDC roundtrip runs once under chromium",
  );

  test("advertises OIDC provider on /api/auth/custom/providers", async ({
    request,
  }) => {
    const res = await request.get("/api/auth/custom/providers");
    expect(res.ok()).toBeTruthy();
    const json = (await res.json()) as {
      local: boolean;
      oidc: { name: string; providerId: string } | null;
    };
    expect(json.oidc).not.toBeNull();
    expect(json.local).toBe(true);
    expect(json.oidc?.providerId).toBe(OIDC_PROVIDER_ID);
  });

  test("completes OIDC roundtrip and signs the user in", async ({ page }) => {
    await page.goto("/login");

    // The LoginPage renders an OIDC button when /api/auth/custom/providers
    // reports an `oidc` provider. The default providerId label is
    // "OpenID Connect" — match it specifically to avoid clashing with the
    // passkey / username-toggle buttons.
    const oidcButton = page.getByRole("button", {
      name: /sign in with openid connect/i,
    });
    await expect(oidcButton).toBeVisible({ timeout: 15_000 });

    // Clicking triggers better-auth's social sign-in, which 302s through the
    // mock authorize endpoint and lands back on the app with a session.
    const callback = new URL(OIDC_CALLBACK_PATH, page.url()).href;
    const authorization = page.waitForRequest(`${MOCK_OIDC_URL}/authorize?*`);
    await oidcButton.click();
    const params = new URL((await authorization).url()).searchParams;
    expect(params.get("redirect_uri")).toBe(callback);
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("nonce")).toBeTruthy();

    // Successful flows land on "/" (callback `callbackURL: "/"` in LoginPage).
    await expect(page).toHaveURL("/", { timeout: 30_000 });

    // Session should be set browser-side — hit get-session via the page
    // context so cookies from the OIDC redirect roundtrip are included.
    const session = await page.request.get("/api/auth/get-session");
    expect(session.ok()).toBeTruthy();
    const body = await session.json().catch(() => null);
    expect(
      body,
      "expected get-session to return a non-null session body",
    ).not.toBeNull();
    expect(body?.user?.id).toBeTruthy();
  });

  test("a denied admin login cannot grant rights when the member links later", async ({
    page,
    request,
    baseURL,
  }) => {
    const {
      userId: localId,
      username,
      password,
    } = await registerUser(request, {
      email: "linkedmember@example.test",
    });
    expect(localId).toBeTruthy();
    const setProfile = async (name: string) => {
      const response = await request.post(
        `${MOCK_OIDC_URL}/__test/profile?name=${name}`,
      );
      expect(response.status()).toBe(204);
    };
    const social = page.getByRole("button", {
      name: /sign in with openid connect/i,
    });
    const expectMemberRole = async (role: "user" | "admin") => {
      const session = await page.request.get(
        "/api/auth/get-session?disableCookieCache=true",
      );
      expect(session.ok()).toBe(true);
      const { user } = await session.json();
      expect(user.id).toBe(localId);
      expect(user.username).toBe(username);
      expect(user.role).toBe(role);
    };
    const signInAgain = async () => {
      const logout = await page.request.post("/api/auth/sign-out", {
        headers: { Origin: baseURL! },
        data: {},
      });
      expect(logout.ok()).toBe(true);
      await page.goto("/login");
      await social.click();
      await expect(page).toHaveURL("/");
    };

    await setProfile("linked-admin");
    try {
      await page.goto("/login");
      await social.click();
      await expect(page).toHaveURL(/\/login\?.*error=account_not_linked/);
      await expect(
        page.getByText(/sign in with your existing account/i),
      ).toBeVisible();

      await setProfile("linked-member");
      await page.getByLabel("Username").fill(username);
      await page.getByLabel("Password", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Sign In", exact: true }).click();
      await expect(page).toHaveURL("/");
      await page.goto("/settings?tab=account");
      await page.getByRole("button", { name: "Link account" }).click();
      await expect(page.getByText(/your account is linked/i)).toBeVisible();
      await expectMemberRole("user");
      await signInAgain();
      await expectMemberRole("user");

      // Positive control: role mapping really is enabled for this issuer.
      await setProfile("linked-admin");
      await signInAgain();
      await expectMemberRole("admin");
      await setProfile("linked-member");
      await signInAgain();
      await expectMemberRole("user");
    } finally {
      await setProfile("default");
    }
  });

  test("cancelling at the IdP returns to /login with an error and no session", async ({
    page,
    request,
  }) => {
    // Arm the mock IdP: the next /authorize answers error=access_denied.
    const armed = await request.post(`${MOCK_OIDC_URL}/__test/deny-next`);
    expect(armed.status()).toBe(204);

    await page.goto("/login");
    await page
      .getByRole("button", { name: /sign in with openid connect/i })
      .click();

    await expect(page).toHaveURL(/\/login\?.*error=access_denied/, {
      timeout: 30_000,
    });
    // The URL code is not echoed; the page shows a fixed message.
    await expect(page.getByText(/sign-in failed/i)).toBeVisible();
    const session = await page.request.get("/api/auth/get-session");
    expect(await session.json().catch(() => null)).toBeNull();
  });

  test("an expired or unknown callback state returns to /login with an error", async ({
    page,
  }) => {
    await page.goto(
      `${OIDC_CALLBACK_PATH}?code=stale-code&state=expired-state`,
    );
    await expect(page).toHaveURL(/\/login\?.*error=/, { timeout: 30_000 });
    await expect(page.getByText(/sign-in failed/i)).toBeVisible();
    const session = await page.request.get("/api/auth/get-session");
    expect(await session.json().catch(() => null)).toBeNull();
  });
});
