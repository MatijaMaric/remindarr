import type {
  Title,
  SearchTitle,
  SearchPerson,
  Provider,
  Episode,
  StatsResponse,
  YearInReview,
  SharedYearInReview,
  MovieDetailsResponse,
  ShowDetailsResponse,
  SeasonDetailsResponse,
  EpisodeDetailsResponse,
  PersonDetailsResponse,
  AdminSettings,
  AdminSettingsUpdateRequest,
  AdminSettingsUpdateResponse,
  AdminUsersResponse,
  UserProfileResponse,
  ActivityFeedResponse,
  UserSummary,
  TitleRatingResponse,
  EpisodeRatingResponse,
  EpisodeCommentsResponse,
  EpisodeComment,
  SeasonEpisodeRatingsResponse,
  ShowEpisodeRatingsResponse,
  SentRecommendation,
  RecommendationsResponse,
  InvitationItem,
  HomepageSection,
  WatchHistoryEntry,
  ActivitySettings,
  NotifierHistoryResponse,
  UserSettings,
  OverlapResponse,
  FriendsLovedItem,
  AppearanceSettings,
  ContentAdvisorySettings,
  UserSubscriptions,
  SuggestionsAggregateResponse,
  UserAchievement,
  LeaderboardEntry,
  StreakData,
  CollectionDetails,
  TrendingSnapshot,
  OwnedFormat,
} from "./types";
import { ApiError } from "./lib/api-error";
import { identityRequest } from "./lib/identity";
import {
  cacheOfflineRead,
  offlineRead,
  queueWatchlist,
  pendingWatchlist,
} from "./lib/offline";

const BASE = "/api";

/**
 * Low-level fetch used by every helper. Shares 401-handling (dispatching the
 * `auth:unauthorized` CustomEvent that `AuthContext` listens for) and
 * error-body parsing across JSON, blob, and form-data callers.
 */
async function doFetch(url: string, options: RequestInit): Promise<Response> {
  const identity = identityRequest(options.signal);
  const res = await fetch(`${BASE}${url}`, {
    ...options,
    cache: "no-store",
    signal: identity.signal,
  });
  identity.check();
  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent("auth:unauthorized"));
    throw new ApiError("Authentication required", 401);
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new ApiError(
      err.error || `Request failed: ${res.status}`,
      res.status,
    );
  }
  return res;
}

export async function pickTrackedTitle(
  params: {
    type?: "MOVIE" | "SHOW";
    maxRuntime?: number;
    availableOnly?: boolean;
    exclude?: string[];
  },
  signal?: AbortSignal,
): Promise<Title | null> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) query.set(key, String(value));
  }
  const identity = identityRequest(signal);
  const res = await doFetch(`/track/pick?${query}`, {
    signal: identity.signal,
  });
  const data: { title: Title } | null =
    res.status === 204 ? null : await res.json();
  identity.check();
  return data?.title ?? null;
}

async function fetchJson<T>(url: string, options?: RequestInit): Promise<T> {
  const identity = identityRequest(options?.signal);
  if (!navigator.onLine && (!options?.method || options.method === "GET")) {
    const cached = await offlineRead<T>(url);
    identity.check();
    if (cached !== undefined) return cached;
  }
  let res: Response;
  try {
    res = await doFetch(url, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
  } catch (error) {
    identity.check();
    if (
      error instanceof TypeError &&
      (!options?.method || options.method === "GET")
    ) {
      const cached = await offlineRead<T>(url);
      identity.check();
      if (cached !== undefined) return cached;
    }
    throw error;
  }
  const data = await res.json();
  identity.check();
  if (!options?.method || options.method === "GET")
    await cacheOfflineRead(url, data).catch(() => {});
  identity.check();
  return data;
}

/** Fetches a binary response. Returns the raw Response so callers can read the
 *  blob and headers (e.g. Content-Disposition for downloads). */
async function fetchBlob(
  url: string,
  options?: RequestInit,
): Promise<Response> {
  return doFetch(url, { credentials: "include", ...options });
}

export async function getTitles(
  params: {
    daysBack?: number;
    type?: string;
    provider?: string;
    genre?: string;
    language?: string;
    excludeTracked?: boolean;
    onlyMine?: boolean;
    limit?: number;
    offset?: number;
  } = {},
  signal?: AbortSignal,
): Promise<{ titles: Title[]; count: number }> {
  const qs = new URLSearchParams();
  if (params.daysBack != null) qs.set("daysBack", String(params.daysBack));
  if (params.type) qs.set("type", params.type);
  if (params.provider) qs.set("provider", params.provider);
  if (params.genre) qs.set("genre", params.genre);
  if (params.language) qs.set("language", params.language);
  if (params.excludeTracked) qs.set("excludeTracked", "1");
  if (params.onlyMine) qs.set("onlyMine", "true");
  if (params.limit != null) qs.set("limit", String(params.limit));
  if (params.offset != null) qs.set("offset", String(params.offset));
  return fetchJson(`/titles?${qs}`, { signal });
}

export async function searchTitles(
  query: string,
  filters?: {
    yearMin?: number;
    yearMax?: number;
    minRating?: number;
    language?: string;
    type?: "MOVIE" | "SHOW" | "PERSON";
  },
  signal?: AbortSignal,
): Promise<{ titles: SearchTitle[]; people?: SearchPerson[]; count: number }> {
  const qs = new URLSearchParams();
  qs.set("q", query);
  if (filters?.yearMin != null) qs.set("year_min", String(filters.yearMin));
  if (filters?.yearMax != null) qs.set("year_max", String(filters.yearMax));
  if (filters?.minRating != null)
    qs.set("min_rating", String(filters.minRating));
  if (filters?.language) qs.set("language", filters.language);
  if (filters?.type) qs.set("type", filters.type);
  return fetchJson(`/search?${qs}`, { signal });
}

export async function browseTitles(
  params: {
    category: string;
    type?: string;
    page?: number;
    genre?: string;
    provider?: string;
    language?: string;
    yearMin?: number;
    yearMax?: number;
    minRating?: number;
    onlyMine?: boolean;
  },
  signal?: AbortSignal,
): Promise<{
  titles: SearchTitle[];
  page: number;
  totalPages: number;
  totalResults: number;
}> {
  const qs = new URLSearchParams();
  qs.set("category", params.category);
  if (params.type) qs.set("type", params.type);
  if (params.page != null) qs.set("page", String(params.page));
  if (params.genre) qs.set("genre", params.genre);
  if (params.provider) qs.set("provider", params.provider);
  if (params.language) qs.set("language", params.language);
  if (params.yearMin != null) qs.set("year_min", String(params.yearMin));
  if (params.yearMax != null) qs.set("year_max", String(params.yearMax));
  if (params.minRating != null) qs.set("min_rating", String(params.minRating));
  if (params.onlyMine) qs.set("onlyMine", "true");
  return fetchJson(`/browse?${qs}`, { signal });
}

export async function getTrending(
  signal?: AbortSignal,
): Promise<TrendingSnapshot> {
  return fetchJson("/trending", { signal });
}

export async function syncReleases(
  daysBack = 30,
  type?: string,
): Promise<{ success: boolean; count: number; message: string }> {
  return fetchJson("/sync", {
    method: "POST",
    body: JSON.stringify({ daysBack, type }),
  });
}

export async function trackTitle(
  id: string,
  notes?: string,
  titleData?: Title,
): Promise<{ queued: boolean }> {
  const url = `/track/${encodeURIComponent(id)}`;
  const body = JSON.stringify({ notes, titleData });
  return writeWatchlist(url, "POST", body);
}

export async function untrackTitle(id: string): Promise<{ queued: boolean }> {
  const url = `/track/${encodeURIComponent(id)}`;
  return writeWatchlist(url, "DELETE");
}

async function writeWatchlist(
  url: string,
  method: string,
  body?: string,
): Promise<{ queued: boolean }> {
  const identity = identityRequest();
  const pending = await pendingWatchlist();
  identity.check();
  if (pending.some((entry) => entry.url === url))
    return queueWatchlist(url, method, body);
  if (!navigator.onLine) return queueWatchlist(url, method, body);
  try {
    await fetchJson(url, { method, body });
    return { queued: false };
  } catch (error) {
    identity.check();
    // A network outage can happen while the browser still reports online.
    // HTTP errors (including denied sessions) must never become queued success.
    if (error instanceof TypeError) return queueWatchlist(url, method, body);
    throw error;
  }
}

export async function getTrackedTitles(signal?: AbortSignal): Promise<{
  titles: (Title & { public: boolean })[];
  count: number;
  profile_public: boolean;
  profile_visibility: string;
}> {
  return fetchJson("/track", { signal });
}

async function downloadFile(path: string, fallbackName: string) {
  const res = await fetchBlob(path);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const disposition = res.headers.get("Content-Disposition") || "";
  const match = disposition.match(/filename="([^"]+)"/);
  a.href = url;
  a.download = match ? match[1] : fallbackName;
  a.click();
  URL.revokeObjectURL(url);
}

