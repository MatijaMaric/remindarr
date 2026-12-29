import { invalidateLibrary } from "../lib/invalidateLibrary";
import { useMemo, useRef, useState } from "react";
import { useClickOutside } from "../hooks/useClickOutside";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card } from "../components/ui/card";
import { useParams, Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import {
  CalendarDays,
  CheckCircle,
  ChevronDown,
  Circle,
  MoreHorizontal,
  Share2,
} from "lucide-react";
import ScrollableRow from "../components/ScrollableRow";
import * as api from "../api";
import { ApiError } from "../lib/api-error";
import PersonCard from "../components/PersonCard";
import { DetailPageSkeleton } from "../components/SkeletonComponents";
import { useAuth } from "../context/AuthContext";
import ShareButton from "../components/ShareButton";
import {
  posterUrl as mkPosterUrl,
  stillUrl as mkStillUrl,
} from "../lib/tmdb-images";
import SectionErrorBoundary from "../components/SectionErrorBoundary";
import RatingSparkline from "../components/RatingSparkline";
import {
  formatDate,
  formatRuntime,
  isReleased,
  isAiringToday,
} from "../components/title-detail/utils";

type EpisodeStatus = { id: number; is_watched: boolean };

export default function SeasonDetailPage() {
  const { id, season } = useParams<{ id: string; season: string }>();
  const { user } = useAuth();
  const { t } = useTranslation();
  const navigate = useNavigate();

  const {
    data,
    isLoading: loading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["season-detail", id, season],
    queryFn: ({ signal }) => api.getSeasonDetails(id!, Number(season), signal),
    enabled: !!id && !!season,
  });
  const qc = useQueryClient();

  type SeasonStatusEntry = {
    episode_number: number;
    id: number;
    is_watched: boolean;
  };
  type SeasonStatusData = { episodes: SeasonStatusEntry[] };

  const {
    data: statusData,
    isError: statusError,
    refetch: refetchStatus,
  } = useQuery({
    queryKey: ["season-status", id, season],
    queryFn: ({ signal }) =>
      user && id && season
        ? api.getSeasonEpisodeStatus(id, Number(season), signal)
        : Promise.resolve({ episodes: [] as SeasonStatusEntry[] }),
    enabled: !!user && !!id && !!season,
  });

  const statusMap = useMemo(() => {
    const map = new Map<number, EpisodeStatus>();
    for (const ep of statusData?.episodes ?? []) {
      map.set(ep.episode_number, { id: ep.id, is_watched: ep.is_watched });
    }
    return map;
  }, [statusData]);

  const { data: ratingsData } = useQuery({
    queryKey: ["season-ratings", id, season],
    queryFn: ({ signal }) =>
      api.getSeasonEpisodeRatings(id!, Number(season), signal),
    enabled: !!id && !!season,
  });
  const episodeRatings = ratingsData?.ratings ?? {};

  const toggleWatchedMutation = useMutation({
    mutationFn: ({
      epId,
      wasWatched,
    }: {
      epId: number;
      wasWatched: boolean;
    }) => (wasWatched ? api.unwatchEpisode(epId) : api.watchEpisode(epId)),
    onMutate: async ({ epId, wasWatched }) => {
      await qc.cancelQueries({ queryKey: ["season-status", id, season] });
      const snapshot = qc.getQueryData<SeasonStatusData>([
        "season-status",
        id,
        season,
      ]);
      qc.setQueryData<SeasonStatusData>(
        ["season-status", id, season],
        (old) => {
          if (!old) return old;
          return {
            ...old,
            episodes: old.episodes.map((ep) =>
              ep.id === epId ? { ...ep, is_watched: !wasWatched } : ep,
            ),
          };
        },
      );
      return { snapshot };
    },
    onError: (_err, _vars, context) => {
      if (context?.snapshot !== undefined)
        qc.setQueryData(["season-status", id, season], context.snapshot);
      toast.error(
        t("episodes.watchedError", "Failed to update watched status"),
      );
    },
    onSettled: () => {
      void invalidateLibrary(qc);
    },
  });

  const airDateMutation = useMutation({
    mutationFn: ({ epId }: { epId: number }) =>
      api.watchEpisodesBulk([epId], true, { useAirDate: true }),
    onMutate: async ({ epId }) => {
      await qc.cancelQueries({ queryKey: ["season-status", id, season] });
      const snapshot = qc.getQueryData<SeasonStatusData>([
        "season-status",
        id,
        season,
      ]);
      qc.setQueryData<SeasonStatusData>(
        ["season-status", id, season],
        (old) => {
          if (!old) return old;
          return {
            ...old,
            episodes: old.episodes.map((ep) =>
              ep.id === epId ? { ...ep, is_watched: true } : ep,
            ),
          };
        },
      );
      return { snapshot };
    },
    onError: (_err, _vars, context) => {
      if (context?.snapshot !== undefined)
        qc.setQueryData(["season-status", id, season], context.snapshot);
      toast.error(
        t("episodes.watchedError", "Failed to update watched status"),
      );
    },
    onSettled: () => {
      void invalidateLibrary(qc);
    },
  });

  const allWatchedMutation = useMutation({
    mutationFn: ({
      ids,
      newWatched,
      useAirDate,
    }: {
      ids: number[];
      newWatched: boolean;
      useAirDate?: boolean;
    }) =>
      api.watchEpisodesBulk(
        ids,
        newWatched,
        newWatched && useAirDate !== undefined ? { useAirDate } : undefined,
      ),
    onMutate: async ({ ids, newWatched }) => {
      await qc.cancelQueries({ queryKey: ["season-status", id, season] });
      const snapshot = qc.getQueryData<SeasonStatusData>([
        "season-status",
        id,
        season,
      ]);
      const idSet = new Set(ids);
      qc.setQueryData<SeasonStatusData>(
        ["season-status", id, season],
        (old) => {
          if (!old) return old;
          return {
            ...old,
            episodes: old.episodes.map((ep) =>
              idSet.has(ep.id) ? { ...ep, is_watched: newWatched } : ep,
            ),
          };
        },
      );
      return { snapshot };
    },
    onError: (_err, _vars, context) => {
      if (context?.snapshot !== undefined)
        qc.setQueryData(["season-status", id, season], context.snapshot);
      toast.error(
        t("episodes.watchedError", "Failed to update watched status"),
      );
    },
    onSettled: () => {
      void invalidateLibrary(qc);
    },
  });

  const toggleWatched = (episodeNumber: number) => {
    const status = statusMap.get(episodeNumber);
    if (!status) return;
    toggleWatchedMutation.mutate({
      epId: status.id,
      wasWatched: status.is_watched,
    });
  };

  const markEpisodeOnAirDate = (episodeNumber: number) => {
    const status = statusMap.get(episodeNumber);
    if (!status) return;
    airDateMutation.mutate({ epId: status.id });
  };

  const toggleAllWatched = (options?: { useAirDate?: boolean }) => {
    const episodes = data?.tmdb?.episodes || [];
    const releasedEps = episodes.filter((ep) => isReleased(ep.air_date));
    const releasedStatuses = releasedEps
      .map((ep) => ({
        episodeNumber: ep.episode_number,
        status: statusMap.get(ep.episode_number),
      }))
      .filter(
        (e): e is { episodeNumber: number; status: EpisodeStatus } =>
          !!e.status,
      );

    if (releasedStatuses.length === 0) return;

    const allWatched = releasedStatuses.every((e) => e.status.is_watched);
    const newWatched = !allWatched;
    const ids = releasedStatuses.map((e) => e.status.id);
    allWatchedMutation.mutate({
      ids,
      newWatched,
      useAirDate: options?.useAirDate,
    });
  };

  if (loading) {
    return <DetailPageSkeleton />;
  }

  if (isError || !data) {
    const notFound =
      !isError || (error instanceof ApiError && error.status === 404);
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <div className="text-destructive">
          {notFound
            ? t("season.notFound", "Season not found")
            : t("season.loadFailed")}
        </div>
        {!notFound && (
          <button
            type="button"
            onClick={() => void refetch()}
            className="inline-block mt-4 px-4 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-sm transition-colors cursor-pointer"
          >
            {t("common.retry")}
          </button>
        )}
      </div>
    );
  }

  const { title, tmdb, seasonNumber, seasons } = data;
  const seasonFallback = t("home.season", { number: seasonNumber });
  const seasonLabel = tmdb?.name || seasonFallback;
  const posterUrl = mkPosterUrl(tmdb?.poster_path, "w500") ?? title.poster_url;
  const episodes = tmdb?.episodes || [];

  const hasStatus = statusMap.size > 0;
  const releasedWithStatus = episodes.filter(
    (ep) => isReleased(ep.air_date) && statusMap.has(ep.episode_number),
  );
  const watchedCount = releasedWithStatus.filter(
    (ep) => statusMap.get(ep.episode_number)?.is_watched,
  ).length;
  const allReleasedWatched =
    hasStatus &&
    releasedWithStatus.length > 0 &&
    releasedWithStatus.every(
      (ep) => statusMap.get(ep.episode_number)?.is_watched,
    );

  return (
    <div className="space-y-8 pb-12 overflow-x-hidden">
      {/* Breadcrumb */}
      <nav
        aria-label={t("titleDetail.breadcrumb")}
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <Link
          to={`/title/${title.id}`}
          className="hover:text-foreground transition-colors"
        >
          {title.title}
        </Link>
        <span className="text-muted-foreground">/</span>
        <span className="text-foreground" aria-current="page">
          {seasonLabel}
        </span>
      </nav>

      {/* Header */}
      <div className="flex flex-col sm:flex-row gap-6">
        <div className="w-40 shrink-0 mx-auto sm:mx-0">
          {posterUrl ? (
            <img
              src={posterUrl}
              alt={seasonLabel}
              className="w-full rounded-lg shadow-xl"
              width={500}
              height={750}
              loading="eager"
            />
          ) : (
            <div className="aspect-[2/3] bg-muted rounded-lg flex items-center justify-center text-foreground-secondary">
              {seasonFallback}
            </div>
          )}
        </div>

        <div className="flex-1 space-y-3">
          <h1 className="text-2xl font-bold text-foreground">{seasonLabel}</h1>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            {tmdb?.air_date && <span>{formatDate(tmdb.air_date)}</span>}
            {episodes.length > 0 && (
              <>
                <span className="text-muted-foreground">·</span>
                <span>
                  {t("season.episodeCount", { count: episodes.length })}
                </span>
              </>
            )}
            {tmdb?.vote_average ? (
              <>
                <span className="text-muted-foreground">·</span>
                <span className="text-yellow-500">
                  {tmdb.vote_average.toFixed(1)}
                </span>
              </>
            ) : null}
          </div>

          {tmdb?.overview && (
            <p className="text-foreground-secondary leading-relaxed select-text">
              {tmdb.overview}
            </p>
          )}

          <div className="pt-2">
            <ShareButton title={`${title.title} — ${seasonLabel}`} />
          </div>
        </div>
      </div>

      {/* Episode List */}
      {episodes.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3 flex-wrap">
              <h2 className="text-lg font-semibold text-foreground">
                {t("season.episodes", "Episodes")}
              </h2>
              {seasons && seasons.length > 1 && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  {seasons.map((s) => {
                    const active = s.season_number === seasonNumber;
                    return (
                      <button
                        key={s.season_number}
                        onClick={() =>
                          navigate(
                            `/title/${title.id}/season/${s.season_number}`,
                          )
                        }
                        className={`px-3 py-1 rounded-full text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                          active
                            ? "bg-primary text-primary-foreground"
                            : "bg-fill-subtle text-foreground-secondary border border-border hover:border-border"
                        }`}
                        aria-pressed={active}
                      >
                        {s.name}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="flex items-center gap-4">
              {statusError && (
                <span className="text-sm text-destructive">
                  {t("season.statusLoadFailed")}{" "}
                  <button
                    type="button"
                    onClick={() => void refetchStatus()}
                    className="underline hover:text-foreground transition-colors cursor-pointer"
                  >
                    {t("common.retry")}
                  </button>
                </span>
              )}
              {hasStatus && releasedWithStatus.length > 0 && (
                <span className="text-[11px] font-mono text-muted-foreground tracking-wide whitespace-nowrap">
                  {t("season.watchProgress", {
                    watched: watchedCount,
                    total: episodes.length,
                    remaining: episodes.length - watchedCount,
                  })}
                </span>
              )}
              {hasStatus &&
                releasedWithStatus.length > 0 &&
                (allReleasedWatched ? (
                  <button
                    onClick={() => toggleAllWatched()}
                    className="text-sm text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                  >
                    {t("episodes.markAllUnwatched", "Mark all unwatched")}
                  </button>
                ) : (
                  <MarkAllWatchedMenu onMarkAll={toggleAllWatched} />
                ))}
            </div>
          </div>
          <RatingSparkline
            points={ratingsData?.user_ratings ?? []}
            heading={t("pacing.label", "Pacing")}
            label={t("pacing.aria", "Episode rating pacing")}
          />
          <div className="flex flex-col gap-1.5">
            {episodes.map((ep) => {
              const status = statusMap.get(ep.episode_number);
              const released = isReleased(ep.air_date);
              const airingToday = isAiringToday(ep.air_date);
              const watched = status?.is_watched ?? false;
              const ratingCounts = episodeRatings[ep.episode_number];
              const totalRatings = ratingCounts
                ? ratingCounts.HATE +
                  ratingCounts.DISLIKE +
                  ratingCounts.LIKE +
                  ratingCounts.LOVE
                : 0;

              return (
                <div
                  key={ep.episode_number}
                  className={`rounded-[10px] border transition-colors group ${
                    airingToday
                      ? "bg-primary-soft border-primary-border"
                      : "bg-card border-border hover:border-border"
                  }`}
                >
                  <div className="flex items-stretch sm:items-center gap-3 sm:gap-5 p-3 sm:p-4">
                    {/* Episode number */}
                    <div
                      className={`shrink-0 w-8 sm:w-10 self-center text-[22px] leading-none font-mono font-extrabold tabular-nums tracking-tight text-center ${
                        watched ? "text-muted-foreground" : "text-foreground"
                      }`}
                    >
                      {String(ep.episode_number).padStart(2, "0")}
                    </div>

                    <Link
                      to={`/title/${title.id}/season/${seasonNumber}/episode/${ep.episode_number}`}
                      className="flex flex-1 min-w-0 gap-3 sm:gap-5 items-stretch sm:items-center"
                    >
                      {/* Still */}
                      <div className="shrink-0 w-24 sm:w-[180px] aspect-video bg-muted rounded-sm overflow-hidden self-center">
                        {ep.still_path ? (
                          <img
                            src={mkStillUrl(ep.still_path, "w300") ?? ""}
                            alt={ep.name}
                            className="w-full h-full object-cover"
                            loading="lazy"
                            width={300}
                            height={169}
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-foreground-secondary text-[11px] font-mono">
                            E{String(ep.episode_number).padStart(2, "0")}
                          </div>
                        )}
                      </div>

                      {/* Title + description */}
                      <div className="flex-1 min-w-0 self-center">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3
                            className={`text-sm font-semibold transition-colors group-hover:text-primary-text ${
                              watched
                                ? "text-muted-foreground"
                                : "text-foreground"
                            }`}
                          >
                            {ep.name}
                          </h3>
                          {airingToday && (
                            <span className="text-[11px] font-mono font-semibold tracking-[0.15em] text-primary-text">
                              {t("titleDetail.airingNow")}
                            </span>
                          )}
                        </div>
                        {ep.overview && (
                          <p className="hidden sm:block text-xs text-muted-foreground mt-1 line-clamp-2 leading-snug select-text">
                            {ep.overview}
                          </p>
                        )}
                        {/* Mobile-only meta row */}
                        <div className="sm:hidden flex items-center gap-2 mt-1 text-[11px] font-mono text-muted-foreground">
                          {ep.air_date && (
                            <span>{formatDate(ep.air_date)}</span>
                          )}
                          {ep.runtime && (
                            <>
                              <span className="text-muted-foreground">·</span>
                              <span>{formatRuntime(ep.runtime)}</span>
                            </>
                          )}
                          {ep.vote_average > 0 && (
                            <>
                              <span className="text-muted-foreground">·</span>
                              <span className="text-primary-text">
                                ★ {ep.vote_average.toFixed(1)}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </Link>

                    {/* Desktop: air date column */}
                    <div className="hidden sm:block shrink-0 w-[110px] text-xs font-mono text-muted-foreground">
                      {ep.air_date ? formatDate(ep.air_date) : "—"}
                    </div>

                    {/* Desktop: runtime + rating column */}
                    <div className="hidden sm:block shrink-0 w-[100px] text-xs font-mono text-muted-foreground">
                      <div>{formatRuntime(ep.runtime) || "—"}</div>
                      {ep.vote_average > 0 && (
                        <div className="text-primary-text mt-0.5">
                          ★ {ep.vote_average.toFixed(1)}
                        </div>
                      )}
                      {totalRatings > 0 && (
                        <div className="text-pink-400 mt-0.5">
                          {t("season.ratings", { count: totalRatings })}
                        </div>
                      )}
                    </div>

                    {/* Watched pill */}
                    {hasStatus && (
                      <div className="shrink-0 self-center">
                        <EpisodeWatchedPill
                          watched={watched}
                          released={released}
                          hasStatus={!!status}
                          onToggle={() => toggleWatched(ep.episode_number)}
                        />
                      </div>
                    )}

                    {/* Overflow menu */}
                    <div className="shrink-0 self-center">
                      <EpisodeOverflowMenu
                        titleId={title.id}
                        seasonNumber={seasonNumber}
                        episodeNumber={ep.episode_number}
                        episodeName={ep.name}
                        showTitle={title.title}
                        canMarkOnAirDate={
                          released && !!status && !watched && !!ep.air_date
                        }
                        onMarkOnAirDate={() =>
                          markEpisodeOnAirDate(ep.episode_number)
                        }
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Season Cast */}
      {tmdb?.credits?.cast && tmdb.credits.cast.length > 0 && (
        <SectionErrorBoundary label="cast">
          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-foreground">
              {t("season.cast", "Season Cast")}
            </h2>
            <ScrollableRow className="gap-4 pb-2">
              {tmdb.credits.cast.slice(0, 15).map((c) => (
                <PersonCard
                  key={c.id}
                  id={c.id}
                  name={c.name}
                  role={c.character}
                  profilePath={c.profile_path}
                />
              ))}
            </ScrollableRow>
          </section>
        </SectionErrorBoundary>
      )}
    </div>
  );
}

function EpisodeWatchedPill({
  watched,
  released,
  hasStatus,
  onToggle,
}: {
  watched: boolean;
  released: boolean;
  hasStatus: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const disabled = !released || !hasStatus;

  if (disabled) {
    return (
      <span
        role="img"
        aria-label={t("episodes.notYetReleased", "Not yet released")}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm border text-[11px] font-semibold bg-muted/50 text-muted-foreground border-border cursor-not-allowed opacity-60 sm:w-[108px] sm:justify-center"
      >
        <Circle size={12} aria-hidden="true" />
        <span className="hidden sm:inline">{t("episodes.watch", "Watch")}</span>
      </span>
    );
  }

  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      aria-pressed={watched}
      aria-label={
        watched
          ? t("episodes.markAsUnwatched", "Mark as unwatched")
          : t("episodes.markAsWatched", "Mark as watched")
      }
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm border text-[11px] font-semibold cursor-pointer transition-colors sm:w-[108px] sm:justify-center ${
        watched
          ? "bg-primary-soft text-primary-text border-primary-border hover:bg-primary-soft/80"
          : "bg-fill-subtle text-foreground-secondary border-border hover:bg-accent hover:text-foreground"
      }`}
    >
      {watched ? (
        <CheckCircle size={12} aria-hidden="true" />
      ) : (
        <Circle size={12} aria-hidden="true" />
      )}
      <span className="hidden sm:inline">
        {watched
          ? t("episodes.watched", "Watched")
          : t("episodes.markWatchedShort", "Mark")}
      </span>
    </button>
  );
}

function MarkAllWatchedMenu({
  onMarkAll,
}: {
  onMarkAll: (options?: { useAirDate?: boolean }) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useClickOutside(ref, open, () => setOpen(false));

  return (
    <div ref={ref} className="relative inline-flex items-stretch">
      <button
        onClick={() => onMarkAll()}
        className="text-sm text-muted-foreground hover:text-foreground transition-colors cursor-pointer pr-1"
      >
        {t("episodes.markAllWatched", "Mark all watched")}
      </button>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t(
          "episodes.markAllWatchedOptions",
          "Mark all watched options",
        )}
        className="inline-flex items-center justify-center w-6 text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
      >
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <Card
          role="menu"
          radius="lg"
          padding="none"
          className="absolute right-0 top-full mt-1 z-20 min-w-[240px] shadow-xl py-1"
        >
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onMarkAll();
            }}
            className="w-full text-left px-3 py-2 text-[13px] text-foreground-secondary hover:bg-accent cursor-pointer transition-colors"
          >
            {t("episodes.markAllWatchedToday", "Mark all watched today")}
          </button>
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onMarkAll({ useAirDate: true });
            }}
            className="w-full flex items-start gap-2 text-left px-3 py-2 text-[13px] text-foreground-secondary hover:bg-accent cursor-pointer transition-colors"
          >
            <CalendarDays
              size={13}
              aria-hidden="true"
              className="mt-0.5 shrink-0"
            />
            <span className="flex flex-col">
              <span>
                {t(
                  "episodes.markAllWatchedOnAirDate",
                  "Mark watched on air date",
                )}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {t(
                  "episodes.markAllWatchedOnAirDateHint",
                  "Backdate to keep stats accurate",
                )}
              </span>
            </span>
          </button>
        </Card>
      )}
    </div>
  );
}

function EpisodeOverflowMenu({
  titleId,
  seasonNumber,
  episodeNumber,
  episodeName,
  showTitle,
  canMarkOnAirDate,
  onMarkOnAirDate,
}: {
  titleId: string;
  seasonNumber: number;
  episodeNumber: number;
  episodeName: string;
  showTitle: string;
  canMarkOnAirDate?: boolean;
  onMarkOnAirDate?: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useClickOutside(ref, open, () => setOpen(false));

  const handleShare = async () => {
    setOpen(false);
    const shareUrl = `${window.location.origin}/title/${titleId}/season/${seasonNumber}/episode/${episodeNumber}`;
    const shareTitle = `${showTitle} — S${String(seasonNumber).padStart(2, "0")}E${String(episodeNumber).padStart(2, "0")} · ${episodeName}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: shareTitle, url: shareUrl });
      } else {
        await navigator.clipboard.writeText(shareUrl);
        toast.success(t("share.copied", "Link copied"));
      }
    } catch {
      // user cancelled or copy failed — stay quiet
    }
  };

  return (
    <div ref={ref} className="relative">
      <button
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("episodes.moreActions", "More actions")}
        className="inline-flex items-center justify-center w-8 h-8 rounded-sm text-muted-foreground hover:text-foreground hover:bg-accent cursor-pointer transition-colors"
      >
        <MoreHorizontal size={16} aria-hidden="true" />
      </button>
      {open && (
        <Card
          role="menu"
          radius="lg"
          padding="none"
          className="absolute right-0 top-full mt-1 z-20 min-w-[180px] shadow-xl py-1"
        >
          {canMarkOnAirDate && onMarkOnAirDate && (
            <button
              role="menuitem"
              onClick={() => {
                setOpen(false);
                void onMarkOnAirDate();
              }}
              className="w-full flex items-center gap-2 text-left px-3 py-2 text-[13px] text-foreground-secondary hover:bg-accent cursor-pointer transition-colors"
            >
              <CalendarDays size={13} aria-hidden="true" />
              {t("episodes.markWatchedOnAirDate", "Mark watched on air date")}
            </button>
          )}
          <button
            role="menuitem"
            onClick={handleShare}
            className="w-full flex items-center gap-2 text-left px-3 py-2 text-[13px] text-foreground-secondary hover:bg-accent cursor-pointer transition-colors"
          >
            <Share2 size={13} aria-hidden="true" />
            {t("common.share")}
          </button>
        </Card>
      )}
    </div>
  );
}
