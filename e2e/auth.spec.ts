import { test, expect } from "@playwright/test";
import {
  MOCK_SESSION,
  MOCK_USER,
  MOCK_PROVIDERS,
  MOCK_OIDC_PROVIDERS,
  isAuthGetSession,
  mockLoggedOut,
  mockLoggedIn,
  mockTitleEndpoints,
  mockBrowseEndpoints,
  stubAuthenticatedShell,
} from "./helpers";

const pocketOnly = {
  local: false,
  passkey: false,
  oidc: { name: "Pocket ID", providerId: "pocketid" },
};

test.describe("Login flow", () => {
  test("shows login form when not authenticated", async ({ page }) => {
    await mockLoggedOut(page);

    await page.goto("/login");

    await expect(
      page.getByRole("heading", { name: /sign in to remindarr/i }),
    ).toBeVisible();
    await expect(page.getByLabel("Username")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();
    await expect(page.getByRole("button", { name: /sign in/i })).toBeVisible();
  });

  test("redirects authenticated user away from login page", async ({
    page,
  }) => {
    await mockLoggedIn(page);
    await mockTitleEndpoints(page);
    await mockBrowseEndpoints(page);
    await page.route("**/api/episodes/upcoming", (route) =>
      route.fulfill({ json: { today: [], upcoming: [], unwatched: [] } }),
    );

    await page.goto("/login");

    // Should redirect away from /login since user is logged in
    await expect(page).not.toHaveURL(/\/login/);
  });

  test("logs in with valid credentials and redirects to home", async ({
    page,
  }) => {
    await stubAuthenticatedShell(page);
    let signedIn = false;
    await page.route(isAuthGetSession, (route) => {
      return route.fulfill({ json: signedIn ? MOCK_SESSION : null });
    });
    await page.route("**/api/auth/custom/providers", (route) =>
      route.fulfill({ json: MOCK_PROVIDERS }),
    );
    await page.route("**/api/auth/csrf", (route) =>
      route.fulfill({ json: { csrfToken: "mock-csrf-token" } }),
    );
    await page.route("**/api/auth/sign-in/username", (route) => {
      signedIn = true;
      return route.fulfill({
        json: { token: "mock-token", user: MOCK_USER },
      });
    });
    await mockTitleEndpoints(page);
    await mockBrowseEndpoints(page);
    await page.route("**/api/episodes/upcoming", (route) =>
      route.fulfill({ json: { today: [], upcoming: [], unwatched: [] } }),
    );

    await page.goto("/login");
    await expect(page.getByLabel("Username")).toBeVisible();

    await page.getByLabel("Username").fill("testuser");
    await page.getByLabel("Password").fill("password123");
    await page.getByRole("button", { name: /sign in/i }).click();

    // Should navigate away from login page
    await expect(page).not.toHaveURL(/\/login/);
  });

  test("shows error on invalid credentials", async ({ page }) => {
    await mockLoggedOut(page);
    await page.route("**/api/auth/sign-in/username", (route) =>
      route.fulfill({
        status: 401,
        json: {
          code: "INVALID_USERNAME_OR_PASSWORD",
          message: "Invalid username or password",
        },
      }),
    );

    await page.goto("/login");
    await page.getByLabel("Username").fill("wronguser");
    await page.getByLabel("Password").fill("wrongpass");
    await page.getByRole("button", { name: /sign in/i }).click();

    await expect(page.getByText(/invalid username or password/i)).toBeVisible();
  });

  test("offers only Pocket ID on login and direct signup visits in exclusive mode", async ({
    page,
  }) => {
    await mockLoggedOut(page);
    await page.route("**/api/auth/custom/providers", (route) =>
      route.fulfill({ json: pocketOnly }),
    );
    const main = page.getByRole("main");
    for (const path of ["/login", "/signup"]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login$/);
      await expect(
        main.getByRole("button", { name: "Sign in with Pocket ID" }),
      ).toBeVisible();
      await expect(main.getByRole("button")).toHaveCount(1);
      await expect(
        main.locator('input, form, details, a[href="/signup"]'),
      ).toHaveCount(0);
    }
  });

  test("keeps the home sign-in link and removes registration in exclusive mode", async ({
    page,
  }) => {
    await mockLoggedOut(page);
    await page.route("**/api/auth/custom/providers", (route) =>
      route.fulfill({ json: pocketOnly }),
    );
    await page.route("**/api/trending**", (route) =>
      route.fulfill({ json: { movies: [], shows: [], people: [] } }),
    );
    await page.goto("/");
    const main = page.getByRole("main");
    const signIn = main.getByRole("link", { name: "Sign In" });
    await expect(signIn).toBeVisible();
    await expect(page.locator('a[href="/signup"]')).toHaveCount(0);
    await signIn.click();
    await expect(
      main.getByRole("button", { name: "Sign in with Pocket ID" }),
    ).toBeVisible();
  });

  test("keeps invitation links and never falls back to local credentials on Pocket ID failure", async ({
    page,
  }) => {
    await mockLoggedOut(page);
    await page.route("**/api/auth/custom/providers", (route) =>
      route.fulfill({ json: pocketOnly }),
    );
    await page.route("**/api/auth/sign-in/social", (route) =>
      route.fulfill({
        status: 503,
        json: { code: "PROVIDER_UNAVAILABLE", message: "Unavailable" },
      }),
    );
    await page.goto("/invite?code=example");
    const request = page.waitForRequest("**/api/auth/sign-in/social");
    await page.getByRole("button", { name: "Sign in with Pocket ID" }).click();
    expect((await request).postDataJSON()).toMatchObject({
      provider: "pocketid",
      callbackURL: "/invite?code=example",
    });
    await expect(
      page.getByText("Sign-in failed. Please try again."),
    ).toBeVisible();
    await expect(
      page.locator('main input, main form, main details, a[href="/signup"]'),
    ).toHaveCount(0);
  });

  test("does not display credentials while sign-in methods are unavailable", async ({
    page,
  }) => {
    await mockLoggedOut(page);
    await page.route("**/api/auth/custom/providers", (route) =>
      route.fulfill({ status: 503, json: {} }),
    );
    await page.goto("/login");
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect(
      page.locator('main input, main form, main details, a[href="/signup"]'),
    ).toHaveCount(0);
    await page.route("**/api/auth/custom/providers", (route) =>
      route.fulfill({ json: pocketOnly }),
    );
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(
      page.getByRole("button", { name: "Sign in with Pocket ID" }),
    ).toBeVisible();
  });

  test("shows the local login form alongside the OIDC button", async ({
    page,
  }) => {
    await page.route(isAuthGetSession, (route) =>
      route.fulfill({ json: null }),
    );
    await page.route("**/api/auth/custom/providers", (route) =>
      route.fulfill({ json: MOCK_OIDC_PROVIDERS }),
    );

    await page.goto("/login");

    await expect(
      page.getByRole("button", {
        name: `Sign in with ${MOCK_OIDC_PROVIDERS.oidc.name}`,
      }),
    ).toBeVisible();
    await expect(page.getByLabel("Username")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();
  });

  test("logs out user when logout button is clicked", async ({ page }) => {
    await mockLoggedIn(page);
    await mockTitleEndpoints(page);
    await mockBrowseEndpoints(page);
    await page.route("**/api/episodes/upcoming", (route) =>
      route.fulfill({ json: { today: [], upcoming: [], unwatched: [] } }),
    );
    let signedOut = false;
    await page.route(isAuthGetSession, (route) =>
      route.fulfill({ json: signedOut ? null : MOCK_SESSION }),
    );
    await page.route("**/api/auth/sign-out", (route) => {
      signedOut = true;
      return route.fulfill({ json: { success: true } });
    });

    await page.goto("/");
    await expect(
      page.getByRole("link", { name: MOCK_USER.name }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Sign out" }).click();

    await expect(
      page.getByRole("main").getByRole("link", { name: /sign in/i }),
    ).toBeVisible();
  });
});
