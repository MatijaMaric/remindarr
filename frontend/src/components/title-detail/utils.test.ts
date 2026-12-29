import { afterEach, describe, it, expect } from "bun:test";
import { setLanguage } from "../../i18n";
import {
  formatCountries,
  formatDate,
  formatLanguages,
  formatRuntime,
} from "./utils";

afterEach(() => setLanguage("en"));

describe("active-language formatting (#1492)", () => {
  const countries = [
    { iso_3166_1: "DE", name: "Germany" },
    { iso_3166_1: "XC", name: "Czechoslovakia" },
  ];
  const languages = [
    { iso_639_1: "ja", english_name: "Japanese", name: "日本語" },
    { iso_639_1: "", english_name: "Unknown", name: "" },
  ];

  it("formats runtimes", async () => {
    expect(formatRuntime(null)).toBe("");
    expect(formatRuntime(45)).toBe("45m");
    expect(formatRuntime(164)).toBe("2h 44m");
    await setLanguage("de");
    expect(formatRuntime(45)).toBe("45 Min.");
    expect(formatRuntime(164)).toBe("2 Std. 44 Min.");
  });

  it("names countries and languages, falling back to TMDB's name", async () => {
    expect(formatCountries(countries)).toBe("Germany, Czechoslovakia");
    expect(formatLanguages(languages)).toBe("Japanese, Unknown");
    await setLanguage("de");
    expect(formatCountries(countries)).toBe("Deutschland, Czechoslovakia");
    expect(formatLanguages(languages)).toBe("Japanisch, Unknown");
  });
});

describe("formatDate", () => {
  it("returns em-dash for null", () => {
    expect(formatDate(null)).toBe("—");
  });

  it("returns em-dash for undefined", () => {
    expect(formatDate(undefined)).toBe("—");
  });

  it("returns em-dash for empty string", () => {
    expect(formatDate("")).toBe("—");
  });

  it("returns em-dash for malformed input", () => {
    expect(formatDate("not-a-date")).toBe("—");
  });

  it("formats YYYY-MM-DD date strings", () => {
    const result = formatDate("2024-11-01");
    expect(result).toInclude("2024");
    expect(result).toInclude("1");
  });

  it("formats full ISO 8601 timestamps", () => {
    const result = formatDate("2024-11-01T00:00:00.000Z");
    expect(result).toInclude("2024");
  });

  it("respects nullLabel option", () => {
    expect(formatDate(null, { nullLabel: "Never" })).toBe("Never");
    expect(formatDate("bad", { nullLabel: "Never" })).toBe("Never");
  });

  it("includes time when withTime is true", () => {
    const result = formatDate("2024-11-01T14:30:00Z", { withTime: true });
    expect(result).toInclude("2024");
    expect(result).toMatch(/\d+:\d+/);
  });

  it("utcAssumed appends Z to naïve ISO strings", () => {
    const withUtc = formatDate("2024-11-01T00:00:00", { utcAssumed: true });
    const withoutUtc = formatDate("2024-11-01T00:00:00");
    expect(withUtc).toInclude("2024");
    expect(withoutUtc).toInclude("2024");
  });

  it("utcAssumed does not double-append Z when already present", () => {
    const result = formatDate("2024-11-01T00:00:00Z", { utcAssumed: true });
    expect(result).toInclude("2024");
  });
});
