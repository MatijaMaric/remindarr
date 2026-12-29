import {
  describe,
  it,
  expect,
  mock,
  afterEach,
  beforeEach,
  spyOn,
} from "bun:test";
import { render, screen, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "../i18n";
import TitleList from "./TitleList";
import { AuthContext } from "../context/AuthContext";
import * as api from "../api";
import type { Title } from "../types";
import type { ReactNode } from "react";

function newTestClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

const mockAuthValue = {
  user: null,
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

function makeTitle(id: string, overrides: Partial<Title> = {}): Title {
  return {
    id,
    object_type: "MOVIE",
    title: `Title ${id}`,
    original_title: null,
    release_year: 2024,
    release_date: "2024-01-15",
    runtime_minutes: 120,
    short_description: "A test movie",
    genres: ["Action"],
    imdb_id: null,
    tmdb_id: null,
    poster_url: null,
    age_certification: null,
    original_language: "en",
    tmdb_url: null,
    imdb_score: null,
    imdb_votes: null,
    tmdb_score: null,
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

describe("TitleList", () => {
  it("renders all titles", () => {
    const titles = Array.from({ length: 10 }, (_, i) =>
      makeTitle(`movie-${i}`),
    );
    render(<TitleList titles={titles} />, { wrapper: Wrapper });

    for (let i = 0; i < 10; i++) {
      expect(screen.getByText(`Title movie-${i}`)).toBeDefined();
    }
  });

  it("renders empty message when no titles", () => {
    render(<TitleList titles={[]} emptyMessage="Nothing here" />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText("Nothing here")).toBeDefined();
  });

  it("renders normal grid for lists at or below the virtual threshold (24 items)", () => {
    const titles = Array.from({ length: 24 }, (_, i) =>
      makeTitle(`movie-${i}`),
    );
    render(<TitleList titles={titles} />, { wrapper: Wrapper });

    expect(screen.getByTestId("title-grid")).toBeDefined();
    expect(screen.queryByTestId("virtual-list")).toBeNull();
    // All items should be in the DOM
    for (let i = 0; i < 24; i++) {
      expect(screen.getByText(`Title movie-${i}`)).toBeDefined();
    }
  });

  it("renders virtual list container for lists above the virtual threshold (>24 items)", () => {
    const titles = Array.from({ length: 30 }, (_, i) =>
      makeTitle(`movie-${i}`),
    );
    render(<TitleList titles={titles} />, { wrapper: Wrapper });

    expect(screen.getByTestId("virtual-list")).toBeDefined();
    expect(screen.queryByTestId("title-grid")).toBeNull();
  });

  it("hides titles above the advisory threshold when applyContentAdvisory is set", () => {
    const client = newTestClient();
    client.setQueryData(["advisory-settings"], {
      level: "moderate",
      allowlist: ["movie-ok"],
    });
    const authed = {
      ...mockAuthValue,
      user: { id: "1", username: "test", display_name: null, is_admin: false },
    };
    function AuthedWrapper({ children }: { children: ReactNode }) {
      return (
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <AuthContext value={authed as any}>{children}</AuthContext>
          </MemoryRouter>
        </QueryClientProvider>
      );
    }
    render(
      <TitleList
        applyContentAdvisory
        titles={[
          makeTitle("movie-pg", {
            title: "Family Film",
            age_certification: "PG",
          }),
          makeTitle("movie-r", {
            title: "Brutal Film",
            age_certification: "R",
          }),
          makeTitle("movie-ok", {
            title: "Allowed R",
            age_certification: "R",
          }),
        ]}
      />,
      { wrapper: AuthedWrapper },
    );
    expect(screen.getByText("Family Film")).toBeDefined();
    expect(screen.getByText("Allowed R")).toBeDefined();
    expect(screen.queryByText("Brutal Film")).toBeNull();
  });
});
