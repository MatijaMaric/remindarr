import { afterEach, beforeEach, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import { createUser } from "../db/repository";
import { getDb, users } from "../db/schema";
import { getUserLocales } from "./user-locale";

beforeEach(setupTestDb);
afterEach(teardownTestDb);

it("looks up a large recipient list in SQLite and skips missing or unset locales", async () => {
  const first = await createUser("first", "hash");
  const last = await createUser("last", "hash");
  const unset = await createUser("unset", "hash");
  await getDb().update(users).set({ locale: "hr" }).where(eq(users.id, first));
  await getDb().update(users).set({ locale: "ja" }).where(eq(users.id, last));
  const unknown = Array.from({ length: 33_000 }, (_, i) => `missing-${i}`);
  expect(await getUserLocales([first, ...unknown, unset, first, last])).toEqual(
    new Map([
      [first, "hr"],
      [last, "ja"],
    ]),
  );
  expect(await getUserLocales([])).toEqual(new Map());
});
