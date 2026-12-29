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
  cleanup,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import i18n, { setLanguage, LANGUAGE_STORAGE_KEY } from "../i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import TitleCard from "./TitleCard";
import { AuthContext } from "../context/AuthContext";
import * as api from "../api";
import type { Title } from "../types";
import type { ReactNode } from "react";

function newTestClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

const mockUser = {
  id: "1",
  username: "test",
  display_name: null,
  auth_provider: "local",
  is_admin: false,
};

const mockAuthValue = {
  user: mockUser,
  providers: null,
  loading: false,
  login: mock(() => Promise.resolve()),
  logout: mock(() => Promise.resolve()),
  refresh: mock(() => Promise.resolve()),
};

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={newTestClient()}>
      <MemoryRouter>
        <AuthContext value={mockAuthValue as any}>{children}</AuthContext>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function NoUserWrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={newTestClient()}>
      <MemoryRouter>
        <AuthContext value={{ ...mockAuthValue, user: null } as any}>
          {children}
        </AuthContext>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function makeTitle(overrides: Partial<Title> = {}): Title {
  return {
    id: "movie-1",
    object_type: "MOVIE",
    title: "Test Movie",
    original_title: null,
    release_year: 2024,
    release_date: "2024-01-15",
    runtime_minutes: 120,
    short_description: "A test movie",
    genres: ["Action"],
    imdb_id: "tt1234567",
    tmdb_id: "12345",
    poster_url: "https://example.com/poster.jpg",
    age_certification: "PG-13",
    original_language: "en",
    tmdb_url: null,
    imdb_score: 8.5,
    imdb_votes: 10000,
    tmdb_score: 8.0,
    is_tracked: false,
    offers: [],
    ...overrides,
  };
}

let spies: ReturnType<typeof spyOn>[] = [];

beforeEach(() => {
  spies = [
    spyOn(api, "trackTitle").mockResolvedValue(undefined as any),
    spyOn(api, "untrackTitle").mockResolvedValue(undefined as any),
  ];
});

afterEach(() => {
  cleanup();
  for (const spy of spies) spy.mockRestore();
  spies = [];
});

