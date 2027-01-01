import { describe, it, expect } from "bun:test";
import { parseBackgroundJobs, parseOidcOnly } from "./config";

describe("ENABLE_BACKGROUND_JOBS", () => {
  it("runs the local queue unless explicitly disabled", () => {
    for (const setting of [undefined, "", "1", "true", " TRUE "]) {
      expect(parseBackgroundJobs(setting)).toBe(true);
    }
    for (const setting of ["0", "false", " FaLsE "]) {
      expect(parseBackgroundJobs(setting)).toBe(false);
    }
  });

  it("rejects ambiguous values to avoid unintended job execution", () => {
    expect(() => parseBackgroundJobs("flase")).toThrow(
      "ENABLE_BACKGROUND_JOBS",
    );
  });
});

describe("OIDC_ONLY", () => {
  it("keeps local auth by default and rejects ambiguous configuration", () => {
    for (const setting of [undefined, "", "0", " FALSE "]) {
      expect(parseOidcOnly(setting)).toBe(false);
    }
    for (const setting of ["1", "true", " TrUe "]) {
      expect(parseOidcOnly(setting)).toBe(true);
    }
    expect(() => parseOidcOnly("treu")).toThrow("OIDC_ONLY");
  });
});
