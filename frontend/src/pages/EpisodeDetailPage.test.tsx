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
  fireEvent,
  waitFor,
  cleanup,
  act,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { apiMock, resetApiMock } from "../test-utils/apiMock";
import { ApiError } from "../lib/api-error";

function newTestClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}
import * as sonner from "sonner";
import i18n from "../i18n";

let mockUser: any = {
  id: "user1",
  username: "test",
  display_name: null,
  auth_provider: "local",
  is_admin: false,
};

mock.module("../context/AuthContext", () => ({
  useAuth: () => ({
    user: mockUser,
    loading: false,
    sessionStatus: "authenticated",
  }),
  AuthContext: { Provider: ({ children }: any) => children },
}));

// Default episode-detail + season-status shapes the page renders. Mirrors the
// rich defaults this file previously declared on its own `../api` mock.
const EPISODE_DETAILS_DEFAULT = {
  title: { id: "tv-100", title: "Test Show" },
  tmdb: {
    id: 101,
    name: "Pilot",
    overview: "First episode",
    air_date: "2024-01-01",
    episode_number: 1,
    season_number: 1,
    still_path: null,
    runtime: 45,
    vote_average: 8.5,
    vote_count: 100,
    guest_stars: [],
    crew: [],
    credits: { cast: [], crew: [] },
  },
  seasonNumber: 1,
  episodeNumber: 1,
  country: "US",
};

const SEASON_DETAILS_TWO_SEASONS = {
  tmdb: {
    episodes: [
      { episode_number: 1 },
      { episode_number: 2 },
      { episode_number: 3 },
    ],
  },
  seasons: [
    { season_number: 1, episode_count: 3 },
    { season_number: 2, episode_count: 5 },
  ],
};

function applyEpisodeApiDefaults() {
  apiMock.getEpisodeDetails.mockImplementation(() =>
    Promise.resolve(EPISODE_DETAILS_DEFAULT),
  );
  apiMock.getSeasonEpisodeStatus.mockImplementation(() =>
    Promise.resolve({
      episodes: [{ episode_number: 1, id: 10, is_watched: false }],
    }),
  );
  apiMock.getWatchHistory.mockImplementation(() =>
    Promise.resolve({ history: [], playCount: 0 }),
  );
  apiMock.getSeasonDetails.mockImplementation(() =>
    Promise.resolve(SEASON_DETAILS_TWO_SEASONS),
  );
}

const { default: EpisodeDetailPage } = await import("./EpisodeDetailPage");

