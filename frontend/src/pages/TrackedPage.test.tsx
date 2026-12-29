import {
  describe,
  it,
  expect,
  mock,
  afterEach,
  beforeEach,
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
import {
  MemoryRouter,
  Routes,
  Route,
  Navigate,
  useLocation,
  useNavigate,
} from "react-router";
import { userEvent } from "storybook/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { apiMock, resetApiMock } from "../test-utils/apiMock";
import * as useIsMobileModule from "../hooks/useIsMobile";

function newTestClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

// Initialize i18n before anything else
import "../i18n";

// Mock auth context
mock.module("../context/AuthContext", () => ({
  useAuth: () => ({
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
    login: mock(() => Promise.resolve()),
    signup: mock(() => Promise.resolve()),
    logout: mock(() => Promise.resolve()),
    refresh: mock(() => Promise.resolve()),
  }),
  AuthContext: {
    Provider: ({ children }: { children: ReactNode }) => children,
  },
}));

// File-wide default impls that differ from the shared apiMock defaults.
function applyTrackedDefaults() {
  apiMock.getTrackedTitles.mockImplementation(() =>
    Promise.resolve({ titles: [], count: 0, profile_public: false }),
  );
  apiMock.bulkTrackAction.mockImplementation(() =>
    Promise.resolve({ updated: 0 }),
  );
}

beforeEach(() => {
  applyTrackedDefaults();
});

const { default: TrackedPage } = await import("./TrackedPage");
const { default: MorePage } = await import("./MorePage");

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
});

