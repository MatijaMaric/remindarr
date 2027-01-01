import { eq, and, notInArray, inArray } from "drizzle-orm";
import { getDb, titleTags } from "../schema";
import { sqliteIds, sqliteBatches } from "./sqlite";
import { traceDbQuery } from "../../tracing";

/**
 * Returns all tags for a given user, keyed by title ID.
 */
export async function getTagsForUser(
  userId: string,
): Promise<Record<string, string[]>> {
  return traceDbQuery("getTagsForUser", async () => {
    const db = getDb();
    const rows = await db
      .select({ titleId: titleTags.titleId, tag: titleTags.tag })
      .from(titleTags)
      .where(eq(titleTags.userId, userId))
      .all();

    const result: Record<string, string[]> = {};
    for (const row of rows) {
      if (!result[row.titleId]) result[row.titleId] = [];
      result[row.titleId].push(row.tag);
    }
    return result;
  });
}

/**
 * Returns the tags for a specific (user, title) pair.
 */
export async function getTagsForTitle(
  userId: string,
  titleId: string,
): Promise<string[]> {
  return traceDbQuery("getTagsForTitle", async () => {
    const db = getDb();
    const rows = await db
      .select({ tag: titleTags.tag })
      .from(titleTags)
      .where(and(eq(titleTags.userId, userId), eq(titleTags.titleId, titleId)))
      .all();
    return rows.map((r) => r.tag);
  });
}

export async function getTagsForTitles(
  userId: string,
  titleIds: string[],
): Promise<Map<string, string[]>> {
  return traceDbQuery("getTagsForTitles", async () => {
    if (titleIds.length === 0) return new Map();
    const db = getDb();
    const rows = await db
      .select({ titleId: titleTags.titleId, tag: titleTags.tag })
      .from(titleTags)
      .where(
        and(
          eq(titleTags.userId, userId),
          inArray(titleTags.titleId, sqliteIds(titleIds)),
        ),
      )
      .all();
    const out = new Map<string, string[]>();
    for (const r of rows) {
      const list = out.get(r.titleId) ?? [];
      list.push(r.tag);
      out.set(r.titleId, list);
    }
    return out;
  });
}

export async function addTagToTitlesBulk(
  userId: string,
  titleIds: string[],
  tag: string,
): Promise<void> {
  return traceDbQuery("addTagToTitlesBulk", async () => {
    if (titleIds.length === 0) return;
    const db = getDb();
    db.transaction((tx) => {
      for (const chunk of sqliteBatches(titleIds)) {
        tx.insert(titleTags)
          .values(chunk.map((titleId) => ({ userId, titleId, tag })))
          .onConflictDoNothing()
          .run();
      }
    });
  });
}

/**
 * Replaces all tags for a (user, title) pair with the provided list.
 * An empty array clears all tags.
 */
export async function setTags(
  userId: string,
  titleId: string,
  tags: string[],
): Promise<void> {
  return traceDbQuery("setTags", async () => {
    const db = getDb();

    if (tags.length === 0) {
      await db
        .delete(titleTags)
        .where(
          and(eq(titleTags.userId, userId), eq(titleTags.titleId, titleId)),
        )
        .run();
      return;
    }

    db.transaction((tx) => {
      // Remove tags that are no longer in the list
      tx.delete(titleTags)
        .where(
          and(
            eq(titleTags.userId, userId),
            eq(titleTags.titleId, titleId),
            notInArray(titleTags.tag, tags),
          ),
        )
        .run();

      // Insert new tags; PK constraint silently ignores already-present ones
      tx.insert(titleTags)
        .values(tags.map((tag) => ({ userId, titleId, tag })))
        .onConflictDoNothing()
        .run();
    });
  });
}
