import { Hono } from "hono";
import { z } from "zod";
import {
  getHomepageLayout,
  setHomepageLayout,
  getUserDepartureSettings,
  updateUserDepartureSettings,
  getCrowdedWeekSettings,
  updateCrowdedWeekSettings,
  getAppearanceSettings,
  updateAppearanceSettings,
  getSubscribedProviderIds,
  setSubscribedProviderIds,
  getOnlyMineFilter,
  setOnlyMineFilter,
  filterValidProviderIds,
  insertProvidersIfAbsent,
  getAdvisorySettings,
  setAdvisoryLevel,
  setAdvisoryAllowlisted,
  getJellyfinUsername,
  setJellyfinUsername,
} from "../db/repository";
import type { AppEnv } from "../types";
import { ok, err } from "./response";
import { zValidator } from "../lib/validator";
import { getRegionProviders } from "../tmdb/region-providers";
import Sentry from "../sentry";
import { logger } from "../logger";
import { getJellyfinConnection } from "../jellyfin/config";
import { enqueueAdhoc } from "../jobs/backend";

const log = logger.child({ module: "user-settings" });

// Keep in sync with frontend/src/types.ts HomepageSectionId / DEFAULT_HOMEPAGE_LAYOUT.
export const HOMEPAGE_SECTION_IDS = [
  "trending",
  "streak",
  "unwatched",
  "movies_to_watch",
  "recommendations",
  "today",
  "upcoming",
  "upcoming_movies",
  "airing_soon",
  "friends_loved",
  "suggested",
] as const;
export type HomepageSectionId = (typeof HOMEPAGE_SECTION_IDS)[number];

export interface HomepageSection {
  id: HomepageSectionId;
  enabled: boolean;
}

export const DEFAULT_HOMEPAGE_LAYOUT: HomepageSection[] = [
  { id: "streak", enabled: true },
  { id: "unwatched", enabled: true },
  { id: "movies_to_watch", enabled: true },
  { id: "recommendations", enabled: true },
  { id: "today", enabled: true },
  { id: "upcoming", enabled: true },
  { id: "upcoming_movies", enabled: true },
  { id: "airing_soon", enabled: false },
  { id: "friends_loved", enabled: true },
  { id: "trending", enabled: true },
  { id: "suggested", enabled: true },
];

// Derives from HOMEPAGE_SECTION_IDS so adding a new section is a one-line change above.
const homepageSectionSchema = z.object({
  id: z.enum(HOMEPAGE_SECTION_IDS),
  enabled: z.boolean().default(true),
});

// Section ids that no longer exist. A cached client may still send them, so
// they are dropped instead of failing the whole save with a 400.
const RETIRED_SECTION_IDS = new Set<unknown>(["up_next"]);

const updateHomepageLayoutSchema = z.object({
  homepage_layout: z.preprocess(
    (value) =>
      Array.isArray(value)
        ? value.filter(
            (s: { id?: unknown } | null) => !RETIRED_SECTION_IDS.has(s?.id),
          )
        : value,
    z.array(homepageSectionSchema).superRefine((sections, ctx) => {
      const seen = new Set<string>();
      for (let i = 0; i < sections.length; i++) {
        const id = sections[i].id;
        if (seen.has(id)) {
          ctx.addIssue({
            code: "custom",
            message: `Duplicate section id: ${id}`,
            path: [i, "id"],
          });
        }
        seen.add(id);
      }
    }),
  ),
});

function parseLayout(raw: string | null): HomepageSection[] {
  if (!raw) return DEFAULT_HOMEPAGE_LAYOUT;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return DEFAULT_HOMEPAGE_LAYOUT;

    // Validate stored layout via the same zod schema. Stored data may have been
    // written by older code, so we tolerate unknown / duplicate entries by
    // dropping them rather than failing.
    const seen = new Set<string>();
    const valid: HomepageSection[] = [];
    for (const item of parsed) {
      const result = homepageSectionSchema.safeParse(item);
      if (!result.success) continue;
      const section = result.data;
      if (seen.has(section.id)) continue;
      seen.add(section.id);
      valid.push({ id: section.id, enabled: section.enabled });
    }

    // Append any sections that weren't in the saved layout (new sections added later)
    for (const def of DEFAULT_HOMEPAGE_LAYOUT) {
      if (!seen.has(def.id)) {
        valid.push({ id: def.id, enabled: def.enabled });
      }
    }
    return valid.length > 0 ? valid : DEFAULT_HOMEPAGE_LAYOUT;
  } catch {
    return DEFAULT_HOMEPAGE_LAYOUT;
  }
}

const app = new Hono<AppEnv>();

const updateJellyfinProfileSchema = z.object({
  profileName: z.string().trim().max(128),
});

app.get("/jellyfin-profile", async (c) => {
  const user = c.get("user")!;
  const [profileName, connection] = await Promise.all([
    getJellyfinUsername(user.id),
    getJellyfinConnection(),
  ]);
  return ok(c, {
    profileName: profileName ?? "",
    serverConfigured: Boolean(connection),
  });
});

