import {
  describe,
  it,
  expect,
  mock,
  beforeEach,
  afterEach,
  spyOn,
} from "bun:test";
import {
  render,
  screen,
  waitFor,
  cleanup,
  fireEvent,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import type { ReactNode } from "react";
import "../../i18n";
import * as api from "../../api";
import * as AuthContextModule from "../../context/AuthContext";

function newTestClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function wrapper(client: QueryClient, path = "/settings") {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <MemoryRouter initialEntries={[path]}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </MemoryRouter>
    );
  };
}

// Keep auth-client mock as mock.module — it's a complex external lib (better-auth)
// and cannot be easily spyOn'd
const linkSocial = mock(() => Promise.resolve({ error: null }));
const listAccounts = mock(() =>
  Promise.resolve({ data: [{ providerId: "credential" }], error: null }),
);
mock.module("../../lib/auth-client", () => ({
  authClient: {
    linkSocial,
    listAccounts,
    changePassword: mock(() => Promise.resolve({ error: null })),
    passkey: {
      listUserPasskeys: mock(() => Promise.resolve({ data: [] })),
      addPasskey: mock(() => Promise.resolve({ error: null })),
      deletePasskey: mock(() => Promise.resolve({ error: null })),
      updatePasskey: mock(() => Promise.resolve({ error: null })),
    },
  },
}));

const { default: AccountTab } = await import("./AccountTab");

let spies: ReturnType<typeof spyOn>[] = [];
let auth: ReturnType<typeof AuthContextModule.useAuth>;

beforeEach(() => {
  linkSocial.mockClear();
  listAccounts.mockClear();
  auth = {
    user: {
      id: "u1",
      username: "testuser",
      display_name: null,
      auth_provider: "local",
      is_admin: false,
    },
    providers: { local: true, oidc: null },
    loading: false,
    sessionStatus: "authenticated",
    subscriptions: null,
    subscriptionsStatus: "idle",
    refreshSubscriptions: mock(() => Promise.resolve()),
    login: mock(() => Promise.resolve()),
    signup: mock(() => Promise.resolve()),
    logout: mock(() => Promise.resolve()),
    refresh: mock(() => Promise.resolve()),
  };
  spies = [
    spyOn(AuthContextModule, "useAuth").mockReturnValue(auth),
    spyOn(api, "getMyProfile").mockResolvedValue({
      display_name: "Test User",
      bio: null,
      country_code: null,
    } as any),
    spyOn(api, "getTrackedTitles").mockResolvedValue({
      titles: [],
      count: 0,
      profile_public: false,
      profile_visibility: "private",
    } as any),
    spyOn(api, "getActivitySettings").mockResolvedValue({
      enabled: false,
      kind_visibility: {},
    } as any),
  ];
});

afterEach(() => {
  cleanup();
  for (const spy of spies) spy.mockRestore();
  spies = [];
});

