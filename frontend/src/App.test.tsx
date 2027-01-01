import { describe, it, expect, mock, afterEach } from "bun:test";
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import "./i18n";
import { apiMock, resetApiMock } from "./test-utils/apiMock";
import { AuthContext } from "./context/AuthContext";
import App from "./App";

function newTestClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

const mockUser = {
  id: "1",
  username: "testuser",
  display_name: null,
  auth_provider: "local",
  is_admin: false,
};

const noUserAuth = {
  user: null,
  providers: { local: true, passkey: true, oidc: null },
  loading: false,
  subscriptions: null,
  login: mock(() => Promise.resolve()),
  logout: mock(() => Promise.resolve()),
  refresh: mock(() => Promise.resolve()),
};

const loggedInAuth = {
  ...noUserAuth,
  user: mockUser,
};

function renderApp(path: string, auth: typeof noUserAuth = noUserAuth) {
  return render(
    <QueryClientProvider client={newTestClient()}>
      <MemoryRouter initialEntries={[path]}>
        <AuthContext value={auth as any}>
          <App />
        </AuthContext>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  resetApiMock();
});

describe("App nav Sign In link", () => {
  it("shows Sign In link in the desktop nav when user is not logged in and not on /login", () => {
    renderApp("/");
    // The desktop nav should contain a link pointing to /login
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    const signInLink = nav.querySelector("a[href='/login']");
    expect(signInLink).not.toBeNull();
  });

  it("hides Sign In link in the desktop nav when already on /login", () => {
    renderApp("/login");
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    const signInLink = nav.querySelector("a[href='/login']");
    // The desktop nav Sign In link must not appear when location is /login
    expect(signInLink).toBeNull();
  });

  it("hides Sign In link in the desktop nav on /signup, which links to sign-in itself", () => {
    renderApp("/signup");
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(nav.querySelector("a[href='/login']")).toBeNull();
  });

  it("hides Sign In link in the desktop nav when user is logged in", () => {
    renderApp("/", loggedInAuth);
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    const signInLink = nav.querySelector("a[href='/login']");
    expect(signInLink).toBeNull();
  });
});

describe("App achievement routes", () => {
  it.each(["/u/alice/achievements", "/u/alice/achievements/movies_10"])(
    "sends a signed-out visitor on %s to the sign-in page",
    async (path) => {
      renderApp(path);
      // Navigation runs in a transition, so the URL only changes once the
      // lazy login page has loaded.
      expect(
        await screen.findByText(
          /Sign in to Remindarr/i,
          {},
          { timeout: 15000 },
        ),
      ).toBeDefined();
      expect(apiMock.getUserAchievements).not.toHaveBeenCalled();
    },
    20000,
  );
});

describe("App search trigger", () => {
  it("advertises title search and the supported cross-platform shortcut", () => {
    renderApp("/login");
    const trigger = screen.getByRole("button", { name: "Search titles…" });
    expect(trigger.getAttribute("aria-keyshortcuts")).toBe("/");
    expect(trigger.querySelector("span.font-mono")?.textContent?.trim()).toBe(
      "/",
    );
    expect(
      trigger.querySelector("span.font-mono")?.getAttribute("aria-hidden"),
    ).toBe("true");
  });

  it("navigates to Browse and focuses search using the displayed shortcut", async () => {
    renderApp("/login");
    fireEvent.keyDown(window, { key: "/" });
    const input = await screen.findByRole("textbox", {
      name: "Search titles or paste IMDB link",
    });
    // Compare with ===: a failed toBe() pretty-prints both DOM nodes, which blocks for seconds.
    await waitFor(() => expect(document.activeElement === input).toBe(true));
  });

  it("focuses and selects existing search text on Browse", async () => {
    renderApp("/browse");
    const input = (await screen.findByRole("textbox", {
      name: "Search titles or paste IMDB link",
    })) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Breaking Bad" } });
    screen.getByRole("button", { name: "Search titles…" }).focus();
    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
  });

  it("leaves focused editing fields alone", async () => {
    renderApp("/login");
    const input = await screen.findByLabelText("Username");
    input.focus();
    fireEvent.keyDown(input, { key: "/" });
    expect(document.activeElement).toBe(input);
    expect(
      screen.queryByRole("textbox", {
        name: "Search titles or paste IMDB link",
      }),
    ).toBeNull();
  });
});

describe("App nav Discovery link", () => {
  it("shows the unread recommendations count", async () => {
    apiMock.getUnreadRecommendationCount.mockImplementation(async () => ({
      count: 4,
    }));
    renderApp("/login", loggedInAuth);
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    const link = await within(nav).findByRole("link", {
      name: /^Discovery\W+4 unread recommendations$/,
    });
    expect(link.getAttribute("href")).toBe("/discovery");
  });

  it("shows no count when there is nothing unread", () => {
    renderApp("/login", loggedInAuth);
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(nav).getByRole("link", { name: "Discovery" })).toBeDefined();
  });
});

describe("App appearance", () => {
  it("applies the saved density on any route, not only on Settings", async () => {
    apiMock.getAppearanceSettings.mockImplementation(async () => ({
      density: "compact",
    }));
    renderApp("/login", loggedInAuth);
    await waitFor(() =>
      expect(document.documentElement.getAttribute("data-density")).toBe(
        "compact",
      ),
    );
    // Missing server fields fall back to defaults instead of "undefined".
    expect(document.documentElement.getAttribute("data-accent")).toBe("amber");
  });
});
