import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast, Toaster } from "sonner";
import "../i18n";
import * as api from "../api";
import StatusPicker from "../components/StatusPicker";

let spies: ReturnType<typeof spyOn>[] = [];
let updateStatus: ReturnType<typeof spyOn<typeof api, "updateTrackedStatus">>;
let updateNotes: ReturnType<typeof spyOn<typeof api, "updateTrackedNotes">>;
const id = "tv-1";

beforeEach(() => {
  updateStatus = spyOn(api, "updateTrackedStatus").mockResolvedValue(
    undefined as never,
  );
  updateNotes = spyOn(api, "updateTrackedNotes").mockResolvedValue(undefined);
  spies = [updateStatus, updateNotes];
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  for (const spy of spies) spy.mockRestore();
});

function renderPicker(notes: string | null = null) {
  const statuses: (string | null)[] = [];
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={qc}>
      <StatusPicker
        titleId={id}
        title="Lost"
        notes={notes}
        objectType="SHOW"
        currentStatus="watching"
        onStatusChange={(s) => statuses.push(s)}
      />
      <Toaster />
    </QueryClientProvider>,
  );
  return statuses;
}

function pick(name: string) {
  fireEvent.click(screen.getByRole("button", { name: "Watching" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name }));
}

const QUESTION = "Why did you drop Lost?";
const findInput = () =>
  screen.findByLabelText(QUESTION) as Promise<HTMLInputElement>;
const isOpen = () => screen.queryByLabelText(QUESTION) !== null;

describe("drop note prompt", () => {
  it("saves the status first, then the trimmed note", async () => {
    const statuses = renderPicker();
    pick("Dropped");
    const input = await findInput();
    expect(statuses).toEqual(["dropped"]);
    expect(updateNotes).not.toHaveBeenCalled();
    expect(input.maxLength).toBe(500);

    fireEvent.change(input, { target: { value: "  too slow " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(updateNotes).toHaveBeenCalledWith(id, "too slow"),
    );
    await waitFor(() => expect(isOpen()).toBe(false));
  });

  it("is skipped with one click and writes nothing", async () => {
    renderPicker("old reason");
    pick("Dropped");
    await findInput();
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(updateNotes).not.toHaveBeenCalled();
  });

  it("prefills an existing note", async () => {
    renderPicker("lost interest after S2");
    pick("Dropped");
    expect((await findInput()).value).toBe("lost interest after S2");
  });

  it("keeps the text when saving fails", async () => {
    updateNotes.mockRejectedValue(new Error("boom"));
    renderPicker();
    pick("Dropped");
    const input = await findInput();
    fireEvent.change(input, { target: { value: "too slow" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Could not save your note. Please try again.");
    expect((await findInput()).value).toBe("too slow");
  });

  it("does not ask when the status change fails or is not a drop", async () => {
    updateStatus.mockRejectedValueOnce(new Error("boom"));
    renderPicker();
    pick("Dropped");
    await waitFor(() => expect(updateStatus).toHaveBeenCalledTimes(1));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(isOpen()).toBe(false);
    pick("On Hold");
    await waitFor(() => expect(updateStatus).toHaveBeenCalledTimes(2));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(isOpen()).toBe(false);
  });
});
