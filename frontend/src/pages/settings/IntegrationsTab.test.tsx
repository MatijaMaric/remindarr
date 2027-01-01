import { describe, it, expect, beforeEach, afterEach, spyOn } from "bun:test";
import {
  render,
  screen,
  waitFor,
  cleanup,
  fireEvent,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { userEvent } from "storybook/test";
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
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
}

const { default: IntegrationsTab } = await import("./IntegrationsTab");

let spies: ReturnType<typeof spyOn>[] = [];

beforeEach(() => {
  spies = [
    spyOn(api, "getIntegrations").mockResolvedValue({
      integrations: [],
    } as any),
    spyOn(api, "getFeedToken").mockResolvedValue({ token: null } as any),
    spyOn(api, "getKioskToken").mockResolvedValue({ token: null } as any),
    spyOn(api, "getWatchlistShareToken").mockResolvedValue({
      token: null,
    } as any),
    spyOn(api, "getJellyfinProfile").mockResolvedValue({
      profileName: "",
      serverConfigured: true,
    }),
    spyOn(api, "updateJellyfinProfile").mockResolvedValue({
      profileName: "Alice",
      syncQueued: true,
    }),
    spyOn(api, "triggerJellyfinSync").mockResolvedValue({ queued: true }),
  ];
});

afterEach(() => {
  cleanup();
  for (const spy of spies) spy.mockRestore();
  spies = [];
});

describe("IntegrationsTab", () => {
  it("renders without crashing", async () => {
    const client = newTestClient();
    render(<IntegrationsTab />, { wrapper: wrapper(client) });

    // PlexSection returns null while loading, then renders Connect button
    await waitFor(() => {
      expect(screen.getByText("Connect Plex")).toBeDefined();
    });
  });

  it("shows feed generate button when no feed token", async () => {
    const client = newTestClient();
    render(<IntegrationsTab />, { wrapper: wrapper(client) });

    await waitFor(() => {
      // "Generate Feed URL" is the translated text for feed.generate
      expect(screen.getByText("Generate Feed URL")).toBeDefined();
    });
  });

  it("shows watchlist section", async () => {
    const client = newTestClient();
    render(<IntegrationsTab />, { wrapper: wrapper(client) });

    await waitFor(() => {
      // "Watchlist" is the translated text for profile.watchlist
      expect(screen.getByText("Watchlist")).toBeDefined();
    });
  });

  it("saves the selected Jellyfin profile and can queue a favorites sync", async () => {
    const update = api.updateJellyfinProfile;
    const sync = api.triggerJellyfinSync;
    const client = newTestClient();
    render(<IntegrationsTab />, { wrapper: wrapper(client) });

    fireEvent.change(
      await screen.findByRole("textbox", { name: "Jellyfin profile name" }),
      { target: { value: "Alice" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("Alice"));

    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByText("Jellyfin favorites sync queued."),
    ).toBeDefined();
  });
});

describe("JSON watchlist import", () => {
  it("opens the chooser from a focusable button and retains focus on cancellation", async () => {
    render(<IntegrationsTab />, { wrapper: wrapper(newTestClient()) });
    const button = screen.getByRole("button", { name: "Import" });
    const input = screen.getByLabelText("Import Watchlist") as HTMLInputElement;
    const click = spyOn(input, "click");
    spies.push(click);

    button.focus();
    expect(button.tabIndex).toBe(0);
    expect(button.getAttribute("type")).toBe("button");
    const user = userEvent.setup();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(click).toHaveBeenCalledTimes(2);
    fireEvent(input, new Event("cancel", { bubbles: true }));
    expect(document.activeElement).toBe(button);
  });

  it("announces failure, blocks reentry while importing and permits the same file again", async () => {
    let rejectImport!: (error: Error) => void;
    const importFile = spyOn(api, "importWatchlist")
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectImport = reject;
          }),
      )
      .mockResolvedValue({ imported: 1, skipped: 0 });
    spies.push(importFile);
    render(<IntegrationsTab />, { wrapper: wrapper(newTestClient()) });
    const button = screen.getByRole("button", { name: "Import" });
    const input = screen.getByLabelText("Import Watchlist") as HTMLInputElement;
    const click = spyOn(input, "click");
    spies.push(click);
    const file = new File(["{}"], "watchlist.json", {
      type: "application/json",
    });

    button.focus();
    fireEvent.change(input, { target: { files: [file] } });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(input.disabled).toBe(true);
    fireEvent.click(button);
    expect(click).not.toHaveBeenCalled();
    rejectImport(new Error("Import unavailable"));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "Import unavailable",
      ),
    );
    expect(button.getAttribute("aria-disabled")).toBe("false");
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(button);

    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("1"),
    );
    expect(importFile).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert").textContent).toBe("");
    expect(input.value).toBe("");
  });
});

