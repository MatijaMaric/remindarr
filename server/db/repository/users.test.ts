import { describe, it, expect, beforeEach, afterAll } from "bun:test";
import { setupTestDb, teardownTestDb } from "../../test-utils/setup";
import { getDb, account, sessions } from "../schema";
import { eq } from "drizzle-orm";
import { getCredentialPasswordHash } from "./account-data";
import {
  createSession,
  createUser,
  deleteExpiredSessions,
  getSessionWithUser,
  updateUserPassword,
  getWatchlistShareToken,
  setWatchlistShareToken,
  getUserByWatchlistShareToken,
  getDepartureSettingsForUsers,
  updateUserDepartureSettings,
} from "./users";

beforeEach(() => {
  setupTestDb();
});

afterAll(() => {
  teardownTestDb();
});

describe("local accounts", () => {
  it("uses the stable user ID for Better Auth credential lookup and password resets", async () => {
    const userId = await createUser("admin", "initial");
    const row = getDb()
      .select()
      .from(account)
      .where(eq(account.userId, userId))
      .get();
    expect(row).toMatchObject({ accountId: userId, providerId: "credential" });
    expect(await getCredentialPasswordHash(userId)).toBe("initial");
    await updateUserPassword(userId, "replacement");
    expect(await getCredentialPasswordHash(userId)).toBe("replacement");
  });

  it("expires ISO timestamps on the same UTC day and preserves active sessions", async () => {
    const userId = await createUser("viewer", "hash");
    const expired = await createSession(userId);
    const active = await createSession(userId);
    getDb()
      .update(sessions)
      .set({
        expiresAt: new Date().toISOString().slice(0, 10) + "T00:00:00.000Z",
      })
      .where(eq(sessions.token, expired))
      .run();
    expect(await getSessionWithUser(expired)).toBeNull();
    await deleteExpiredSessions();
    expect(
      getDb().select({ token: sessions.token }).from(sessions).all(),
    ).toEqual([{ token: active }]);
  });
});

describe("Watchlist share token", () => {
  it("returns null when no token is set", async () => {
    const userId = await createUser("tokenuser1", "hash");
    const token = await getWatchlistShareToken(userId);
    expect(token).toBeNull();
  });

  it("set → get returns the token", async () => {
    const userId = await createUser("tokenuser2", "hash");
    await setWatchlistShareToken(userId, "mytoken123");
    const token = await getWatchlistShareToken(userId);
    expect(token).toBe("mytoken123");
  });

  it("getUserByWatchlistShareToken resolves correct user", async () => {
    const userId = await createUser("tokenuser3", "hash");
    await setWatchlistShareToken(userId, "findmetoken");
    const user = await getUserByWatchlistShareToken("findmetoken");
    expect(user).not.toBeNull();
    expect(user!.id).toBe(userId);
    expect(user!.username).toBe("tokenuser3");
  });

  it("getUserByWatchlistShareToken returns null for unknown token", async () => {
    const user = await getUserByWatchlistShareToken("doesnotexist");
    expect(user).toBeNull();
  });

  it("revoke (set null) → get returns null", async () => {
    const userId = await createUser("tokenuser4", "hash");
    await setWatchlistShareToken(userId, "revoketoken");
    await setWatchlistShareToken(userId, null);
    const token = await getWatchlistShareToken(userId);
    expect(token).toBeNull();
  });

  it("revoked token no longer resolves a user", async () => {
    const userId = await createUser("tokenuser5", "hash");
    await setWatchlistShareToken(userId, "revokeme");
    await setWatchlistShareToken(userId, null);
    const user = await getUserByWatchlistShareToken("revokeme");
    expect(user).toBeNull();
  });
});

describe("getDepartureSettingsForUsers", () => {
  it("returns an empty map for no users", async () => {
    const result = await getDepartureSettingsForUsers([]);
    expect(result.size).toBe(0);
  });

  it("returns each user's settings and omits unknown ids", async () => {
    const userId = await createUser("dep-settings-a", "hash");
    const otherId = await createUser("dep-settings-b", "hash");
    await updateUserDepartureSettings(userId, {
      streamingDeparturesEnabled: false,
      departureAlertLeadDays: 3,
    });

    const result = await getDepartureSettingsForUsers([
      userId,
      otherId,
      "missing-user",
    ]);

    expect(result.get(userId)).toEqual({
      streamingDeparturesEnabled: 0,
      departureAlertLeadDays: 3,
    });
    expect(result.get(otherId)).toEqual({
      streamingDeparturesEnabled: 1,
      departureAlertLeadDays: 7,
    });
    expect(result.has("missing-user")).toBe(false);
  });

  it("returns settings for every user in a large request", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 101; i++) {
      ids.push(await createUser(`dep-chunk-${i}`, "hash"));
    }
    const result = await getDepartureSettingsForUsers(ids);
    expect(result.size).toBe(ids.length);
    for (const id of ids) {
      expect(result.get(id)?.streamingDeparturesEnabled).toBe(1);
    }
  });
});