describe("TitleCard", () => {
  it.each([
    ["dropped", "completed", "Dropped"],
    ["on_hold", "caught_up", "On Hold"],
    ["completed", "watching", "Completed"],
    [null, "completed", "Completed"],
    [null, "caught_up", "Caught Up"],
  ] as const)(
    "prefers manual %s over computed %s for card badges",
    (userStatus, showStatus, badge) => {
      render(
        <TitleCard
          title={makeTitle({
            object_type: "SHOW",
            user_status: userStatus,
            show_status: showStatus,
            watched_episodes_count: 1,
            total_episodes: 10,
          })}
          showProgressBar
        />,
        { wrapper: NoUserWrapper },
      );
      for (const label of ["Completed", "Caught Up", "Dropped", "On Hold"]) {
        expect(screen.queryByText(label) !== null).toBe(label === badge);
      }
      expect(screen.queryByTestId("completed-overlay") !== null).toBe(
        badge === "Completed",
      );
      expect(screen.getByRole("article").classList.contains("opacity-75")).toBe(
        badge === "Completed",
      );
      expect(screen.queryByRole("progressbar")).toBeNull();
    },
  );

  it("renders movie title and year", () => {
    const title = makeTitle({ title: "Inception", release_year: 2010 });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    expect(screen.getByText("Inception")).toBeDefined();
    expect(screen.getByText(/2010/)).toBeDefined();
  });

  it("renders poster image when poster_url is present", () => {
    const title = makeTitle({ poster_url: "https://example.com/poster.jpg" });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    const img = screen.getByAltText("Test Movie");
    expect(img).toBeDefined();
    expect(img.getAttribute("src")).toBe("https://example.com/poster.jpg");
  });

  it("renders 'No poster' when poster_url is null", () => {
    const title = makeTitle({ poster_url: null });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    expect(screen.getByText("No poster")).toBeDefined();
  });

  it("falls back to 'No poster' when the poster image fails to load", () => {
    const title = makeTitle({ poster_url: "https://example.com/poster.jpg" });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    const img = screen.getByAltText("Test Movie");
    fireEvent.error(img);

    expect(screen.getByText("No poster")).toBeDefined();
    expect(screen.queryByAltText("Test Movie")).toBeNull();
  });

  it("shows TV badge for shows", () => {
    const title = makeTitle({ object_type: "SHOW" });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    expect(screen.getByText("TV")).toBeDefined();
  });

  it("does not show TV badge for movies", () => {
    const title = makeTitle({ object_type: "MOVIE" });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    expect(screen.queryByText("TV")).toBeNull();
  });

  it("shows IMDB score badge when present", () => {
    const title = makeTitle({ imdb_score: 9.2 });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    expect(screen.getByText("9.2")).toBeDefined();
  });

  it("does not show IMDB score badge when null", () => {
    const title = makeTitle({ imdb_score: null });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    expect(screen.queryByText(/\d\.\d/)).toBeNull();
  });

  it("shows original title when different from title", () => {
    const title = makeTitle({
      title: "English Title",
      original_title: "Titre Original",
    });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    expect(screen.getByText("Titre Original")).toBeDefined();
  });

  it("does not show original title when same as title", () => {
    const title = makeTitle({
      title: "Same Title",
      original_title: "Same Title",
    });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    const elements = screen.getAllByText("Same Title");
    expect(elements.length).toBe(1);
  });

  it("shows runtime when present", () => {
    const title = makeTitle({ release_year: 2024, runtime_minutes: 142 });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    expect(screen.getByText(/142m/)).toBeDefined();
  });

  it("has one tab stop to the title page, which j/k navigation also uses", () => {
    render(<TitleCard title={makeTitle({ id: "movie-42" })} />, {
      wrapper: NoUserWrapper,
    });

    const links = [
      ...document.querySelectorAll<HTMLElement>('a[href="/title/movie-42"]'),
    ];
    expect(links).toHaveLength(2); // the poster stays clickable
    const tabbable = links.filter((link) => link.tabIndex >= 0);
    expect(tabbable).toHaveLength(1);
    expect(tabbable[0].textContent).toBe("Test Movie");
    expect(tabbable[0].hasAttribute("data-title-link")).toBe(true);
  });

  it("renders streaming provider button", () => {
    const title = makeTitle({
      offers: [
        {
          id: 1,
          title_id: "movie-1",
          provider_id: 8,
          monetization_type: "FLATRATE",
          presentation_type: "HD",
          price_value: null,
          price_currency: null,
          url: "https://netflix.com/watch",
          available_to: null,
          provider_name: "Netflix",
          provider_technical_name: "netflix",
          provider_icon_url: "https://example.com/netflix.png",
        },
      ],
    });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    // Full variant renders "Stream" label and provider icon (no provider name text)
    expect(screen.getByText("Stream")).toBeDefined();
    const img = screen.getByAltText("Netflix");
    expect(img).toBeDefined();
  });

  it("deduplicates providers and shows only first", () => {
    const title = makeTitle({
      offers: [
        {
          id: 1,
          title_id: "movie-1",
          provider_id: 8,
          monetization_type: "FLATRATE",
          presentation_type: "HD",
          price_value: null,
          price_currency: null,
          url: "https://netflix.com/hd",
          available_to: null,
          provider_name: "Netflix",
          provider_technical_name: "netflix",
          provider_icon_url: "https://example.com/netflix.png",
        },
        {
          id: 2,
          title_id: "movie-1",
          provider_id: 8,
          monetization_type: "FLATRATE",
          presentation_type: "4K",
          price_value: null,
          price_currency: null,
          url: "https://netflix.com/4k",
          available_to: null,
          provider_name: "Netflix",
          provider_technical_name: "netflix",
          provider_icon_url: "https://example.com/netflix.png",
        },
      ],
    });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    // Only one provider button should be rendered (deduped + only first shown)
    const links = screen
      .getAllByRole("link")
      .filter((link) => link.getAttribute("href") === "https://netflix.com/hd");
    expect(links.length).toBe(1);
  });

  it("links to title detail page", () => {
    const title = makeTitle({ id: "movie-42" });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    const links = screen.getAllByRole("link");
    const detailLinks = links.filter(
      (link) => link.getAttribute("href") === "/title/movie-42",
    );
    expect(detailLinks.length).toBeGreaterThan(0);
  });

  it("hides TV badge when hideTypeBadge is true", () => {
    const title = makeTitle({ object_type: "SHOW" });
    render(<TitleCard title={title} hideTypeBadge />, {
      wrapper: NoUserWrapper,
    });

    expect(screen.queryByText("TV")).toBeNull();
  });

  // ─── show_status visual states ────────────────────────────────────────────

  it("shows green overlay, 'Completed' badge, and reduced opacity for completed shows", () => {
    const title = makeTitle({
      object_type: "SHOW",
      show_status: "completed",
      total_episodes: 24,
      watched_episodes_count: 24,
      released_episodes_count: 24,
    });
    const { container } = render(<TitleCard title={title} />, {
      wrapper: NoUserWrapper,
    });

    // Green overlay
    const overlay = screen.getByTestId("completed-overlay");
    expect(overlay).toBeDefined();
    expect(overlay.className).toContain("bg-success/40");

    // "Completed" badge text
    expect(screen.getByText("Completed")).toBeDefined();

    // Reduced opacity on the card wrapper
    const card = container.firstElementChild as HTMLElement;
    expect(card.className).toContain("opacity-75");
  });

  it("shows 'Caught Up' teal badge for caught_up shows", () => {
    const title = makeTitle({
      object_type: "SHOW",
      show_status: "caught_up",
      total_episodes: 20,
      watched_episodes_count: 15,
      released_episodes_count: 15,
    });
    const { container } = render(<TitleCard title={title} />, {
      wrapper: NoUserWrapper,
    });

    const badge = screen.getByText("Caught Up");
    expect(badge).toBeDefined();
    expect(badge.className).toContain("bg-teal-600");

    // No reduced opacity
    const card = container.firstElementChild as HTMLElement;
    expect(card.className).not.toContain("opacity-75");
  });

  it("shows episode progress text badge for watching shows (no progress bar)", () => {
    const title = makeTitle({
      object_type: "SHOW",
      show_status: "watching",
      total_episodes: 24,
      watched_episodes_count: 5,
      released_episodes_count: 12,
    });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    // Uses released_episodes_count instead of total_episodes
    expect(screen.getByText("5/12 ep")).toBeDefined();
  });

  it("shows progress bar for watching shows when showProgressBar is true", () => {
    const title = makeTitle({
      object_type: "SHOW",
      show_status: "watching",
      total_episodes: 24,
      watched_episodes_count: 6,
      released_episodes_count: 12,
    });
    const { container } = render(<TitleCard title={title} showProgressBar />, {
      wrapper: NoUserWrapper,
    });

    const progressTrack = container.querySelector(
      ".bg-muted-hover",
    ) as HTMLElement;
    expect(progressTrack).not.toBeNull();
    expect(progressTrack.getAttribute("role")).toBe("progressbar");
    expect(progressTrack.getAttribute("aria-valuenow")).toBe("6");
    expect(progressTrack.getAttribute("aria-valuemin")).toBe("0");
    expect(progressTrack.getAttribute("aria-valuemax")).toBe("12");
    const progressFill = progressTrack!.querySelector(
      ".bg-primary",
    ) as HTMLElement;
    expect(progressFill).not.toBeNull();
    // 6/12 = 50%
    expect(progressFill.style.width).toBe("50%");
  });

  it("shows no special badge for not_started shows with episodes", () => {
    const title = makeTitle({
      object_type: "SHOW",
      show_status: "not_started",
      total_episodes: 10,
      watched_episodes_count: 0,
      released_episodes_count: 10,
    });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    // No completed/caught_up/watching badge
    expect(screen.queryByText("Completed")).toBeNull();
    expect(screen.queryByText("Caught Up")).toBeNull();
    // No episode count badge either (not_started has no fallback badge)
    expect(screen.queryByText(/\/.*ep/)).toBeNull();
  });

  it("shows no special badge for unreleased shows", () => {
    const title = makeTitle({
      object_type: "SHOW",
      show_status: "unreleased",
      total_episodes: 0,
      watched_episodes_count: 0,
      released_episodes_count: 0,
    });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    expect(screen.queryByText("Completed")).toBeNull();
    expect(screen.queryByText("Caught Up")).toBeNull();
    expect(screen.queryByText(/\/.*ep/)).toBeNull();
  });

  it("shows 'Watched' badge for movies with is_watched (no show_status)", () => {
    const title = makeTitle({
      object_type: "MOVIE",
      is_watched: true,
      show_status: undefined,
    });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    expect(screen.getByText("Watched")).toBeDefined();
    expect(screen.queryByText("Completed")).toBeNull();
  });

  it("uses the same check icon for Completed and Watched badges", () => {
    const { unmount } = render(
      <TitleCard
        title={makeTitle({ object_type: "SHOW", show_status: "completed" })}
      />,
      { wrapper: NoUserWrapper },
    );
    const completedPath = screen
      .getByText("Completed")
      .querySelector("path")
      ?.getAttribute("d");
    expect(completedPath).toBeTruthy();
    unmount();

    render(
      <TitleCard
        title={makeTitle({ object_type: "MOVIE", is_watched: true })}
      />,
      { wrapper: NoUserWrapper },
    );
    expect(
      screen.getByText("Watched").querySelector("path")?.getAttribute("d"),
    ).toBe(completedPath);
  });

  // ─── Fallback behavior for titles without show_status ─────────────────────

  it("shows progress bar when showProgressBar is true for shows without show_status", () => {
    const title = makeTitle({
      object_type: "SHOW",
      total_episodes: 10,
      watched_episodes_count: 3,
      is_watched: false,
      show_status: undefined,
    });
    const { container } = render(<TitleCard title={title} showProgressBar />, {
      wrapper: NoUserWrapper,
    });

    const progressTrack = container.querySelector(
      ".bg-muted-hover",
    ) as HTMLElement;
    expect(progressTrack).not.toBeNull();
    expect(progressTrack.getAttribute("role")).toBe("progressbar");
    expect(progressTrack.getAttribute("aria-valuenow")).toBe("3");
    expect(progressTrack.getAttribute("aria-valuemin")).toBe("0");
    expect(progressTrack.getAttribute("aria-valuemax")).toBe("10");
    const progressFill = progressTrack!.querySelector(".bg-primary");
    expect(progressFill).not.toBeNull();
  });

  it("shows text badge instead of progress bar when showProgressBar is false for shows without show_status", () => {
    const title = makeTitle({
      object_type: "SHOW",
      total_episodes: 10,
      watched_episodes_count: 3,
      is_watched: false,
      show_status: undefined,
    });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    expect(screen.getByText("3/10 ep")).toBeDefined();
  });

  it("uses released_episodes_count in fallback badge when available", () => {
    const title = makeTitle({
      object_type: "SHOW",
      total_episodes: 24,
      watched_episodes_count: 3,
      released_episodes_count: 12,
      is_watched: false,
      show_status: undefined,
    });
    render(<TitleCard title={title} />, { wrapper: NoUserWrapper });

    expect(screen.getByText("3/12 ep")).toBeDefined();
  });

  it("does not show progress bar for movies", () => {
    const title = makeTitle({
      object_type: "MOVIE",
      is_watched: false,
    });
    const { container } = render(<TitleCard title={title} showProgressBar />, {
      wrapper: NoUserWrapper,
    });

    const progressBar = container.querySelector(".bg-primary");
    expect(progressBar).toBeNull();
  });

  it("renders track button with correct state", () => {
    const title = makeTitle({ id: "movie-99", is_tracked: true });
    render(<TitleCard title={title} />, { wrapper: Wrapper });

    // Real TrackButton renders "In watchlist" when is_tracked=true
    expect(screen.getByRole("button", { name: "In watchlist" })).toBeDefined();
  });

  it("moves status, reminders and tags into a menu when showActionsMenu is set", () => {
    const title = makeTitle({
      is_tracked: true,
      object_type: "SHOW",
      show_status: "watching",
      total_episodes: 10,
      released_episodes_count: 10,
      watched_episodes_count: 2,
      snooze_until: "2099-01-01T00:00:00Z",
    });
    render(<TitleCard title={title} showProgressBar showActionsMenu />, {
      wrapper: Wrapper,
    });

    expect(
      screen.getByRole("button", { name: "More actions for Test Movie" }),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "In watchlist" })).toBeDefined();
    // The pickers live in the menu, not on the card.
    expect(screen.queryByRole("button", { name: "Auto" })).toBeNull();
    expect(screen.queryByRole("button", { name: /all episodes/i })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    // The snoozed badge stays visible on the poster.
    expect(screen.getByText("Snoozed")).toBeDefined();
  });

  it("stacks the score and snoozed pills instead of overlapping them", () => {
    const title = makeTitle({
      is_tracked: true,
      imdb_score: 8.5,
      snooze_until: "2099-01-01T00:00:00Z",
    });
    render(<TitleCard title={title} showActionsMenu />, { wrapper: Wrapper });

    const corner = screen.getByTestId("poster-top-right");
    const score = screen.getByText("8.5");
    const snoozed = screen.getByText("Snoozed");
    expect(corner.contains(score)).toBe(true);
    expect(corner.contains(snoozed)).toBe(true);
    // Only the shared container is absolutely positioned.
    expect(score.className).not.toContain("absolute");
    expect(snoozed.className).not.toContain("absolute");
  });

  it("does not show the actions menu for an untracked title", () => {
    render(<TitleCard title={makeTitle()} showActionsMenu />, {
      wrapper: Wrapper,
    });
    expect(screen.queryByRole("button", { name: /More actions/ })).toBeNull();
  });

  it("blurs the poster when the advisory overlay is requested", () => {
    const title = makeTitle({ age_certification: "R" });
    render(<TitleCard title={title} blurred />, { wrapper: Wrapper });
    expect(screen.getByTestId("advisory-blur")).toBeDefined();
    expect(screen.getByText("R")).toBeDefined();
  });
});

