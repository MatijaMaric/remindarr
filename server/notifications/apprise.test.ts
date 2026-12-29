import * as outbound from "../lib/outbound";
import { describe, it, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { AppriseProvider } from "./apprise";
import { getProvider } from "./registry";
import { PermanentDeliveryError } from "./types";
import type { NotificationContent } from "./types";

const apprise = new AppriseProvider();
const url = "https://apprise.example.com";
const SECRET_URLS = "mailto://me:hunter2@example.com, slack://tokenA/tokenB";

it("is registered", () => {
  expect(getProvider("apprise")).toBeInstanceOf(AppriseProvider);
});

describe("AppriseProvider.validateConfig", () => {
  it.each([
    { url, key: "remindarr" },
    { url: "http://apprise.local:8000/", key: "a_B-9", tags: "family, admin" },
    { url, urls: SECRET_URLS },
  ] as Record<string, string>[])("accepts %j", (config) => {
    expect(apprise.validateConfig(config)).toEqual({ valid: true });
  });

  it.each([
    [{ key: "k" }, "URL is required"],
    [{ url: "ftp://apprise.example.com", key: "k" }, "http or https"],
    [{ url: "not-a-url", key: "k" }, "Invalid URL"],
    [{ url }, "key or service URLs are required"],
    [{ url, urls: "  " }, "key or service URLs are required"],
    [{ url, key: "k", urls: SECRET_URLS }, "not both"],
    [{ url, key: "../status" }, "Configuration key may only"],
    [{ url, key: "k".repeat(129) }, "Configuration key may only"],
    [{ url, urls: SECRET_URLS, tags: "family" }, "Tags require"],
  ] as [Record<string, string>, string][])("rejects %j", (config, message) => {
    const result = apprise.validateConfig(config);
    expect(result.valid).toBe(false);
    expect(result.error).toContain(message);
    expect(result.error).not.toContain("hunter2");
  });
});

describe("AppriseProvider.send", () => {
  let calls: Array<{ url: string; init: RequestInit }> = [];
  let fetchSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    calls = [];
    fetchSpy = spyOn(outbound, "integrationFetch").mockImplementation(
      async (input: string, init: RequestInit = {}) => {
        calls.push({ url: input, init });
        return Response.json({ error: null, details: [] });
      },
    );
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  const config = { url, key: "remindarr" };
  const empty: NotificationContent = {
    date: "2026-03-12",
    episodes: [],
    movies: [],
  };
  const sample: NotificationContent = {
    ...empty,
    episodes: [
      {
        showTitle: "Tom & Jerry <*Tales*>",
        seasonNumber: 1,
        episodeNumber: 3,
        episodeName: null,
        posterUrl: null,
        offers: [{ providerName: "Netflix", providerIconUrl: null }],
      },
    ],
    movies: [
      { title: "The Matrix", releaseYear: 1999, posterUrl: null, offers: [] },
    ],
  };
  const sentBody = () => JSON.parse(calls[0].init.body as string);

  it("posts plain text to /notify/<key>, leaving titles unescaped", async () => {
    await apprise.send({ ...config, url: `${url}/` }, sample);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://apprise.example.com/notify/remindarr");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers).toEqual({
      "Content-Type": "application/json",
    });
    expect(sentBody()).toEqual({
      title: "Remindarr — 1 episode and 1 movie",
      body: "Tom & Jerry <*Tales*> S01E03 (Netflix)\nThe Matrix (1999)",
      type: "info",
      format: "text",
    });
  });

  it("adds the tag expression to a stateful request", async () => {
    await apprise.send({ ...config, tags: "family, admin" }, sample);
    expect(sentBody().tag).toBe("family, admin");
  });

  it("posts the service URLs to /notify without a key", async () => {
    await apprise.send({ url, urls: SECRET_URLS }, sample);
    expect(calls[0].url).toBe("https://apprise.example.com/notify");
    expect(sentBody().urls).toBe(SECRET_URLS);
    expect(sentBody()).not.toHaveProperty("tag");
  });

  it("sends nothing for empty content", async () => {
    await apprise.send(config, {
      ...empty,
      streamingAlerts: [],
      achievementsEarned: [],
      personCredits: [],
    });
    expect(calls).toHaveLength(0);
  });

  it("sends streaming alerts on their own, in the recipient's language", async () => {
    const alert = { titleId: "m1", posterUrl: null, providerName: "Netflix" };
    await apprise.send(config, {
      ...empty,
      locale: "de",
      streamingAlerts: [
        { ...alert, title: "Inception", kind: "arrival" },
        {
          ...alert,
          title: "Dune",
          kind: "departure",
          leavingAt: "2025-06-01",
        },
      ],
    });
    expect(sentBody().body).toBe(
      "Inception — jetzt bei Netflix\nDune — Ab 1. Juni 2025 nicht mehr bei Netflix",
    );
  });

  it("renders no streaming or badge text when those lists are empty", async () => {
    await apprise.send(config, {
      ...sample,
      streamingAlerts: [],
      achievementsEarned: [],
    });
    expect(sentBody().title).not.toContain("streaming");
    expect(sentBody().body).not.toContain("New badges");
  });

  it("sends achievements", async () => {
    await apprise.send(config, {
      ...empty,
      achievementsEarned: [
        {
          key: "movies_10",
          title: "Cinephile I",
          description: "Watch 10 movies",
          icon: "Film",
          points: 10,
          earnedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    expect(sentBody().body).toContain("New badges");
    expect(sentBody().body).toContain("Cinephile I +10 XP — Watch 10 movies");
  });

  it("sends new credits", async () => {
    await apprise.send(config, {
      ...empty,
      personCredits: [
        {
          personName: "Tom Hanks",
          title: "Upcoming",
          role: "Captain",
          releaseDate: "2099-01-01",
          posterUrl: null,
        },
      ],
    });
    expect(sentBody().body).toContain("Tom Hanks: Upcoming (2099) as Captain");
  });

  // 204: no such key (Apprise API v1). 424: some services failed, and a retry
  // every minute would notify the working ones again.
  it.each([
    [204, true],
    [404, true],
    [424, true],
    [400, false],
    [500, false],
  ])("throws on %d (permanent: %p) without leaking", async (status, gone) => {
    fetchSpy.mockImplementation(
      async () =>
        new Response(status === 204 ? null : `failed: ${SECRET_URLS}`, {
          status,
        }),
    );
    const secrets: Record<string, string>[] = [
      { url, key: "hunter2-key" },
      { url, urls: SECRET_URLS },
    ];
    for (const secret of secrets) {
      const error = await apprise.send(secret, sample).then(
        () => null,
        (e: Error) => e,
      );
      expect(error?.message).toContain(String(status));
      expect(error?.message).not.toContain("hunter2");
      expect(error instanceof PermanentDeliveryError).toBe(gone);
    }
  });
});
