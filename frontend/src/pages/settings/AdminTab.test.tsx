import { describe, it, expect, beforeEach, afterEach, spyOn } from "bun:test";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import type { ReactNode } from "react";
import "../../i18n";
import * as api from "../../api";

function newTestClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function wrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <MemoryRouter>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </MemoryRouter>
    );
  };
}

const { default: AdminTab } = await import("./AdminTab");

let spies: ReturnType<typeof spyOn>[] = [];

beforeEach(() => {
  spies = [
    spyOn(api, "getJobs").mockResolvedValue({
      crons: [],
      stats: {},
      recentJobs: [],
      backgroundJobsEnabled: true,
      backupEnabled: false,
    }),
    spyOn(api, "getAdminSettings").mockResolvedValue({
      oidc_configured: false,
      oidc: {
        issuer_url: { source: "unset", value: "" },
        client_id: { source: "unset", value: "" },
        client_secret: { source: "unset", value: "" },
        redirect_uri: { source: "unset", value: "" },
      },
      jellyfin: {
        server_url: { source: "unset", value: "" },
        api_key_configured: false,
      },
      signup_invite_only: false,
    } as any),
    spyOn(api, "getAdminConfig").mockResolvedValue({
      safe: [],
      secrets: [],
    } as any),
    spyOn(api, "getAdminLogs").mockResolvedValue({
      entries: [],
    } as any),
  ];
});

afterEach(() => {
  cleanup();
  for (const spy of spies) spy.mockRestore();
  spies = [];
});

describe("AdminTab", () => {
  it("renders without crashing", async () => {
    const client = newTestClient();
    render(<AdminTab />, { wrapper: wrapper(client) });

    await waitFor(() => {
      expect(screen.getByText("Background jobs")).toBeDefined();
    });
  });

  it("shows empty jobs message when no crons configured", async () => {
    const client = newTestClient();
    render(<AdminTab />, { wrapper: wrapper(client) });

    await waitFor(() => {
      expect(screen.getByText("No scheduled jobs configured.")).toBeDefined();
    });
  });

  it("shows OIDC config section", async () => {
    const client = newTestClient();
    render(<AdminTab />, { wrapper: wrapper(client) });

    await waitFor(() => {
      expect(screen.getByText("OpenID Connect")).toBeDefined();
    });
  });

  it("shows maintenance section", async () => {
    const client = newTestClient();
    render(<AdminTab />, { wrapper: wrapper(client) });

    await waitFor(() => {
      expect(screen.getByText("Maintenance")).toBeDefined();
    });
  });

  it("links to user management first and has no duplicate run-all button (#1415)", async () => {
    render(<AdminTab />, { wrapper: wrapper(newTestClient()) });

    await screen.findByText("Maintenance");
    const links = screen.getAllByRole("link");
    expect(links[0].getAttribute("href")).toBe("/admin/users");
    expect(links[0].textContent).toContain("Manage users");
    expect(screen.queryByRole("button", { name: /run all jobs/i })).toBeNull();
    expect(screen.getByRole("button", { name: /flush cache/i })).toBeDefined();
  });

  it("titles the OIDC card while it loads", () => {
    (api.getAdminSettings as any).mockImplementation(
      () => new Promise(() => {}),
    );
    render(<AdminTab />, { wrapper: wrapper(newTestClient()) });

    expect(screen.getByText("OpenID Connect")).toBeDefined();
    expect(screen.queryByText("Admin settings")).toBeNull();
  });
});

