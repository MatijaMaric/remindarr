import { eq, sql } from "drizzle-orm";
import { userStreaks, getDb } from "../schema";
import { nativeQuery } from "../../native";
import { traceDbQuery } from "../../tracing";

export interface StreakRow {
  userId: string;
  currentStreak: number;
  longestStreak: number;
  lastWatchDate: string | null;
  updatedAt: string;
}

/** Get the current streak row for a user. Returns null if no streak exists. */
export async function getStreak(userId: string): Promise<StreakRow | null> {
  return traceDbQuery("getStreak", async () => {
    const db = getDb();
    const row = await db
      .select()
      .from(userStreaks)
      .where(eq(userStreaks.userId, userId))
      .get();

    if (!row) return null;

    return {
      userId: row.userId,
      currentStreak: row.currentStreak,
      longestStreak: row.longestStreak,
      lastWatchDate: row.lastWatchDate,
      updatedAt: row.updatedAt ?? new Date().toISOString(),
    };
  });
}

/** One atomic update per UTC day. Duplicate watches leave updatedAt intact. */
export async function bumpStreak(
  userId: string,
  watchedAt?: string,
): Promise<StreakRow> {
  return traceDbQuery("bumpStreak", async () => {
    const updatedAt = new Date().toISOString();
    const today = new Date(watchedAt ?? updatedAt).toISOString().slice(0, 10);
    const next = sql`CASE WHEN date(${userStreaks.lastWatchDate}, '+1 day') = ${today}
                          THEN ${userStreaks.currentStreak} + 1 ELSE 1 END`;
    const row = getDb()
      .insert(userStreaks)
      .values({
        userId,
        currentStreak: 1,
        longestStreak: 1,
        lastWatchDate: today,
        updatedAt,
      })
      .onConflictDoUpdate({
        target: userStreaks.userId,
        setWhere: sql`${userStreaks.lastWatchDate} IS NOT ${today}`,
        set: {
          currentStreak: next,
          longestStreak: sql`max(${userStreaks.longestStreak}, ${next})`,
          lastWatchDate: today,
          updatedAt,
        },
      })
      .returning()
      .get();
    if (row) return { ...row, updatedAt: row.updatedAt ?? updatedAt };
    const existing = await getStreak(userId);
    if (!existing) throw new Error("Missing streak after duplicate watch");
    return existing;
  });
}

/** Rebuild the streak atomically from the user's complete UTC watch history. */
export function recomputeStreakFromHistory(userId: string) {
  return traceDbQuery("recomputeStreakFromHistory", () =>
    nativeQuery<StreakRow>("stats.recomputeStreak", { userId }),
  );
}
