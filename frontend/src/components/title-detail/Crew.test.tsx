import { describe, it, expect, afterEach } from "bun:test";
import { render, screen, cleanup } from "@testing-library/react";
import i18n, { setLanguage } from "../../i18n";
import Crew from "./Crew";
import type { CrewMember } from "../../types";

const person = (id: number, name: string, job: string): CrewMember =>
  ({
    id,
    name,
    job,
    department: job === "Director" ? "Directing" : "Writing",
    profile_path: null,
  }) as CrewMember;

afterEach(async () => {
  cleanup();
  await setLanguage("en");
});

describe("Crew", () => {
  it("lists a writer once even when TMDB credits them for several jobs", () => {
    render(
      <Crew
        directors={[person(1, "Christopher Nolan", "Director")]}
        writers={[
          person(1, "Christopher Nolan", "Screenplay"),
          person(2, "Jonathan Nolan", "Screenplay"),
          person(1, "Christopher Nolan", "Story"),
        ]}
      />,
    );
    expect(screen.getByText("Christopher Nolan, Jonathan Nolan")).toBeDefined();
  });

  it("renders its labels in the active language", async () => {
    await setLanguage("de");
    render(
      <Crew
        directors={[person(1, "A", "Director")]}
        writers={[person(2, "B", "Writer")]}
      />,
    );
    expect(screen.getByText(i18n.t("episodes.crew"))).toBeDefined();
    expect(screen.queryByText(/Director:/)).toBeNull();
    expect(screen.queryByText(/Writers:/)).toBeNull();
    expect(screen.getByText(/Regie:/)).toBeDefined();
  });

  it("renders nothing without directors or writers", () => {
    const { container } = render(<Crew directors={[]} writers={[]} />);
    expect(container.innerHTML).toBe("");
  });
});