describe("Local jobs", () => {
  it("explains disabled jobs and leaves cache maintenance available", async () => {
    (api.getJobs as any).mockResolvedValue({
      crons: [],
      stats: {},
      recentJobs: [],
      backgroundJobsEnabled: false,
      backupEnabled: false,
    });
    render(<AdminTab />, { wrapper: wrapper(newTestClient()) });
    expect(
      await screen.findByText(/Background jobs are disabled/),
    ).toBeDefined();
    expect(screen.queryByText("No scheduled jobs configured.")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Backup now" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Flush cache" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("uses the local cron stats and enables backups when configured", async () => {
    (api.getJobs as any).mockResolvedValue({
      crons: [
        {
          name: "sync-titles",
          cron: "0 3 * * *",
          last_run: null,
          next_run: "2027-01-03T03:00:00Z",
          enabled: 1,
        },
        {
          name: "sync-episodes",
          cron: "30 3 * * *",
          last_run: null,
          next_run: "2027-01-03T03:30:00Z",
          enabled: 0,
        },
      ],
      stats: {
        "sync-titles": { pending: 1, running: 1, failed: 0, completed: 5 },
      },
      recentJobs: [],
      backgroundJobsEnabled: true,
      backupEnabled: true,
    });
    render(<AdminTab />, { wrapper: wrapper(newTestClient()) });
    expect(await screen.findByText("Sync Titles")).toBeDefined();
    expect(screen.getByText("1 pending")).toBeDefined();
    expect(screen.getByText("Running")).toBeDefined();
    const buttons = screen.getAllByRole("button", { name: "Run now" });
    expect(buttons.map((button) => button.hasAttribute("disabled"))).toEqual([
      false,
      true,
    ]);
    expect(
      screen
        .getByRole("button", { name: "Backup now" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
});

describe("OIDC settings", () => {
  it("does not offer to save an empty form after a failed settings read", async () => {
    (api.getAdminSettings as any).mockRejectedValue(new Error("network"));
    render(<AdminTab />, { wrapper: wrapper(newTestClient()) });
    expect(
      await screen.findByText(/Could not load OIDC settings/),
    ).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Save OIDC settings" }),
    ).toBeNull();
  });

  it("shows the callback address and lets BASE_URL drive the default", async () => {
    render(<AdminTab />, { wrapper: wrapper(newTestClient()) });
    const redirect = await screen.findByRole("textbox", {
      name: "Redirect URI",
    });
    expect(redirect.getAttribute("placeholder")).toBe(
      `${window.location.origin}/api/auth/callback/pocketid`,
    );
    expect((redirect as HTMLInputElement).value).toBe("");
  });

  it("does not erase DB settings hidden behind env overrides", async () => {
    (api.getAdminSettings as any).mockResolvedValue({
      oidc_configured: true,
      oidc: {
        issuer_url: { source: "env", value: "https://id.example.com" },
        client_id: { source: "db", value: "client" },
        client_secret: { source: "env", value: "********" },
        redirect_uri: {
          source: "env",
          value: "https://watch.example.com/api/auth/callback/pocketid",
        },
      },
      jellyfin: {
        server_url: { source: "unset", value: "" },
        api_key_configured: false,
      },
    });
    const save = spyOn(api, "updateAdminSettings").mockResolvedValue({
      success: true,
      oidc_configured: true,
      jellyfin_configured: false,
      signup_invite_only: false,
    });
    spies.push(save);
    render(<AdminTab />, { wrapper: wrapper(newTestClient()) });
    await screen.findByDisplayValue("client");
    fireEvent.click(screen.getByRole("button", { name: "Save OIDC settings" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({ oidc_client_id: "client" }),
    );
  });
});

describe("Jellyfin settings", () => {
  it("saves the server URL and API key without requiring a secret readback", async () => {
    const save = spyOn(api, "updateAdminSettings").mockResolvedValue({
      success: true,
      oidc_configured: false,
      jellyfin_configured: true,
      signup_invite_only: false,
    });
    spies.push(save);
    render(<AdminTab />, { wrapper: wrapper(newTestClient()) });

    fireEvent.change(
      await screen.findByRole("textbox", { name: "Server URL" }),
      {
        target: { value: "http://jellyfin:8096" },
      },
    );
    fireEvent.change(screen.getByLabelText("API key"), {
      target: { value: "synthetic-key" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save Jellyfin connection" }),
    );

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        jellyfin_server_url: "http://jellyfin:8096",
        jellyfin_api_key: "synthetic-key",
      }),
    );
  });
});

describe("Registration settings", () => {
  it("saves the invite-only signup option", async () => {
    const save = spyOn(api, "updateAdminSettings").mockResolvedValue({
      success: true,
      oidc_configured: false,
      jellyfin_configured: false,
      signup_invite_only: true,
    });
    spies.push(save);
    render(<AdminTab />, { wrapper: wrapper(newTestClient()) });

    const toggle = await screen.findByRole("switch", {
      name: "Require an invitation to sign up",
    });
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({ signup_invite_only: true }),
    );
  });
});