app.put(
  "/jellyfin-profile",
  zValidator("json", updateJellyfinProfileSchema),
  async (c) => {
    const user = c.get("user")!;
    const { profileName } = c.req.valid("json");
    await setJellyfinUsername(user.id, profileName || null);
    const serverConfigured = Boolean(await getJellyfinConnection());
    if (profileName && serverConfigured) {
      await enqueueAdhoc("sync-jellyfin-favorites", { userId: user.id });
    }
    return ok(c, {
      profileName,
      syncQueued: Boolean(profileName && serverConfigured),
    });
  },
);

app.post("/jellyfin-sync", async (c) => {
  const user = c.get("user")!;
  if (!(await getJellyfinConnection())) {
    return err(c, "Jellyfin is not configured by an administrator", 409);
  }
  if (!(await getJellyfinUsername(user.id))) {
    return err(c, "Save your Jellyfin profile name before syncing", 409);
  }
  await enqueueAdhoc("sync-jellyfin-favorites", { userId: user.id });
  return ok(c, { queued: true });
});

app.get("/homepage-layout", async (c) => {
  const user = c.get("user")!;
  try {
    const raw = await getHomepageLayout(user.id);
    return ok(c, { homepage_layout: parseLayout(raw) });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    const stack = e instanceof Error ? e.stack : undefined;
    Sentry.captureException(e);
    log.error("homepage-layout fetch failed", {
      userId: user.id,
      error: message,
      stack,
    });
    return err(c, "Failed to load homepage layout", 500);
  }
});

app.put(
  "/homepage-layout",
  zValidator("json", updateHomepageLayoutSchema),
  async (c) => {
    const user = c.get("user")!;
    const { homepage_layout } = c.req.valid("json");

    // Defaults from zod ensure `enabled` is present; cast through the typed
    // section shape for storage.
    const layout: HomepageSection[] = homepage_layout.map((s) => ({
      id: s.id,
      enabled: s.enabled,
    }));

    await setHomepageLayout(user.id, JSON.stringify(layout));
    return ok(c, { homepage_layout: parseLayout(JSON.stringify(layout)) });
  },
);

// ─── Departure alert settings ─────────────────────────────────────────────────

const updateDepartureSettingsSchema = z.object({
  streamingDeparturesEnabled: z.boolean().optional(),
  departureAlertLeadDays: z.number().int().min(1).max(30).optional(),
});

app.get("/departure-alerts", async (c) => {
  const user = c.get("user")!;
  const settings = await getUserDepartureSettings(user.id);
  return ok(c, {
    streamingDeparturesEnabled: settings
      ? settings.streamingDeparturesEnabled !== 0
      : true,
    departureAlertLeadDays: settings?.departureAlertLeadDays ?? 7,
  });
});

app.put(
  "/departure-alerts",
  zValidator("json", updateDepartureSettingsSchema),
  async (c) => {
    const user = c.get("user")!;
    const body = c.req.valid("json");
    await updateUserDepartureSettings(user.id, body);
    const settings = await getUserDepartureSettings(user.id);
    return ok(c, {
      streamingDeparturesEnabled: settings
        ? settings.streamingDeparturesEnabled !== 0
        : true,
      departureAlertLeadDays: settings?.departureAlertLeadDays ?? 7,
    });
  },
);

// ─── Crowded week settings ────────────────────────────────────────────────────

const updateCrowdedWeekSettingsSchema = z.object({
  crowdedWeekThreshold: z.number().int().min(1).max(20).optional(),
  crowdedWeekBadgeEnabled: z.number().int().min(0).max(1).optional(),
});

app.get("/crowded-weeks", async (c) => {
  const user = c.get("user")!;
  const settings = await getCrowdedWeekSettings(user.id);
  return ok(c, {
    crowdedWeekThreshold: settings?.crowdedWeekThreshold ?? 5,
    crowdedWeekBadgeEnabled: settings?.crowdedWeekBadgeEnabled ?? 1,
  });
});

app.put(
  "/crowded-weeks",
  zValidator("json", updateCrowdedWeekSettingsSchema),
  async (c) => {
    const user = c.get("user")!;
    const body = c.req.valid("json");
    await updateCrowdedWeekSettings(user.id, body);
    const settings = await getCrowdedWeekSettings(user.id);
    return ok(c, {
      crowdedWeekThreshold: settings?.crowdedWeekThreshold ?? 5,
      crowdedWeekBadgeEnabled: settings?.crowdedWeekBadgeEnabled ?? 1,
    });
  },
);

// ─── Appearance settings ──────────────────────────────────────────────────────

const THEME_VARIANTS = [
  "dark",
  "light",
  "oled",
  "midnight",
  "moss",
  "plum",
  "auto",
] as const;
const ACCENT_COLORS = [
  "amber",
  "ember",
  "plum",
  "cobalt",
  "moss",
  "sand",
] as const;
const DENSITIES = ["comfortable", "cozy", "compact"] as const;