export async function exportWatchlist(): Promise<void> {
  await downloadFile("/track/export", "watchlist.json");
}

/** Full account export: a zip of profile.json plus one CSV per data category. */
export async function exportAccountData(): Promise<void> {
  await downloadFile("/account/export", "remindarr-export.zip");
}

/** Schedules account deletion; signing in again during the grace period cancels it. */
export async function requestAccountDeletion(body: {
  confirm: string;
  password?: string;
}): Promise<{ purgeAfter: string }> {
  return fetchJson("/account/delete", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function importWatchlist(
  file: File,
): Promise<{ success: boolean; imported: number; skipped: number }> {
  const text = await file.text();
  return fetchJson("/track/import", {
    method: "POST",
    body: text,
  });
}

export async function importCsv(file: File): Promise<{
  imported: number;
  failed: number;
  skipped: number;
  errors: string[];
}> {
  const form = new FormData();
  form.append("file", file);
  const res = await doFetch("/import/csv", { method: "POST", body: form });
  return res.json();
}

// ─── User Profile ──────────────────────────────────────────────────────────

export async function getUserProfile(
  username: string,
  signal?: AbortSignal,
): Promise<UserProfileResponse> {
  return fetchJson(`/user/${encodeURIComponent(username)}`, { signal });
}

export async function getUserActivity(
  username: string,
  options: { limit?: number; before?: string } = {},
  signal?: AbortSignal,
): Promise<ActivityFeedResponse> {
  const params = new URLSearchParams();
  if (options.limit) params.set("limit", String(options.limit));
  if (options.before) params.set("before", options.before);
  const qs = params.toString();
  return fetchJson(
    `/user/${encodeURIComponent(username)}/activity${qs ? `?${qs}` : ""}`,
    { signal },
  );
}

export async function updateMyBio(
  bio: string | null,
): Promise<{ bio: string | null }> {
  return fetchJson("/user/me/bio", {
    method: "PATCH",
    body: JSON.stringify({ bio }),
  });
}

export interface MyProfile {
  display_name: string | null;
  bio: string | null;
  country_code: string | null;
  locale: string | null;
}

export async function getMyProfile(signal?: AbortSignal): Promise<MyProfile> {
  return fetchJson("/user/me/profile", { signal });
}

export async function updateMyProfile(
  data: Partial<MyProfile>,
): Promise<MyProfile> {
  return fetchJson("/user/me/profile", {
    method: "PATCH",
    body: JSON.stringify(data),
  });
}

export async function getActivitySettings(
  signal?: AbortSignal,
): Promise<ActivitySettings> {
  return fetchJson("/user/me/activity-settings", { signal });
}

export async function updateActivitySettings(
  settings: Partial<ActivitySettings>,
): Promise<ActivitySettings> {
  return fetchJson("/user/me/activity-settings", {
    method: "PATCH",
    body: JSON.stringify(settings),
  });
}

export async function hideActivityEvent(
  eventKind: string,
  eventKey: string,
): Promise<void> {
  await fetchJson("/user/me/activity/hide", {
    method: "POST",
    body: JSON.stringify({ event_kind: eventKind, event_key: eventKey }),
  });
}

export async function unhideActivityEvent(
  eventKind: string,
  eventKey: string,
): Promise<void> {
  await fetchJson(
    `/user/me/activity/hide/${encodeURIComponent(eventKind)}/${encodeURIComponent(eventKey)}`,
    {
      method: "DELETE",
    },
  );
}

export async function setOwnedFormats(
  titleId: string,
  formats: OwnedFormat[],
): Promise<{ formats: OwnedFormat[] }> {
  return fetchJson(`/owned/${encodeURIComponent(titleId)}`, {
    method: "PUT",
    body: JSON.stringify({ formats }),
  });
}

export async function pinTitle(titleId: string): Promise<{ pinned: boolean }> {
  return fetchJson(`/user/me/pinned/${encodeURIComponent(titleId)}`, {
    method: "POST",
  });
}

export async function unpinTitle(
  titleId: string,
): Promise<{ pinned: boolean }> {
  return fetchJson(`/user/me/pinned/${encodeURIComponent(titleId)}`, {
    method: "DELETE",
  });
}

export async function reorderPinnedTitles(
  titleIds: string[],
): Promise<{ ok: boolean }> {
  return fetchJson("/user/me/pinned/order", {
    method: "PUT",
    body: JSON.stringify({ titleIds }),
  });
}

export async function updateProfileVisibility(
  visibility: string,
): Promise<void> {
  await fetchJson("/track/profile-visibility", {
    method: "PATCH",
    body: JSON.stringify({ visibility }),
  });
}

export async function updateTitleVisibility(
  titleId: string,
  isPublic: boolean,
): Promise<void> {
  await fetchJson(`/track/${encodeURIComponent(titleId)}/visibility`, {
    method: "PATCH",
    body: JSON.stringify({ public: isPublic }),
  });
}

export async function updateTrackedStatus(
  titleId: string,
  status: string | null,
): Promise<void> {
  await fetchJson(`/track/${encodeURIComponent(titleId)}/status`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
}

export async function updateAllTitleVisibility(
  isPublic: boolean,
): Promise<void> {
  await fetchJson("/track/visibility", {
    method: "PATCH",
    body: JSON.stringify({ public: isPublic }),
  });
}

export async function searchUsers(
  query: string,
  signal?: AbortSignal,
): Promise<{ users: UserSummary[] }> {
  return fetchJson(`/user/search?q=${encodeURIComponent(query)}`, { signal });
}

export async function resolveImdb(
  url: string,
): Promise<{ success: boolean; title: SearchTitle }> {
  return fetchJson("/imdb", {
    method: "POST",
    body: JSON.stringify({ url }),
  });
}

export async function getProviders(signal?: AbortSignal): Promise<{
  providers: Provider[];
  regionProviderIds: number[];
  country?: string;
}> {
  return fetchJson("/titles/providers", { signal });
}

export async function getGenres(
  signal?: AbortSignal,
): Promise<{ genres: string[] }> {
  return fetchJson("/titles/genres", { signal });
}

export async function getLanguages(
  signal?: AbortSignal,
): Promise<{ languages: string[]; priorityLanguageCodes: string[] }> {
  return fetchJson("/titles/languages", { signal });
}

export async function getCalendarTitles(
  params: {
    month: string;
    type?: string;
    provider?: string;
  },
  signal?: AbortSignal,
): Promise<{ titles: Title[]; episodes: Episode[]; count: number }> {
  const qs = new URLSearchParams();
  qs.set("month", params.month);
  if (params.type) qs.set("type", params.type);
  if (params.provider) qs.set("provider", params.provider);
  return fetchJson(`/calendar?${qs}`, { signal });
}

export async function syncEpisodes(): Promise<{
  success: boolean;
  synced: number;
  shows: number;
  message: string;
}> {
  return fetchJson("/episodes/sync", { method: "POST" });
}

export async function getUpcomingEpisodes(
  signal?: AbortSignal,
  perTitle?: number,
): Promise<{ today: Episode[]; upcoming: Episode[]; unwatched: Episode[] }> {
  const qs = perTitle ? `?per_title=${perTitle}` : "";
  return fetchJson(`/episodes/upcoming${qs}`, { signal });
}

export async function getSeasonEpisodeStatus(
  titleId: string,
  season: number,
  signal?: AbortSignal,
): Promise<{
  episodes: Array<{
    episode_number: number;
    id: number;
    name?: string | null;
    air_date?: string | null;
    is_watched: boolean;
  }>;
}> {
  return fetchJson(
    `/episodes/status/${encodeURIComponent(titleId)}/${season}`,
    { signal },
  );
}

// ─── Watched Episodes ─────────────────────────────────────────────────────────

export async function watchEpisode(episodeId: number): Promise<void> {
  await fetchJson(`/watched/${episodeId}`, { method: "POST" });
}

export async function unwatchEpisode(episodeId: number): Promise<void> {
  await fetchJson(`/watched/${episodeId}`, { method: "DELETE" });
}

export async function watchEpisodesBulk(
  episodeIds: number[],
  watched: boolean,
  options?: { useAirDate?: boolean },
): Promise<void> {
  await fetchJson("/watched/bulk", {
    method: "POST",
    body: JSON.stringify({
      episodeIds,
      watched,
      useAirDate: options?.useAirDate,
    }),
  });
}

export async function backdateWatchedToAirDate(
  titleId?: string,
): Promise<{ updated: number }> {
  return fetchJson<{ updated: number }>("/watched/backdate", {
    method: "POST",
    body: JSON.stringify(titleId ? { titleId } : {}),
  });
}

// ─── Watched Movies ──────────────────────────────────────────────────────────

export async function watchMovie(titleId: string): Promise<void> {
  await fetchJson(`/watched/movies/${encodeURIComponent(titleId)}`, {
    method: "POST",
  });
}

export async function unwatchMovie(titleId: string): Promise<void> {
  await fetchJson(`/watched/movies/${encodeURIComponent(titleId)}`, {
    method: "DELETE",
  });
}

export interface MovieTrackResponse {
  to_watch: {
    id: string;
    title: string;
    release_date: string | null;
    release_year: number | null;
    poster_url: string | null;
    offers: { url: string; provider_name: string }[];
  }[];
  upcoming: {
    id: string;
    title: string;
    release_date: string | null;
    release_year: number | null;
    poster_url: string | null;
    offers: { url: string; provider_name: string }[];
  }[];
}

export async function getMovieTracking(
  signal?: AbortSignal,
): Promise<MovieTrackResponse> {
  return fetchJson("/movies/tracking", { signal });
}

// ─── Watch History ───────────────────────────────────────────────────────────

export async function getWatchHistory(
  titleId: string,
  options: { limit?: number; before?: string; episodeId?: number } = {},
  signal?: AbortSignal,
): Promise<{
  history: WatchHistoryEntry[];
  playCount: number;
  has_more: boolean;
  next_cursor: string | null;
}> {
  const params = new URLSearchParams();
  if (options.limit) params.set("limit", String(options.limit));
  if (options.before) params.set("before", options.before);
  if (options.episodeId != null)
    params.set("episodeId", String(options.episodeId));
  const qs = params.toString();
  return fetchJson(
    `/watched/history/${encodeURIComponent(titleId)}${qs ? `?${qs}` : ""}`,
    { signal },
  );
}

export async function patchWatchHistoryEntry(
  id: string,
  watchedAt: string,
): Promise<{ id: string; watchedAt: string }> {
  return fetchJson(`/watched/history/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ watched_at: watchedAt }),
  });
}

// ─── Details ────────────────────────────────────────────────────────────────

export async function getMovieDetails(
  titleId: string,
  signal?: AbortSignal,
): Promise<MovieDetailsResponse> {
  return fetchJson(`/details/movie/${encodeURIComponent(titleId)}`, { signal });
}

export async function getShowDetails(
  titleId: string,
  signal?: AbortSignal,
): Promise<ShowDetailsResponse> {
  return fetchJson(`/details/show/${encodeURIComponent(titleId)}`, { signal });
}

export async function getSeasonDetails(
  titleId: string,
  season: number,
  signal?: AbortSignal,
): Promise<SeasonDetailsResponse> {
  return fetchJson(
    `/details/show/${encodeURIComponent(titleId)}/season/${season}`,
    { signal },
  );
}

export async function getEpisodeDetails(
  titleId: string,
  season: number,
  episode: number,
  signal?: AbortSignal,
): Promise<EpisodeDetailsResponse> {
  return fetchJson(
    `/details/show/${encodeURIComponent(titleId)}/season/${season}/episode/${episode}`,
    { signal },
  );
}

export async function getPersonDetails(
  personId: number,
  signal?: AbortSignal,
): Promise<PersonDetailsResponse> {
  return fetchJson(`/details/person/${personId}`, { signal });
}

// ─── Auth ────────────────────────────────────────────────────────────────────

export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  await fetchJson("/auth/change-password", {
    method: "POST",
    body: JSON.stringify({ currentPassword, newPassword }),
  });
}

// ─── Admin ───────────────────────────────────────────────────────────────────

export async function getAdminSettings(
  signal?: AbortSignal,
): Promise<AdminSettings> {
  return fetchJson("/admin/settings", { signal });
}

export async function updateAdminSettings(
  settings: AdminSettingsUpdateRequest,
): Promise<AdminSettingsUpdateResponse> {
  return fetchJson("/admin/settings", {
    method: "PUT",
    body: JSON.stringify(settings),
  });
}

export interface JellyfinProfile {
  profileName: string;
  serverConfigured: boolean;
}

export async function getJellyfinProfile(
  signal?: AbortSignal,
): Promise<JellyfinProfile> {
  return fetchJson("/user/settings/jellyfin-profile", { signal });
}

export async function updateJellyfinProfile(
  profileName: string,
): Promise<{ profileName: string; syncQueued: boolean }> {
  return fetchJson("/user/settings/jellyfin-profile", {
    method: "PUT",
    body: JSON.stringify({ profileName }),
  });
}

export async function triggerJellyfinSync(): Promise<{ queued: boolean }> {
  return fetchJson("/user/settings/jellyfin-sync", { method: "POST" });
}

// ─── Admin config + logs ─────────────────────────────────────────────────────

export interface AdminConfigEntry {
  key: string;
  value: unknown;
  source: "env" | "default";
}

export interface AdminSecretEntry {
  key: string;
  source: "env" | "unset";
}

export interface AdminConfigResponse {
  safe: AdminConfigEntry[];
  secrets: AdminSecretEntry[];
}

export interface AdminLogEntry {
  time: string;
  level: "debug" | "info" | "warn" | "error";
  msg: string;
  module?: string;
  [key: string]: unknown;
}

export interface AdminLogsResponse {
  entries: AdminLogEntry[];
  count: number;
}

export async function getAdminConfig(
  signal?: AbortSignal,
): Promise<AdminConfigResponse> {
  return fetchJson("/admin/config", { signal });
}

export async function getAdminLogs(
  params?: { limit?: number; level?: string; module?: string },
  signal?: AbortSignal,
): Promise<AdminLogsResponse> {
  const qs = new URLSearchParams();
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.level) qs.set("level", params.level);
  if (params?.module) qs.set("module", params.module);
  const query = qs.toString();
  return fetchJson(`/admin/logs${query ? `?${query}` : ""}`, { signal });
}

export async function flushCache(): Promise<{ flushed: boolean }> {
  return fetchJson("/admin/maintenance/flush-cache", { method: "POST" });
}

export async function triggerBackup(): Promise<{ queued: boolean }> {
  return fetchJson("/admin/maintenance/backup", { method: "POST" });
}

// ─── Jobs ─────────────────────────────────────────────────────────────────────

export interface CronJobInfo {
  name: string;
  cron: string;
  last_run: string | null;
  next_run: string;
  enabled: number;
}

export interface RecentJob {
  id: number;
  name: string;
  status: "pending" | "running" | "completed" | "failed";
  error: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface JobsResponse {
  stats: Record<
    string,
    { pending: number; running: number; completed: number; failed: number }
  >;
  crons: CronJobInfo[];
  recentJobs: RecentJob[];
  backgroundJobsEnabled: boolean;
  backupEnabled: boolean;
}

export async function getJobs(signal?: AbortSignal): Promise<JobsResponse> {
  return fetchJson("/jobs", { signal });
}

export async function triggerJob(
  name: string,
): Promise<{ success: boolean; jobId: number }> {
  return fetchJson(`/jobs/${encodeURIComponent(name)}`, { method: "POST" });
}

// ─── Notifiers ──────────────────────────────────────────────────────────────

export interface Notifier {
  id: string;
  user_id: string;
  provider: string;
  name: string;
  config: Record<string, string>;
  notify_time: string;
  timezone: string;
  enabled: boolean;
  last_sent_date: string | null;
  digest_mode: "weekly" | "off" | null;
  digest_day: number | null;
  streaming_alerts_enabled: boolean;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  quiet_hours_days: string | null;
  leaving_soon_alerts_enabled: boolean;
  friend_activity_alerts_enabled: boolean;
  achievements_enabled: boolean;
  created_at: string;
  updated_at: string;
}

export async function getVapidPublicKey(
  signal?: AbortSignal,
): Promise<{ publicKey: string }> {
  return fetchJson("/notifiers/vapid-public-key", { signal });
}

export async function getNotifiers(
  signal?: AbortSignal,
): Promise<{ notifiers: Notifier[] }> {
  return fetchJson("/notifiers", { signal });
}

export async function getNotifierProviders(
  signal?: AbortSignal,
): Promise<{ providers: string[] }> {
  return fetchJson("/notifiers/providers", { signal });
}

export interface NotifierPayload {
  provider?: string;
  config?: Record<string, string>;
  notify_time?: string;
  timezone?: string;
  enabled?: boolean;
  digest_mode?: "weekly" | "off" | null;
  digest_day?: number | null;
  streaming_alerts_enabled?: boolean;
  quiet_hours_start?: string | null;
  quiet_hours_end?: string | null;
  quiet_hours_days?: number[];
  leaving_soon_alerts_enabled?: boolean;
  friend_activity_alerts_enabled?: boolean;
  achievements_enabled?: boolean;
}

export async function createNotifier(
  data: NotifierPayload & {
    provider: string;
    config: Record<string, string>;
    notify_time: string;
    timezone: string;
  },
): Promise<{ notifier: Notifier }> {
  return fetchJson("/notifiers", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateNotifier(
  id: string,
  data: Partial<NotifierPayload>,
): Promise<{ notifier: Notifier }> {
  return fetchJson(`/notifiers/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export interface NotificationContent {
  date: string;
  episodes: {
    showTitle: string;
    seasonNumber: number;
    episodeNumber: number;
    episodeName: string;
    posterUrl: string | null;
    offers: { providerName: string; providerIconUrl: string | null }[];
  }[];
  movies: {
    title: string;
    posterUrl: string | null;
    offers: { providerName: string; providerIconUrl: string | null }[];
  }[];
}

export async function previewNotifier(
  id: string,
): Promise<NotificationContent> {
  return fetchJson(`/notifiers/${encodeURIComponent(id)}/preview`);
}

export async function deleteNotifier(id: string): Promise<void> {
  await fetchJson(`/notifiers/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function testNotifier(
  id: string,
): Promise<{ success: boolean; message: string }> {
  return fetchJson(`/notifiers/${encodeURIComponent(id)}/test`, {
    method: "POST",
  });
}

export async function getNotifierHistory(
  id: string,
  signal?: AbortSignal,
): Promise<NotifierHistoryResponse> {
  return fetchJson<NotifierHistoryResponse>(
    `/notifiers/${encodeURIComponent(id)}/history`,
    { signal },
  );
}

// ─── Social (Follow/Unfollow) ────────────────────────────────────────────────

export async function followUser(userId: string): Promise<void> {
  await fetchJson(`/social/follow/${encodeURIComponent(userId)}`, {
    method: "POST",
  });
}

export async function unfollowUser(userId: string): Promise<void> {
  await fetchJson(`/social/follow/${encodeURIComponent(userId)}`, {
    method: "DELETE",
  });
}

export async function followPerson(personId: number): Promise<void> {
  await fetchJson(`/social/follow/person/${personId}`, { method: "POST" });
}

export async function unfollowPerson(personId: number): Promise<void> {
  await fetchJson(`/social/follow/person/${personId}`, { method: "DELETE" });
}

export async function getFollowers(
  userId?: string,
  signal?: AbortSignal,
): Promise<{ followers: UserSummary[]; count: number }> {
  const path = userId
    ? `/social/followers/${encodeURIComponent(userId)}`
    : "/social/followers";
  return fetchJson(path, { signal });
}

export async function getFollowing(
  userId?: string,
  signal?: AbortSignal,
): Promise<{ following: UserSummary[]; count: number }> {
  const path = userId
    ? `/social/following/${encodeURIComponent(userId)}`
    : "/social/following";
  return fetchJson(path, { signal });
}

// ─── Ratings ─────────────────────────────────────────────────────────────────

export async function rateTitle(
  titleId: string,
  rating: string,
): Promise<void> {
  await fetchJson(`/ratings/${encodeURIComponent(titleId)}`, {
    method: "POST",
    body: JSON.stringify({ rating }),
  });
}

export async function unrateTitle(titleId: string): Promise<void> {
  await fetchJson(`/ratings/${encodeURIComponent(titleId)}`, {
    method: "DELETE",
  });
}

export async function getTitleRating(
  titleId: string,
  signal?: AbortSignal,
): Promise<TitleRatingResponse> {
  return fetchJson(`/ratings/${encodeURIComponent(titleId)}`, { signal });
}

export async function rateEpisode(
  episodeId: number,
  rating: string,
  review?: string,
): Promise<void> {
  await fetchJson(`/ratings/episode/${episodeId}`, {
    method: "POST",
    body: JSON.stringify({ rating, review }),
  });
}

export async function unrateEpisode(episodeId: number): Promise<void> {
  await fetchJson(`/ratings/episode/${episodeId}`, {
    method: "DELETE",
  });
}

export async function getEpisodeComments(
  titleId: string,
  seasonNumber: number,
  episodeNumber: number,
  signal?: AbortSignal,
): Promise<EpisodeCommentsResponse> {
  const qs = new URLSearchParams({
    title_id: titleId,
    season_number: String(seasonNumber),
    episode_number: String(episodeNumber),
  });
  return fetchJson(`/episode-comments?${qs}`, { signal });
}

export async function postEpisodeComment(
  titleId: string,
  seasonNumber: number,
  episodeNumber: number,
  body: string,
  visibility: "public" | "friends_only",
): Promise<{ comment: EpisodeComment }> {
  return fetchJson("/episode-comments", {
    method: "POST",
    body: JSON.stringify({
      title_id: titleId,
      season_number: seasonNumber,
      episode_number: episodeNumber,
      body,
      visibility,
    }),
  });
}

export async function deleteEpisodeComment(commentId: string): Promise<void> {
  await fetchJson(`/episode-comments/${encodeURIComponent(commentId)}`, {
    method: "DELETE",
  });
}

export async function toggleEpisodeCommentReaction(
  commentId: string,
  emoji: string,
): Promise<{ comment: EpisodeComment }> {
  return fetchJson(
    `/episode-comments/${encodeURIComponent(commentId)}/reactions`,
    {
      method: "POST",
      body: JSON.stringify({ emoji }),
    },
  );
}

export async function getEpisodeRating(
  episodeId: number,
  signal?: AbortSignal,
): Promise<EpisodeRatingResponse> {
  return fetchJson(`/ratings/episode/${episodeId}`, { signal });
}

export async function getSeasonEpisodeRatings(
  titleId: string,
  season: number,
  signal?: AbortSignal,
): Promise<SeasonEpisodeRatingsResponse> {
  return fetchJson(`/ratings/season/${encodeURIComponent(titleId)}/${season}`, {
    signal,
  });
}

export async function getShowEpisodeRatings(
  titleId: string,
  signal?: AbortSignal,
): Promise<ShowEpisodeRatingsResponse> {
  return fetchJson(`/ratings/show/${encodeURIComponent(titleId)}`, { signal });
}

// ─── Recommendations ──────────────────────────────────────────────────────────

export async function sendRecommendation(
  titleId: string,
  message?: string,
  targetUserId?: string,
): Promise<{ id: string }> {
  return fetchJson("/recommendations", {
    method: "POST",
    body: JSON.stringify({ titleId, message, targetUserId }),
  });
}

export async function checkRecommendation(
  titleId: string,
  signal?: AbortSignal,
): Promise<{ recommended: boolean; id: string | null }> {
  return fetchJson(`/recommendations/check/${encodeURIComponent(titleId)}`, {
    signal,
  });
}

export async function getRecommendations(
  limit?: number,
  offset?: number,
  signal?: AbortSignal,
): Promise<RecommendationsResponse> {
  const qs = new URLSearchParams();
  if (limit != null) qs.set("limit", String(limit));
  if (offset != null) qs.set("offset", String(offset));
  const query = qs.toString();
  return fetchJson(`/recommendations${query ? `?${query}` : ""}`, { signal });
}

export async function getSentRecommendations(
  signal?: AbortSignal,
): Promise<{ recommendations: SentRecommendation[] }> {
  return fetchJson("/recommendations/sent", { signal });
}

export async function markRecommendationRead(id: string): Promise<void> {
  await fetchJson(`/recommendations/${encodeURIComponent(id)}/read`, {
    method: "POST",
  });
}

export async function deleteRecommendation(id: string): Promise<void> {
  await fetchJson(`/recommendations/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function getUnreadRecommendationCount(
  signal?: AbortSignal,
): Promise<{ count: number }> {
  return fetchJson("/recommendations/count", { signal });
}

// ─── Invitations ──────────────────────────────────────────────────────────

export async function createInvitation(): Promise<{
  id: string;
  code: string;
  expires_at: string;
}> {
  return fetchJson("/invitations", { method: "POST" });
}

export async function getInvitations(
  signal?: AbortSignal,
): Promise<{ invitations: InvitationItem[] }> {
  return fetchJson("/invitations", { signal });
}

export async function redeemInvitation(
  code: string,
): Promise<{ success: boolean; inviter: UserSummary }> {
  return fetchJson(`/invitations/redeem/${encodeURIComponent(code)}`, {
    method: "POST",
  });
}

export async function revokeInvitation(id: string): Promise<void> {
  await fetchJson(`/invitations/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

// ─── Integrations (Plex) ─────────────────────────────────────────────────────

export interface PlexIntegrationConfig {
  serverUrl: string;
  serverId: string;
  serverName: string;
  plexUsername: string;
  syncMovies: boolean;
  syncEpisodes: boolean;
}

export interface Integration {
  id: string;
  user_id: string;
  provider: string;
  name: string;
  config: PlexIntegrationConfig;
  enabled: boolean;
  last_sync_at: string | null;
  last_sync_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface PlexServer {
  name: string;
  clientIdentifier: string;
  connections: Array<{ uri: string; local: boolean; relay: boolean }>;
}

export async function getIntegrations(
  signal?: AbortSignal,
): Promise<{ integrations: Integration[] }> {
  return fetchJson("/integrations", { signal });
}

export async function createIntegration(data: {
  provider: string;
  name?: string;
  config: Record<string, unknown>;
}): Promise<{ integration: Integration }> {
  return fetchJson("/integrations", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateIntegration(
  id: string,
  data: Partial<{
    name: string;
    enabled: boolean;
    config: Partial<PlexIntegrationConfig>;
  }>,
): Promise<{ integration: Integration }> {
  return fetchJson(`/integrations/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteIntegration(id: string): Promise<void> {
  await fetchJson(`/integrations/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function createPlexPin(): Promise<{
  pinId: number;
  authUrl: string;
}> {
  return fetchJson("/integrations/plex/pin", { method: "POST" });
}

export async function checkPlexPin(pinId: number): Promise<{
  resolved: boolean;
  authToken?: string;
  servers?: PlexServer[];
}> {
  return fetchJson(`/integrations/plex/pin/${pinId}`, { method: "POST" });
}

export async function refreshPlexServers(
  authToken: string,
): Promise<{ servers: PlexServer[] }> {
  return fetchJson("/integrations/plex/servers", {
    method: "POST",
    body: JSON.stringify({ authToken }),
  });
}

export async function triggerPlexSync(id: string): Promise<{
  success: boolean;
  moviesMarked?: number;
  episodesMarked?: number;
  error?: string;
}> {
  return fetchJson(`/integrations/${encodeURIComponent(id)}/sync`, {
    method: "POST",
  });
}

// ─── Stats ────────────────────────────────────────────────────────────────────

export async function getStats(signal?: AbortSignal): Promise<StatsResponse> {
  return fetchJson("/stats", { signal });
}

export async function getYearInReview(
  year: number,
  signal?: AbortSignal,
): Promise<YearInReview> {
  return fetchJson(`/stats/year/${year}`, { signal });
}

// ─── User settings ────────────────────────────────────────────────────────────

export async function getHomepageLayout(
  signal?: AbortSignal,
): Promise<{ homepage_layout: HomepageSection[] }> {
  return fetchJson("/user/settings/homepage-layout", { signal });
}

export async function updateHomepageLayout(
  layout: HomepageSection[],
): Promise<{ homepage_layout: HomepageSection[] }> {
  return fetchJson("/user/settings/homepage-layout", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ homepage_layout: layout }),
  });
}

export async function getDepartureAlertSettings(
  signal?: AbortSignal,
): Promise<UserSettings> {
  return fetchJson("/user/settings/departure-alerts", { signal });
}

export async function updateDepartureAlertSettings(
  settings: Partial<UserSettings>,
): Promise<UserSettings> {
  return fetchJson("/user/settings/departure-alerts", {
    method: "PUT",
    body: JSON.stringify(settings),
  });
}

export async function getCrowdedWeekSettings(
  signal?: AbortSignal,
): Promise<{ crowdedWeekThreshold: number; crowdedWeekBadgeEnabled: number }> {
  return fetchJson("/user/settings/crowded-weeks", { signal });
}

export async function updateCrowdedWeekSettings(data: {
  crowdedWeekThreshold?: number;
  crowdedWeekBadgeEnabled?: number;
}): Promise<{ crowdedWeekThreshold: number; crowdedWeekBadgeEnabled: number }> {
  return fetchJson("/user/settings/crowded-weeks", {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function getAppearanceSettings(
  signal?: AbortSignal,
): Promise<AppearanceSettings> {
  return fetchJson("/user/settings/appearance", { signal });
}

export async function updateAppearanceSettings(
  settings: Partial<AppearanceSettings>,
): Promise<AppearanceSettings> {
  return fetchJson("/user/settings/appearance", {
    method: "PUT",
    body: JSON.stringify(settings),
  });
}

export async function getAdvisorySettings(
  signal?: AbortSignal,
): Promise<ContentAdvisorySettings> {
  return fetchJson("/user/settings/advisory", { signal });
}

export async function updateAdvisorySettings(data: {
  level: ContentAdvisorySettings["level"];
}): Promise<ContentAdvisorySettings> {
  return fetchJson("/user/settings/advisory", {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function updateAdvisoryAllowlist(
  titleId: string,
  allowed: boolean,
): Promise<ContentAdvisorySettings> {
  return fetchJson("/user/settings/advisory/allowlist", {
    method: "PUT",
    body: JSON.stringify({ titleId, allowed }),
  });
}

export async function getSubscriptions(
  signal?: AbortSignal,
): Promise<UserSubscriptions> {
  return fetchJson("/user/settings/subscriptions", { signal });
}

export async function updateSubscriptions(
  providerIds: number[],
): Promise<{ providerIds: number[] }> {
  return fetchJson("/user/settings/subscriptions", {
    method: "PUT",
    body: JSON.stringify({ providerIds }),
  });
}

export async function updateOnlyMine(
  onlyMine: boolean,
): Promise<{ onlyMine: boolean }> {
  return fetchJson("/user/settings/subscriptions/only-mine", {
    method: "PUT",
    body: JSON.stringify({ onlyMine }),
  });
}

// ─── Admin user management ────────────────────────────────────────────────────

export async function getAdminUsers(
  opts: { search?: string; filter?: string; page?: number } = {},
  signal?: AbortSignal,
): Promise<AdminUsersResponse> {
  const params = new URLSearchParams();
  if (opts.search) params.set("search", opts.search);
  if (opts.filter) params.set("filter", opts.filter);
  if (opts.page) params.set("page", String(opts.page));
  const qs = params.toString();
  return fetchJson(`/admin/users${qs ? `?${qs}` : ""}`, { signal });
}

export async function setAdminUserRole(
  userId: string,
  role: "admin" | "user",
): Promise<{ message: string }> {
  return fetchJson(`/admin/users/${encodeURIComponent(userId)}/role`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role }),
  });
}

export async function banAdminUser(
  userId: string,
  reason?: string,
): Promise<{ message: string }> {
  return fetchJson(`/admin/users/${encodeURIComponent(userId)}/ban`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason }),
  });
}

export async function unbanAdminUser(
  userId: string,
): Promise<{ message: string }> {
  return fetchJson(`/admin/users/${encodeURIComponent(userId)}/unban`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
}

/** Admin-assisted recovery: set a new password and sign the user out everywhere. */
export async function resetAdminUserPassword(
  userId: string,
  password: string,
): Promise<{ message: string }> {
  return fetchJson(`/admin/users/${encodeURIComponent(userId)}/password`, {
    method: "PUT",
    body: JSON.stringify({ password }),
  });
}

export async function deleteAdminUser(
  userId: string,
): Promise<{ message: string }> {
  return fetchJson(`/admin/users/${encodeURIComponent(userId)}`, {
    method: "DELETE",
  });
}

// ─── Calendar feed ────────────────────────────────────────────────────────────

export async function getFeedToken(
  signal?: AbortSignal,
): Promise<{ token: string | null }> {
  return fetchJson("/feed/token", { signal });
}

export async function regenerateFeedToken(): Promise<{ token: string }> {
  return fetchJson("/feed/token/regenerate", { method: "POST" });
}

// ─── Kiosk ────────────────────────────────────────────────────────────────────

export type KioskFidelity = "rich" | "lite" | "epaper";

export interface KioskRelease {
  id: number;
  title_id: string;
  show_title: string;
  poster_url: string | null;
  backdrop_url: string | null;
  season_number: number;
  episode_number: number;
  ep_title: string | null;
  air_date: string | null;
  provider: string | null;
  kind: "premiere" | "episode";
  is_watched: boolean;
}

export interface KioskQueueItem {
  id: number;
  title_id: string;
  show_title: string;
  poster_url: string | null;
  season_number: number;
  episode_number: number;
  ep_title: string | null;
  air_date: string | null;
  provider: string | null;
  left: number;
}

export interface KioskMeta {
  household: string;
  fidelity: KioskFidelity;
  refresh_interval_seconds: number;
  generated_at: string;
}

export interface KioskData {
  meta: KioskMeta;
  /** Episodes dated today (date-only; there is no air time). */
  releasing_today: KioskRelease[];
  /** Next unwatched episode per show, at most 8, shows in releasing_today excluded. */
  unwatched_queue: KioskQueueItem[];
  /** Shows in the queue before the 8-row cap. */
  queue_total: number;
}

export async function getKioskData(
  token: string,
  display?: KioskFidelity,
  signal?: AbortSignal,
): Promise<KioskData> {
  const params = display ? `?display=${encodeURIComponent(display)}` : "";
  return fetchJson(`/kiosk/${encodeURIComponent(token)}${params}`, { signal });
}

export async function getKioskToken(
  signal?: AbortSignal,
): Promise<{ token: string | null }> {
  return fetchJson("/kiosk/token", { signal });
}

export async function regenerateKioskToken(): Promise<{ token: string }> {
  return fetchJson("/kiosk/token/regenerate", { method: "POST" });
}

export async function revokeKioskToken(): Promise<void> {
  await doFetch("/kiosk/token", { method: "DELETE" });
}

// ─── Watchlist Share ──────────────────────────────────────────────────────────

export async function getWatchlistShareToken(
  signal?: AbortSignal,
): Promise<{ token: string | null }> {
  return fetchJson("/share/token", { signal });
}

export async function regenerateWatchlistShareToken(): Promise<{
  token: string;
}> {
  return fetchJson("/share/token", { method: "POST" });
}

export async function revokeWatchlistShareToken(): Promise<void> {
  await doFetch("/share/token", { method: "DELETE" });
}

/** Public share view: only what the page renders (#1412). */
export interface SharedWatchlistTitle {
  id: string;
  object_type: string;
  title: string;
  release_year: number | null;
  poster_url: string | null;
}

export async function getSharedWatchlist(
  token: string,
  signal?: AbortSignal,
): Promise<{ username: string; titles: SharedWatchlistTitle[] }> {
  return fetchJson(`/share/watchlist/${encodeURIComponent(token)}`, { signal });
}

export async function getSharedWrapped(
  token: string,
  year: number,
  signal?: AbortSignal,
): Promise<SharedYearInReview> {
  return fetchJson(`/share/wrapped/${encodeURIComponent(token)}/${year}`, {
    signal,
  });
}

// ─── Title Notes & Tags ───────────────────────────────────────────────────────

export async function updateTrackedNotes(
  titleId: string,
  notes: string | null,
): Promise<void> {
  return fetchJson(`/track/${encodeURIComponent(titleId)}/notes`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ notes }),
  });
}

export async function updateTrackedTags(
  titleId: string,
  tags: string[],
): Promise<void> {
  return fetchJson(`/track/${encodeURIComponent(titleId)}/tags`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tags }),
  });
}

export async function setNotificationMode(
  titleId: string,
  mode: "all" | "premieres_only" | "none" | null,
): Promise<void> {
  return fetchJson(`/track/${encodeURIComponent(titleId)}/notification`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
  });
}

export async function bulkTrackAction(payload: {
  titleIds: string[];
  action: "untrack" | "set_status" | "add_tag" | "set_notification_mode";
  payload?: { status?: string; tag?: string; mode?: string };
}): Promise<{ updated: number }> {
  return fetchJson<{ updated: number }>("/track/bulk", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ─── Overlap / "Watch Together" ───────────────────────────────────────────────

export async function getOverlap(
  friendUsername: string,
  signal?: AbortSignal,
): Promise<OverlapResponse> {
  return fetchJson(`/overlap/${encodeURIComponent(friendUsername)}`, {
    signal,
  });
}

// ─── Friends Loved This Week ─────────────────────────────────────────────────

export interface FriendsLovedResponse {
  items: FriendsLovedItem[];
}

export async function getFriendsLoved(
  limit = 20,
  signal?: AbortSignal,
): Promise<FriendsLovedResponse> {
  return fetchJson(`/social/friends-loved?limit=${limit}`, { signal });
}

export async function setTitleSnooze(
  titleId: string,
  until: string | null,
): Promise<{ success: boolean }> {
  return fetchJson<{ success: boolean }>(
    `/track/${encodeURIComponent(titleId)}/snooze`,
    {
      method: "PATCH",
      body: JSON.stringify({ until }),
    },
  );
}

export async function setRemindOnRelease(
  titleId: string,
  enabled: boolean,
): Promise<{ success: boolean; scheduledFor: string | null }> {
  return fetchJson<{ success: boolean; scheduledFor: string | null }>(
    `/track/${encodeURIComponent(titleId)}/remind-on-release`,
    {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    },
  );
}

// ─── Friends-loved (placeholder — endpoint ships in a sibling PR) ─────────────

/**
 * Fetches titles loved by people the current user follows.
 * The `/api/social/friends-loved` endpoint ships in a sibling PR; until then
 * this function will 404 and callers should treat the result as empty.
 */
export async function fetchFriendsLoved(
  signal?: AbortSignal,
): Promise<{ titles: SearchTitle[] }> {
  return fetchJson("/social/friends-loved?limit=20", { signal });
}

export async function getCollection(
  id: number,
  signal?: AbortSignal,
): Promise<CollectionDetails> {
  return fetchJson(`/details/collection/${id}`, { signal });
}

export async function getTitleSuggestions(
  type: "movie" | "show",
  id: string,
  page = 1,
  signal?: AbortSignal,
): Promise<{
  titles: SearchTitle[];
  page: number;
  totalPages: number;
  totalResults: number;
}> {
  return fetchJson(
    `/details/${type}/${encodeURIComponent(id)}/suggestions?page=${page}`,
    { signal },
  );
}

export async function getSuggestionsAggregate(
  params?: { limit?: number },
  signal?: AbortSignal,
): Promise<SuggestionsAggregateResponse> {
  const qs = new URLSearchParams();
  if (params?.limit != null) qs.set("limit", String(params.limit));
  const query = qs.toString();
  return fetchJson(`/suggestions${query ? `?${query}` : ""}`, { signal });
}

export async function dismissSuggestion(
  titleId: string,
  signal?: AbortSignal,
): Promise<void> {
  await fetchJson(`/suggestions/dismiss/${encodeURIComponent(titleId)}`, {
    method: "POST",
    signal,
  });
}

export async function undismissSuggestion(
  titleId: string,
  signal?: AbortSignal,
): Promise<void> {
  await fetchJson(`/suggestions/dismiss/${encodeURIComponent(titleId)}`, {
    method: "DELETE",
    signal,
  });
}

// ─── Achievements ─────────────────────────────────────────────────────────────

export async function getMyAchievements(
  signal?: AbortSignal,
): Promise<UserAchievement[]> {
  const data = await fetchJson<{ achievements: UserAchievement[] }>(
    "/achievements/me",
    { signal },
  );
  return data.achievements;
}

export async function getUserAchievements(
  username: string,
  signal?: AbortSignal,
): Promise<UserAchievement[]> {
  const data = await fetchJson<{ achievements: UserAchievement[] }>(
    `/achievements/u/${encodeURIComponent(username)}`,
    { signal },
  );
  // Server returns achievements without progress for other users; fill in defaults
  return data.achievements.map((a) => ({ ...a, progress: a.progress ?? 0 }));
}

export interface AchievementDetail extends UserAchievement {
  /** Only for one-shots, and only once enough users have earned it. */
  rarity: {
    pct: number;
    bucket: "common" | "rare" | "epic" | "legendary";
  } | null;
  ladder: {
    rungs: Array<{
      key: string;
      title: string;
      threshold: number;
      rungIndex: number;
      points: number;
      earned: boolean;
      earnedAt: string | null;
    }>;
  } | null;
  history: Array<{ earnedAt: string; context: Record<string, unknown> | null }>;
}

export async function getMyAchievementDetail(
  key: string,
  signal?: AbortSignal,
): Promise<AchievementDetail> {
  return await fetchJson<AchievementDetail>(
    `/achievements/${encodeURIComponent(key)}/me`,
    { signal },
  );
}

export async function getUserAchievementDetail(
  username: string,
  key: string,
  signal?: AbortSignal,
): Promise<AchievementDetail> {
  return await fetchJson<AchievementDetail>(
    `/achievements/u/${encodeURIComponent(username)}/${encodeURIComponent(key)}`,
    { signal },
  );
}

// ─── Leaderboard ──────────────────────────────────────────────────────────────

export async function getLeaderboard(
  signal?: AbortSignal,
): Promise<LeaderboardEntry[]> {
  const data = await fetchJson<{ entries: LeaderboardEntry[] }>(
    "/leaderboard",
    { signal },
  );
  return data.entries;
}

// ─── Streak ───────────────────────────────────────────────────────────────────

export async function getMyStreak(signal?: AbortSignal): Promise<StreakData> {
  return fetchJson<StreakData>("/streak/me", { signal });
}

export function getWrappedShareToken(
  year: number,
  signal?: AbortSignal,
): Promise<{ token: string | null }> {
  return fetchJson(`/share/token/wrapped/${year}`, { signal });
}
export function regenerateWrappedShareToken(
  year: number,
): Promise<{ token: string }> {
  return fetchJson(`/share/token/wrapped/${year}`, { method: "POST" });
}
export function revokeWrappedShareToken(year: number): Promise<unknown> {
  return fetchJson(`/share/token/wrapped/${year}`, { method: "DELETE" });
}