describe("AccountTab", () => {
  it("renders without crashing", async () => {
    const client = newTestClient();
    render(<AccountTab />, { wrapper: wrapper(client) });

    await waitFor(() => {
      expect(screen.getByTestId("account-identity").textContent).toBe(
        "@testuser · local · User",
      );
    });
  });

  it("shows the display name once, editable, and no language picker (#1415)", async () => {
    render(<AccountTab />, { wrapper: wrapper(newTestClient()) });

    await screen.findByTestId("account-identity");
    expect(screen.getAllByDisplayValue("Test User")).toHaveLength(1);
    expect(screen.queryByText("Edit Profile")).toBeNull();
    // Language moved to the Appearance tab.
    expect(screen.queryByRole("group", { name: "Language" })).toBeNull();
  });

  it("renders profile visibility section after data loads", async () => {
    const client = newTestClient();
    render(<AccountTab />, { wrapper: wrapper(client) });

    await waitFor(() => {
      expect(screen.getByTestId("visibility-selector")).toBeDefined();
    });
  });

  it("labels the bulk title visibility buttons for what they do (#1415)", async () => {
    (api.getTrackedTitles as any).mockResolvedValue({
      titles: [{ id: "movie-1" }],
      profile_visibility: "public",
    });
    render(<AccountTab />, { wrapper: wrapper(newTestClient()) });

    expect(
      await screen.findByText("Show or hide every tracked title at once:"),
    ).toBeDefined();
    expect(screen.queryByText("Choose which titles to show:")).toBeNull();
  });

  it("renders activity stream section", async () => {
    const client = newTestClient();
    render(<AccountTab />, { wrapper: wrapper(client) });

    await waitFor(() => {
      expect(screen.getByText("Activity stream")).toBeDefined();
    });
  });

  it("toggles activity stream optimistically and calls updateActivitySettings", async () => {
    let resolveUpdate!: (v: unknown) => void;
    const updateSpy = spyOn(api, "updateActivitySettings").mockImplementation(
      () =>
        new Promise((res) => {
          resolveUpdate = res;
        }) as any,
    );
    spies.push(updateSpy);

    const client = newTestClient();
    render(<AccountTab />, { wrapper: wrapper(client) });

    const toggle = await screen.findByRole("switch", {
      name: "Show activity on profile",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(toggle);

    // Optimistic: the switch flips before the API call resolves
    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    });
    expect(updateSpy).toHaveBeenCalledWith({ enabled: true });

    // Server confirms; onSettled refetch keeps the switch on
    (api.getActivitySettings as any).mockResolvedValue({
      enabled: true,
      kind_visibility: {},
    });
    resolveUpdate({ enabled: true, kind_visibility: {} });

    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    });
  });

  it("rolls back the switch and shows an error when updateActivitySettings rejects", async () => {
    const updateSpy = spyOn(api, "updateActivitySettings").mockRejectedValue(
      new Error("activity update failed"),
    );
    spies.push(updateSpy);

    const client = newTestClient();
    render(<AccountTab />, { wrapper: wrapper(client) });

    const toggle = await screen.findByRole("switch", {
      name: "Show activity on profile",
    });
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(screen.getByText("activity update failed")).toBeDefined();
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("sends the full kind_visibility map when changing a per-kind option", async () => {
    (api.getActivitySettings as any).mockResolvedValue({
      enabled: true,
      kind_visibility: { tracked: "private" },
    });
    const updateSpy = spyOn(api, "updateActivitySettings").mockResolvedValue({
      enabled: true,
      kind_visibility: { tracked: "private", rating_title: "friends_only" },
    } as any);
    spies.push(updateSpy);

    const client = newTestClient();
    render(<AccountTab />, { wrapper: wrapper(client) });

    await waitFor(() => {
      expect(screen.getByText("Movie/show ratings")).toBeDefined();
    });

    // First row is rating_title; pick its "Friends only" option
    fireEvent.click(screen.getAllByRole("button", { name: "Friends only" })[0]);

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith({
        kind_visibility: { tracked: "private", rating_title: "friends_only" },
      });
    });
  });
});

