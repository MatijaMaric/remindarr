/**
 * Run `bun run benchmark:sync` on an idle machine. To compare older revisions
 * (including 1a3f317e), copy this file into their scripts/ directory, install
 * dependencies, build the release engine if present, and run
 * `bun run scripts/benchmark-sync.ts` from that checkout. Alternate checkouts
 * and compare warm medians only after confirming matching snapshot hashes.
 *
 * This measures the repository calls through commit, including IPC and SQL.
 * The input is synthetic. No network calls, real instance files or API keys.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import {
  makeParsedOffer,
  makeParsedTitle,
} from "../server/test-utils/fixtures";

type Writer = Pick<
  typeof import("../server/db/repository/titles"),
  "upsertTitles" | "insertTitlesIfAbsent"
>;

export async function measureWrites(writer: Writer) {
  const sample = Array.from({ length: 100 }, (_, i) =>
    makeParsedTitle({
      id: `m-${i}`,
      tmdbId: String(i),
      title: `Synthetic ${i}`,
      offers: Array.from({ length: 5 }, (_, k) =>
        makeParsedOffer({
          titleId: `m-${i}`,
          providerId: k + 1,
          providerName: `Provider ${k}`,
          providerTechnicalName: `p${k}`,
        }),
      ),
    }),
  );
  const incoming = Array.from({ length: 1000 }, (_, i) =>
    makeParsedTitle({ id: `n-${i}`, tmdbId: String(i), title: `Title ${i}` }),
  );

  async function time(write: () => Promise<number>, expected: number) {
    const start = performance.now();
    const count = await write();
    const duration = performance.now() - start;
    assert.equal(count, expected);
    return Number(duration.toFixed(2));
  }
  const sync = () => time(() => writer.upsertTitles(sample), sample.length);
  const coldSyncMs = await sync();
  const warmSyncMs: number[] = [];
  for (let i = 0; i < 11; i++) warmSyncMs.push(await sync());
  const medianSyncMs = warmSyncMs.toSorted((a, b) => a - b)[5];
  const importMs = await time(
    () => writer.insertTitlesIfAbsent(incoming),
    incoming.length,
  );
  return { coldSyncMs, warmSyncMs, medianSyncMs, importMs };
}

function checkSnapshot(db: Database) {
  const counts = {
    titles: 1100,
    offers: 500,
    title_genres: 2200,
    providers: 5,
    scores: 1100,
  };
  assert.deepEqual(db.query("PRAGMA foreign_key_check").all(), []);
  const hash = createHash("sha256");
  for (const [table, expected] of Object.entries(counts)) {
    const rows = db.query(`SELECT * FROM ${table} ORDER BY rowid`).all();
    assert.equal(rows.length, expected, table);
    hash.update(
      JSON.stringify(rows, (key, value) =>
        key === "updated_at" ? undefined : value,
      ),
    );
  }
  return { counts, snapshot: hash.digest("hex") };
}

async function run(path: string) {
  // Override an inherited DB_PATH before loading any application modules.
  process.env.DB_PATH = path;
  process.env.LOG_LEVEL = "error";
  const { CONFIG } = await import("../server/config");
  assert.equal(CONFIG.DB_PATH, path);
  const { initBunDb, getRawDb } = await import("../server/db/bun-db");
  const writer = await import("../server/db/repository/titles");
  const engine = new URL("../server/native.ts", import.meta.url);
  const native = existsSync(engine) ? await import(engine.href) : null;
  initBunDb();
  const db = getRawDb();
  try {
    const timings = await measureWrites(writer);
    console.log(
      JSON.stringify({
        bun: Bun.version,
        platform: process.platform,
        engine: native ? "rust" : "drizzle",
        ...timings,
        ...checkSnapshot(db),
      }),
    );
  } finally {
    await native?.closeNative();
    db.close(true);
  }
}

if (import.meta.main) {
  const directory = mkdtempSync(join(tmpdir(), "remindarr-benchmark-"));
  const path = join(directory, "synthetic.db");
  try {
    await run(path);
  } finally {
    for (const suffix of ["", "-shm", "-wal", "-journal"]) {
      rmSync(path + suffix, { force: true });
    }
    rmdirSync(directory);
  }
}
