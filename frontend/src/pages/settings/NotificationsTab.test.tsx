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
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { setLanguage } from "../../i18n";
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

// Push is unsupported by default so PushNotificationsSection is skipped;
// the push tests below switch it on.
let pushSupported = false;
mock.module("../../lib/push", () => ({
  isPushSupported: () => pushSupported,
  subscribeToPush: mock(() => Promise.resolve({})),
  unsubscribeFromPush: mock(() => Promise.resolve()),
  getExistingSubscription: mock(() => Promise.resolve(null)),
}));

const { default: NotificationsTab } = await import("./NotificationsTab");

let spies: ReturnType<typeof spyOn>[] = [];

beforeEach(() => {
  spies = [
    spyOn(api, "getNotifiers").mockResolvedValue({ notifiers: [] } as any),
    spyOn(api, "getNotifierProviders").mockResolvedValue({
      providers: ["discord"],
    } as any),
    spyOn(api, "getDepartureAlertSettings").mockResolvedValue({
      streamingDeparturesEnabled: true,
      departureAlertLeadDays: 7,
    } as any),
  ];
});

afterEach(() => {
  cleanup();
  for (const spy of spies) spy.mockRestore();
  spies = [];
});

describe("NotificationsTab", () => {
  it("renders without crashing and shows notifiers section", async () => {
    const client = newTestClient();
    render(<NotificationsTab />, { wrapper: wrapper(client) });

    await waitFor(() => {
      expect(screen.getByText("Notifiers")).toBeDefined();
    });
  });

  it("shows departure alerts section", async () => {
    const client = newTestClient();
    render(<NotificationsTab />, { wrapper: wrapper(client) });

    await waitFor(() => {
      expect(screen.getByText("Streaming departure alerts")).toBeDefined();
    });
  });

  it("shows empty notifiers message when no notifiers configured", async () => {
    const client = newTestClient();
    render(<NotificationsTab />, { wrapper: wrapper(client) });

    await waitFor(() => {
      expect(screen.getByText("No notifiers configured.")).toBeDefined();
    });
  });
});

describe("Notifiers load failure", () => {
  it("shows an error with Retry instead of the empty state, and retries", async () => {
    const getNotifiers = api.getNotifiers as any;
    getNotifiers.mockRejectedValueOnce(new Error("boom"));
    const client = newTestClient();
    render(<NotificationsTab />, { wrapper: wrapper(client) });

    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.queryByText("No notifiers configured.")).toBeNull();

    fireEvent.click(retry);
    await waitFor(() => {
      expect(screen.getByText("No notifiers configured.")).toBeDefined();
    });
    expect(getNotifiers).toHaveBeenCalledTimes(2);
  });
});

describe("Push notifications card (#1415)", () => {
  const hadNotification = "Notification" in globalThis;
  beforeEach(() => {
    pushSupported = true;
    if (!hadNotification) {
      (globalThis as any).Notification = {
        permission: "default",
        requestPermission: () => Promise.resolve("default"),
      };
    }
  });
  afterEach(() => {
    pushSupported = false;
    if (!hadNotification) delete (globalThis as any).Notification;
  });

  it("keeps the notifier when push is on for another device", async () => {
    (api.getNotifiers as any).mockResolvedValue({
      notifiers: [
        { id: "wp1", provider: "webpush", enabled: true, config: {} },
      ],
    });
    const del = spyOn(api, "deleteNotifier").mockResolvedValue(
      undefined as any,
    );
    spies.push(del);

    render(<NotificationsTab />, { wrapper: wrapper(newTestClient()) });

    expect(
      await screen.findByText("Push notifications are on for another device"),
    ).toBeDefined();
    expect(del).not.toHaveBeenCalled();
  });
});

describe("Notifier form triggers (#1415)", () => {
  it("offers only triggers that a job reads", async () => {
    const create = spyOn(api, "createNotifier").mockResolvedValue({
      notifier: {},
    } as any);
    spies.push(create);
    render(<NotificationsTab />, { wrapper: wrapper(newTestClient()) });

    fireEvent.click(await screen.findByText("Add notifier"));
    expect(screen.queryByText("Leaving soon alerts")).toBeNull();
    expect(screen.queryByText("Friend activity alerts")).toBeNull();
    expect(screen.getByText("Streaming availability alerts")).toBeDefined();
    expect(screen.getByText("Achievement notifications")).toBeDefined();

    fireEvent.change(screen.getByPlaceholderText(/discord\.com/), {
      target: { value: "https://discord.com/api/webhooks/1/x" },
    });
    fireEvent.submit(screen.getByText("Create notifier").closest("form")!);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const body = create.mock.calls[0][0] as Record<string, unknown>;
    expect(body).not.toHaveProperty("leaving_soon_alerts_enabled");
    expect(body).not.toHaveProperty("friend_activity_alerts_enabled");
  });
});