describe("AccountTab — OpenID Connect", () => {
  it("keeps profile actions but hides credentials and account linking on a Pocket ID-only host", async () => {
    auth.user!.has_email = true;
    auth.providers = {
      local: false,
      passkey: false,
      oidc: { providerId: "pocketid", name: "Pocket ID" },
    };
    const deleteSpy = spyOn(api, "requestAccountDeletion").mockResolvedValue({
      purgeAfter: "2026-12-07T00:00:00.000Z",
    });
    spies.push(deleteSpy);
    render(<AccountTab />, { wrapper: wrapper(newTestClient()) });
    expect((await screen.findByTestId("account-identity")).textContent).toBe(
      "@testuser · Pocket ID · User",
    );
    expect(screen.getByDisplayValue("Test User")).toBeDefined();
    expect(screen.queryByText("Link account")).toBeNull();
    expect(screen.queryByText("Passkeys")).toBeNull();
    expect(screen.queryByText("Change Password")).toBeNull();
    expect(listAccounts).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete account…" }));
    expect(document.querySelector('input[type="password"]')).toBeNull();
    const form = screen
      .getByRole("button", { name: "Delete my account" })
      .closest("form")!;
    expect(form.querySelectorAll("input")).toHaveLength(1);
    fireEvent.change(form.querySelector("input")!, {
      target: { value: "testuser" },
    });
    fireEvent.submit(form);
    await waitFor(() =>
      expect(deleteSpy).toHaveBeenCalledWith({ confirm: "testuser" }),
    );
  });

  function withProvider(hasEmail = true) {
    auth.user!.has_email = hasEmail;
    auth.providers = {
      local: true,
      oidc: { providerId: "pocketid", name: "OpenID Connect" },
    };
  }

  it("only requests account information if linking is possible", async () => {
    withProvider(false);
    render(<AccountTab />, { wrapper: wrapper(newTestClient()) });
    await screen.findByTestId("account-identity");
    expect(listAccounts).not.toHaveBeenCalled();
    expect(screen.queryByText("OpenID Connect")).toBeNull();
  });

  it("starts an explicit link for the signed-in user and returns to Account", async () => {
    withProvider();
    render(<AccountTab />, { wrapper: wrapper(newTestClient()) });
    fireEvent.click(
      await screen.findByRole("button", { name: "Link account" }),
    );
    await waitFor(() =>
      expect(linkSocial).toHaveBeenCalledWith({
        provider: "pocketid",
        callbackURL: "/settings?tab=account",
        errorCallbackURL: "/settings?tab=account&linkError=1",
      }),
    );
    expect(screen.getByText(/same verified email address/)).toBeDefined();
  });

  it("shows a linked sign-in method without prompting to link it twice", async () => {
    withProvider();
    listAccounts.mockResolvedValueOnce({
      data: [{ providerId: "credential" }, { providerId: "pocketid" }],
      error: null,
    });
    render(<AccountTab />, { wrapper: wrapper(newTestClient()) });
    expect(await screen.findByText(/Your account is linked/)).toBeDefined();
    expect(screen.queryByText("Link account")).toBeNull();
    expect(screen.getByLabelText(/Current password/i)).toBeDefined();
  });

  it("does not ask OIDC-only users for a password", async () => {
    withProvider();
    listAccounts.mockResolvedValueOnce({
      data: [{ providerId: "pocketid" }],
      error: null,
    });
    render(<AccountTab />, { wrapper: wrapper(newTestClient()) });
    await screen.findByText(/Your account is linked/);
    expect(
      (await screen.findByTestId("account-identity")).textContent,
    ).toContain("oidc");
    fireEvent.click(screen.getByRole("button", { name: "Delete account…" }));
    expect(screen.queryByLabelText(/Current password/i)).toBeNull();
  });

  it("does not offer to link when account lookup fails", async () => {
    withProvider();
    listAccounts.mockRejectedValueOnce(new Error("network"));
    render(<AccountTab />, { wrapper: wrapper(newTestClient()) });
    expect(
      await screen.findByText(/Could not check your sign-in methods/),
    ).toBeDefined();
    expect(screen.queryByText("Link account")).toBeNull();
  });

  it("reports failed linking without rendering provider error details", async () => {
    withProvider();
    render(<AccountTab />, {
      wrapper: wrapper(
        newTestClient(),
        "/settings?tab=account&linkError=1&error_description=unsafe-text",
      ),
    });
    expect(
      await screen.findByText(/Could not link your account/),
    ).toBeDefined();
    expect(screen.queryByText(/unsafe-text/)).toBeNull();
  });
});

describe("AccountTab — your data", () => {
  it("downloads the full account export", async () => {
    const exportSpy = spyOn(api, "exportAccountData").mockResolvedValue();
    spies.push(exportSpy);
    render(<AccountTab />, { wrapper: wrapper(newTestClient()) });

    fireEvent.click(
      await screen.findByRole("button", { name: "Download my data" }),
    );
    await waitFor(() => expect(exportSpy).toHaveBeenCalledTimes(1));
  });

  it("deletes only after the password and exact username are entered", async () => {
    const deleteSpy = spyOn(api, "requestAccountDeletion").mockResolvedValue({
      purgeAfter: "2026-12-07T00:00:00.000Z",
    });
    spies.push(deleteSpy);
    const { logout } = auth;
    render(<AccountTab />, { wrapper: wrapper(newTestClient()) });

    fireEvent.click(
      await screen.findByRole("button", { name: "Delete account…" }),
    );
    const submit = screen.getByRole("button", { name: "Delete my account" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);

    const form = submit.closest("form")!;
    const [password, confirm] = Array.from(form.querySelectorAll("input"));
    fireEvent.change(password, { target: { value: "pw" } });
    fireEvent.change(confirm, { target: { value: "testuse" } });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(confirm, { target: { value: "testuser" } });
    expect((submit as HTMLButtonElement).disabled).toBe(false);

    fireEvent.submit(form);
    await waitFor(() =>
      expect(deleteSpy).toHaveBeenCalledWith({
        confirm: "testuser",
        password: "pw",
      }),
    );
    await waitFor(() => expect(logout).toHaveBeenCalled());
  });
});
