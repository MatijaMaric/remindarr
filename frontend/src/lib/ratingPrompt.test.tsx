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
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router";
import { toast, Toaster } from "sonner";
import "../i18n";
import * as api from "../api";
import MovieRow from "../components/MovieRow";
import StatusPicker from "../components/StatusPicker";
import { AuthContext } from "../context/AuthContext";
import { closeRatingPrompt, promptForRating } from "./ratingPrompt";

const UNRATED = {
  user_rating: null,
  aggregated: { HATE: 0, DISLIKE: 0, LIKE: 0, LOVE: 0 },
  friends_ratings: [],
};
const auth = { user: { id: "u1" } } as ComponentProps<
  typeof AuthContext
>["value"];

let spies: ReturnType<typeof spyOn>[] = [];
let getRating: ReturnType<typeof spyOn<typeof api, "getTitleRating">>;
let watchMovie: ReturnType<typeof spyOn<typeof api, "watchMovie">>;
let qc: QueryClient;
// The helper keeps module state per title, so every test uses its own.
let id = "";
let counter = 0;

beforeEach(() => {
  id = `m-${++counter}`;
  localStorage.clear();
  qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  getRating = spyOn(api, "getTitleRating").mockResolvedValue(UNRATED);
  watchMovie = spyOn(api, "watchMovie").mockResolvedValue(undefined);
  spies = [
    getRating,
    watchMovie,
    spyOn(api, "rateTitle").mockResolvedValue(undefined as never),
    spyOn(api, "updateTrackedStatus").mockResolvedValue(undefined as never),
  ];
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  for (const spy of spies) spy.mockRestore();
  localStorage.clear();
});

function renderApp(children?: React.ReactNode) {
  return render(
    <QueryClientProvider client={qc}>
      <AuthContext value={auth}>
        <MemoryRouter>
          {children}
          <Toaster />
        </MemoryRouter>
      </AuthContext>
    </QueryClientProvider>,
  );
}

const prompts = () => screen.queryAllByRole("group", { name: "How was Dune?" });
const ask = () => act(() => promptForRating(qc, id, "Dune"));
const settle = () => act(() => new Promise((r) => setTimeout(r, 50)));

function movieRow() {
  return (
    <MovieRow
      variant="to_watch"
      movies={[
        {
          id,
          title: "Dune",
          release_date: "2021-10-22",
          release_year: 2021,
          poster_url: null,
          offers: [],
        },
      ]}
    />
  );
}

describe("rating prompt", () => {
  it("shows once after a movie is marked watched on Home", async () => {
    renderApp(movieRow());
    fireEvent.click(screen.getByRole("button", { name: /mark watched/i }));
    await waitFor(() => expect(prompts().length).toBe(1));
    expect(screen.getByRole("button", { name: "Love" })).toBeTruthy();
    await ask();
    expect(prompts().length).toBe(1);
  });

  it("stays quiet when marking watched fails", async () => {
    watchMovie.mockRejectedValue(new Error("boom"));
    renderApp(movieRow());
    fireEvent.click(screen.getByRole("button", { name: /mark watched/i }));
    await settle();
    expect(watchMovie).toHaveBeenCalledTimes(1);
    expect(getRating).not.toHaveBeenCalled();
    expect(prompts().length).toBe(0);
  });

  it("shows when a tracked movie is set to completed, which marks it watched", async () => {
    renderApp(
      <StatusPicker
        titleId={id}
        title="Dune"
        notes={null}
        objectType="MOVIE"
        currentStatus={null}
        onStatusChange={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Auto" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Completed" }));
    await waitFor(() => expect(prompts().length).toBe(1));
  });

  it("stays quiet when the title is already rated", async () => {
    getRating.mockResolvedValue({ ...UNRATED, user_rating: "LIKE" });
    renderApp();
    await ask();
    await settle();
    expect(prompts().length).toBe(0);
  });

  it("stays quiet when the current rating cannot be loaded", async () => {
    getRating.mockRejectedValue(new Error("offline"));
    renderApp();
    await ask();
    await settle();
    expect(prompts().length).toBe(0);
  });

  it("remembers a dismissal for that title", async () => {
    renderApp();
    await ask();
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    await waitFor(() => expect(prompts().length).toBe(0));
    getRating.mockClear();
    await ask();
    await settle();
    expect(prompts().length).toBe(0);
    expect(getRating).not.toHaveBeenCalled();
  });

  it("closes after rating", async () => {
    renderApp();
    await ask();
    fireEvent.click(await screen.findByRole("button", { name: "Love" }));
    await waitFor(() => expect(api.rateTitle).toHaveBeenCalledWith(id, "LOVE"));
    await waitFor(() => expect(prompts().length).toBe(0));
  });

  it("closes on unwatch without counting as dismissed", async () => {
    renderApp();
    await ask();
    await waitFor(() => expect(prompts().length).toBe(1));
    act(() => closeRatingPrompt(id));
    await waitFor(() => expect(prompts().length).toBe(0));
    await ask();
    await waitFor(() => expect(prompts().length).toBe(1));
  });

  it("stays quiet when unwatched while the rating is loading", async () => {
    let resolve!: (value: typeof UNRATED) => void;
    getRating.mockImplementation(() => new Promise((r) => (resolve = r)));
    renderApp();
    const pending = promptForRating(qc, id, "Dune");
    await waitFor(() => expect(getRating).toHaveBeenCalled());
    closeRatingPrompt(id);
    resolve(UNRATED);
    await act(() => pending);
    await settle();
    expect(prompts().length).toBe(0);
  });

  it("still works when storage is unavailable", async () => {
    const blocked = () => {
      throw new Error("denied");
    };
    const original = Object.getOwnPropertyDescriptor(
      globalThis,
      "localStorage",
    )!;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: blocked, setItem: blocked },
    });
    try {
      renderApp();
      await ask();
      fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
      await waitFor(() => expect(prompts().length).toBe(0));
    } finally {
      Object.defineProperty(globalThis, "localStorage", original);
    }
  });
});
