// Re-exports all repository functions for backward compatibility.
// Individual modules can be imported directly for smaller dependency scope.

export {
  getOffersForTitle,
  getOffersForTitles,
  getOffersWithPlex,
  getTitlesNeedingSaEnrichment,
} from "./offers";
export { getOwnedFormats, setOwnedFormats } from "./owned-media";
export {
  upsertPlexLibraryItems,
  deleteStaleLibraryItems,
  deletePlexLibraryByIntegration,
  getPlexOffersForUser,
  PLEX_PROVIDER_ID,
} from "./plex-library";

export {
  upsertTitles,
  insertTitlesIfAbsent,
  getTitleById,
  getExistingTitleIds,
  getTitleLabels,
  getRecentTitles,
  searchLocalTitles,
  getTitlesByMonth,
  getTitlesByTmdbIds,
  getProviders,
  insertProvidersIfAbsent,
  getGenres,
  getLanguages,
  invalidateFilterCaches,
  OWNED_PROVIDER_FILTER,
} from "./titles";
export type { TitleFilters, MonthFilters } from "./titles";

export {
  upsertEpisodes,
  getEpisodesByMonth,
  getEpisodesByDateRange,
  deleteEpisodesForTitle,
  getUnwatchedEpisodes,
  getUnwatchedEpisodesWithMeta,
  getLastWatchedAtPerShow,
  getEpisodeAirDate,
  getEpisodeTitleId,
  getEpisodeTitleIds,
  getReleasedEpisodeIds,
  getReleasedEpisodesWithAirDate,
  watchEpisode,
  unwatchEpisode,
  setWatchedEpisodeWatchedAt,
  watchEpisodesBulk,
  unwatchEpisodesBulk,
  backdateWatchedEpisodesToAirDate,
  getSeasonEpisodeStatus,
  getWatchedEpisodesForExport,
  getEpisodeIdsBySE,
  getEpisodeIdsBySEForTitles,
} from "./episodes";

export {
  logWatch,
  logWatchBulk,
  getTitlePlayCount,
  getTitleWatchHistory,
  getWatchHistoryById,
  updateWatchHistoryWatchedAt,
  getLatestWatchHistoryFor,
} from "./watch-history";

export {
  trackTitle,
  trackTitleFromIntegration,
  trackTitlesBulk,
  untrackTitle,
  getTrackedTitleIds,
  getTrackedStatusForIds,
  getTrackedTitles,
  getSharedWatchlistTitles,
  getPublicTrackedTitles,
  getPublicTrackedTitleIds,
  getPublicTrackedCount,
  updateTrackedVisibility,
  updateAllTrackedVisibility,
  getTrackedMoviesByReleaseDate,
  getTrackedMoviesByReleaseDateRange,
  getUpcomingTrackedMovies,
  getReleasedUnwatchedTrackedMovies,
  getUpcomingTrackedMoviesOpen,
  updateTrackedStatus,
  updateTrackedStatusBulk,
  updateNotificationMode,
  updateNotificationModeBulk,
  untrackTitlesBulk,
  getTrackedTitlesForNotifications,
  updateTrackedNotes,
  getUsersTrackingTitles,
  setSnooze,
  setRemindOnRelease,
  getSuggestionSeedTitles,
} from "./tracked";
export type {
  UserStatus,
  NotificationMode,
  SuggestionSourceTitle,
  SuggestionSeedReason,
} from "./tracked";

export {
  getTagsForUser,
  getTagsForTitle,
  setTags,
  getTagsForTitles,
  addTagToTitlesBulk,
} from "./tags";

export {
  getUserPublicProfile,
  updateProfilePublic,
  updateUserBio,
  getUserVisibilityByUsername,
  getActivityKindVisibilityMap,
  setActivitySettings,
  getActivitySettings,
  getMyProfile,
  updateMyProfile,
} from "./profile";
export type { ProfileVisibility } from "./profile";

export {
  createUser,
  getUserByUsername,
  getUserById,
  getJellyfinUsername,
  setJellyfinUsername,
  getUsersWithJellyfinUsername,
  getUserByProviderSubject,
  getUserCount,
  updateUserPassword,
  updateUserAdmin,
  searchUsers,
  createSession,
  getSessionWithUser,
  deleteSession,
  deleteExpiredSessions,
  getHomepageLayout,
  setHomepageLayout,
  getAllUsers,
  getAdminUserCount,
  banUser,
  unbanUser,
  deleteUser,
  getFeedToken,
  setFeedToken,
  getUserByFeedToken,
  getKioskToken,
  setKioskToken,
  getUserByKioskToken,
  getWatchlistShareToken,
  setWatchlistShareToken,
  getUserByWatchlistShareToken,
  getUserDepartureSettings,
  getDepartureSettingsForUsers,
  updateUserDepartureSettings,
  getCrowdedWeekSettings,
  updateCrowdedWeekSettings,
  getAppearanceSettings,
  updateAppearanceSettings,
  getAdvisorySettings,
  setAdvisoryLevel,
  setAdvisoryAllowlisted,
} from "./users";

