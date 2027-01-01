import { eq, and, inArray, sql } from "drizzle-orm";
import { getDb } from "../schema";
import { watchedTitles, tracked, titles } from "../schema";
import { sqliteIds } from "./sqlite";
import { traceDbQuery } from "../../tracing";

export async function watchTitle(titleId: string, userId: string) {
  return traceDbQuery("watchTitle", () => writeWatches(userId, [titleId]));
}

export async function watchTitlesBulk(userId: string, titleIds: string[]) {
  return traceDbQuery("watchTitlesBulk", () => writeWatches(userId, titleIds));
}

function writeWatches(userId: string, titleIds: string[]) {
  if (titleIds.length === 0) return;
  const ids = sqliteIds(titleIds);
  getDb().transaction((tx) => {
    // WHERE true disambiguates SQLite's INSERT … SELECT … ON CONFLICT syntax.
    tx.run(sql`
      INSERT INTO watched_titles (title_id, user_id)
      SELECT value, ${userId} FROM ${ids} WHERE true
      ON CONFLICT DO NOTHING
    `);
    tx.update(tracked)
      .set({ userStatus: "completed" })
      .where(
        and(
          eq(tracked.userId, userId),
          inArray(
            tracked.titleId,
            tx
              .select({ id: titles.id })
              .from(titles)
              .where(
                and(inArray(titles.id, ids), eq(titles.objectType, "MOVIE")),
              ),
          ),
        ),
      )
      .run();
  });
}

export async function unwatchTitle(titleId: string, userId: string) {
  return traceDbQuery("unwatchTitle", () => {
    getDb().transaction((tx) => {
      tx.delete(watchedTitles)
        .where(
          and(
            eq(watchedTitles.titleId, titleId),
            eq(watchedTitles.userId, userId),
          ),
        )
        .run();
      tx.update(tracked)
        .set({ userStatus: null })
        .where(
          and(
            eq(tracked.titleId, titleId),
            eq(tracked.userId, userId),
            eq(tracked.userStatus, "completed"),
            inArray(
              tracked.titleId,
              tx
                .select({ id: titles.id })
                .from(titles)
                .where(
                  and(eq(titles.id, titleId), eq(titles.objectType, "MOVIE")),
                ),
            ),
          ),
        )
        .run();
    });
  });
}

export async function setWatchedTitleWatchedAt(
  titleId: string,
  userId: string,
  watchedAt: string,
): Promise<void> {
  return traceDbQuery("setWatchedTitleWatchedAt", async () => {
    const db = getDb();
    await db
      .update(watchedTitles)
      .set({ watchedAt })
      .where(
        and(
          eq(watchedTitles.titleId, titleId),
          eq(watchedTitles.userId, userId),
        ),
      )
      .run();
  });
}

export async function getWatchedTitleIds(userId: string): Promise<Set<string>> {
  return traceDbQuery("getWatchedTitleIds", async () => {
    const db = getDb();
    const rows = await db
      .select({ titleId: watchedTitles.titleId })
      .from(watchedTitles)
      .where(eq(watchedTitles.userId, userId))
      .all();
    return new Set(rows.map((r) => r.titleId));
  });
}