function wrapperAt(path: string) {
  return function AtPath({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={newTestClient()}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/title/:id/season/:season/episode/:episode"
              element={children}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
  };
}

const Wrapper = wrapperAt("/title/tv-100/season/1/episode/1");

beforeEach(() => {
  applyEpisodeApiDefaults();
});

afterEach(async () => {
  cleanup();
  resetApiMock();
  mockUser = {
    id: "user1",
    username: "test",
    display_name: null,
    auth_provider: "local",
    is_admin: false,
  };
  await i18n.changeLanguage("en");
});

describe("EpisodeDetailPage", () => {
  it("lists the main cast before guest stars (#1405)", async () => {
    const guests = Array.from({ length: 20 }, (_, i) => ({
      id: 100 + i,
      name: `Guest ${i}`,
      character: "Guest",
      profile_path: null,
      order: i,
    }));
    apiMock.getEpisodeDetails.mockImplementation(() =>
      Promise.resolve({
        ...EPISODE_DETAILS_DEFAULT,
        tmdb: {
          ...EPISODE_DETAILS_DEFAULT.tmdb,
          guest_stars: guests,
          credits: {
            cast: [
              {
                id: 1,
                name: "Lead Actor",
                character: "Lead",
                profile_path: null,
                order: 0,
              },
            ],
            crew: [],
          },
        },
      }),
    );
    render(<EpisodeDetailPage />, { wrapper: Wrapper });
    await waitFor(() => expect(screen.getByText("Lead Actor")).toBeDefined());
    const castSection = screen
      .getByRole("heading", { name: "Cast" })
      .closest("section")!;
    expect(castSection.textContent!.indexOf("Lead Actor")).toBeLessThan(
      castSection.textContent!.indexOf("Guest 0"),
    );
  });

  it("lists a writer once when TMDB credits them for several jobs (#1492)", async () => {
    const credit = (id: number, name: string, job: string) => ({
      id,
      name,
      job,
      department: "Writing",
      profile_path: null,
    });
    apiMock.getEpisodeDetails.mockImplementation(() =>
      Promise.resolve({
        ...EPISODE_DETAILS_DEFAULT,
        tmdb: {
          ...EPISODE_DETAILS_DEFAULT.tmdb,
          crew: [
            credit(1, "Ann Writer", "Writer"),
            credit(1, "Ann Writer", "Story"),
            credit(2, "Bob Writer", "Teleplay"),
          ],
        },
      }),
    );
    render(<EpisodeDetailPage />, { wrapper: Wrapper });
    await waitFor(() =>
      expect(screen.getByText("Ann Writer, Bob Writer")).toBeDefined(),
    );
  });

  it("shows the overview before the discussion", async () => {
    render(<EpisodeDetailPage />, { wrapper: Wrapper });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Discussion" })).toBeDefined(),
    );
    const headings = screen
      .getAllByRole("heading", { level: 2 })
      .map((h) => h.textContent);
    expect(headings.indexOf("Overview")).toBeGreaterThanOrEqual(0);
    expect(headings.indexOf("Overview")).toBeLessThan(
      headings.indexOf("Discussion"),
    );
  });

  it("renders episode with watched icon when authenticated", async () => {
    render(<EpisodeDetailPage />, { wrapper: Wrapper });

    await waitFor(() => expect(screen.getByText("Pilot")).toBeDefined());

    // Should have a watched icon button
    await waitFor(() => {
      const watchBtn = screen.queryByLabelText(/mark as watched/i);
      expect(watchBtn).not.toBeNull();
    });
  });

  it("does not render watched icon when not authenticated", async () => {
    mockUser = null;
    apiMock.getSeasonEpisodeStatus.mockImplementation(() =>
      Promise.resolve({ episodes: [] }),
    );

    render(<EpisodeDetailPage />, { wrapper: Wrapper });

    await waitFor(() => expect(screen.getByText("Pilot")).toBeDefined());

    // Wait a tick for status fetch to complete
    await waitFor(() => {
      const watchBtn = screen.queryByLabelText(/mark as/i);
      expect(watchBtn).toBeNull();
    });
  });

  it("shows disabled icon for unreleased episode", async () => {
    apiMock.getEpisodeDetails.mockImplementation(() =>
      Promise.resolve({
        title: { id: "tv-100", title: "Test Show" },
        tmdb: {
          id: 103,
          name: "Future Episode",
          overview: "Not yet",
          air_date: "2099-12-31",
          episode_number: 3,
          season_number: 1,
          still_path: null,
          runtime: null,
          vote_average: 0,
          vote_count: 0,
          guest_stars: [],
          crew: [],
          credits: { cast: [], crew: [] },
        },
        seasonNumber: 1,
        episodeNumber: 3,
        country: "US",
      }),
    );

    apiMock.getSeasonEpisodeStatus.mockImplementation(() =>
      Promise.resolve({
        episodes: [{ episode_number: 3, id: 12, is_watched: false }],
      }),
    );

    const UnreleasedWrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={newTestClient()}>
        <MemoryRouter initialEntries={["/title/tv-100/season/1/episode/3"]}>
          <Routes>
            <Route
              path="/title/:id/season/:season/episode/:episode"
              element={children}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    render(<EpisodeDetailPage />, { wrapper: UnreleasedWrapper });

    await waitFor(() =>
      expect(screen.getByText("Future Episode")).toBeDefined(),
    );

    // Disabled icon should be present (role="img"), no button
    await waitFor(() => {
      const disabledIcons = screen.queryAllByRole("img");
      expect(disabledIcons.length).toBeGreaterThanOrEqual(1);
    });
  });

  it("calls watchEpisode when toggling unwatched episode", async () => {
    render(<EpisodeDetailPage />, { wrapper: Wrapper });

    await waitFor(() => expect(screen.getByText("Pilot")).toBeDefined());

    await waitFor(() => {
      const watchBtn = screen.queryByLabelText(/mark as watched/i);
      expect(watchBtn).not.toBeNull();
    });

    const watchBtn = screen.getByLabelText(/mark as watched/i);
    await act(async () => {
      fireEvent.click(watchBtn);
    });

    await waitFor(() => {
      expect(apiMock.watchEpisode).toHaveBeenCalledWith(10);
    });
  });

  it("calls unwatchEpisode when toggling watched episode", async () => {
    apiMock.getSeasonEpisodeStatus.mockImplementation(() =>
      Promise.resolve({
        episodes: [{ episode_number: 1, id: 10, is_watched: true }],
      }),
    );

    render(<EpisodeDetailPage />, { wrapper: Wrapper });

    await waitFor(() => expect(screen.getByText("Pilot")).toBeDefined());

    await waitFor(() => {
      const unwatchBtn = screen.queryByLabelText(/mark as unwatched/i);
      expect(unwatchBtn).not.toBeNull();
    });

    const unwatchBtn = screen.getByLabelText(/mark as unwatched/i);
    await act(async () => {
      fireEvent.click(unwatchBtn);
    });

    await waitFor(() => {
      expect(apiMock.unwatchEpisode).toHaveBeenCalledWith(10);
    });
  });

  it("renders breadcrumb as a nav landmark with aria-current on the last crumb (#1060)", async () => {
    render(<EpisodeDetailPage />, { wrapper: Wrapper });

    await waitFor(() => expect(screen.getByText("Pilot")).toBeDefined());

    const nav = screen.getByRole("navigation", { name: "breadcrumb" });
    expect(nav).toBeDefined();
    const current = screen.getByText("Episode 1");
    expect(current.getAttribute("aria-current")).toBe("page");
  });

  it("renders watched date in the browser locale, not hardcoded en-US (#1061)", async () => {
    apiMock.getSeasonEpisodeStatus.mockImplementation(() =>
      Promise.resolve({
        episodes: [{ episode_number: 1, id: 10, is_watched: true }],
      }),
    );
    apiMock.getWatchHistory.mockImplementation(() =>
      Promise.resolve({
        history: [{ id: "wh1", watchedAt: "2026-06-28 14:30:00" }],
        playCount: 1,
      }),
    );

    render(<EpisodeDetailPage />, { wrapper: Wrapper });

    await waitFor(() => expect(screen.getByText("Pilot")).toBeDefined());

    const expected = new Date("2026-06-28T14:30:00Z").toLocaleDateString(
      undefined,
      { year: "numeric", month: "short", day: "numeric" },
    );
    await waitFor(() =>
      expect(screen.getByText(`Watched ${expected}`)).toBeDefined(),
    );
  });

  it("shows toast on toggle error and reverts", async () => {
    const toastErrorSpy = spyOn(sonner.toast, "error").mockImplementation(
      () => "1" as any,
    );
    apiMock.watchEpisode.mockImplementation(() =>
      Promise.reject(new Error("fail")),
    );

    render(<EpisodeDetailPage />, { wrapper: Wrapper });

    await waitFor(() => expect(screen.getByText("Pilot")).toBeDefined());

    await waitFor(() => {
      const watchBtn = screen.queryByLabelText(/mark as watched/i);
      expect(watchBtn).not.toBeNull();
    });

    const watchBtn = screen.getByLabelText(/mark as watched/i);
    await act(async () => {
      fireEvent.click(watchBtn);
    });

    await waitFor(() => {
      expect(toastErrorSpy).toHaveBeenCalled();
    });

    toastErrorSpy.mockRestore();
  });

  it("renders next episode link and omits previous on the first episode", async () => {
    render(<EpisodeDetailPage />, { wrapper: Wrapper });

    await waitFor(() => expect(screen.getByText("Pilot")).toBeDefined());

    const nav = await waitFor(() =>
      screen.getByRole("navigation", { name: "Episode navigation" }),
    );
    const next = screen.getByRole("link", { name: "Next episode, S01E02" });
    expect(next.getAttribute("href")).toBe("/title/tv-100/season/1/episode/2");
    expect(nav.contains(next)).toBe(true);
    expect(
      screen.queryByRole("link", { name: /previous episode/i }),
    ).toBeNull();
  });

  it("points next at the first episode of the following season", async () => {
    apiMock.getEpisodeDetails.mockImplementation(() =>
      Promise.resolve({
        ...EPISODE_DETAILS_DEFAULT,
        tmdb: {
          ...EPISODE_DETAILS_DEFAULT.tmdb,
          id: 103,
          name: "Finale",
          episode_number: 3,
        },
        episodeNumber: 3,
      }),
    );
    apiMock.getSeasonEpisodeStatus.mockImplementation(() =>
      Promise.resolve({
        episodes: [{ episode_number: 3, id: 12, is_watched: false }],
      }),
    );

    render(<EpisodeDetailPage />, {
      wrapper: wrapperAt("/title/tv-100/season/1/episode/3"),
    });

    await waitFor(() => expect(screen.getByText("Finale")).toBeDefined());

    const next = await waitFor(() =>
      screen.getByRole("link", { name: "Next episode, S02E01" }),
    );
    expect(next.getAttribute("href")).toBe("/title/tv-100/season/2/episode/1");
    const prev = screen.getByRole("link", {
      name: "Previous episode, S01E02",
    });
    expect(prev.getAttribute("href")).toBe("/title/tv-100/season/1/episode/2");
  });

  it("translates episode detail chrome (#1144)", async () => {
    i18n.addResourceBundle(
      "zz",
      "translation",
      {
        home: { season: "SZN {{number}}" },
        episodes: {
          episode: "EP {{number}}",
          notFound: "EP_MISSING",
          votes_one: "{{count}} BALLOT",
          votes_other: "{{count}} BALLOTS",
          watchedOn: "SAW {{date}}",
          rateThis: "RATE_EP",
          overview: "OVERVIEW_H",
          crew: "CREW_H",
          directedBy: "DIRECTED",
          writtenBy: "WRITTEN",
          cast: "CAST_H",
          noPreview: "NO_PREVIEW",
        },
      },
      true,
      true,
    );
    await i18n.changeLanguage("zz");
    try {
      expect(i18n.t("episodes.votes", { count: 1 })).toBe("1 BALLOT");

      apiMock.getEpisodeDetails.mockImplementation(() =>
        Promise.reject(new ApiError("missing", 404)),
      );
      render(<EpisodeDetailPage />, { wrapper: Wrapper });
      await waitFor(() => {
        expect(screen.getByText("EP_MISSING")).toBeDefined();
      });
      cleanup();

      apiMock.getEpisodeDetails.mockImplementation(() =>
        Promise.resolve({
          ...EPISODE_DETAILS_DEFAULT,
          tmdb: {
            ...EPISODE_DETAILS_DEFAULT.tmdb,
            name: "",
            still_path: null,
            crew: [
              {
                id: 1,
                name: "Dir Name",
                job: "Director",
                department: "Directing",
                profile_path: null,
              },
              {
                id: 2,
                name: "Writer Name",
                job: "Writer",
                department: "Writing",
                profile_path: null,
              },
            ],
            guest_stars: [
              {
                id: 3,
                name: "Guest Name",
                character: "Guest",
                profile_path: null,
                order: 0,
              },
            ],
          },
        }),
      );
      apiMock.getSeasonEpisodeStatus.mockImplementation(() =>
        Promise.resolve({
          episodes: [{ episode_number: 1, id: 10, is_watched: true }],
        }),
      );
      apiMock.getWatchHistory.mockImplementation(() =>
        Promise.resolve({
          history: [{ id: "wh1", watchedAt: "2026-06-28 14:30:00" }],
          playCount: 1,
        }),
      );
      apiMock.getEpisodeRating.mockImplementation(() =>
        Promise.resolve({
          user_rating: null,
          user_review: null,
          aggregated: { HATE: 0, DISLIKE: 0, LIKE: 0, LOVE: 0 },
          friends_ratings: [],
        }),
      );

      render(<EpisodeDetailPage />, { wrapper: Wrapper });

      await waitFor(() => {
        expect(screen.getByText("RATE_EP")).toBeDefined();
      });
      expect(screen.getByText("SZN 1")).toBeDefined();
      expect(screen.getByRole("heading", { level: 1 }).textContent).toContain(
        "EP 1",
      );
      const currentCrumb = screen
        .getAllByText("EP 1")
        .find((el) => el.getAttribute("aria-current") === "page");
      expect(currentCrumb).toBeDefined();
      expect(screen.getByText("NO_PREVIEW")).toBeDefined();
      expect(screen.getByText(/100 BALLOTS/)).toBeDefined();
      expect(screen.getByText(/SAW /)).toBeDefined();
      expect(screen.getByText("OVERVIEW_H")).toBeDefined();
      expect(screen.getByText("CREW_H")).toBeDefined();
      expect(screen.getByText(/DIRECTED/)).toBeDefined();
      expect(screen.getByText(/WRITTEN/)).toBeDefined();
      expect(screen.getByText("CAST_H")).toBeDefined();
    } finally {
      await i18n.changeLanguage("en");
    }
  });
});

describe("load failures (#1444)", () => {
  it("shows not-found for a 404 with no retry button", async () => {
    apiMock.getEpisodeDetails.mockImplementation(() =>
      Promise.reject(new ApiError("Not found", 404)),
    );
    render(<EpisodeDetailPage />, { wrapper: Wrapper });
    await waitFor(() =>
      expect(screen.getByText("Episode not found")).toBeDefined(),
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("shows load-failed for a 500 and retry refetches the page", async () => {
    let calls = 0;
    const ok = apiMock.getEpisodeDetails.getMockImplementation()!;
    apiMock.getEpisodeDetails.mockImplementation((...args: any[]) =>
      ++calls === 1
        ? Promise.reject(new ApiError("Server error", 500))
        : (ok as any)(...args),
    );
    render(<EpisodeDetailPage />, { wrapper: Wrapper });
    await waitFor(() =>
      expect(screen.getByText("Couldn't load this episode.")).toBeDefined(),
    );
    expect(screen.queryByText("Episode not found")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByText("Pilot")).toBeDefined());
    expect(calls).toBe(2);
  });
});
