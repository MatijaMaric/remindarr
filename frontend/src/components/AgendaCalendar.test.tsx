import {
  describe,
  test,
  expect,
  afterEach,
  mock,
  beforeEach,
  spyOn,
} from "bun:test";
import {
  render,
  cleanup,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as api from "../api";
import * as AuthContextModule from "../context/AuthContext";

// Mock i18n before anything
import { setLanguage } from "../i18n";
import { toast } from "sonner";

const {
  default: AgendaCalendar,
  dropPremiereDuplicates,
  pickShowEpisode,
} = await import("./AgendaCalendar");

// The agenda's scroll-spy needs an IntersectionObserver; a no-op is enough.
if (!("IntersectionObserver" in globalThis)) {
  Object.defineProperty(globalThis, "IntersectionObserver", {
    value: class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
    configurable: true,
    writable: true,
  });
}

function ep(
  id: number,
  titleId: string,
  airDate: string,
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    title_id: titleId,
    season_number: 1,
    episode_number: id,
    name: `Episode ${id}`,
    overview: null,
    air_date: airDate,
    still_path: null,
    show_title: `Show ${titleId}`,
    poster_url: null,
    is_watched: false,
    offers: [],
    ...extra,
  } as any;
}

function title(
  id: string,
  objectType: "MOVIE" | "SHOW",
  releaseDate: string,
  name = id,
) {
  return {
    id,
    object_type: objectType,
    title: name,
    release_date: releaseDate,
    poster_url: null,
    age_certification: null,
    offers: [],
  } as any;
}

