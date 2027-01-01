import { CONFIG } from "../config";
import {
  getYearInReview,
  type YearInReview,
} from "../db/repository/year-in-review";
import { getUserByWrappedShareToken } from "../db/repository/wrapped-shares";
import { getUserByWatchlistShareToken } from "../db/repository/users";
import { getSharedWatchlistTitles } from "../db/repository/tracked";

export function escapeOg(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildOgTags(opts: {
  title: string;
  description: string;
  image?: string | null;
}): string {
  const title = escapeOg(opts.title);
  const description = escapeOg(opts.description);
  const image = opts.image ? escapeOg(opts.image) : null;
  const imageTag = image
    ? `<meta property="og:image" content="${image}" />`
    : "";
  return `
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:type" content="website" />
    ${imageTag}
    <meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    ${image ? `<meta name="twitter:image" content="${image}" />` : ""}`;
}

export function wrappedOgDescription(review: YearInReview): string {
  const hours = Math.round(review.watch_time_minutes / 60);
  const parts = [
    `${hours}h watched`,
    `${review.movies_watched} movie${review.movies_watched !== 1 ? "s" : ""}`,
    `${review.episodes_watched} episode${review.episodes_watched !== 1 ? "s" : ""}`,
  ];
  if (review.top_shows[0]) {
    parts.push(`Top show: ${review.top_shows[0].title}`);
  }
  return parts.join(" · ");
}

function previewPoster(poster: string | null | undefined): string | null {
  if (!poster) return null;
  // Local imports can contain a path while the parser stores a complete URL.
  return /^https?:\/\//i.test(poster)
    ? poster
    : `${CONFIG.TMDB_IMAGE_BASE_URL}/w342${poster}`;
}

export function wrappedOgImage(review: YearInReview): string | null {
  return previewPoster(
    review.top_shows[0]?.poster_url ?? review.first_watch?.poster_url,
  );
}

/**
 * OG tags for `/share/wrapped/:token/:year`.
 * Only a Year in Review token for that exact year resolves;
 * a watchlist share token or another year's token yields no tags.
 */
export async function wrappedShareOgTags(
  token: string,
  year: number,
): Promise<string> {
  if (!/^[a-f0-9]{32}$/.test(token) || !Number.isInteger(year)) return "";
  const user = await getUserByWrappedShareToken(token, year);
  if (!user) return "";
  const review = await getYearInReview(user.id, year);
  const username = user.displayUsername ?? user.username;
  return buildOgTags({
    title: `${username}'s ${year} Wrapped — Remindarr`,
    description: wrappedOgDescription(review),
    image: wrappedOgImage(review),
  });
}

export async function watchlistShareOgTags(token: string): Promise<string> {
  if (!/^[a-f0-9]{32}$/.test(token)) return "";
  const user = await getUserByWatchlistShareToken(token);
  if (!user) return "";
  const titles = await getSharedWatchlistTitles(user.id);
  const count = titles.length;
  const username = user.displayUsername ?? user.username;
  return buildOgTags({
    title: `${username}'s Watchlist — Remindarr`,
    description: `${count} title${count !== 1 ? "s" : ""} tracked by @${username}`,
    image: previewPoster(titles[0]?.poster_url),
  });
}

/** Read the static shell without caching any user's revocable preview. */
export async function renderSharePage(
  tags: string,
  index: Blob = Bun.file("./frontend/dist/index.html"),
) {
  const html = await index.text().catch(
    () =>
      // The frontend dev server may be running without a production build.
      "<!DOCTYPE html><html><head><title>Remindarr</title></head><body></body></html>",
  );
  return new Response(
    tags ? html.replace("</head>", () => `${tags}\n  </head>`) : html,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}