const DISCORD = {
  id: "n1",
  provider: "discord",
  name: "Discord",
  config: { webhookUrl: "https://discord.com/api/webhooks/1/x" },
  notify_time: "09:00",
  timezone: "UTC",
  enabled: true,
  last_sent_date: null,
  digest_mode: "weekly",
  digest_day: 3,
  streaming_alerts_enabled: true,
};

function mockDiscordNotifier() {
  (api.getNotifiers as any).mockResolvedValue({ notifiers: [DISCORD] });
  spies.push(
    spyOn(api, "getNotifierHistory").mockResolvedValue({
      rows: [],
      successRate: 100,
    } as any),
  );
}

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

describe("Apprise notifier (#1493)", () => {
  const type = (label: RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it("creates with a key and tags, or with service URLs", async () => {
    (api.getNotifierProviders as any).mockResolvedValue({
      providers: ["discord", "apprise"],
    });
    const create = spyOn(api, "createNotifier").mockResolvedValue({
      notifier: {},
    } as any);
    spies.push(create);
    render(<NotificationsTab />, { wrapper: wrapper(newTestClient()) });

    async function submit(fields: [RegExp, string][]) {
      fireEvent.click(await screen.findByText("Add notifier"));
      fireEvent.click(screen.getByRole("button", { name: "Apprise" }));
      type(/^Server URL/, "https://apprise.test");
      for (const [label, value] of fields) type(label, value);
      fireEvent.submit(screen.getByText("Create notifier").closest("form")!);
      await screen.findByText("Notifier created");
      return create.mock.calls.at(-1)![0] as any;
    }

    expect(
      await submit([
        [/^Configuration key/, "my-key"],
        [/^Tags/, "family"],
      ]),
    ).toMatchObject({
      provider: "apprise",
      config: { url: "https://apprise.test", key: "my-key", tags: "family" },
    });
    expect(
      (await submit([[/^Service URLs/, "json://localhost"]])).config,
    ).toEqual({ url: "https://apprise.test", urls: "json://localhost" });
  });

  it("loads the saved config for editing and can switch to service URLs", async () => {
    mockDiscordNotifier();
    (api.getNotifiers as any).mockResolvedValue({
      notifiers: [
        {
          ...DISCORD,
          provider: "apprise",
          config: { url: "https://apprise.test", key: "my-key", tags: "all" },
        },
      ],
    });
    const update = spyOn(api, "updateNotifier").mockResolvedValue({
      notifier: {},
    } as any);
    spies.push(update);
    render(<NotificationsTab />, { wrapper: wrapper(newTestClient()) });

    fireEvent.click(await screen.findByText("Edit"));
    const value = (label: RegExp) =>
      (screen.getByLabelText(label) as HTMLInputElement).value;
    expect(value(/^Configuration key/)).toBe("my-key");
    expect(value(/^Tags/)).toBe("all");

    type(/^Configuration key/, "");
    type(/^Service URLs/, "json://localhost");
    fireEvent.submit(screen.getByText("Update notifier").closest("form")!);
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect((update.mock.calls[0][1] as any).config).toEqual({
      url: "https://apprise.test",
      urls: "json://localhost",
    });
  });
});

describe("Delete notifier confirmation (#1498)", () => {
  async function openDeleteDialog() {
    mockDiscordNotifier();
    const del = spyOn(api, "deleteNotifier").mockResolvedValue(
      undefined as any,
    );
    spies.push(del);
    render(<NotificationsTab />, { wrapper: wrapper(newTestClient()) });

    const dialog = await openDialog(await screen.findByText("Delete"));
    expect(dialog.textContent).toContain("Delete Discord notifier?");
    return { del, dialog };
  }

  it("does nothing on Cancel", async () => {
    const { del, dialog } = await openDeleteDialog();
    fireEvent.click(within(dialog).getByText("Cancel"));
    await expectDialogClosed();
    expect(del).not.toHaveBeenCalled();
  });

  it("deletes exactly once on Confirm, even when double-clicked", async () => {
    const { del, dialog } = await openDeleteDialog();
    const confirm = within(dialog).getByText("Delete");
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await screen.findByText("Notifier deleted")).toBeDefined();
    expect(del).toHaveBeenCalledTimes(1);
    expect(del.mock.calls[0][0]).toBe("n1");
  });
});

describe("Translations (#1498)", () => {
  afterEach(async () => {
    await setLanguage("en");
    localStorage.removeItem("remindarr:language");
  });

  it("follows the UI language, including weekday names", async () => {
    await setLanguage("de");
    mockDiscordNotifier();
    render(<NotificationsTab />, { wrapper: wrapper(newTestClient()) });

    expect(await screen.findByText("Wöchentlich · Mittwoch")).toBeDefined();
    fireEvent.click(screen.getByText("Kanal hinzufügen"));
    for (const day of ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"])
      expect(screen.getByText(day)).toBeDefined();
  });
});