function thisMonth(offset = 0) {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function newTestClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={newTestClient()}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

let useAuthSpy: ReturnType<typeof spyOn<typeof AuthContextModule, "useAuth">>;
let apiSpies: ReturnType<typeof spyOn>[];

beforeEach(() => {
  useAuthSpy = spyOn(AuthContextModule, "useAuth").mockReturnValue({
    user: {
      id: "u1",
      username: "me",
      display_name: "Me",
      auth_provider: "local",
      is_admin: false,
    },
    providers: null,
    loading: false,
    sessionStatus: "authenticated",
    subscriptions: null,
    refreshSubscriptions: mock(() => Promise.resolve()),
    login: mock(() => Promise.resolve()),
    signup: mock(() => Promise.resolve()),
    logout: mock(() => Promise.resolve()),
    refresh: mock(() => Promise.resolve()),
  });
  apiSpies = [
    spyOn(api, "getCalendarTitles").mockResolvedValue({
      titles: [],
      episodes: [],
    } as any),
    spyOn(api, "getCrowdedWeekSettings").mockResolvedValue({
      crowdedWeekThreshold: 5,
      crowdedWeekBadgeEnabled: 1,
    } as any),
    spyOn(api, "watchEpisode").mockResolvedValue(undefined as any),
    spyOn(api, "unwatchEpisode").mockResolvedValue(undefined as any),
    spyOn(api, "watchEpisodesBulk").mockResolvedValue(undefined as any),
    spyOn(api, "watchMovie").mockResolvedValue(undefined as any),
    spyOn(api, "unwatchMovie").mockResolvedValue(undefined as any),
    spyOn(api, "getSubscriptions").mockResolvedValue({
      providerIds: [],
    } as any),
  ];
});

afterEach(() => {
  useAuthSpy.mockRestore();
  apiSpies.forEach((s) => s.mockRestore());
  cleanup();
});

describe("AgendaCalendar", () => {
  test("renders without crashing with mocked api", async () => {
    const searchParams = new URLSearchParams();
    const setSearchParams = mock(() => {});

    const { container } = render(
      <AgendaCalendar
        searchParams={searchParams}
        setSearchParams={setSearchParams as any}
      />,
      { wrapper: Wrapper },
    );

    // Component renders something (even if just a loading state)
    expect(container).toBeDefined();
  });
});

describe("dropPremiereDuplicates", () => {
  test("drops a show title on the day its own episode airs", () => {
    const titles = [title("tv-1", "SHOW", "2026-08-16")];
    const episodes = [ep(1, "tv-1", "2026-08-16")];
    expect(dropPremiereDuplicates(titles, episodes)).toEqual([]);
  });

  test("keeps a show title with no episode that day, and every movie", () => {
    const titles = [
      title("tv-1", "SHOW", "2026-08-16"),
      title("movie-1", "MOVIE", "2026-08-16"),
    ];
    const episodes = [
      ep(1, "tv-1", "2026-08-17"),
      ep(2, "movie-1", "2026-08-16"),
    ];
    expect(dropPremiereDuplicates(titles, episodes).map((t) => t.id)).toEqual([
      "tv-1",
      "movie-1",
    ]);
  });
});

describe("pickShowEpisode", () => {
  test("prefers the first unwatched episode, else the first", () => {
    const watched = ep(1, "tv-1", "2026-08-13", { is_watched: true });
    const unwatched = ep(2, "tv-1", "2026-08-13");
    expect(pickShowEpisode([watched, unwatched]).id).toBe(2);
    expect(pickShowEpisode([watched]).id).toBe(1);
  });
});

describe("AgendaCalendar layout and paging", () => {
  function renderAgenda(params = "") {
    return render(
      <AgendaCalendar
        searchParams={new URLSearchParams(params)}
        setSearchParams={mock(() => {}) as any}
      />,
      { wrapper: Wrapper },
    );
  }

  test("draws one card per show per day, with its episode count", async () => {
    const day = `${thisMonth()}-10`;
    apiSpies[0].mockImplementation((async ({ month }: { month: string }) =>
      month === thisMonth()
        ? {
            titles: [],
            episodes: [
              ep(1, "tv-1", day),
              ep(2, "tv-1", day),
              ep(3, "tv-1", day),
              ep(4, "tv-2", day),
            ],
          }
        : { titles: [], episodes: [] }) as any);

    renderAgenda();

    const cards = await screen.findAllByTestId("agenda-show-card");
    expect(cards.length).toBe(2);
    expect(screen.getByText("3 Episodes")).toBeDefined();
    expect(screen.getByText("2 items")).toBeDefined();
  });

  test("shows releases as compact rows and drops the premiere duplicate", async () => {
    const day = `${thisMonth()}-12`;
    apiSpies[0].mockImplementation((async ({ month }: { month: string }) =>
      month === thisMonth()
        ? {
            titles: [
              title("movie-1", "MOVIE", day, "Big Movie"),
              title("tv-9", "SHOW", day, "Show tv-9"),
            ],
            episodes: [ep(9, "tv-9", day)],
          }
        : { titles: [], episodes: [] }) as any);

    renderAgenda();

    const rows = await screen.findAllByTestId("agenda-title-row");
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain("Big Movie");
    expect(rows[0].textContent).toContain("Movie");
    expect(rows[0].getAttribute("href")).toBe("/title/movie-1");
    expect(screen.getAllByTestId("agenda-show-card").length).toBe(1);
  });

  test("starts on the month in ?month= instead of today", async () => {
    renderAgenda("month=2024-03");
    await waitFor(() => expect(apiSpies[0]).toHaveBeenCalledTimes(3));
    const months = apiSpies[0].mock.calls.map((c: any[]) => c[0].month).sort();
    expect(months).toEqual(["2024-02", "2024-03", "2024-04"]);
  });

  test("earlier and later buttons each load one more month", async () => {
    renderAgenda("month=2024-03");
    const earlier = await screen.findByRole("button", {
      name: `Show ${new Date(2024, 0, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" })}`,
    });
    const later = screen.getByRole("button", {
      name: `Show ${new Date(2024, 4, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" })}`,
    });

    fireEvent.click(later);
    await waitFor(() => expect(apiSpies[0]).toHaveBeenCalledTimes(4));
    expect(apiSpies[0].mock.calls[3][0].month).toBe("2024-05");
    await waitFor(() => expect(earlier.hasAttribute("disabled")).toBe(false));

    fireEvent.click(earlier);
    await waitFor(() => expect(apiSpies[0]).toHaveBeenCalledTimes(5));
    expect(apiSpies[0].mock.calls[4][0].month).toBe("2024-01");

    // No request happens without a click.
    await new Promise((r) => setTimeout(r, 50));
    expect(apiSpies[0]).toHaveBeenCalledTimes(5);
  });
});

describe("AgendaCalendar load failures and stale responses", () => {
  const empty = { titles: [], episodes: [], count: 0 };
  const monthLabel = (year: number, month: number) =>
    new Date(year, month - 1, 1).toLocaleDateString(undefined, {
      month: "long",
      year: "numeric",
    });
  const agenda = (params: string) => (
    <AgendaCalendar
      searchParams={new URLSearchParams(params)}
      setSearchParams={mock(() => {}) as any}
    />
  );

  test("shows an error with Retry, not the empty state, when every month fails", async () => {
    apiSpies[0].mockRejectedValue(new Error("network"));
    render(agenda("month=2024-03"), { wrapper: Wrapper });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Failed to load calendar");
    expect(screen.queryByText("No items for this period.")).toBeNull();

    apiSpies[0].mockResolvedValue(empty as any);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No items for this period.")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("keeps loaded months when one fails, and Retry fetches only that one", async () => {
    let failApril = true;
    apiSpies[0].mockImplementation((async ({ month }: { month: string }) => {
      if (month === "2024-04" && failApril) throw new Error("network");
      return {
        ...empty,
        titles: [title(`movie-${month}`, "MOVIE", `${month}-10`)],
      };
    }) as any);
    render(agenda("month=2024-03"), { wrapper: Wrapper });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(monthLabel(2024, 4));
    expect(screen.getByText("movie-2024-02")).toBeDefined();
    expect(screen.getByText("movie-2024-03")).toBeDefined();

    failApril = false;
    apiSpies[0].mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("movie-2024-04")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("movie-2024-03")).toBeDefined();
    expect(apiSpies[0].mock.calls.map((c: any[]) => c[0].month)).toEqual([
      "2024-04",
    ]);
  });

  test("a failed month between two loaded ones is not reported as a gap", async () => {
    apiSpies[0].mockImplementation((async ({ month }: { month: string }) => {
      if (month === "2024-03") throw new Error("network");
      return {
        ...empty,
        titles: [title(`movie-${month}`, "MOVIE", `${month}-10`)],
      };
    }) as any);
    render(agenda("month=2024-03"), { wrapper: Wrapper });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(monthLabel(2024, 3));
    expect(screen.queryByText(/No releases/)).toBeNull();
    const follows = (a: Element, b: Element) =>
      !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(screen.getByText("movie-2024-02"), alert)).toBe(true);
    expect(follows(alert, screen.getByText("movie-2024-04"))).toBe(true);
  });

  test("a failed Show month click reports it and can be clicked again", async () => {
    const toastSpy = spyOn(toast, "error").mockReturnValue(1);
    try {
      render(agenda("month=2024-03"), { wrapper: Wrapper });
      const name = `Show ${monthLabel(2024, 5)}`;
      const later = await screen.findByRole("button", { name });

      apiSpies[0].mockRejectedValueOnce(new Error("network"));
      fireEvent.click(later);
      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith(
          `Couldn't load ${monthLabel(2024, 5)}.`,
        ),
      );
      await waitFor(() => expect(later.hasAttribute("disabled")).toBe(false));

      fireEvent.click(screen.getByRole("button", { name }));
      expect(
        await screen.findByRole("button", {
          name: `Show ${monthLabel(2024, 6)}`,
        }),
      ).toBeDefined();
      expect(apiSpies[0].mock.calls.at(-1)?.[0].month).toBe("2024-05");
    } finally {
      toastSpy.mockRestore();
    }
  });

  test("a slow response for the previous filter does not replace newer data", async () => {
    const releaseMovies: (() => void)[] = [];
    apiSpies[0].mockImplementation((({
      month,
      type,
    }: {
      month: string;
      type?: string;
    }) => {
      const kind = type === "MOVIE" ? "MOVIE" : "SHOW";
      const response = {
        ...empty,
        titles: [title(`${kind}-${month}`, kind, `${month}-10`)],
      };
      if (kind === "SHOW") return Promise.resolve(response);
      return new Promise((resolve) =>
        releaseMovies.push(() => resolve(response)),
      );
    }) as any);

    const { rerender } = render(agenda("month=2024-03&type=MOVIE"), {
      wrapper: Wrapper,
    });
    await waitFor(() => expect(releaseMovies.length).toBe(3));
    rerender(agenda("month=2024-03&type=SHOW"));
    expect(await screen.findByText("SHOW-2024-03")).toBeDefined();

    releaseMovies.forEach((release) => release());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("MOVIE-2024-03")).toBeNull();
    expect(screen.getByText("SHOW-2024-03")).toBeDefined();
  });

  test("a slow response for the previous date does not replace the jump target", async () => {
    const releaseOld: (() => void)[] = [];
    apiSpies[0].mockImplementation((({ month }: { month: string }) => {
      const response = {
        ...empty,
        titles: [title(`movie-${month}`, "MOVIE", `${month}-10`)],
      };
      if (!month.startsWith("2024")) return Promise.resolve(response);
      return new Promise((resolve) => releaseOld.push(() => resolve(response)));
    }) as any);

    render(agenda("month=2024-03"), { wrapper: Wrapper });
    await waitFor(() => expect(releaseOld.length).toBe(3));
    fireEvent.click(screen.getByRole("button", { name: /2024/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Go to today" }));
    expect(await screen.findByText(`movie-${thisMonth()}`)).toBeDefined();

    releaseOld.forEach((release) => release());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("movie-2024-03")).toBeNull();
    expect(screen.getByText(`movie-${thisMonth()}`)).toBeDefined();
  });
});

