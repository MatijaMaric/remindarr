import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import type { schemaExports } from "../db/schema";

export type DrizzleDb = BunSQLiteDatabase<typeof schemaExports>;

/** Password operations shared by local authentication and account management. */
export interface Platform {
  /** Hash a password for storage. */
  hashPassword(password: string): Promise<string>;
  /** Verify a password against a stored hash. */
  verifyPassword(password: string, hash: string): Promise<boolean>;
}