it("JSON import invalidates fresh library, detail, home, stats and discovery caches", async () => {
  spies.push(
    spyOn(api, "importWatchlist").mockResolvedValue({
      imported: 1,
      skipped: 0,
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: 300_000, retry: false } },
  });
  const keys = ["tracked", "title-detail", "home", "stats", "suggestions"];
  keys.forEach((key) => client.setQueryData([key], { old: true }));
  render(<IntegrationsTab />, { wrapper: wrapper(client) });
  fireEvent.change(screen.getByLabelText("Import Watchlist"), {
    target: {
      files: [new File(["{}"], "library.json", { type: "application/json" })],
    },
  });
  await waitFor(() =>
    keys.forEach((key) =>
      expect(client.getQueryState([key])?.isInvalidated).toBe(true),
    ),
  );
});

it("CSV import has one file picker, reachable by its label (#1415)", async () => {
  const importCsv = spyOn(api, "importCsv").mockResolvedValue({
    imported: 2,
    failed: 0,
    skipped: 0,
  } as any);
  spies.push(importCsv);
  const { container } = render(<IntegrationsTab />, {
    wrapper: wrapper(newTestClient()),
  });

  expect(
    container.querySelectorAll('input[accept=".csv,text/csv"]'),
  ).toHaveLength(1);
  expect(screen.queryByText("Choose CSV file")).toBeNull();
  const input = screen.getByLabelText(/drag and drop a csv file/i);
  fireEvent.change(input, {
    target: { files: [new File(["a"], "list.csv", { type: "text/csv" })] },
  });
  await waitFor(() => expect(importCsv).toHaveBeenCalledTimes(1));
  expect(await screen.findByText("2 titles imported.")).toBeDefined();
});

const findDialog = () =>
  document.querySelector<HTMLElement>('[role="alertdialog"]');

function openDialog(button: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(button);
  return waitFor(() => {
    const dialog = findDialog();
    if (!dialog) throw new Error("dialog not open");
    return dialog;
  });
}

function expectDialogClosed() {
  // Compare to a boolean: a failing expect(element) prints the whole DOM tree,
  // which takes seconds per retry.
  return waitFor(() => expect(findDialog() === null).toBe(true));
}

describe("token confirmations (#1498)", () => {
  const CASES = [
    ["getFeedToken", "regenerateFeedToken", "Regenerate URL", "stops updating"],
    ["getKioskToken", "regenerateKioskToken", "Regenerate", "TV or screen"],
    ["getKioskToken", "revokeKioskToken", "Revoke", "TV or screen"],
    [
      "getWatchlistShareToken",
      "regenerateWatchlistShareToken",
      "Regenerate",
      "loses access",
    ],
    [
      "getWatchlistShareToken",
      "revokeWatchlistShareToken",
      "Revoke",
      "loses access",
    ],
  ] as const;

  for (const [getter, action, label, consequence] of CASES) {
    it(`${action} asks first: Cancel calls nothing, Confirm calls once`, async () => {
      (api[getter] as any).mockResolvedValue({ token: "tok" });
      const act = spyOn(api, action).mockResolvedValue({
        token: "new",
      } as any);
      spies.push(act);
      render(<IntegrationsTab />, { wrapper: wrapper(newTestClient()) });

      let dialog = await openDialog(await screen.findByText(label));
      expect(dialog.textContent).toContain(consequence);
      fireEvent.click(within(dialog).getByText("Cancel"));
      await expectDialogClosed();
      expect(act).not.toHaveBeenCalled();

      dialog = await openDialog(screen.getByText(label));
      fireEvent.click(within(dialog).getByText(label));
      await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    });
  }

  it("first-time generate stays one click", async () => {
    const generate = spyOn(api, "regenerateFeedToken").mockResolvedValue({
      token: "new",
    } as any);
    spies.push(generate);
    render(<IntegrationsTab />, { wrapper: wrapper(newTestClient()) });

    fireEvent.click(await screen.findByText("Generate Feed URL"));
    await waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
    expect(findDialog() === null).toBe(true);
  });

  it("offers Retry, not one-click Generate, when the token fails to load", async () => {
    (api.getFeedToken as any).mockRejectedValueOnce(new Error("boom"));
    (api.getFeedToken as any).mockResolvedValue({ token: "tok" });
    render(<IntegrationsTab />, { wrapper: wrapper(newTestClient()) });

    const retry = await screen.findByText("Retry");
    expect(screen.queryByText("Generate Feed URL")).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByText("Regenerate URL")).toBeDefined();
  });
});
