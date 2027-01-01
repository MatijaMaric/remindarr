import { expect, test } from "bun:test";
import { measureWrites } from "./benchmark-sync";

test("sync timings use one cold and eleven repeated batches before a fresh import", async () => {
  let calls = 0;
  const result = await measureWrites({
    async upsertTitles(rows) {
      calls++;
      expect(rows).toHaveLength(100);
      expect(rows[0].offers).toHaveLength(5);
      expect(rows[0].id).toBe("m-0");
      return rows.length;
    },
    async insertTitlesIfAbsent(rows) {
      expect(calls).toBe(12);
      expect(rows).toHaveLength(1000);
      expect(rows.every((r) => r.id.startsWith("n-"))).toBe(true);
      return rows.length;
    },
  });
  expect(result.warmSyncMs).toHaveLength(11);
  expect(result.medianSyncMs).toBe(
    result.warmSyncMs.toSorted((a, b) => a - b)[5],
  );
});

test("an incomplete write fails the benchmark", async () => {
  const error = await measureWrites({
    upsertTitles: async () => 99,
    insertTitlesIfAbsent: async () => 1000,
  }).catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(Error);
});