describe("TitleCard refreshed server state", () => {
  it("updates same-id status, tags, notifications, snooze and reminder after bulk/refetch changes without discarding a tag draft", () => {
    const title = makeTitle({
      is_tracked: true,
      object_type: "SHOW",
      user_status: "watching",
      tags: ["old"],
      notification_mode: "all",
      snooze_until: null,
      remind_on_release: false,
      release_date: "2099-01-01",
    });
    const card = (value: Title) => (
      <TitleCard
        title={value}
        showStatusPicker
        showTags
        showNotificationPicker
      />
    );
    const { rerender } = render(card(title), { wrapper: Wrapper });
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "draft" },
    });
    rerender(
      card({
        ...title,
        user_status: "on_hold",
        tags: ["bulk"],
        notification_mode: "none",
        snooze_until: "2099-01-01T00:00:00Z",
        remind_on_release: true,
      }),
    );
    expect(screen.getByRole("button", { name: "On Hold" })).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Remove tag bulk" }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Remove tag old" })).toBeNull();
    expect(
      screen
        .getByRole("button", { name: /muted/i })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen
        .getByRole("button", { name: /snoozed/i })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen
        .getByRole("button", { name: /remind on release day/i })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe(
      "draft",
    );
    rerender(
      card({ ...title, user_status: null, tags: [], notification_mode: null }),
    );
    expect(screen.getByRole("button", { name: "Auto" })).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Remove tag bulk" }),
    ).toBeNull();
    expect(
      screen
        .getByRole("button", { name: /all episodes/i })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.queryByText("Snoozed")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: /remind on release day/i })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("does not reset a saved local edit when an unrelated field refetches", async () => {
    spies.push(spyOn(api, "updateTrackedTags").mockResolvedValue({} as any));
    const title = makeTitle({ is_tracked: true, tags: ["old"] });
    const { rerender } = render(<TitleCard title={title} showTags />, {
      wrapper: Wrapper,
    });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "new" } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    await screen.findByRole("button", { name: "Remove tag new" });
    rerender(
      <TitleCard title={{ ...title, imdb_score: 9, tags: ["old"] }} showTags />,
    );
    expect(
      screen.getByRole("button", { name: "Remove tag new" }),
    ).toBeDefined();
    rerender(<TitleCard title={{ ...title, tags: ["server"] }} showTags />);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Remove tag new" }),
      ).toBeNull(),
    );
    expect(
      screen.getByRole("button", { name: "Remove tag server" }),
    ).toBeDefined();
  });

  describe("localization", () => {
    afterEach(async () => {
      localStorage.removeItem(LANGUAGE_STORAGE_KEY);
      await i18n.changeLanguage("en");
    });

    it("renders status pills and fallbacks in the active language", async () => {
      await setLanguage("de");
      render(
        <TitleCard
          title={makeTitle({
            id: "show-1",
            object_type: "SHOW",
            poster_url: null,
            user_status: "completed",
          })}
        />,
        { wrapper: Wrapper },
      );

      expect(screen.getByText("Abgeschlossen")).toBeDefined();
      expect(screen.getByText("Kein Poster")).toBeDefined();
      expect(screen.getByText("Serie")).toBeDefined();
      expect(screen.queryByText("Completed")).toBeNull();
    });

    it("renders the runtime unit in the active language", async () => {
      await setLanguage("ja");
      render(<TitleCard title={makeTitle({ runtime_minutes: 142 })} />, {
        wrapper: Wrapper,
      });
      expect(screen.getByText(/142 分/)).toBeDefined();
    });
  });
});
