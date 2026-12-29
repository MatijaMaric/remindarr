import { invalidateLibrary } from "../lib/invalidateLibrary";
import { useEffect, useMemo, useRef, useId } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  EyeIcon,
  EyeOffIcon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  getCalendarTitles,
  watchEpisode,
  unwatchEpisode,
  watchEpisodesBulk,
  getCrowdedWeekSettings,
  watchMovie,
  unwatchMovie,
} from "../api";
import { getISOWeekKeyFromDateKey } from "../lib/isoWeek";
import { useIsMobile } from "../hooks/useIsMobile";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useContentAdvisory } from "../hooks/useContentAdvisory";
import TitleCard from "../components/TitleCard";
import type { Title, Episode } from "../types";
import { GridCalendarSkeleton } from "../components/SkeletonComponents";
import {
  formatEpisodeCode,
  groupByShow,
} from "../components/EpisodeComponents";
import WatchedToggleButton from "../components/WatchedToggleButton";
import WatchButtonGroup from "../components/WatchButtonGroup";
import AgendaCalendar, {
  CalendarFetchError,
  type CalendarItem,
  type ViewMode,
  typeFilters,
  formatMonth,
  formatDateKey,
  getCellBorderColor,
  dropPremiereDuplicates,
  useCalendarParam,
  useHideWatched,
  ViewToggle,
} from "../components/AgendaCalendar";
import { PageHeader } from "../components/design";

type CalendarData = { titles: Title[]; episodes: Episode[]; count: number };

// ─── Helpers ────────────────────────────────────────────────────────────────

function getDaysInMonth(year: number, month: number): Date[] {
  const days: Date[] = [];
  const date = new Date(year, month, 1);
  while (date.getMonth() === month) {
    days.push(new Date(date));
    date.setDate(date.getDate() + 1);
  }
  return days;
}

// Monday-first short weekday names in the same regional format as the dates.
// 2024-01-01 was a Monday.
const WEEKDAYS = Array.from({ length: 7 }, (_, i) =>
  new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: "short" }),
);

// ─── Month Stats Bar ────────────────────────────────────────────────────────

function MonthStatsBar({
  episodes,
  titles,
}: {
  episodes: number;
  titles: number;
}) {
  const { t } = useTranslation();
  if (episodes + titles === 0) return null;
  return (
    <div className="flex items-center gap-3 text-xs font-medium">
      {episodes > 0 && (
        <span className="bg-success/15 text-success px-2.5 py-1 rounded-full">
          {t("calendar.stats.episodes", { count: episodes })}
        </span>
      )}
      {titles > 0 && (
        <span className="bg-info/15 text-info px-2.5 py-1 rounded-full">
          {t("calendar.stats.titles", { count: titles })}
        </span>
      )}
    </div>
  );
}

// ─── Slide-over Panel for Grid View ─────────────────────────────────────────

