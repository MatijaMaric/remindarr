import { sql } from "drizzle-orm";
import type { DrizzleDb } from "../schema";

/** Read immediately after a synchronous write on the same connection. */
export function sqliteChanges(db: DrizzleDb): number {
  // Bun's Drizzle driver types run() as void. Raw get() returns a tuple.
  return db.all<{ count: number }>(sql`SELECT changes() AS count`)[0].count;
}

/** Bind a list once, so IN and NOT IN keep a fixed-size query for any library. */
export function sqliteIds(ids: readonly (string | number)[]) {
  return sql`(SELECT value FROM json_each(${JSON.stringify(ids)}))`;
}

// Bound the SQL and allocations Drizzle builds for wide, multi-row INSERTs.
export const SQLITE_BATCH_ROWS = 128;

export function* sqliteBatches<T>(rows: readonly T[]) {
  for (let i = 0; i < rows.length; i += SQLITE_BATCH_ROWS) {
    yield rows.slice(i, i + SQLITE_BATCH_ROWS);
  }
}