describe("AgendaCalendar labels", () => {
  afterEach(async () => {
    await setLanguage("en");
    localStorage.removeItem("remindarr:language");
  });

  test("marks the active type filter for assistive tech", async () => {
    render(
      <AgendaCalendar
        searchParams={new URLSearchParams("type=MOVIE")}
        setSearchParams={mock(() => {}) as any}
      />,
      { wrapper: Wrapper },
    );
    const pressed = (name: string) =>
      screen.getByRole("button", { name }).getAttribute("aria-pressed");
    expect(pressed("Movies")).toBe("true");
    expect(pressed("All")).toBe("false");
    expect(pressed("Shows")).toBe("false");
    await screen.findByText("No items for this period.");
  });

  test("renders in German", async () => {
    await setLanguage("de");
    apiSpies[0].mockImplementation((async ({ month }: { month: string }) =>
      month === "2024-03"
        ? {
            titles: [title("movie-1", "MOVIE", "2024-03-20")],
            // Monday to Friday of one week: enough for the crowded banner.
            episodes: [4, 5, 6, 7, 8].map((d) =>
              ep(d, `tv-${d}`, `2024-03-0${d}`),
            ),
          }
        : { titles: [], episodes: [] }) as any);
    render(
      <AgendaCalendar
        searchParams={new URLSearchParams("month=2024-03")}
        setSearchParams={mock(() => {}) as any}
      />,
      { wrapper: Wrapper },
    );

    expect((await screen.findAllByText("1 Eintrag")).length).toBe(6);
    expect(screen.getAllByText("Volle Woche").length).toBe(1);
    expect(screen.getByText(/Keine Veröffentlichungen/)).toBeDefined();
    for (const name of ["Alle", "Filme", "Serien", "Gesehene ausblenden"]) {
      expect(screen.getByRole("button", { name })).toBeDefined();
    }
  });
});