export {
  getSetting,
  setSetting,
  deleteSetting,
  getSettingsByPrefix,
  getOidcConfig,
  isOidcConfigured,
  createOidcState,
  consumeOidcState,
  cleanExpiredOidcStates,
} from "./settings";

export {
  watchTitle,
  watchTitlesBulk,
  unwatchTitle,
  getWatchedTitleIds,
  setWatchedTitleWatchedAt,
} from "./watched-titles";

export {
  createNotifier,
  updateNotifier,
  deleteNotifier,
  disableNotifier,
  getNotifiersByUser,
  getNotifierById,
  getDueNotifiers,
  markNotifierSent,
  getDistinctNotifierTimezones,
  getEnabledNotifierSchedules,
  getStreamingAlertNotifiersForUser,
  getStreamingAlertNotifiersForUsers,
} from "./notifiers";

export {
  follow,
  unfollow,
  getFollowers,
  getFollowing,
  isFollowing,
  areMutualFollowers,
  getFollowerCount,
  getFollowingCount,
  getMutualFollowers,
} from "./follows";
export type { MutualFollower } from "./follows";

export {
  getStatsOverview,
  getUserGenreBreakdown,
  getUserLanguageBreakdown,
  getMonthlyActivity,
  getShowsByStatus,
  buildMonthRange,
} from "./stats";
export type {
  StatsOverview,
  GenreCount,
  LanguageCount,
  MonthlyActivity,
  ShowsByStatus,
} from "./stats";

export { getYearInReview, computeYearInReview } from "./year-in-review";
export type { YearInReview } from "./year-in-review";

export {
  rateTitle,
  unrateTitle,
  getUserRating,
  getUserRatingsForTitles,
  getTitleRatings,
  getFriendsRatings,
  rateEpisode,
  unrateEpisode,
  getUserEpisodeRating,
  getEpisodeRatings,
  getFriendsEpisodeRatings,
  getSeasonEpisodeRatings,
  getUserTitleEpisodeRatings,
  getFriendsLovedThisWeek,
} from "./ratings";
export type {
  RatingValue,
  FriendsLovedTitle,
  UserEpisodeRatingPoint,
} from "./ratings";

export {
  createRecommendation,
  getUserRecommendation,
  getDiscoveryFeed,
  getDiscoveryFeedCount,
  getSentRecommendations,
  markAsRead,
  deleteRecommendation,
  getUnreadCount,
} from "./recommendations";

export { getUserActivity } from "./activity";

export {
  EPISODE_COMMENT_EMOJIS,
  findEpisodeByScope,
  userWatchedEpisode,
  listEpisodeComments,
  createEpisodeComment,
  deleteOwnEpisodeComment,
  toggleEpisodeCommentReaction,
} from "./episode-comments";
export type {
  EpisodeCommentEmoji,
  EpisodeCommentVisibility,
  EpisodeCommentView,
  EpisodeScope,
  ReactionToggleResult,
} from "./episode-comments";
export type {
  ActivityEvent,
  ActivityType,
  ActivityTitleRef,
  ActivityEpisodeRef,
  ActivityKindVisibilityMap,
} from "./activity";

export {
  hideActivityEvent,
  unhideActivityEvent,
  getHiddenActivityEventKeys,
} from "./hidden-activity";

export {
  createInvitation,
  getInvitation,
  redeemInvitation,
  claimInvitationForSignup,
  completeSignupInvitation,
  releaseSignupInvitationClaim,
  getUserInvitations,
  revokeInvitation,
  getUsersByIds,
} from "./invitations";

export {
  createIntegration,
  updateIntegration,
  deleteIntegration,
  getIntegrationsByUser,
  getIntegrationById,
  getEnabledIntegrationsByProvider,
  updateIntegrationSyncStatus,
  disableIntegration,
} from "./integrations";
export type { IntegrationConfig, PlexConfig } from "./integrations";

export {
  getUnalertedProviders,
  getUnalertedProvidersBulk,
  markAlerted,
  getArrivalAlertedProviders,
  getArrivalAlertedProvidersForTitles,
  getDeliveredStreamingNotifiers,
  markStreamingDelivered,
} from "./streaming-alerts";

export {
  getPinnedTitles,
  pinTitle,
  unpinTitle,
  reorderPinnedTitles,
  isPinnedTitle,
} from "./pinned";
export type { PinnedTitle } from "./pinned";

export {
  recordDelivery,
  getRecentForNotifier,
  getSuccessRateForNotifier,
  pruneOldRows,
} from "./notification-log";
export type { NotificationLogRow } from "./notification-log";

export {
  getSubscribedProviderIds,
  setSubscribedProviderIds,
  getOnlyMineFilter,
  setOnlyMineFilter,
  filterValidProviderIds,
} from "./user-subscribed-providers";

export {
  dismissTitle,
  undismissTitle,
  getDismissedTitleIds,
  getDismissedCount,
} from "./dismissed";
