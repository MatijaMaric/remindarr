import { describe, it, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { RedisClient } from "bun";
import { MemoryCache } from "./memory";
import { CONFIG } from "../config";
import { initCache, getCache, createCache } from "./index";

// ─── MemoryCache ────────────────────────────────────────────────────────────

describe("MemoryCache", () => {
  let cache: MemoryCache;

  beforeEach(() => {
    cache = new MemoryCache(5, 60_000);
  });

  afterEach(async () => {
    await cache.close();
  });

  it("returns null for missing keys", async () => {
    expect(await cache.get("nonexistent")).toBeNull();
  });

  it("stores and retrieves string values", async () => {
    await cache.set("key", "hello", 60);
    expect(await cache.get<string>("key")).toBe("hello");
  });

  it("stores and retrieves object values", async () => {
    const obj = { id: 1, name: "Test", nested: { a: true } };
    await cache.set("obj", obj, 60);
    expect(await cache.get<typeof obj>("obj")).toEqual(obj);
  });

  it("stores and retrieves array values", async () => {
    const arr = [
      [1, "Action"],
      [2, "Comedy"],
    ] as [number, string][];
    await cache.set("arr", arr, 60);
    expect(await cache.get<[number, string][]>("arr")).toEqual(arr);
  });

  it("returns null for expired entries", async () => {
    await cache.set("expiring", "value", 0); // 0 second TTL
    // Wait a tick for expiry
    await Bun.sleep(5);
    expect(await cache.get("expiring")).toBeNull();
  });

  it("deletes entries", async () => {
    await cache.set("key", "value", 60);
    await cache.delete("key");
    expect(await cache.get("key")).toBeNull();
  });

  it("evicts oldest entries when at max capacity", async () => {
    // Max is 5
    for (let i = 0; i < 5; i++) {
      await cache.set(`key-${i}`, i, 60);
    }
    // Adding a 6th should evict the first
    await cache.set("key-5", 5, 60);
    expect(await cache.get("key-0")).toBeNull();
    expect(await cache.get<number>("key-5")).toBe(5);
  });

  it("does not evict when updating existing key at capacity", async () => {
    for (let i = 0; i < 5; i++) {
      await cache.set(`key-${i}`, i, 60);
    }
    // Update existing key should not evict
    await cache.set("key-0", "updated", 60);
    expect(await cache.get<string>("key-0")).toBe("updated");
    expect(await cache.get<number>("key-1")).toBe(1);
  });

  it("close clears timers and store", async () => {
    await cache.set("key", "value", 60);
    await cache.close();
    expect(await cache.get("key")).toBeNull();
  });

  it("round-trips complex nested data through JSON serialization", async () => {
    const data = {
      genres: [
        [28, "Action"],
        [35, "Comedy"],
      ] as [number, string][],
      providers: [{ id: 8, name: "Netflix", iconUrl: "/nf.png" }],
      empty: null,
      flag: false,
      count: 0,
    };
    await cache.set("complex", data, 60);
    expect(await cache.get<typeof data>("complex")).toEqual(data);
  });
});

describe("local cache configuration", () => {
  const { CACHE_BACKEND, REDIS_URL } = CONFIG;

  afterEach(() => {
    Object.assign(CONFIG, { CACHE_BACKEND, REDIS_URL });
  });

  it("uses the same cache for all local requests", async () => {
    CONFIG.CACHE_BACKEND = "memory";
    const cache = await createCache();
    initCache(cache);
    expect(cache).toBeInstanceOf(MemoryCache);
    expect(getCache()).toBe(cache);
    await cache.close?.();
  });

  it("rejects unsupported settings", async () => {
    CONFIG.CACHE_BACKEND = "unknown";
    await expect(createCache()).rejects.toThrow("CACHE_BACKEND");
    CONFIG.CACHE_BACKEND = "redis";
    CONFIG.REDIS_URL = "";
    await expect(createCache()).rejects.toThrow("REDIS_URL");
  });

  it("uses the bundled Redis client for expiring JSON entries", async () => {
    const { RedisCache } = await import("./redis");
    CONFIG.CACHE_BACKEND = "redis";
    CONFIG.REDIS_URL = "redis://127.0.0.1:6379";
    const cache = await createCache();
    expect(cache).toBeInstanceOf(RedisCache);
    const value = { names: ["Ada", "Sam"] };
    const read = spyOn(RedisClient.prototype, "get")
      .mockResolvedValueOnce(JSON.stringify(value))
      .mockResolvedValueOnce("invalid JSON")
      .mockResolvedValue(null);
    const write = spyOn(RedisClient.prototype, "setex").mockResolvedValue("OK");
    const remove = spyOn(RedisClient.prototype, "del").mockResolvedValue(1);
    try {
      await cache.set("key", value, 60);
      expect(write).toHaveBeenCalledWith("key", 60, JSON.stringify(value));
      expect(await cache.get<typeof value>("key")).toEqual(value);
      expect(await cache.get("invalid")).toBeNull();
      await cache.delete("key");
      expect(remove).toHaveBeenCalledWith("key");
      expect(await cache.get("key")).toBeNull();
    } finally {
      read.mockRestore();
      write.mockRestore();
      remove.mockRestore();
      await cache.close?.();
    }
  });
});