function makeShow(id: string, status: string | null, overrides = {}) {
  return {
    id,
    object_type: "SHOW",
    title: `Show ${id}`,
    original_title: null,
    release_year: 2024,
    release_date: "2024-01-01",
    runtime_minutes: null,
    short_description: null,
    genres: [],
    imdb_id: null,
    tmdb_id: null,
    poster_url: null,
    age_certification: null,
    original_language: null,
    tmdb_url: null,
    imdb_score: null,
    imdb_votes: null,
    tmdb_score: null,
    is_tracked: true,
    offers: [],
    show_status: status,
    tracked_at: "2024-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeMovie(id: string) {
  return {
    id,
    object_type: "MOVIE",
    title: `Movie ${id}`,
    original_title: null,
    release_year: 2024,
    release_date: "2024-01-01",
    runtime_minutes: 120,
    short_description: null,
    genres: [],
    imdb_id: null,
    tmdb_id: null,
    poster_url: null,
    age_certification: null,
    original_language: null,
    tmdb_url: null,
    imdb_score: null,
    imdb_votes: null,
    tmdb_score: null,
    is_tracked: true,
    offers: [],
    tracked_at: "2024-01-01T00:00:00Z",
  };
}

describe("TrackedPage", () => {
  it("composes title, tag, provider and status filters in List and Grid and restores the URL", async () => {
    const titles = [
      makeShow("alpha", "watching", {
        title: "Alpha",
        tags: ["weekend"],
        offers: [{ provider_id: 8, provider_name: "Netflix" }],
      }),
      makeShow("beta", "watching", {
        title: "Beta",
        tags: ["weekend"],
        offers: [{ provider_id: 9, provider_name: "Prime" }],
      }),
      makeShow("gamma", "completed", {
        title: "Gamma",
        tags: ["weekend"],
        offers: [{ provider_id: 8, provider_name: "Netflix" }],
      }),
    ];
    apiMock.getTrackedTitles.mockResolvedValue({ titles, count: 3 });
    function Location() {
      return <output data-testid="filter-url">{useLocation().search}</output>;
    }
    const tree = () => (
      <QueryClientProvider client={newTestClient()}>
        <MemoryRouter
          initialEntries={[
            "/tracked?tag=weekend&provider=8&status=watching&sort=title",
          ]}
        >
          <TrackedPage />
          <Location />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const rendered = render(tree());
    await screen.findByRole("link", { name: "Alpha" });
    expect(screen.queryByRole("link", { name: "Beta" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Gamma" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Grid" }));
    expect(
      screen.getAllByRole("article").map((el) => el.getAttribute("aria-label")),
    ).toEqual(["Alpha"]);
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "missing" },
    });
    expect(screen.getByText(/No titles match these filters/)).toBeDefined();
    expect(screen.getByTestId("filter-url").textContent).toContain("q=missing");
    fireEvent.click(
      screen.getAllByRole("button", { name: "Clear filters" })[0],
    );
    expect(screen.getAllByRole("article")).toHaveLength(3);
    expect(screen.getByTestId("filter-url").textContent).toBe(
      "?sort=title&view=grid",
    );
    rendered.unmount();
    render(tree());
    await screen.findByRole("link", { name: "Alpha" });
    expect(screen.queryByRole("link", { name: "Beta" })).toBeNull();
  });

  it("exposes existing status, tag and reminder actions from a compact list row", async () => {
    apiMock.getTrackedTitles.mockResolvedValue({
      titles: [makeShow("s1", "watching")],
      count: 1,
    });
    const user = userEvent.setup();
    render(<TrackedPage />, { wrapper: Wrapper });
    const trigger = await screen.findByRole("button", {
      name: "More actions for Show s1",
    });
    trigger.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog");
    expect(screen.getByRole("button", { name: "Auto" })).toBeDefined();
    expect(screen.getByRole("textbox", { name: /tag/i })).toBeDefined();
    expect(
      screen.getAllByRole("button", { pressed: true }).length,
    ).toBeGreaterThan(0);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it("shows loading state initially", () => {
    apiMock.getTrackedTitles.mockImplementation(() => new Promise(() => {}));
    const { container } = render(<TrackedPage />, { wrapper: Wrapper });
    expect(container.querySelector(".animate-pulse")).toBeDefined();
  });

  it("shows error message when fetch fails", async () => {
    apiMock.getTrackedTitles.mockImplementation(() =>
      Promise.reject(new Error("Network error")),
    );
    render(<TrackedPage />, { wrapper: Wrapper });
    await waitFor(() =>
      expect(screen.getByText("An error occurred")).toBeDefined(),
    );
    // A failed load must not read as an empty library (#1478).
    expect(screen.queryByText(/0 titles/)).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();

    apiMock.getTrackedTitles.mockResolvedValue({
      titles: [makeMovie("m1")],
      count: 1,
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("link", { name: "Movie m1" })).toBeDefined();
  });

  it("colours status and rating text with theme tokens, not fixed colours", async () => {
    apiMock.getTrackedTitles.mockResolvedValue({
      titles: [makeShow("s1", "watching", { imdb_score: 8.1 })],
      count: 1,
    });
    render(<TrackedPage />, { wrapper: Wrapper });
    const row = (await screen.findByRole("link", { name: "Show s1" }))
      .parentElement!.parentElement!;
    expect(within(row).getByText("★ 8.1").style.color).toBe("");
    expect(within(row).getByText("Watching").style.color).toBe("");
  });

  it("shows empty message when no tracked titles", async () => {
    apiMock.getTrackedTitles.mockImplementation(() =>
      Promise.resolve({ titles: [], count: 0, profile_public: false }),
    );
    render(<TrackedPage />, { wrapper: Wrapper });
    await waitFor(() =>
      expect(screen.getByText(/No tracked titles yet/)).toBeDefined(),
    );
  });

  it("groups shows by status with section headers", async () => {
    const titles = [
      makeShow("s1", "watching"),
      makeShow("s2", "caught_up"),
      makeShow("s3", "not_started"),
      makeShow("s4", "completed"),
      makeMovie("m1"),
    ];
    apiMock.getTrackedTitles.mockImplementation(() =>
      Promise.resolve({ titles, count: titles.length, profile_public: false }),
    );

    render(<TrackedPage />, { wrapper: Wrapper });

    // Default view is list; switch to grid to see section headers
    await waitFor(() => expect(screen.getByText("Grid")).toBeDefined());
    fireEvent.click(screen.getByText("Grid"));

    await waitFor(() => {
      expect(screen.getByText("Currently Watching (1)")).toBeDefined();
      expect(screen.getByText("Caught Up (1)")).toBeDefined();
      expect(screen.getByText("Not Started (1)")).toBeDefined();
      expect(screen.getByText("Completed (1)")).toBeDefined();
      expect(screen.getByText("Movies (1)")).toBeDefined();
    });
  });

  it("uses manual status for tabs, rows, and grid groups, with Auto fallback", async () => {
    const titles = [
      makeShow("dropped", "watching", { user_status: "dropped" }),
      makeShow("held", "completed", { user_status: "on_hold" }),
      makeShow("done", "watching", { user_status: "completed" }),
      makeShow("auto-watching", "watching", { user_status: null }),
      makeShow("auto-completed", "completed"),
    ];
    apiMock.getTrackedTitles.mockResolvedValue({
      titles,
      count: titles.length,
      profile_public: false,
    });
    render(<TrackedPage />, { wrapper: Wrapper });
    await screen.findByText("Show dropped");

    for (const [tab, names] of [
      ["Watching 1", ["Show auto-watching"]],
      ["Completed 2", ["Show done", "Show auto-completed"]],
      ["On Hold 1", ["Show held"]],
      ["Dropped 1", ["Show dropped"]],
    ] as const) {
      fireEvent.click(screen.getByRole("tab", { name: tab }));
      const panel = screen.getByRole("tabpanel");
      for (const title of titles) {
        expect(within(panel).queryByText(title.title) !== null).toBe(
          names.some((name) => name === title.title),
        );
      }
    }
    fireEvent.click(screen.getByRole("tab", { name: "All 5" }));
    fireEvent.click(screen.getByText("Grid"));
    for (const [heading, names] of [
      ["Currently Watching (1)", ["Show auto-watching"]],
      ["Completed (2)", ["Show done", "Show auto-completed"]],
      ["On Hold (1)", ["Show held"]],
      ["Dropped (1)", ["Show dropped"]],
    ] as const) {
      const group = screen.getByRole("heading", {
        name: heading,
      }).parentElement!;
      expect(
        within(group)
          .getAllByRole("article")
          .map((card) => card.getAttribute("aria-label")),
      ).toEqual([...names]);
    }
  });

  it("does not render empty groups", async () => {
    const titles = [makeShow("s1", "watching"), makeMovie("m1")];
    apiMock.getTrackedTitles.mockImplementation(() =>
      Promise.resolve({ titles, count: titles.length, profile_public: false }),
    );

    render(<TrackedPage />, { wrapper: Wrapper });

    await waitFor(() => expect(screen.getByText("Grid")).toBeDefined());
    fireEvent.click(screen.getByText("Grid"));

    await waitFor(() => {
      expect(screen.getByText("Currently Watching (1)")).toBeDefined();
    });

    // These section headers (h3) should not exist — note that status filter tab buttons
    // like "Completed" and "Watching" are always rendered but as tab buttons, not group headers.
    // Group headers use the pattern "Label (count)" so we check for those specific patterns.
    expect(screen.queryByText("Caught Up (0)")).toBeNull();
    expect(screen.queryByText(/^Caught Up \(/)).toBeNull();
    expect(screen.queryByText("Not Started (0)")).toBeNull();
    expect(screen.queryByText(/^Not Started \(/)).toBeNull();
    expect(screen.queryByText("Unreleased (0)")).toBeNull();
    expect(screen.queryByText(/^Unreleased \(/)).toBeNull();
    expect(screen.queryByText("Completed (0)")).toBeNull();
    expect(screen.queryByText(/^Completed \(/)).toBeNull();
  });

  it("shows movies in their own section after shows", async () => {
    const titles = [
      makeShow("s1", "watching"),
      makeMovie("m1"),
      makeMovie("m2"),
    ];
    apiMock.getTrackedTitles.mockImplementation(() =>
      Promise.resolve({ titles, count: titles.length, profile_public: false }),
    );

    render(<TrackedPage />, { wrapper: Wrapper });

    await waitFor(() => expect(screen.getByText("Grid")).toBeDefined());
    fireEvent.click(screen.getByText("Grid"));

    await waitFor(() => {
      expect(screen.getByText("Movies (2)")).toBeDefined();
    });
  });

  it("shows total count in header", async () => {
    const titles = [
      makeShow("s1", "watching"),
      makeShow("s2", "completed"),
      makeMovie("m1"),
    ];
    apiMock.getTrackedTitles.mockImplementation(() =>
      Promise.resolve({ titles, count: titles.length, profile_public: false }),
    );

    render(<TrackedPage />, { wrapper: Wrapper });

    // The new header uses a PageHeader kicker showing "Your library · N title(s)"
    await waitFor(() => {
      expect(screen.getByText("Your library · 3 titles")).toBeDefined();
    });
  });

  it("exposes status filters as an ARIA tablist with selected state", async () => {
    apiMock.getTrackedTitles.mockImplementation(() =>
      Promise.resolve({
        titles: [makeShow("s1", "watching")],
        count: 1,
        profile_public: false,
      }),
    );

    render(<TrackedPage />, { wrapper: Wrapper });

    await waitFor(() =>
      expect(
        screen.getByRole("tablist", { name: "Filter by status" }),
      ).toBeDefined(),
    );

    // Only statuses the library has get a tab.
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "All1",
      "Watching1",
    ]);

    const allTab = screen.getByRole("tab", { name: /All/ });
    expect(allTab.getAttribute("aria-selected")).toBe("true");
    expect(allTab.getAttribute("aria-controls")).toBe("tracked-status-panel");

    const watchingTab = screen.getByRole("tab", { name: /Watching/ });
    expect(watchingTab.getAttribute("aria-selected")).toBe("false");

    fireEvent.click(watchingTab);
    expect(watchingTab.getAttribute("aria-selected")).toBe("true");
    expect(allTab.getAttribute("aria-selected")).toBe("false");

    const panel = screen.getByRole("tabpanel");
    expect(panel.getAttribute("id")).toBe("tracked-status-panel");
    expect(panel.getAttribute("aria-labelledby")).toBe(
      "tracked-status-tab-watching",
    );
  });

  it("renders unreleased section when shows have unreleased status", async () => {
    const titles = [makeShow("s1", "unreleased")];
    apiMock.getTrackedTitles.mockImplementation(() =>
      Promise.resolve({ titles, count: titles.length, profile_public: false }),
    );

    render(<TrackedPage />, { wrapper: Wrapper });

    await waitFor(() => expect(screen.getByText("Grid")).toBeDefined());
    fireEvent.click(screen.getByText("Grid"));

    await waitFor(() => {
      expect(screen.getByText("Unreleased (1)")).toBeDefined();
    });
  });

  it("does not show movies section when there are no movies", async () => {
    const titles = [makeShow("s1", "watching")];
    apiMock.getTrackedTitles.mockImplementation(() =>
      Promise.resolve({ titles, count: titles.length, profile_public: false }),
    );

    render(<TrackedPage />, { wrapper: Wrapper });

    await waitFor(() => expect(screen.getByText("Grid")).toBeDefined());
    fireEvent.click(screen.getByText("Grid"));

    await waitFor(() => {
      expect(screen.getByText("Currently Watching (1)")).toBeDefined();
    });

    expect(screen.queryByText(/^Movies/)).toBeNull();
  });
});

function renderAt(path: string) {
  return render(
    <QueryClientProvider client={newTestClient()}>
      <MemoryRouter initialEntries={[path]}>
        <TrackedPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("TrackedPage trimmed layout", () => {
  it("does not repeat library counts in a stats band", async () => {
    apiMock.getTrackedTitles.mockResolvedValue({
      titles: [makeShow("s1", "watching"), makeMovie("m1")],
      count: 2,
    });
    render(<TrackedPage />, { wrapper: Wrapper });
    await screen.findByText("Show s1");
    for (const label of [
      "Currently watching",
      "Avg score",
      "Total tracked",
      "titles in library",
    ])
      expect(screen.queryByText(label)).toBeNull();
  });

  it("shows an ETA only for titles with something left to watch", async () => {
    apiMock.getTrackedTitles.mockResolvedValue({
      titles: [
        makeShow("done", "completed", {
          total_episodes: 10,
          watched_episodes_count: 10,
          eta_days: 0,
          remaining_minutes: 0,
        }),
        makeShow("busy", "watching", {
          total_episodes: 10,
          watched_episodes_count: 4,
          eta_days: 3,
          remaining_minutes: 270,
        }),
        { ...makeMovie("m1"), eta_days: 0, remaining_minutes: 0 },
      ],
      count: 3,
    });
    render(<TrackedPage />, { wrapper: Wrapper });
    await screen.findByText("Show done");
    expect(screen.getAllByText(/^ETA:/).map((el) => el.textContent)).toEqual([
      "ETA: 3d",
    ]);
  });

  it("builds tabs from the statuses in the library and counts unmarked movies as not started", async () => {
    apiMock.getTrackedTitles.mockResolvedValue({
      titles: [
        makeShow("caught", "caught_up"),
        makeShow("soon", "unreleased"),
        makeShow("later", "not_started", { user_status: "plan_to_watch" }),
        makeMovie("unwatched"),
        { ...makeMovie("legacy"), is_watched: true },
      ],
      count: 5,
    });
    render(<TrackedPage />, { wrapper: Wrapper });
    await screen.findByText("Show caught");
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "All5",
      "Caught Up1",
      "Not Started1",
      "Unreleased1",
      "Plan to Watch1",
      "Completed1",
    ]);
    expect(screen.queryByText("Planning")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /^Not Started/ }));
    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getByText("Movie unwatched")).toBeDefined();
    expect(within(panel).queryByText("Movie legacy")).toBeNull();
    expect(within(panel).queryByText("Show caught")).toBeNull();
  });

  it("keeps the selected tab when no title has that status any more", async () => {
    apiMock.getTrackedTitles.mockResolvedValue({
      titles: [makeShow("s1", "watching")],
      count: 1,
    });
    renderAt("/tracked?status=dropped");
    await screen.findByText(/No titles match these filters/);
    const dropped = screen.getByRole("tab", { name: /^Dropped/ });
    expect(dropped.getAttribute("aria-selected")).toBe("true");
    expect(dropped.textContent).toBe("Dropped0");
  });

  it("opens the filter panel for search, tag or provider but not for a status tab", async () => {
    apiMock.getTrackedTitles.mockResolvedValue({
      titles: [makeShow("s1", "watching"), makeShow("s2", "completed")],
      count: 2,
    });
    const first = renderAt("/tracked");
    await screen.findByText("Show s1");
    const details = () =>
      first.container.querySelector("details") as HTMLDetailsElement;
    expect(details().open).toBe(false);
    fireEvent.click(screen.getByRole("tab", { name: /^Watching/ }));
    expect(details().open).toBe(false);
    first.unmount();

    const second = renderAt("/tracked?q=Show");
    await screen.findByText("Show s1");
    expect(
      (second.container.querySelector("details") as HTMLDetailsElement).open,
    ).toBe(true);
  });

  it("puts the next air date under the status and links each row once", async () => {
    apiMock.getTrackedTitles.mockResolvedValue({
      titles: [
        makeShow("s1", "watching", {
          next_episode_air_date: "2099-03-05",
          offers: [{ provider_id: 8, provider_name: "Netflix" }],
        }),
      ],
      count: 1,
    });
    render(<TrackedPage />, { wrapper: Wrapper });
    const link = await screen.findByRole("link", { name: "Show s1" });
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.queryByRole("link", { name: "Open" })).toBeNull();
    expect(screen.queryByText("Next")).toBeNull();
    expect(screen.getByText(/^Next: /)).toBeDefined();
    expect(link.nextElementSibling?.textContent).toBe("2024 · Show · Netflix");
  });

  it("joins desktop row details without stray separators", async () => {
    apiMock.getTrackedTitles.mockResolvedValue({
      titles: [{ ...makeMovie("m1"), release_year: null }],
      count: 1,
    });
    render(<TrackedPage />, { wrapper: Wrapper });
    const link = await screen.findByRole("link", { name: "Movie m1" });
    expect(link.nextElementSibling?.textContent).toBe("Movie");
  });

  it("joins phone row details without stray separators", async () => {
    const mobile = spyOn(useIsMobileModule, "useIsMobile").mockReturnValue(
      true,
    );
    try {
      apiMock.getTrackedTitles.mockResolvedValue({
        titles: [makeShow("s1", "completed")],
        count: 1,
      });
      render(<TrackedPage />, { wrapper: Wrapper });
      const link = await screen.findByRole("link", { name: "Show s1" });
      const texts = [...link.querySelectorAll("div")].map(
        (el) => el.textContent ?? "",
      );
      expect(texts).toContain("Completed");
      expect(texts.some((text) => text.trim().startsWith("·"))).toBe(false);
    } finally {
      mobile.mockRestore();
    }
  });

  it("shows the user's note on list rows, phone rows and grid cards", async () => {
    apiMock.getTrackedTitles.mockResolvedValue({
      titles: [makeShow("s1", "dropped", { notes: "too slow" })],
      count: 1,
    });
    for (const view of ["list", "grid"]) {
      renderAt(`/tracked?view=${view}`);
      expect(await screen.findByText("too slow")).toBeDefined();
      cleanup();
    }
    const mobile = spyOn(useIsMobileModule, "useIsMobile").mockReturnValue(
      true,
    );
    try {
      renderAt("/tracked");
      expect(await screen.findByText("too slow")).toBeDefined();
    } finally {
      mobile.mockRestore();
    }
  });

  it("puts grid card status, reminder and tag controls in the actions menu", async () => {
    apiMock.getTrackedTitles.mockResolvedValue({
      titles: [makeShow("s1", "watching"), makeMovie("m1")],
      count: 2,
    });
    renderAt("/tracked?view=grid");
    for (const name of ["Show s1", "Movie m1"]) {
      const card = await screen.findByRole("article", { name });
      expect(
        within(card).getByRole("button", { name: `More actions for ${name}` }),
      ).toBeDefined();
      expect(within(card).queryByRole("button", { name: "Auto" })).toBeNull();
      expect(within(card).queryByRole("textbox")).toBeNull();
    }
  });

  it("shows Backdate to air dates only in the stats view", async () => {
    apiMock.getTrackedTitles.mockResolvedValue({
      titles: [makeShow("s1", "watching")],
      count: 1,
    });
    renderViewRoute("/tracked");
    await screen.findByText("Show s1");
    expect(
      screen.queryByRole("button", { name: /Backdate to air dates/ }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stats" }));
    expect(
      await screen.findByRole("button", { name: /Backdate to air dates/ }),
    ).toBeDefined();
  });
});

function ViewHistory() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="Current URL">
        {location.pathname}
        {location.search}
      </output>
      <button onClick={() => navigate(-1)}>Back</button>
      <button onClick={() => navigate(1)}>Forward</button>
    </>
  );
}

