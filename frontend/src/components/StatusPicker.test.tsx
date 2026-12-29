import { describe, it, expect, afterEach, beforeEach, spyOn } from "bun:test";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { userEvent } from "storybook/test";
import "../i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as api from "../api";
import * as sonner from "sonner";
import StatusPicker from "./StatusPicker";

function newTestClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={newTestClient()}>
      {children}
    </QueryClientProvider>
  );
}

let spies: ReturnType<typeof spyOn>[] = [];

beforeEach(() => {
  spies = [
    spyOn(api, "updateTrackedStatus").mockResolvedValue(undefined as any),
    spyOn(sonner.toast, "error").mockImplementation(() => "1" as any),
  ];
});

afterEach(() => {
  cleanup();
  for (const spy of spies) spy.mockRestore();
  spies = [];
});

describe("StatusPicker", () => {
  it("renders the current status", () => {
    render(
      <StatusPicker
        titleId="t-1"
        title="Lost"
        notes={null}
        objectType="SHOW"
        currentStatus="watching"
        onStatusChange={() => {}}
      />,
      { wrapper: Wrapper },
    );
    expect(screen.getByText(/watching/i)).toBeTruthy();
  });

  it("renders 'Auto' when status is null", () => {
    render(
      <StatusPicker
        titleId="t-1"
        title="Lost"
        notes={null}
        objectType="SHOW"
        currentStatus={null}
        onStatusChange={() => {}}
      />,
      { wrapper: Wrapper },
    );
    expect(screen.getByText(/auto/i)).toBeTruthy();
  });

  it("opens dropdown on click", () => {
    render(
      <StatusPicker
        titleId="t-1"
        title="Lost"
        notes={null}
        objectType="SHOW"
        currentStatus={null}
        onStatusChange={() => {}}
      />,
      { wrapper: Wrapper },
    );
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByRole("menu")).toBeTruthy();
  });

  it("calls api.updateTrackedStatus when an option is clicked", async () => {
    const onStatusChange = spyOn({ fn: (_: string | null) => {} }, "fn");
    render(
      <StatusPicker
        titleId="t-1"
        title="Lost"
        notes={null}
        objectType="SHOW"
        currentStatus={null}
        onStatusChange={onStatusChange}
      />,
      { wrapper: Wrapper },
    );

    fireEvent.click(screen.getByRole("button", { expanded: false }));
    const watchingOption = screen.getByRole("menuitemradio", {
      name: /watching/i,
    });
    fireEvent.click(watchingOption);

    await waitFor(() => {
      expect(api.updateTrackedStatus).toHaveBeenCalledWith("t-1", "watching");
    });
  });

  it("calls onStatusChange callback on success", async () => {
    let called: string | null | undefined = undefined;
    render(
      <StatusPicker
        titleId="t-1"
        title="Lost"
        notes={null}
        objectType="SHOW"
        currentStatus={null}
        onStatusChange={(s) => {
          called = s;
        }}
      />,
      { wrapper: Wrapper },
    );

    fireEvent.click(screen.getByRole("button", { expanded: false }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /watching/i }));

    await waitFor(() => {
      expect(called).toBe("watching");
    });
  });

  it("shows error toast when API call fails", async () => {
    (api.updateTrackedStatus as any).mockRejectedValueOnce(new Error("fail"));

    render(
      <StatusPicker
        titleId="t-1"
        title="Lost"
        notes={null}
        objectType="SHOW"
        currentStatus={null}
        onStatusChange={() => {}}
      />,
      { wrapper: Wrapper },
    );

    fireEvent.click(screen.getByRole("button", { expanded: false }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /watching/i }));

    await waitFor(() => {
      expect(sonner.toast.error).toHaveBeenCalledWith(
        "Failed to update status",
      );
    });
  });

  it("renders movie options for MOVIE objectType", () => {
    render(
      <StatusPicker
        titleId="t-1"
        title="Lost"
        notes={null}
        objectType="MOVIE"
        currentStatus={null}
        onStatusChange={() => {}}
      />,
      { wrapper: Wrapper },
    );

    fireEvent.click(screen.getByRole("button", { expanded: false }));
    const listbox = screen.getByRole("menu");
    expect(listbox.textContent).toContain("Plan to Watch");
    expect(listbox.textContent).not.toContain("Watching");
  });
});

it("moves focus, announces selection, dismisses with Escape and selects status by keyboard", async () => {
  const user = userEvent.setup();
  render(
    <StatusPicker
      titleId="t-1"
      title="Lost"
      notes={null}
      objectType="SHOW"
      currentStatus="watching"
      onStatusChange={() => {}}
    />,
    { wrapper: Wrapper },
  );
  const trigger = screen.getByRole("button", { name: "Watching" });
  trigger.focus();
  await user.keyboard("{ArrowDown}");
  await screen.findByRole("menu");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(
    screen
      .getByRole("menuitemradio", { name: "Watching" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  await user.keyboard("{End}");
  expect(document.activeElement).toBe(
    screen.getByRole("menuitemradio", { name: "Completed" }),
  );
  await user.keyboard("{Home}");
  expect(document.activeElement).toBe(
    screen.getByRole("menuitemradio", { name: "Auto" }),
  );
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(document.activeElement === trigger).toBe(true);
  await waitFor(() =>
    expect(trigger.getAttribute("aria-expanded")).toBe("false"),
  );
  await user.keyboard("{Enter}");
  await screen.findByRole("menu");
  await user.keyboard("d{Enter}");
  await waitFor(() =>
    expect(api.updateTrackedStatus).toHaveBeenCalledWith("t-1", "dropped"),
  );
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
});

it("restores focus after selection while saving and prevents reopening", async () => {
  let finish!: () => void;
  (api.updateTrackedStatus as any).mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const user = userEvent.setup();
  render(
    <StatusPicker
      titleId="t-1"
      title="Lost"
      notes={null}
      objectType="SHOW"
      currentStatus={null}
      onStatusChange={() => {}}
    />,
    { wrapper: Wrapper },
  );
  const trigger = screen.getByRole("button", { name: "Auto" });
  trigger.focus();
  await user.keyboard("{ArrowDown}");
  await screen.findByRole("menu");
  await user.keyboard("{End}{Enter}");
  await waitFor(() => expect(trigger.getAttribute("aria-busy")).toBe("true"));
  await waitFor(() => expect(document.activeElement === trigger).toBe(true));
  expect(screen.queryByRole("menu")).toBeNull();
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("menu")).toBeNull();
  finish();
  await waitFor(() => expect(trigger.getAttribute("aria-busy")).toBe("false"));
  expect(document.activeElement === trigger).toBe(true);
});