const updateAppearanceSchema = z.object({
  themeVariant: z.enum(THEME_VARIANTS).optional(),
  accentColor: z.enum(ACCENT_COLORS).optional(),
  density: z.enum(DENSITIES).optional(),
  reduceMotion: z.number().int().min(0).max(1).optional(),
  highContrast: z.number().int().min(0).max(1).optional(),
  hideEpisodeSpoilers: z.number().int().min(0).max(1).optional(),
  autoplayTrailers: z.number().int().min(0).max(1).optional(),
});

const DEFAULT_APPEARANCE = {
  themeVariant: "dark",
  accentColor: "amber",
  density: "comfortable",
  reduceMotion: 0,
  highContrast: 0,
  hideEpisodeSpoilers: 0,
  autoplayTrailers: 0,
};

app.get("/appearance", async (c) => {
  const user = c.get("user")!;
  const settings = await getAppearanceSettings(user.id);
  return ok(c, settings ?? DEFAULT_APPEARANCE);
});

app.put(
  "/appearance",
  zValidator("json", updateAppearanceSchema),
  async (c) => {
    const user = c.get("user")!;
    const body = c.req.valid("json");
    await updateAppearanceSettings(user.id, body);
    const settings = await getAppearanceSettings(user.id);
    return ok(c, settings ?? DEFAULT_APPEARANCE);
  },
);

// ─── Subscribed streaming providers ──────────────────────────────────────────

const updateSubscriptionsSchema = z.object({
  providerIds: z.array(z.number().int().positive()).max(100),
});

const updateOnlyMineSchema = z.object({
  onlyMine: z.boolean(),
});

/**
 * Providers only reach the local `providers` table once a synced title carries
 * one of their offers, so a service newly available in the region (listed by
 * TMDB but not yet seen in any offer) would fail the FK check. Create rows for
 * such IDs on demand. Returns false if any ID is not a region provider.
 */
async function addRegionProviders(ids: number[]): Promise<boolean> {
  let regionProviders;
  try {
    regionProviders = await getRegionProviders();
  } catch (e: unknown) {
    log.warn("region provider lookup failed", {
      error: e instanceof Error ? e.message : String(e),
    });
    return false;
  }
  const byId = new Map(regionProviders.map((p) => [p.id, p]));
  const toInsert = ids.map((id) => byId.get(id));
  if (toInsert.some((p) => p === undefined)) return false;
  await insertProvidersIfAbsent(
    toInsert.filter((p): p is NonNullable<typeof p> => p !== undefined),
  );
  return true;
}

app.get("/subscriptions", async (c) => {
  const user = c.get("user")!;
  const [providerIds, onlyMine] = await Promise.all([
    getSubscribedProviderIds(user.id),
    getOnlyMineFilter(user.id),
  ]);
  return ok(c, { providerIds, onlyMine });
});

app.put(
  "/subscriptions",
  zValidator("json", updateSubscriptionsSchema),
  async (c) => {
    const user = c.get("user")!;
    const { providerIds } = c.req.valid("json");

    if (providerIds.length > 0) {
      const valid = new Set(await filterValidProviderIds(providerIds));
      const missing = providerIds.filter((id) => !valid.has(id));
      if (missing.length > 0 && !(await addRegionProviders(missing))) {
        return c.json({ error: "One or more provider IDs are invalid" }, 400);
      }
    }

    await setSubscribedProviderIds(user.id, providerIds);
    const updated = await getSubscribedProviderIds(user.id);
    return ok(c, { providerIds: updated });
  },
);

app.put(
  "/subscriptions/only-mine",
  zValidator("json", updateOnlyMineSchema),
  async (c) => {
    const user = c.get("user")!;
    const { onlyMine } = c.req.valid("json");
    await setOnlyMineFilter(user.id, onlyMine);
    return ok(c, { onlyMine });
  },
);

// ─── Content advisory ─────────────────────────────────────────────────────────

const ADVISORY_LEVELS = ["none", "mild", "moderate", "strict"] as const;

const updateAdvisorySchema = z.object({
  level: z.enum(ADVISORY_LEVELS).optional(),
});

const updateAllowlistSchema = z.object({
  titleId: z.string().regex(/^(movie|tv)-\d+$/),
  allowed: z.boolean(),
});

app.get("/advisory", async (c) => {
  const user = c.get("user")!;
  return ok(c, await getAdvisorySettings(user.id));
});

app.put("/advisory", zValidator("json", updateAdvisorySchema), async (c) => {
  const user = c.get("user")!;
  const { level } = c.req.valid("json");
  if (level) await setAdvisoryLevel(user.id, level);
  return ok(c, await getAdvisorySettings(user.id));
});

app.put(
  "/advisory/allowlist",
  zValidator("json", updateAllowlistSchema),
  async (c) => {
    const user = c.get("user")!;
    const { titleId, allowed } = c.req.valid("json");
    await setAdvisoryAllowlisted(user.id, titleId, allowed);
    return ok(c, await getAdvisorySettings(user.id));
  },
);

export default app;
