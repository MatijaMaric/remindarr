import { describe, it, expect, afterEach } from "bun:test";
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import "../i18n";
import { apiMock, resetApiMock } from "../test-utils/apiMock";
import type { StatsResponse } from "../types";

function newTestClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

const baseStats: StatsResponse = {
  overview: {
    tracked_movies: 5,
    tracked_shows: 10,
    watched_movies: 3,
    watched_episodes: 50,
    watch_time_minutes: 3000,
    watch_time_minutes_movies: 360,
    watch_time_minutes_shows: 2640,
  },
  genres: [],
  languages: [],
  monthly: [],
  shows_by_status: {
    watching: 0,
    caught_up: 0,
    completed: 0,
    not_started: 0,
    unreleased: 0,
    on_hold: 0,
    dropped: 0,
    plan_to_watch: 0,
  },
};

apiMock.getStats.mockImplementation(() => Promise.resolve(baseStats));

const { StatsView, formatEta, formatTime } = await import("./StatsPage");

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={newTestClient()}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

afterEach(() => {
  cleanup();
  resetApiMock();
  apiMock.getStats.mockImplementation(() => Promise.resolve(baseStats));
});

describe("StatsView", () => {
  it("shows six overview cards with the TV/movie split under Watch Time", async () => {
    render(<StatsView />, { wrapper: Wrapper });
    await screen.findByText("Watch Time");
    for (const label of [
      "Movies Watched",
      "Episodes Watched",
      "Shows Tracked",
      "Movies Tracked",
      "Watch Time",
      "Watchlist ETA",
    ])
      expect(screen.getByText(label)).toBeDefined();
    // 3000 min total = 2640 TV + 360 movies.
    expect(screen.getByText("50h")).toBeDefined();
    expect(screen.getByText("TV 44h · Movies 6h")).toBeDefined();
    // The separate TV/movie watch-time cards repeated these numbers.
    expect(screen.queryByText("TV Watch Time")).toBeNull();
    expect(screen.queryByText("Movie Watch Time")).toBeNull();
    expect(screen.getAllByText("50")).toHaveLength(1);
  });

  it("explains omitted unknown episode durations", async () => {
    apiMock.getStats.mockImplementation(() =>
      Promise.resolve({
        ...baseStats,
        overview: { ...baseStats.overview, watch_time_unknown_episodes: 2 },
      }),
    );
    render(<StatsView />, { wrapper: Wrapper });
    await waitFor(() =>
      expect(
        screen.getByText(
          "2 watched episodes have unknown duration; time totals exclude them.",
        ),
      ).toBeDefined(),
    );
  });

  it("shows error message when stats fetch fails", async () => {
    apiMock.getStats.mockImplementation(() =>
      Promise.reject(new Error("Server error")),
    );
    render(<StatsView />, { wrapper: Wrapper });
    await waitFor(() =>
      expect(
        screen.getByText("Failed to load stats. Please try again."),
      ).toBeDefined(),
    );

    apiMock.getStats.mockImplementation(() => Promise.resolve(baseStats));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Watch Time")).toBeDefined();
  });

  it("renders the Watchlist ETA tile with dash when pace is undefined", async () => {
    render(<StatsView />, { wrapper: Wrapper });
    await waitFor(() => {
      expect(screen.getByText("Watchlist ETA")).toBeDefined();
    });
    expect(screen.getByText("—")).toBeDefined();
  });

  it("renders the Watchlist ETA tile with dash when pace.watchlistEtaDays is null", async () => {
    apiMock.getStats.mockImplementation(() =>
      Promise.resolve({
        ...baseStats,
        pace: { minutesPerDay: null, watchlistEtaDays: null },
      }),
    );
    render(<StatsView />, { wrapper: Wrapper });
    await waitFor(() => {
      expect(screen.getByText("Watchlist ETA")).toBeDefined();
    });
    expect(screen.getByText("—")).toBeDefined();
  });

  it("renders the Watchlist ETA tile with days value when pace is set", async () => {
    apiMock.getStats.mockImplementation(() =>
      Promise.resolve({
        ...baseStats,
        pace: { minutesPerDay: 60, watchlistEtaDays: 5 },
      }),
    );
    render(<StatsView />, { wrapper: Wrapper });
    await waitFor(() => {
      expect(screen.getByText("Watchlist ETA")).toBeDefined();
    });
    expect(screen.getByText("5d")).toBeDefined();
  });
});

describe("formatEta", () => {
  it("returns — for null", () => {
    expect(formatEta(null)).toBe("—");
  });

  it("returns '< 1 day' for 0 days", () => {
    expect(formatEta(0)).toBe("< 1 day");
  });

  it("returns days for < 7", () => {
    expect(formatEta(3)).toBe("3d");
    expect(formatEta(6)).toBe("6d");
  });

  it("returns weeks for 7–29 days", () => {
    expect(formatEta(7)).toBe("~1w");
    expect(formatEta(14)).toBe("~2w");
    expect(formatEta(21)).toBe("~3w");
  });

  it("returns months for 30+ days", () => {
    expect(formatEta(30)).toBe("~1mo");
    expect(formatEta(90)).toBe("~3mo");
  });
});

describe("formatTime", () => {
  it("formats exact hours", () => {
    expect(formatTime(0)).toBe("0h");
    expect(formatTime(60)).toBe("1h");
    expect(formatTime(600)).toBe("10h");
  });

  it("formats leftover minutes", () => {
    expect(formatTime(45)).toBe("45m");
    expect(formatTime(90)).toBe("1h 30m");
  });
});
