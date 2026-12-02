import { getMovieWatchProviders, getTvWatchProviders } from "./client";
import { canonicalProviderId } from "../streaming-availability/provider-map";
import type { ParsedProvider } from "./parser";

function technicalName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "_");
}

/**
 * Watch providers TMDB lists for the configured region (movie + TV merged),
 * collapsed onto canonical provider IDs and deduplicated.
 *
 * This is the authoritative "what can I subscribe to here" list. The local
 * `providers` table only learns about a service once a synced title carries
 * one of its offers, so a service newly launched in a region (e.g. Apple TV
 * in Croatia) would otherwise be unselectable until such a title is synced.
 */
export async function getRegionProviders(): Promise<ParsedProvider[]> {
  const [movie, tv] = await Promise.all([
    getMovieWatchProviders(),
    getTvWatchProviders(),
  ]);
  const all = [...movie, ...tv];
  // Canonical entries first, so when a duplicate TMDB entry (e.g. 119
  // "Amazon Prime Video") collapses onto a canonical ID, the canonical
  // entry's own name and logo win.
  const ordered = [
    ...all.filter((p) => canonicalProviderId(p.id) === p.id),
    ...all.filter((p) => canonicalProviderId(p.id) !== p.id),
  ];
  const byId = new Map<number, ParsedProvider>();
  for (const p of ordered) {
    const id = canonicalProviderId(p.id);
    if (byId.has(id)) continue;
    byId.set(id, {
      id,
      name: p.name,
      technicalName: technicalName(p.name),
      iconUrl: p.iconUrl,
    });
  }
  return Array.from(byId.values());
}
