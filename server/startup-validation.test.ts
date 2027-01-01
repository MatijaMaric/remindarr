import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONFIG } from "./config";
import { resetLogLevel } from "./logger";
import {
  loadAuthSecret,
  validateStartup,
  writeAdminPassword,
} from "./startup-validation";

const { TMDB_API_KEY, DB_PATH, BETTER_AUTH_SECRET } = CONFIG;

describe("local startup", () => {
  let directory: string;
  let secretFile: string;
  let error: ReturnType<typeof spyOn>;
  let info: ReturnType<typeof spyOn>;

  beforeEach(() => {
    resetLogLevel("info");
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "remindarr-startup-"));
    secretFile = path.join(directory, "auth-secret");
    CONFIG.DB_PATH = path.join(directory, "remindarr.db");
    CONFIG.TMDB_API_KEY = "";
    CONFIG.BETTER_AUTH_SECRET = "";
    error = spyOn(console, "error").mockImplementation(() => {});
    info = spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    resetLogLevel(CONFIG.LOG_LEVEL);
    info.mockRestore();
    error.mockRestore();
    Object.assign(CONFIG, { TMDB_API_KEY, DB_PATH, BETTER_AUTH_SECRET });
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it("allows local-only startup and warns when discovery is unavailable", () => {
    validateStartup();
    expect(error.mock.calls.flat().join(" ")).toContain(
      "TMDB_API_KEY is not set",
    );
    expect(CONFIG.BETTER_AUTH_SECRET).toMatch(/^[a-f0-9]{64}$/);
    expect(info.mock.calls.flat().join(" ")).not.toContain(
      CONFIG.BETTER_AUTH_SECRET,
    );
  });

  it("reuses the generated secret across restarts without leaving temporary files", () => {
    validateStartup();
    const first = CONFIG.BETTER_AUTH_SECRET;
    CONFIG.BETTER_AUTH_SECRET = "";
    validateStartup();
    expect(CONFIG.BETTER_AUTH_SECRET).toBe(first);
    expect(fs.readdirSync(directory)).toEqual(["auth-secret"]);
    if (process.platform !== "win32")
      expect(fs.statSync(secretFile).mode & 0o777).toBe(0o600);
  });

  it("honors BETTER_AUTH_SECRET without touching the secret file", () => {
    CONFIG.TMDB_API_KEY = "test-key";
    CONFIG.BETTER_AUTH_SECRET = "explicit-instance-secret";
    validateStartup();
    expect(CONFIG.BETTER_AUTH_SECRET).toBe("explicit-instance-secret");
    expect(fs.existsSync(secretFile)).toBe(false);
    expect(error).not.toHaveBeenCalled();
  });

  it("handles a concurrent first boot by adopting the published secret", () => {
    const write = fs.writeFileSync;
    const firstBoot = spyOn(fs, "writeFileSync");
    try {
      firstBoot.mockImplementationOnce(() => {
        write(secretFile, "a".repeat(64), { mode: 0o600 });
        throw Object.assign(new Error("Already exists"), { code: "EEXIST" });
      });
      expect(loadAuthSecret(CONFIG.DB_PATH)).toBe("a".repeat(64));
      expect(fs.readdirSync(directory)).toEqual(["auth-secret"]);
    } finally {
      firstBoot.mockRestore();
    }
  });

  it("refuses an invalid key without replacing it", () => {
    fs.writeFileSync(secretFile, "truncated");
    expect(() => validateStartup()).toThrow("Invalid auth secret");
    expect(fs.readFileSync(secretFile, "utf8")).toBe("truncated");
  });

  it("keeps in-memory database secrets ephemeral", () => {
    expect(loadAuthSecret(":memory:")).not.toBe(loadAuthSecret(":memory:"));
  });

  it("exits with a clear error for a missing database directory", () => {
    CONFIG.DB_PATH = path.join(directory, "missing", "remindarr.db");
    const exit = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit called");
    });
    try {
      expect(() => validateStartup()).toThrow("process.exit called");
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      exit.mockRestore();
    }
  });

  it("stores the bootstrap password privately and never logs or overwrites it", () => {
    const password = "example-test-password";
    const file = writeAdminPassword(CONFIG.DB_PATH, password);
    expect(path.dirname(file)).toBe(directory);
    if (process.platform !== "win32")
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(() => writeAdminPassword(CONFIG.DB_PATH, "replacement")).toThrow(
      "Cannot create",
    );
    expect(fs.readFileSync(file, "utf8")).toContain(
      `Default admin password: ${password}`,
    );
    expect(info).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});
