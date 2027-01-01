import { describe, it, expect, beforeEach, afterAll } from "bun:test";
import { setupTestDb, teardownTestDb } from "../../test-utils/setup";
import { makeParsedTitle, makeParsedOffer } from "../../test-utils/fixtures";
import { upsertTitles } from "./titles";
import { getOffersForTitles } from "./offers";
import { getGenresForTitles } from "./titles";

beforeEach(() => {
  setupTestDb();
});

afterAll(() => {
  teardownTestDb();
});

// Regression for #1009. Tracking must load every title from a large library.
describe("offer and genre lookups for large libraries", () => {
  const COUNT = 150;
  const ids = Array.from({ length: COUNT }, (_, i) => `chunk-${i}`);

  beforeEach(async () => {
    await upsertTitles(
      ids.map((id) =>
        makeParsedTitle({
          id,
          title: `Movie ${id}`,
          genres: ["Action"],
          offers: [makeParsedOffer({ titleId: id })],
        }),
      ),
    );
  });

  it("getOffersForTitles returns offers for every title", async () => {
    const map = await getOffersForTitles([...ids, ...ids]);
    expect(map.size).toBe(COUNT);
    for (const id of ids) {
      expect(map.get(id)?.length).toBe(1);
    }
  });

  it("getGenresForTitles returns genres for every title", async () => {
    const map = await getGenresForTitles(ids);
    expect(map.size).toBe(COUNT);
    for (const id of ids) {
      expect(map.get(id)).toEqual(["Action"]);
    }
  });

  it("getOffersForTitles returns an empty map for no titles", async () => {
    const map = await getOffersForTitles([]);
    expect(map.size).toBe(0);
  });
});