function renderViewRoute(path: string) {
  apiMock.getStats.mockImplementation(() =>
    Promise.resolve({
      overview: {
        watched_movies: 0,
        watched_episodes: 0,
        tracked_shows: 0,
        tracked_movies: 0,
        watch_time_minutes: 0,
        watch_time_minutes_shows: 0,
        watch_time_minutes_movies: 0,
      },
      genres: [],
      languages: [],
      monthly: [],
      shows_by_status: {},
    }),
  );
  return render(
    <QueryClientProvider client={newTestClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ViewHistory />
        <Routes>
          <Route
            path="/stats"
            element={<Navigate to="/tracked?view=stats" replace />}
          />
          <Route path="/tracked" element={<TrackedPage />} />
          <Route path="/more" element={<MorePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("TrackedPage URL views", () => {
  it.each(["/stats", "/tracked?view=stats"])(
    "opens Stats directly from %s",
    async (path) => {
      renderViewRoute(path);
      await screen.findByText("Movies Watched");
      expect(screen.queryByRole("tablist")).toBeNull();
    },
  );

  it("opens Stats from the mobile More menu", async () => {
    const mobile = spyOn(useIsMobileModule, "useIsMobile").mockReturnValue(
      true,
    );
    try {
      renderViewRoute("/more");
      fireEvent.click(screen.getByRole("link", { name: /Stats/ }));
      await screen.findByText("Movies Watched");
    } finally {
      mobile.mockRestore();
    }
  });

  it.each([
    "/tracked",
    "/tracked?view=invalid",
    "/tracked?view=list",
    "/tracked?view=grid",
  ])(
    "restores supported views and defaults invalid views at %s",
    async (path) => {
      apiMock.getTrackedTitles.mockImplementation(() =>
        Promise.resolve({ titles: [makeShow("s1", "watching")], count: 1 }),
      );
      renderViewRoute(path);
      if (path.endsWith("grid")) {
        await screen.findByText("Currently Watching (1)");
      } else {
        await screen.findByText("Show s1");
        expect(screen.queryByRole("article")).toBeNull();
      }
    },
  );

  it("preserves other parameters and restores view changes through history and remounts", async () => {
    const result = renderViewRoute("/tracked?keep=1&view=stats");
    await screen.findByText("Movies Watched");
    fireEvent.click(screen.getByRole("button", { name: "Grid" }));
    expect(screen.getByLabelText("Current URL").textContent).toBe(
      "/tracked?keep=1&view=grid",
    );
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    expect(screen.getByLabelText("Current URL").textContent).toBe(
      "/tracked?keep=1&view=list",
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("Current URL").textContent).toBe(
      "/tracked?keep=1&view=grid",
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await screen.findByText("Movies Watched");
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    expect(screen.queryByText("Movies Watched")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stats" }));
    const url = screen.getByLabelText("Current URL").textContent!;
    expect(url).toBe("/tracked?keep=1&view=stats");
    result.unmount();
    renderViewRoute(url);
    await screen.findByText("Movies Watched");
  });
});

describe("TrackedPage select mode", () => {
  it.each(["Grid", "Stats"])(
    "clears selection and hides Select in %s, including history navigation",
    async (view) => {
      apiMock.getTrackedTitles.mockImplementation(() =>
        Promise.resolve({ titles: [makeMovie("m1")], count: 1 }),
      );
      renderViewRoute("/tracked");
      await screen.findByText("Movie m1");
      expect(
        screen.getByRole("button", { name: "List", pressed: true }),
      ).toBeDefined();
      fireEvent.click(
        screen.getByRole("button", { name: "Select", pressed: false }),
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Select Movie m1" }),
      );
      expect(screen.getByText("1 selected")).toBeDefined();
      fireEvent.click(
        screen.getByRole("button", { name: view, pressed: false }),
      );
      expect(
        screen.getByRole("button", { name: view, pressed: true }),
      ).toBeDefined();
      expect(screen.queryByRole("button", { name: "Select" })).toBeNull();
      expect(screen.queryByText("1 selected")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      fireEvent.click(
        screen.getByRole("button", { name: "Select", pressed: false }),
      );
      expect(
        (
          screen.getByRole("checkbox", {
            name: "Select Movie m1",
          }) as HTMLInputElement
        ).checked,
      ).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Forward" }));
      expect(
        screen.queryByText("Select titles to apply bulk actions"),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(
        screen.getByRole("button", { name: "Select", pressed: false }),
      ).toBeDefined();
    },
  );

  it.each([false, true])(
    "supports keyboard bulk selection, select all and clear (mobile: %s)",
    async (isMobile) => {
      const mobile = spyOn(useIsMobileModule, "useIsMobile").mockReturnValue(
        isMobile,
      );
      const user = userEvent.setup();
      try {
        apiMock.getTrackedTitles.mockImplementation(() =>
          Promise.resolve({
            titles: [makeMovie("m1"), makeMovie("m2")],
            count: 2,
          }),
        );
        render(<TrackedPage />, { wrapper: Wrapper });
        await screen.findByText("Movie m1");
        const select = screen.getByRole("button", { name: "Select" });
        select.focus();
        await user.keyboard(" ");
        expect(select.getAttribute("aria-pressed")).toBe("true");
        const all = screen.getByRole("checkbox", {
          name: "Select all titles",
        }) as HTMLInputElement;
        // Tab through the view/filter controls to the native selection controls.
        for (let i = 0; i < 15 && document.activeElement !== all; i++)
          await user.tab();
        expect(document.activeElement).toBe(all);
        await user.keyboard(" ");
        expect(all.checked).toBe(true);
        expect(screen.getByText("2 selected")).toBeDefined();
        await user.keyboard(" ");
        expect(all.checked).toBe(false);
        expect(document.activeElement).toBe(all);
        expect(
          screen.getByText("Select titles to apply bulk actions"),
        ).toBeDefined();
        await user.tab();
        const first = screen.getByRole("checkbox", {
          name: "Select Movie m1",
        }) as HTMLInputElement;
        const second = screen.getByRole("checkbox", {
          name: "Select Movie m2",
        }) as HTMLInputElement;
        expect(document.activeElement).toBe(first);
        await user.keyboard(" ");
        expect(first.checked).toBe(true);
        expect(second.checked).toBe(false);
        expect(all.indeterminate).toBe(true);
        await user.keyboard(" ");
        expect(first.checked).toBe(false);
        await user.keyboard(" ");
        const mute = screen.getByRole("button", { name: "Mute Notifications" });
        for (let i = 0; i < 8 && document.activeElement !== mute; i++)
          await user.tab();
        expect(document.activeElement).toBe(mute);
        await user.keyboard("{Enter}");
        await waitFor(() =>
          expect(apiMock.bulkTrackAction).toHaveBeenCalledWith({
            titleIds: ["m1"],
            action: "set_notification_mode",
            payload: { mode: "none" },
          }),
        );
        await waitFor(() => expect(document.activeElement).toBe(select));
        expect(select.getAttribute("aria-pressed")).toBe("false");
        expect(screen.queryByRole("checkbox")).toBeNull();
      } finally {
        mobile.mockRestore();
      }
    },
  );

  it("shows Select toggle button", async () => {
    apiMock.getTrackedTitles.mockImplementation(() =>
      Promise.resolve({
        titles: [makeMovie("m1"), makeMovie("m2")],
        count: 2,
        profile_public: false,
      }),
    );
    render(<TrackedPage />, { wrapper: Wrapper });
    await waitFor(() => expect(screen.getByText("Select")).toBeDefined());
  });

  it("enters select mode and shows the bulk action bar when a title is selected", async () => {
    const titles = [makeMovie("m1"), makeMovie("m2")];
    apiMock.getTrackedTitles.mockImplementation(() =>
      Promise.resolve({ titles, count: titles.length, profile_public: false }),
    );

    render(<TrackedPage />, { wrapper: Wrapper });

    // Wait for data to load
    await waitFor(() => expect(screen.getByText("Select")).toBeDefined());

    // Click Select to enter select mode
    fireEvent.click(screen.getByText("Select"));

    // The "Select titles" helper message should appear (0 selected)
    await waitFor(() =>
      expect(
        screen.getByText("Select titles to apply bulk actions"),
      ).toBeDefined(),
    );
  });

  it("keeps rows under the bulk bar reachable in select mode", async () => {
    const titles = [makeMovie("m1"), makeMovie("m2")];
    apiMock.getTrackedTitles.mockImplementation(() =>
      Promise.resolve({ titles, count: titles.length, profile_public: false }),
    );

    render(<TrackedPage />, { wrapper: Wrapper });
    await screen.findByText("Movie m1");
    const page = screen.getByTestId("tracked-page");
    expect(page.className).not.toContain("pb-48");

    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Movie m1" }));
    await screen.findByText("1 selected");

    // The full-width wrapper must not swallow clicks on rows behind it…
    const bar = screen.getByTestId("bulk-action-bar");
    expect(bar.className).toContain("pointer-events-none");
    expect((bar.firstElementChild as HTMLElement).className).toContain(
      "pointer-events-auto",
    );
    // …and the page is padded so the last rows can scroll out from under it.
    expect(page.className).toContain("pb-48");
  });

  it("exits select mode when Cancel is clicked", async () => {
    const titles = [makeMovie("m1")];
    apiMock.getTrackedTitles.mockImplementation(() =>
      Promise.resolve({ titles, count: titles.length, profile_public: false }),
    );

    render(<TrackedPage />, { wrapper: Wrapper });
    await waitFor(() => expect(screen.getByText("Select")).toBeDefined());

    fireEvent.click(screen.getByText("Select"));
    await waitFor(() =>
      expect(
        screen.getByText("Select titles to apply bulk actions"),
      ).toBeDefined(),
    );

    // Click Cancel in the bar
    fireEvent.click(screen.getByText("Cancel"));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Select" }),
    );

    // Bar should be gone
    await waitFor(() =>
      expect(
        screen.queryByText("Select titles to apply bulk actions"),
      ).toBeNull(),
    );
  });
});

const sortCases = [
  ["last_aired", ["Zulu", "Alpha", "Bravo"]],
  ["title", ["Alpha", "Bravo", "Zulu"]],
  ["rating", ["Alpha", "Zulu", "Bravo"]],
  ["progress", ["Bravo", "Alpha", "Zulu"]],
] as const;

function sortableShows(status: string) {
  return [
    makeShow(`${status}-z`, status, {
      title: "Zulu",
      imdb_score: 8,
      total_episodes: 10,
      watched_episodes_count: 2,
      latest_released_air_date: "2026-01-03",
      next_episode_air_date: "2026-02-03",
    }),
    makeShow(`${status}-a`, status, {
      title: "Alpha",
      imdb_score: 9,
      total_episodes: 10,
      watched_episodes_count: 4,
      latest_released_air_date: "2026-01-02",
      next_episode_air_date: "2026-02-02",
    }),
    makeShow(`${status}-b`, status, {
      title: "Bravo",
      imdb_score: 7,
      total_episodes: 10,
      watched_episodes_count: 9,
      latest_released_air_date: "2026-01-01",
      next_episode_air_date: "2026-02-01",
    }),
  ];
}

describe("TrackedPage sorting", () => {
  it.each(sortCases)(
    "applies %s within every All Grid group",
    async (sort, order) => {
      const movies = sortableShows("movie").map((title) => ({
        ...title,
        object_type: "MOVIE",
        show_status: undefined,
      }));
      const titles = [
        ...sortableShows("watching"),
        ...sortableShows("caught_up"),
        ...movies,
      ];
      apiMock.getTrackedTitles.mockImplementation(() =>
        Promise.resolve({ titles, count: titles.length }),
      );
      render(<TrackedPage />, { wrapper: Wrapper });
      await screen.findAllByRole("link", { name: "Alpha" });
      fireEvent.click(screen.getByRole("button", { name: "Grid" }));
      fireEvent.change(
        screen.getByRole("combobox", { name: "Sort titles by" }),
        {
          target: { value: sort },
        },
      );
      for (const name of [
        "Currently Watching (3)",
        "Caught Up (3)",
        "Movies (3)",
      ]) {
        const group = screen.getByRole("heading", { name }).parentElement!;
        expect(
          within(group)
            .getAllByRole("article")
            .map((card) => card.getAttribute("aria-label")),
        ).toEqual([...order]);
      }
    },
  );

  it.each(sortCases)(
    "keeps %s ordering when switching between List and filtered/unfiltered Grid",
    async (sort, order) => {
      const titles = sortableShows("watching");
      apiMock.getTrackedTitles.mockImplementation(() =>
        Promise.resolve({ titles, count: titles.length }),
      );
      render(<TrackedPage />, { wrapper: Wrapper });
      await screen.findAllByRole("link", { name: "Alpha" });
      fireEvent.change(
        screen.getByRole("combobox", { name: "Sort titles by" }),
        {
          target: { value: sort },
        },
      );
      const rowOrder = () =>
        screen
          .getAllByRole("link", { name: /^(Zulu|Alpha|Bravo)$/ })
          .map((link) => link.getAttribute("aria-label") ?? link.textContent);
      expect(rowOrder()).toEqual([...order]);
      fireEvent.click(screen.getByRole("button", { name: "Grid" }));
      const cardOrder = () =>
        screen
          .getAllByRole("article")
          .map((card) => card.getAttribute("aria-label"));
      expect(cardOrder()).toEqual([...order]);
      fireEvent.click(screen.getByRole("tab", { name: /^Watching/ }));
      expect(cardOrder()).toEqual([...order]);
      fireEvent.click(screen.getByRole("button", { name: "List" }));
      expect(rowOrder()).toEqual([...order]);
    },
  );
});

it("supports Escape and keyboard selection in the bulk status menu", async () => {
  const user = userEvent.setup();
  let finish!: (value: { updated: number }) => void;
  apiMock.bulkTrackAction.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  apiMock.getTrackedTitles.mockResolvedValue({
    titles: [makeMovie("m1")],
    count: 1,
  });
  render(<TrackedPage />, { wrapper: Wrapper });
  await screen.findByText("Movie m1");
  await user.click(screen.getByRole("button", { name: "Select" }));
  await user.click(screen.getByRole("checkbox", { name: "Select Movie m1" }));
  const trigger = screen.getByRole("button", { name: /Set Status/ });
  trigger.focus();
  await user.keyboard("{Enter}");
  await screen.findByRole("menu");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(document.activeElement === trigger).toBe(true);
  await user.keyboard("{ArrowDown}");
  await screen.findByRole("menu");
  await user.keyboard("{Home}{ArrowDown}{Enter}");
  await waitFor(() =>
    expect(apiMock.bulkTrackAction).toHaveBeenCalledWith({
      titleIds: ["m1"],
      action: "set_status",
      payload: { status: "completed" },
    }),
  );
  await waitFor(() => expect(trigger.getAttribute("aria-busy")).toBe("true"));
  await waitFor(() => expect(document.activeElement === trigger).toBe(true));
  expect(screen.queryByRole("menu")).toBeNull();
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("menu")).toBeNull();
  finish({ updated: 1 });
  await waitFor(() =>
    expect(
      document.activeElement === screen.getByRole("button", { name: "Select" }),
    ).toBe(true),
  );
});
