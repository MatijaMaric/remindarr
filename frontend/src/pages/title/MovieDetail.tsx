import { invalidateLibrary } from "../../lib/invalidateLibrary";
import { toast } from "sonner";
import { useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { useTranslation } from "react-i18next";
import * as api from "../../api";
import type {
  CrewMember,
  MovieDetailsResponse,
  ReleaseDatesResult,
  WatchProviderCountry,
} from "../../types";
import Cast from "../../components/title-detail/Cast";
import Crew from "../../components/title-detail/Crew";
import ExternalLinks from "../../components/ExternalLinks";
import MovieHero from "../../components/title-detail/MovieHero";
import ProvidersSection from "../../components/title-detail/ProvidersSection";
import RatingsSection from "../../components/title-detail/RatingsSection";
import ReleaseDates from "../../components/title-detail/ReleaseDates";
import { Section } from "../../components/title-detail/Section";
import {
  formatCountries,
  formatCurrency,
  formatLanguages,
} from "../../components/title-detail/utils";
import { languageName } from "../../lib/languageName";
import { closeRatingPrompt, promptForRating } from "../../lib/ratingPrompt";
import SectionErrorBoundary from "../../components/SectionErrorBoundary";
import SuggestionsRow from "../../components/title-detail/SuggestionsRow";
import CollectionRow from "../../components/title-detail/CollectionRow";
import EditWatchedAtDialog from "../../components/EditWatchedAtDialog";
import ContentAdvisoryBanner from "../../components/ContentAdvisoryBanner";
import { useAuth } from "../../context/AuthContext";

export default function MovieDetail({ data }: { data: MovieDetailsResponse }) {
  const { t, i18n } = useTranslation();
  const { title, tmdb, country } = data;
  const { user } = useAuth();
  const qc = useQueryClient();
  const [watched, setWatched] = useState(title.is_watched ?? false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [editEntry, setEditEntry] = useState<string | null>(null);

  const {
    data: historyData,
    hasNextPage: hasMore,
    isFetchingNextPage: loadingMore,
    fetchNextPage,
  } = useInfiniteQuery({
    queryKey: ["watch-history", title.id],
    queryFn: ({ pageParam, signal }) =>
      api.getWatchHistory(title.id, { before: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) =>
      last.has_more && last.next_cursor ? last.next_cursor : undefined,
    // Signed out, this 401s, which resets the session and refetches every
    // query — an endless request loop.
    enabled: !!user,
  });
  const watchHistory = historyData?.pages.flatMap((p) => p.history) ?? [];
  const playCount = historyData?.pages[0]?.playCount ?? 0;

  // Keep the cached title in step, so remounting from cache (e.g. Back
  // before the save settles) shows the new state (#1443).
  function setCachedWatched(isWatched: boolean) {
    qc.setQueryData<MovieDetailsResponse>(["title-detail", title.id], (old) =>
      old ? { ...old, title: { ...old.title, is_watched: isWatched } } : old,
    );
  }

  const toggleMutation = useMutation({
    mutationFn: (currentlyWatched: boolean) =>
      currentlyWatched ? api.unwatchMovie(title.id) : api.watchMovie(title.id),
    onMutate: (currentlyWatched) => {
      setWatched(!currentlyWatched);
      setCachedWatched(!currentlyWatched);
      return { prev: currentlyWatched };
    },
    onSuccess: (_data, currentlyWatched) => {
      if (currentlyWatched) closeRatingPrompt(title.id);
      else void promptForRating(qc, title.id, tmdb?.title || title.title);
    },
    onError: (_err, _vars, context) => {
      if (context) {
        setWatched(context.prev);
        setCachedWatched(context.prev);
      }
      toast.error(t("episodes.watchedError"));
    },
    onSettled: () => {
      void invalidateLibrary(qc);
    },
  });

  function toggleWatched() {
    toggleMutation.mutate(watched);
  }

  const loadMore = () => {
    void fetchNextPage();
  };

  const overview = tmdb?.overview || title.short_description;

  // Release dates for the user's country, with US as fallback
  const countryReleaseDates = tmdb?.release_dates?.results?.find(
    (r: ReleaseDatesResult) => r.iso_3166_1 === country,
  );
  const usReleaseDates = tmdb?.release_dates?.results?.find(
    (r: ReleaseDatesResult) => r.iso_3166_1 === "US",
  );
  const releaseDates = countryReleaseDates || usReleaseDates;

  // Watch providers for the user's country
  const watchProviders = tmdb?.["watch/providers"]?.results?.[country] as
    | WatchProviderCountry
    | undefined;

  // Key crew
  const directors =
    tmdb?.credits?.crew?.filter((c: CrewMember) => c.job === "Director") || [];
  const writers =
    tmdb?.credits?.crew
      ?.filter((c: CrewMember) => c.department === "Writing")
      .slice(0, 5) || [];
  const cast = tmdb?.credits?.cast?.slice(0, 20) || [];

  const watchedActions = (
    <>
      <button
        onClick={toggleWatched}
        aria-pressed={watched}
        className={`min-h-8 inline-flex items-center justify-center px-3 py-1.5 rounded-sm text-xs font-medium transition-colors cursor-pointer ${
          watched
            ? "bg-primary-soft text-primary-text hover:bg-destructive-soft hover:text-destructive"
            : "bg-muted text-muted-foreground hover:bg-muted-hover hover:text-foreground"
        }`}
      >
        {watched ? t("episodes.markAsUnwatched") : t("episodes.markAsWatched")}
      </button>
      {playCount > 0 && (
        <button
          onClick={() => setHistoryOpen((o) => !o)}
          className="min-h-8 inline-flex items-center gap-1 px-3 py-1.5 rounded-sm text-xs font-medium bg-muted text-muted-foreground hover:bg-muted-hover transition-colors cursor-pointer"
          title={t("titleDetail.watchHistory.title")}
        >
          <span>
            {t("titleDetail.watchHistory.playCount", { count: playCount })}
          </span>
          <span className="text-muted-foreground">
            {historyOpen ? "▲" : "▼"}
          </span>
        </button>
      )}
    </>
  );

  const watchHistoryPanel =
    historyOpen && watchHistory.length > 0 ? (
      <Card
        tone="translucent"
        radius="lg"
        padding="none"
        className="mt-3 overflow-hidden"
      >
        <div className="px-3 py-2 text-xs font-medium text-muted-foreground border-b border-border">
          {t("titleDetail.watchHistory.title")}
        </div>
        <ul>
          {watchHistory.map((entry, i) => (
            <li
              key={entry.id}
              className={`px-3 py-2 text-xs text-foreground-secondary flex items-center gap-2 ${
                i < watchHistory.length - 1 ? "border-b border-border" : ""
              }`}
            >
              <button
                onClick={() => setEditEntry(entry.id)}
                className="text-muted-foreground shrink-0 hover:text-foreground-secondary cursor-pointer transition-colors underline-offset-2 hover:underline"
              >
                {new Date(
                  entry.watchedAt.replace(" ", "T") + "Z",
                ).toLocaleDateString(undefined, {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                })}
              </button>
              {entry.note && (
                <span className="text-muted-foreground italic">
                  {entry.note}
                </span>
              )}
            </li>
          ))}
        </ul>
        {hasMore && (
          <div className="text-center py-2 border-t border-border">
            <button
              type="button"
              onClick={loadMore}
              disabled={loadingMore}
              className="text-sm font-semibold text-primary-text hover:text-primary-text disabled:opacity-50 transition-colors"
            >
              {loadingMore
                ? t("titleDetail.watchHistory.loading")
                : t("titleDetail.watchHistory.loadMore")}
            </button>
          </div>
        )}
      </Card>
    ) : null;

  return (
    <div className="space-y-8 pb-12 overflow-x-hidden">
      <ContentAdvisoryBanner
        titleId={title.id}
        certification={title.age_certification}
      />
      {/* Hero */}
      <MovieHero
        title={title}
        tmdb={tmdb}
        watchedActions={watchedActions}
        watchHistoryPanel={watchHistoryPanel}
      />

      {/* Overview */}
      {overview && (
        <Section title={t("episodes.overview")}>
          <p className="text-foreground-secondary leading-relaxed select-text">
            {overview}
          </p>
        </Section>
      )}

      {/* Rating & Social */}
      <SectionErrorBoundary label="ratings">
        <RatingsSection
          titleId={title.id}
          shareTitle={tmdb?.title || title.title}
          note={title.notes}
        />
      </SectionErrorBoundary>

      {/* Cast & Crew */}
      <SectionErrorBoundary label="crew">
        <Crew directors={directors} writers={writers} />
      </SectionErrorBoundary>
      <SectionErrorBoundary label="cast">
        <Cast cast={cast} />
      </SectionErrorBoundary>

      {/* Release Dates */}
      <SectionErrorBoundary label="release dates">
        <ReleaseDates releaseDates={releaseDates} />
      </SectionErrorBoundary>

      {/* Streaming Availability */}
      <SectionErrorBoundary label="streaming providers">
        <ProvidersSection
          country={country}
          offers={title.offers}
          watchProviders={watchProviders}
          watchLink={watchProviders?.link}
          owned={
            user
              ? { titleId: title.id, formats: title.owned_formats ?? [] }
              : undefined
          }
        />
      </SectionErrorBoundary>

      {/* Collection */}
      {tmdb?.belongs_to_collection && (
        <CollectionRow
          collectionId={tmdb.belongs_to_collection.id}
          collectionName={tmdb.belongs_to_collection.name}
          currentTitleId={title.id}
        />
      )}

      {/* Suggestions */}
      <SuggestionsRow titleId={title.id} type="movie" />

      {/* Additional Info */}
      {tmdb && (
        <Section title={t("titleDetail.details")}>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-sm">
            {tmdb.original_language && (
              <div>
                <span className="text-muted-foreground block">
                  {t("titleDetail.originalLanguage")}
                </span>
                <span className="text-foreground-secondary">
                  {languageName(tmdb.original_language, i18n.language) ??
                    tmdb.original_language.toUpperCase()}
                </span>
              </div>
            )}
            {tmdb.production_countries?.length > 0 && (
              <div>
                <span className="text-muted-foreground block">
                  {t("titleDetail.country")}
                </span>
                <span className="text-foreground-secondary">
                  {formatCountries(tmdb.production_countries)}
                </span>
              </div>
            )}
            {tmdb.spoken_languages?.length > 0 && (
              <div>
                <span className="text-muted-foreground block">
                  {t("titleDetail.languages")}
                </span>
                <span className="text-foreground-secondary">
                  {formatLanguages(tmdb.spoken_languages)}
                </span>
              </div>
            )}
            {tmdb.budget > 0 && (
              <div>
                <span className="text-muted-foreground block">
                  {t("titleDetail.budget")}
                </span>
                <span className="text-foreground-secondary">
                  {formatCurrency(tmdb.budget)}
                </span>
              </div>
            )}
            {tmdb.revenue > 0 && (
              <div>
                <span className="text-muted-foreground block">
                  {t("titleDetail.revenue")}
                </span>
                <span className="text-foreground-secondary">
                  {formatCurrency(tmdb.revenue)}
                </span>
              </div>
            )}
            {tmdb.production_companies?.length > 0 && (
              <div className="col-span-2 sm:col-span-3">
                <span className="text-muted-foreground block">
                  {t("titleDetail.production")}
                </span>
                <span className="text-foreground-secondary">
                  {tmdb.production_companies.map((c) => c.name).join(", ")}
                </span>
              </div>
            )}
          </div>
          <ExternalLinks
            externalIds={tmdb.external_ids ?? { imdb_id: tmdb.imdb_id }}
            tmdbId={tmdb.id}
            type="movie"
          />
        </Section>
      )}

      {editEntry && (
        <EditWatchedAtDialog
          open={true}
          onClose={() => setEditEntry(null)}
          entryId={editEntry}
          currentWatchedAt={
            watchHistory.find((e) => e.id === editEntry)?.watchedAt ?? ""
          }
          anchorDate={title.release_date}
          onUpdated={() => {
            void qc.invalidateQueries({
              queryKey: ["watch-history", title.id],
            });
            setEditEntry(null);
          }}
        />
      )}
    </div>
  );
}
