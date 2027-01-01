import type { Cache } from "./types";
import { MemoryCache } from "./memory";
import { CONFIG } from "../config";
import { logger } from "../logger";

const log = logger.child({ module: "cache" });

let singletonCache: Cache | null = null;

/** Set the singleton cache instance (Bun startup). */
export function initCache(cache: Cache): void {
  singletonCache = cache;
}

export function getCache(): Cache {
  if (!singletonCache)
    throw new Error("Cache not initialized. Call initCache() first.");
  return singletonCache;
}

/**
 * Create a cache instance based on CONFIG.CACHE_BACKEND.
 * - "memory": in-memory with TTL (default)
 * - "redis": Redis-backed (requires REDIS_URL)
 */
export async function createCache(): Promise<Cache> {
  const backend = CONFIG.CACHE_BACKEND;

  switch (backend) {
    case "redis": {
      if (!CONFIG.REDIS_URL) {
        throw new Error("CACHE_BACKEND=redis requires REDIS_URL to be set");
      }
      const { RedisCache } = await import("./redis");
      const cache = new RedisCache(CONFIG.REDIS_URL);
      log.info("Cache initialized", { backend: "redis" });
      return cache;
    }
    case "memory": {
      const cache = new MemoryCache(CONFIG.CACHE_MAX_MEMORY_ENTRIES);
      log.info("Cache initialized", { backend: "memory" });
      return cache;
    }
    default:
      throw new Error("CACHE_BACKEND must be memory or redis");
  }
}

export type { Cache } from "./types";
