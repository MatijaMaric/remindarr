import { Jellyfin } from "@jellyfin/sdk";
import {
  BaseItemKind,
  ItemFields,
  ItemFilter,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi, getUserApi } from "@jellyfin/sdk/lib/utils/api";

const PAGE_SIZE = 200;
const REQUEST_TIMEOUT_MS = 10_000;

export interface JellyfinFavorite {
  objectType: "MOVIE" | "SHOW";
  tmdbId: number;
}

const jellyfin = new Jellyfin({
  clientInfo: { name: "Remindarr", version: "1.0.0" },
  deviceInfo: { name: "Remindarr server", id: "remindarr-server" },
});

export async function fetchJellyfinFavorites(
  serverUrl: string,
  apiKey: string,
  profileName: string,
): Promise<JellyfinFavorite[]> {
  const api = jellyfin.createApi(serverUrl, apiKey);
  const users = (
    await getUserApi(api).getUsers(undefined, {
      timeout: REQUEST_TIMEOUT_MS,
    })
  ).data;
  const matches = users.filter(
    (user) =>
      user.Name?.trim().toLowerCase() === profileName.trim().toLowerCase(),
  );
  if (matches.length !== 1 || !matches[0]?.Id) {
    throw new Error(
      matches.length === 0
        ? `Jellyfin profile "${profileName}" was not found`
        : `Jellyfin profile "${profileName}" is ambiguous`,
    );
  }

  const favorites: JellyfinFavorite[] = [];
  let startIndex = 0;
  while (true) {
    const response = await getLibraryApi(api).getItems(
      {
        userId: matches[0].Id,
        filters: [ItemFilter.IsFavorite],
        includeItemTypes: [BaseItemKind.Movie, BaseItemKind.Series],
        fields: [ItemFields.ProviderIds],
        recursive: true,
        startIndex,
        limit: PAGE_SIZE,
        enableTotalRecordCount: true,
      },
      { timeout: REQUEST_TIMEOUT_MS },
    );
    const items = response.data.Items ?? [];
    for (const item of items) {
      const type =
        item.Type === BaseItemKind.Movie
          ? "MOVIE"
          : item.Type === BaseItemKind.Series
            ? "SHOW"
            : null;
      const rawTmdbId = item.ProviderIds?.Tmdb;
      if (!type || !rawTmdbId || !/^\d+$/.test(rawTmdbId)) continue;
      const tmdbId = Number(rawTmdbId);
      if (Number.isSafeInteger(tmdbId) && tmdbId > 0) {
        favorites.push({ objectType: type, tmdbId });
      }
    }
    startIndex += items.length;
    if (
      items.length === 0 ||
      items.length < PAGE_SIZE ||
      (response.data.TotalRecordCount != null &&
        startIndex >= response.data.TotalRecordCount)
    ) {
      break;
    }
  }
  return favorites;
}