export function SlideOverPanel({
  selectedDate,
  items,
  episodes,
  titles,
  onClose,
  onToggleWatched,
  onBulkToggle,
  onToggleTitleWatched,
}: {
  selectedDate: string;
  items: CalendarItem[];
  episodes: Episode[];
  titles: Title[];
  onClose: () => void;
  onToggleWatched: (id: number, watched: boolean) => void;
  onBulkToggle: (ids: number[], watched: boolean) => void;
  onToggleTitleWatched?: (id: string, watched: boolean) => void;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useFocusTrap(dialogRef, true);
  const { actionFor } = useContentAdvisory();
  const today = formatDateKey(new Date());
  const dateLabel = new Date(selectedDate + "T00:00:00").toLocaleDateString(
    undefined,
    { weekday: "long", month: "long", day: "numeric" },
  );

  const isEpisodeReleased = (ep: Episode) =>
    ep.air_date ? ep.air_date <= today : false;

  // Close on Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  // Group episodes by show for the carousel
  const episodesByShow = useMemo(() => groupByShow(episodes), [episodes]);

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-scrim z-40 transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Panel */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="fixed right-0 top-14 bottom-0 w-full sm:w-[420px] z-50 bg-background border-l border-border overflow-y-auto animate-slide-in-right"
      >
        {/* Header */}
        <div className="sticky top-0 z-10 bg-background/95 backdrop-blur-sm border-b border-border px-4 py-3 flex items-center justify-between">
          <div>
            <h3 id={titleId} className="font-semibold text-foreground">
              {dateLabel}
            </h3>
            <p className="text-xs text-muted-foreground">
              {t("calendar.items", { count: items.length })}
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label={t("calendar.close")}
            className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            <XIcon className="size-5" />
          </button>
        </div>

        {/* Episodes */}
        {episodes.length > 0 && (
          <div className="px-4 pb-4 pt-4">
            <h4 className="text-sm font-medium text-success mb-3">
              {t("calendar.episodes")}
            </h4>
            {Array.from(episodesByShow.entries()).map(([titleId, showEps]) => {
              const allWatched = showEps.every((ep) => ep.is_watched);
              return (
                <div key={titleId} className="mb-4">
                  {episodesByShow.size > 1 && (
                    <div className="flex items-center justify-between mb-2">
                      <Link
                        to={`/title/${titleId}`}
                        className="text-xs font-medium text-muted-foreground hover:text-primary-text transition-colors"
                      >
                        {showEps[0].show_title}
                      </Link>
                      {showEps.length > 1 && (
                        <button
                          onClick={() =>
                            onBulkToggle(
                              showEps.map((ep) => ep.id),
                              !allWatched,
                            )
                          }
                          className="text-xs text-muted-foreground hover:text-foreground-secondary transition-colors cursor-pointer"
                        >
                          {allWatched
                            ? t("episodes.markAllUnwatched")
                            : t("episodes.markAllWatched")}
                        </button>
                      )}
                    </div>
                  )}
                  <div className="space-y-2">
                    {showEps.map((ep) => {
                      const released = isEpisodeReleased(ep);
                      return (
                        <div
                          key={ep.id}
                          className={`flex gap-3 p-3 rounded-md border transition-colors ${
                            ep.is_watched
                              ? "bg-card/30 border-border opacity-60"
                              : "bg-card/60 border-border"
                          }`}
                        >
                          {ep.poster_url && (
                            <Link
                              to={`/title/${ep.title_id}`}
                              className="flex-shrink-0"
                            >
                              <img
                                src={ep.poster_url}
                                alt={ep.show_title}
                                className="w-12 h-18 rounded-sm object-cover"
                                loading="lazy"
                              />
                            </Link>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <Link
                                to={`/title/${ep.title_id}`}
                                className="hover:text-primary-text transition-colors"
                              >
                                <div className="text-sm font-medium text-foreground truncate">
                                  {ep.show_title}
                                </div>
                              </Link>
                              <WatchedToggleButton
                                watched={!!ep.is_watched}
                                onClick={() =>
                                  onToggleWatched(ep.id, !!ep.is_watched)
                                }
                                disabled={!released}
                                size="sm"
                              />
                            </div>
                            <Link
                              to={`/title/${ep.title_id}/season/${ep.season_number}/episode/${ep.episode_number}`}
                              className="block hover:text-primary-text transition-colors"
                            >
                              <div className="text-xs text-success mt-0.5">
                                {formatEpisodeCode(ep)}
                                {ep.name && ` — ${ep.name}`}
                              </div>
                            </Link>
                            {ep.overview && (
                              <p className="text-xs text-muted-foreground mt-1 line-clamp-2">
                                {ep.overview}
                              </p>
                            )}
                            {released && (
                              <div className="mt-2">
                                <WatchButtonGroup
                                  offers={ep.offers ?? []}
                                  variant="dropdown"
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Titles */}
        {titles.length > 0 && (
          <div className="px-4 pb-6">
            <h4 className="text-sm font-medium text-info mb-3">
              {t("calendar.releases")}
            </h4>
            <div className="grid grid-cols-2 gap-3">
              {titles.map((t) => (
                <div key={t.id} className="relative">
                  <TitleCard
                    title={t}
                    blurred={actionFor(t.age_certification, t.id) === "blur"}
                  />
                  {t.object_type === "MOVIE" &&
                    t.is_watched !== undefined &&
                    onToggleTitleWatched && (
                      <div className="absolute top-2 right-2 z-10">
                        <WatchedToggleButton
                          watched={!!t.is_watched}
                          onClick={() =>
                            onToggleTitleWatched(t.id, !!t.is_watched)
                          }
                          size="sm"
                        />
                      </div>
                    )}
                </div>
              ))}
            </div>
          </div>
        )}

        {items.length === 0 && (
          <div className="px-4 py-8 text-center text-muted-foreground text-sm">
            {t("calendar.noReleasesOnDay")}
          </div>
        )}
      </div>
    </>
  );
}

// ─── Main Export ─────────────────────────────────────────────────────────────

export default function CalendarPage() {
  const isMobile = useIsMobile();
  const [searchParams, setSearchParams] = useSearchParams();

  const [viewParam, setViewParam] = useCalendarParam(
    searchParams,
    setSearchParams,
    "view",
    "grid",
  );
  const viewMode: ViewMode = viewParam === "agenda" ? "agenda" : "grid";
  const setViewMode = (mode: ViewMode) => setViewParam(mode);

  // Phones get the agenda only: its date picker already jumps to any day.
  if (isMobile) {
    return (
      <AgendaCalendar
        searchParams={searchParams}
        setSearchParams={setSearchParams}
      />
    );
  }

  if (viewMode === "agenda") {
    return (
      <AgendaCalendar
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        searchParams={searchParams}
        setSearchParams={setSearchParams}
      />
    );
  }

  return (
    <GridCalendar
      viewMode={viewMode}
      onViewModeChange={setViewMode}
      searchParams={searchParams}
      setSearchParams={setSearchParams}
    />
  );
}

// ─── Grid Calendar (Poster Cells) ───────────────────────────────────────────

function GridCalendar({
  viewMode,
  onViewModeChange,
  searchParams,
  setSearchParams,
}: {
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  searchParams: URLSearchParams;
  setSearchParams: ReturnType<typeof useSearchParams>[1];
}) {
  const { t } = useTranslation();
  const [monthParam, setMonthParam] = useCalendarParam(
    searchParams,
    setSearchParams,
    "month",
    formatMonth(new Date()),
  );
  const [typeFilter, setTypeFilter] = useCalendarParam(
    searchParams,
    setSearchParams,
    "type",
  );
  const [selectedDate, setSelectedDate] = useCalendarParam(
    searchParams,
    setSearchParams,
    "date",
  );
  const [hideWatched, setHideWatched] = useHideWatched(
    searchParams,
    setSearchParams,
  );

  const currentMonth = useMemo(() => {
    const [y, m] = monthParam.split("-").map(Number);
    return new Date(y, m - 1, 1);
  }, [monthParam]);

  const qc = useQueryClient();
  const calendarMonthKey = formatMonth(currentMonth);
  const calendarTypeKey = typeFilter || undefined;
  const {
    data: calendarData,
    isFetching: loading,
    isError,
    refetch,
  } = useQuery<CalendarData>({
    queryKey: ["calendar", calendarMonthKey, calendarTypeKey],
    queryFn: ({ signal }) =>
      getCalendarTitles(
        { month: calendarMonthKey, type: calendarTypeKey },
        signal,
      ),
  });
  const { data: crowdedWeekData } = useQuery({
    queryKey: ["crowded-week-settings"],
    queryFn: ({ signal }) => getCrowdedWeekSettings(signal),
  });
  const crowdedWeekThreshold = crowdedWeekData?.crowdedWeekThreshold ?? 5;
  const crowdedWeekBadgeEnabled =
    (crowdedWeekData?.crowdedWeekBadgeEnabled ?? 1) !== 0;
  const { actionFor } = useContentAdvisory();
  const titles = useMemo(() => {
    const raw = dropPremiereDuplicates(
      calendarData?.titles ?? [],
      calendarData?.episodes ?? [],
    );
    return raw.filter((t) => actionFor(t.age_certification, t.id) !== "hide");
  }, [calendarData, actionFor]);
  const episodes = useMemo(() => {
    const raw = calendarData?.episodes ?? [];
    return raw.filter(
      (ep) => actionFor(ep.age_certification, ep.title_id) !== "hide",
    );
  }, [calendarData, actionFor]);

  const year = currentMonth.getFullYear();
  const month = currentMonth.getMonth();

  const itemsByDate = useMemo(() => {
    const map = new Map<string, CalendarItem[]>();

    for (const t of titles) {
      if (!t.release_date) continue;
      const item: CalendarItem = { type: "title", data: t };
      const arr = map.get(t.release_date);
      if (arr) arr.push(item);
      else map.set(t.release_date, [item]);
    }

    for (const ep of episodes) {
      if (!ep.air_date) continue;
      if (hideWatched && ep.is_watched) continue;
      const item: CalendarItem = { type: "episode", data: ep };
      const arr = map.get(ep.air_date);
      if (arr) arr.push(item);
      else map.set(ep.air_date, [item]);
    }

    return map;
  }, [titles, episodes, hideWatched]);

  // Stats
  const stats = useMemo(() => {
    let epCount = 0;
    let titleCount = 0;
    for (const items of itemsByDate.values()) {
      for (const item of items) {
        if (item.type === "episode") epCount++;
        else titleCount++;
      }
    }
    return { episodes: epCount, titles: titleCount };
  }, [itemsByDate]);

  const weeks = useMemo(() => {
    const days = getDaysInMonth(year, month);
    const firstDayOfWeek = (days[0].getDay() + 6) % 7;
    const grid: (Date | null)[][] = [];
    let week: (Date | null)[] = Array(firstDayOfWeek).fill(null);
    for (const day of days) {
      week.push(day);
      if (week.length === 7) {
        grid.push(week);
        week = [];
      }
    }
    if (week.length > 0) {
      while (week.length < 7) week.push(null);
      grid.push(week);
    }
    return grid;
  }, [year, month]);

  // Compute ISO week keys that exceed the crowded threshold
  const crowdedWeeks = useMemo(() => {
    if (!crowdedWeekBadgeEnabled) return new Set<string>();
    const counts = new Map<string, number>();
    for (const ep of episodes) {
      if (!ep.air_date) continue;
      const key = getISOWeekKeyFromDateKey(ep.air_date);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const crowded = new Set<string>();
    for (const [key, count] of counts) {
      if (count >= crowdedWeekThreshold) crowded.add(key);
    }
    return crowded;
  }, [episodes, crowdedWeekThreshold, crowdedWeekBadgeEnabled]);

  const selectedItems = useMemo(() => {
    if (!selectedDate) return [];
    return itemsByDate.get(selectedDate) ?? [];
  }, [selectedDate, itemsByDate]);

  const selectedTitles = useMemo(
    () =>
      selectedItems
        .filter(
          (i): i is CalendarItem & { type: "title" } => i.type === "title",
        )
        .map((i) => i.data),
    [selectedItems],
  );

  const selectedEpisodes = useMemo(
    () =>
      selectedItems
        .filter(
          (i): i is CalendarItem & { type: "episode" } => i.type === "episode",
        )
        .map((i) => i.data),
    [selectedItems],
  );

  const prevMonth = () =>
    setMonthParam(formatMonth(new Date(year, month - 1, 1)));
  const nextMonth = () =>
    setMonthParam(formatMonth(new Date(year, month + 1, 1)));
  const today = formatDateKey(new Date());

  const isEpisodeReleased = (ep: Episode) =>
    ep.air_date ? ep.air_date <= today : false;

  const episodeToggleMutation = useMutation({
    mutationFn: ({
      episodeId,
      currentlyWatched,
    }: {
      episodeId: number;
      currentlyWatched: boolean;
    }) =>
      currentlyWatched ? unwatchEpisode(episodeId) : watchEpisode(episodeId),
    onMutate: async ({ episodeId, currentlyWatched }) => {
      await qc.cancelQueries({ queryKey: ["calendar"] });
      const snapshots = qc.getQueriesData<CalendarData>({
        queryKey: ["calendar"],
      });
      qc.setQueriesData<CalendarData>({ queryKey: ["calendar"] }, (old) => {
        if (!old) return old;
        return {
          ...old,
          episodes: old.episodes.map((ep) =>
            ep.id === episodeId ? { ...ep, is_watched: !currentlyWatched } : ep,
          ),
        };
      });
      return { snapshots };
    },
    onError: (_err, _vars, context) => {
      if (context?.snapshots) {
        for (const [key, data] of context.snapshots) qc.setQueryData(key, data);
      }
      toast.error(t("episodes.watchedError"));
    },
    onSettled: () => {
      void invalidateLibrary(qc);
    },
  });

  const bulkToggleMutation = useMutation({
    mutationFn: ({
      episodeIds,
      markWatched,
    }: {
      episodeIds: number[];
      markWatched: boolean;
    }) => watchEpisodesBulk(episodeIds, markWatched),
    onMutate: async ({ episodeIds, markWatched }) => {
      await qc.cancelQueries({ queryKey: ["calendar"] });
      const snapshots = qc.getQueriesData<CalendarData>({
        queryKey: ["calendar"],
      });
      const idSet = new Set(episodeIds);
      qc.setQueriesData<CalendarData>({ queryKey: ["calendar"] }, (old) => {
        if (!old) return old;
        return {
          ...old,
          episodes: old.episodes.map((ep) =>
            idSet.has(ep.id) ? { ...ep, is_watched: markWatched } : ep,
          ),
        };
      });
      return { snapshots };
    },
    onError: (_err, _vars, context) => {
      if (context?.snapshots) {
        for (const [key, data] of context.snapshots) qc.setQueryData(key, data);
      }
      toast.error(t("episodes.watchedError"));
    },
    onSettled: () => {
      void invalidateLibrary(qc);
    },
  });

  const titleToggleMutation = useMutation({
    mutationFn: ({
      titleId,
      currentlyWatched,
    }: {
      titleId: string;
      currentlyWatched: boolean;
    }) => (currentlyWatched ? unwatchMovie(titleId) : watchMovie(titleId)),
    onMutate: async ({ titleId, currentlyWatched }) => {
      await qc.cancelQueries({ queryKey: ["calendar"] });
      const snapshots = qc.getQueriesData<CalendarData>({
        queryKey: ["calendar"],
      });
      qc.setQueriesData<CalendarData>({ queryKey: ["calendar"] }, (old) => {
        if (!old) return old;
        return {
          ...old,
          titles: old.titles.map((t) =>
            t.id === titleId ? { ...t, is_watched: !currentlyWatched } : t,
          ),
        };
      });
      return { snapshots };
    },
    onError: (_err, _vars, context) => {
      if (context?.snapshots) {
        for (const [key, data] of context.snapshots) qc.setQueryData(key, data);
      }
      toast.error(t("episodes.watchedError"));
    },
    onSettled: () => {
      void invalidateLibrary(qc);
    },
  });

  const toggleWatched = (episodeId: number, currentlyWatched: boolean) => {
    episodeToggleMutation.mutate({ episodeId, currentlyWatched });
  };

  const toggleBulkWatched = (episodeIds: number[], markWatched: boolean) => {
    const effectiveIds = markWatched
      ? episodeIds.filter((id) => {
          const ep = episodes.find((e) => e.id === id);
          return ep && isEpisodeReleased(ep);
        })
      : episodeIds;
    if (effectiveIds.length === 0) return;
    bulkToggleMutation.mutate({ episodeIds: effectiveIds, markWatched });
  };

  const toggleTitleWatched = (titleId: string, currentlyWatched: boolean) => {
    titleToggleMutation.mutate({ titleId, currentlyWatched });
  };

  const monthTitle = currentMonth.toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });

  const headerRight = (
    <div className="flex flex-wrap items-center gap-2 justify-end">
      <button
        onClick={prevMonth}
        aria-label={t("calendar.previousMonth")}
        className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
      >
        <ChevronLeftIcon className="size-5" />
      </button>
      <button
        onClick={() => setMonthParam(formatMonth(new Date()))}
        className="px-3 py-1.5 rounded-md text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
      >
        {t("home.today")}
      </button>
      <button
        onClick={nextMonth}
        aria-label={t("calendar.nextMonth")}
        className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
      >
        <ChevronRightIcon className="size-5" />
      </button>
      <div className="w-px h-5 bg-accent mx-1" />
      {typeFilters.map((f) => (
        <button
          key={f.value}
          onClick={() => setTypeFilter(f.value)}
          aria-pressed={typeFilter === f.value}
          className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors cursor-pointer ${
            typeFilter === f.value
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground hover:bg-muted"
          }`}
        >
          {t(f.labelKey)}
        </button>
      ))}
      <button
        onClick={() => setHideWatched(!hideWatched)}
        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors cursor-pointer ${
          hideWatched
            ? "bg-primary text-primary-foreground"
            : "text-muted-foreground hover:text-foreground hover:bg-muted"
        }`}
        aria-label={
          hideWatched ? t("calendar.showWatched") : t("calendar.hideWatched")
        }
      >
        {hideWatched ? (
          <EyeOffIcon className="size-4" />
        ) : (
          <EyeIcon className="size-4" />
        )}
      </button>
      <ViewToggle viewMode={viewMode} onViewModeChange={onViewModeChange} />
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Header */}
      <PageHeader
        kicker={`${t("calendar.monthView")} · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`}
        title={monthTitle}
        right={headerRight}
      />

      {/* Stats bar */}
      {!loading && !isError && (
        <MonthStatsBar episodes={stats.episodes} titles={stats.titles} />
      )}

      {/* Calendar grid */}
      {loading ? (
        <GridCalendarSkeleton />
      ) : isError ? (
        <CalendarFetchError onRetry={() => void refetch()} />
      ) : (
        <div className="border border-border rounded-lg overflow-hidden">
          {/* Weekday headers */}
          <div className="grid grid-cols-7 bg-card border-b border-border">
            {WEEKDAYS.map((d) => (
              <div
                key={d}
                className="px-2 py-2 text-center text-xs text-muted-foreground font-medium"
              >
                {d}
              </div>
            ))}
          </div>

          {/* Weeks */}
          {weeks.map((week, wi) => {
            // Determine if this week is crowded: find the first non-null day
            const firstDay = week.find((d) => d !== null) as Date | undefined;
            const weekKey = firstDay
              ? getISOWeekKeyFromDateKey(formatDateKey(firstDay))
              : null;
            const isCrowded = weekKey !== null && crowdedWeeks.has(weekKey);
            // Count episode airings for this week for the badge number
            const weekEpisodeCount = weekKey
              ? episodes.filter(
                  (ep) =>
                    ep.air_date &&
                    getISOWeekKeyFromDateKey(ep.air_date) === weekKey,
                ).length
              : 0;
            return (
              <div
                key={wi}
                className="relative grid grid-cols-7 gap-px bg-accent"
              >
                {isCrowded && (
                  <div className="absolute top-1 right-1 z-10 pointer-events-none">
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-orange-500/20 border border-orange-500/40 text-orange-400 text-[11px] font-mono font-semibold leading-none">
                      {t("calendar.stats.episodes", {
                        count: weekEpisodeCount,
                      })}
                    </span>
                  </div>
                )}
                {week.map((day, di) => {
                  if (!day) {
                    return <div key={di} className="min-h-28 bg-background" />;
                  }
                  const dateKey = formatDateKey(day);
                  const dayItems = itemsByDate.get(dateKey) ?? [];
                  const isToday = dateKey === today;
                  const isSelected = dateKey === selectedDate;
                  const borderColor = getCellBorderColor(dayItems);
                  const itemCap = 3;

                  return (
                    <button
                      key={di}
                      onClick={(event) => {
                        event.currentTarget.focus();
                        setSelectedDate(isSelected ? "" : dateKey);
                      }}
                      className={`min-h-36 p-1.5 text-left transition-colors cursor-pointer bg-background ${
                        borderColor ? `border-l-2 ${borderColor}` : ""
                      } ${
                        isSelected
                          ? "bg-primary-soft ring-1 ring-inset ring-primary"
                          : dayItems.length > 0
                            ? "hover:bg-card/60"
                            : "hover:bg-card/30"
                      } ${isToday ? "outline-2 outline-primary outline-offset-[-2px] relative z-10" : ""}`}
                    >
                      <div className="flex items-center mb-1">
                        {isToday ? (
                          <>
                            <span className="font-mono text-[13px] text-primary-text font-bold">
                              {day.getDate()}
                            </span>
                            <span className="font-mono text-[11px] ml-1 uppercase tracking-widest text-primary-text opacity-80">
                              {t("home.today")}
                            </span>
                          </>
                        ) : (
                          <span className="font-mono text-[13px] text-muted-foreground pl-0.5">
                            {day.getDate()}
                          </span>
                        )}
                      </div>

                      {/* Episode + title pills */}
                      {dayItems.length > 0 && (
                        <div className="space-y-0.5">
                          {dayItems.slice(0, itemCap).map((item, idx) => {
                            const isEp = item.type === "episode";
                            const label = isEp
                              ? item.data.show_title
                              : item.type === "title"
                                ? item.data.title
                                : "";
                            const prefix = isEp
                              ? `S${item.data.season_number}E${item.data.episode_number} `
                              : item.type === "title"
                                ? item.data.object_type === "MOVIE"
                                  ? `${t("calendar.movie")} `
                                  : `${t("calendar.show")} `
                                : "";
                            return (
                              <div
                                key={idx}
                                className="bg-primary-soft text-primary-text border-l-2 border-primary px-1.5 py-0.5 rounded-sm text-[11px] font-medium leading-tight overflow-hidden text-ellipsis whitespace-nowrap"
                              >
                                <span className="font-mono uppercase">
                                  {prefix}
                                </span>
                                {label}
                              </div>
                            );
                          })}
                          {itemCap < dayItems.length && (
                            <div className="text-[11px] text-muted-foreground pl-1.5">
                              {t("calendar.moreItems", {
                                count: dayItems.length - itemCap,
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}

      {/* Slide-over panel for selected day */}
      {selectedDate && (
        <SlideOverPanel
          selectedDate={selectedDate}
          items={selectedItems}
          episodes={selectedEpisodes}
          titles={selectedTitles}
          onClose={() => setSelectedDate("")}
          onToggleWatched={toggleWatched}
          onBulkToggle={toggleBulkWatched}
          onToggleTitleWatched={toggleTitleWatched}
        />
      )}
    </div>
  );
}
