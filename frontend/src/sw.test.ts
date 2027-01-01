import { expect, it, mock } from "bun:test";
import { getOrCreateDefaultRouter } from "workbox-routing/utils/getOrCreateDefaultRouter.js";

window.happyDOM.setURL("https://example.test/");
const noop = () => {};
class Pages {
  handle = noop;
}
class PublicApi {
  handle = noop;
}
mock.module("workbox-precaching", () => ({
  precacheAndRoute: noop,
  cleanupOutdatedCaches: noop,
  matchPrecache: noop,
}));
mock.module("workbox-strategies", () => ({
  NetworkFirst: Pages,
  StaleWhileRevalidate: PublicApi,
}));
mock.module("workbox-expiration", () => ({ ExpirationPlugin: class {} }));
mock.module("workbox-background-sync", () => ({ Queue: class {} }));
await import("./sw");

function handler(path: string, method = "GET") {
  const url = new URL(path, self.location.origin);
  const request = { mode: "navigate", method, url: url.href };
  return getOrCreateDefaultRouter().findMatchingRoute({
    url,
    request,
    sameOrigin: true,
  }).route?.handler;
}

it("bypasses caches for revocable shares and private API requests", async () => {
  const original = globalThis.fetch;
  const network = mock(async () => new Response("synthetic"));
  globalThis.fetch = network;
  try {
    async function check(path: string, method = "GET") {
      const request = new Request(new URL(path, self.location.origin), {
        method,
      });
      network.mockClear();
      await handler(path, method).handle({ request });
      expect(network.mock.calls).toEqual([[request, { cache: "no-store" }]]);
    }

    await check("/share/wrapped/demo/2025?source=test");
    await check("/share/watchlist/demo");
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      await check("/api/titles/42", method);
    }
  } finally {
    globalThis.fetch = original;
  }
});

it("preserves ordinary navigation and public lookup caching", () => {
  expect(handler("/wrapped/2025")).toBeInstanceOf(Pages);
  expect(handler("/share/wrapped-up/demo")).toBeInstanceOf(Pages);
  expect(handler("/api/titles/genres")).toBeInstanceOf(PublicApi);
});
