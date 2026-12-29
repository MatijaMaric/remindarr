import { memo, useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import type { Title } from "../types";
import { getEffectiveStatus } from "../lib/titleStatus";
import TrackButton from "./TrackButton";
import WatchButtonGroup from "./WatchButtonGroup";
import VisibilityButton from "./VisibilityButton";
import StatusPicker from "./StatusPicker";
import NotificationModePicker from "./NotificationModePicker";
import TagList from "./TagList";
import TrackedActionsMenu from "./TrackedActionsMenu";

interface Props {
  title: Title;
  onTrackToggle?: () => void;
  showVisibilityToggle?: boolean;
  onVisibilityToggle?: (titleId: string, isPublic: boolean) => void;
  hideTypeBadge?: boolean;
  showProgressBar?: boolean;
  showStatusPicker?: boolean;
  showNotificationPicker?: boolean;
  showTags?: boolean;
  showProviderBadge?: boolean;
  showRating?: boolean;
  /** Put status, reminders and tags in a "···" menu instead of inline pickers. */
  showActionsMenu?: boolean;
  /** Blur the poster (mild content advisory). */
  blurred?: boolean;
}

/** Thin amber progress bar overlay showing watched/total episode progress. */
function ProgressBar({ watched, max }: { watched: number; max: number }) {
  const { t } = useTranslation();
  return (
    <div
      className="absolute bottom-0 left-0 right-0 h-1 bg-muted-hover"
      role="progressbar"
      aria-label={t("titleCard.progress", { watched, count: max })}
      aria-valuenow={watched}
      aria-valuemin={0}
      aria-valuemax={max}
    >
      <div
        className="h-full bg-primary transition-all duration-300"
        style={{ width: `${(watched / max) * 100}%` }}
      />
    </div>
  );
}

/** "X/Y ep" count pill overlay. */
function EpCount({ watched, total }: { watched: number; total: number }) {
  const { t } = useTranslation();
  return (
    <span className="absolute bottom-2 left-2 bg-muted/90 text-foreground text-[11px] font-bold px-1.5 py-0.5 rounded-sm">
      {t("titleCard.epCount", { watched, total })}
    </span>
  );
}

function StatusBadge({
  colorClass,
  label,
  check = false,
}: {
  colorClass: string;
  label: string;
  check?: boolean;
}) {
  return (
    <span
      className={`absolute bottom-2 left-2 ${colorClass} text-foreground text-[11px] font-bold px-1.5 py-0.5 rounded-sm${check ? " flex items-center gap-0.5" : ""}`}
    >
      {check && (
        <svg
          className="w-3 h-3"
          fill="currentColor"
          viewBox="0 0 20 20"
          aria-hidden="true"
        >
          <path
            fillRule="evenodd"
            d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.857-9.809a.75.75 0 00-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 10-1.06 1.061l2.5 2.5a.75.75 0 001.137-.089l4-5.5z"
            clipRule="evenodd"
          />
        </svg>
      )}
      {label}
    </span>
  );
}

/** Progress bar or episode-count pill. Call-site conditions stay here so both overlays cannot diverge. */
function EpisodeCountOrProgress({
  title,
  effectiveStatus,
  showProgressBar,
}: {
  title: Title;
  effectiveStatus: string | null;
  showProgressBar?: boolean;
}) {
  const watched = title.watched_episodes_count ?? 0;

  if (effectiveStatus === "watching" && title.object_type === "SHOW") {
    const releasedOrTotal =
      title.released_episodes_count ?? title.total_episodes ?? 0;
    if (showProgressBar && releasedOrTotal > 0) {
      return (
        <ProgressBar
          watched={watched}
          max={title.released_episodes_count ?? title.total_episodes ?? 1}
        />
      );
    }
    return (
      <EpCount
        watched={watched}
        total={title.released_episodes_count ?? title.total_episodes ?? 0}
      />
    );
  }

  if (
    !effectiveStatus &&
    !title.is_watched &&
    title.object_type === "SHOW" &&
    title.total_episodes != null &&
    title.total_episodes > 0
  ) {
    const count = title.released_episodes_count ?? title.total_episodes;
    return showProgressBar ? (
      <ProgressBar watched={watched} max={count} />
    ) : (
      <EpCount watched={watched} total={count} />
    );
  }

  return null;
}

const TitleCard = memo(function TitleCard({
  title,
  onTrackToggle,
  showVisibilityToggle,
  onVisibilityToggle,
  hideTypeBadge,
  showProgressBar,
  showStatusPicker,
  showNotificationPicker,
  showTags,
  showProviderBadge,
  showRating,
  showActionsMenu,
  blurred,
}: Props) {
  const { t } = useTranslation();
  const [prevTitle, setPrevTitle] = useState(title);
  const [userStatus, setUserStatus] = useState(title.user_status ?? null);
  const [notifMode, setNotifMode] = useState(title.notification_mode ?? null);
  const [snoozeUntil, setSnoozeUntil] = useState<string | null | undefined>(
    title.snooze_until,
  );
  const [remindOnRelease, setRemindOnRelease] = useState<boolean>(
    title.remind_on_release ?? false,
  );
  const [tags, setTags] = useState<string[]>(title.tags ?? []);
  const [posterError, setPosterError] = useState(false);

  // Only changed server fields replace local edits; an unrelated refetch must
  // not reset a successful edit while its updated value is still in flight.
  if (title !== prevTitle) {
    setPrevTitle(title);
    const changedTitle = title.id !== prevTitle.id;
    if (changedTitle || title.user_status !== prevTitle.user_status) {
      setUserStatus(title.user_status ?? null);
    }
    if (
      changedTitle ||
      title.notification_mode !== prevTitle.notification_mode
    ) {
      setNotifMode(title.notification_mode ?? null);
    }
    if (changedTitle || title.snooze_until !== prevTitle.snooze_until) {
      setSnoozeUntil(title.snooze_until);
    }
    if (
      changedTitle ||
      title.remind_on_release !== prevTitle.remind_on_release
    ) {
      setRemindOnRelease(title.remind_on_release ?? false);
    }
    if (
      changedTitle ||
      JSON.stringify(title.tags ?? []) !== JSON.stringify(prevTitle.tags ?? [])
    ) {
      setTags(title.tags ?? []);
    }
    if (changedTitle) setPosterError(false);
  }

  const effectiveStatus = getEffectiveStatus({
    user_status: userStatus,
    show_status: title.show_status,
  });
  const isSnoozed = snoozeUntil != null && new Date(snoozeUntil) > new Date();
  const trackButton = (
    <TrackButton
      titleId={title.id}
      isTracked={title.is_tracked}
      onToggle={onTrackToggle}
      titleData={title}
    />
  );

  return (
    <article
      aria-label={title.title}
      className={`bg-card rounded-lg overflow-hidden hover:scale-[1.02] transition-transform duration-200 flex flex-col${effectiveStatus === "completed" ? " opacity-75" : ""}`}
    >
      {/* Poster — clickable, but the title link below is the card's one tab stop */}
      <div className="aspect-[2/3] bg-muted relative">
        <Link
          to={`/title/${title.id}`}
          tabIndex={-1}
          aria-hidden="true"
          className="block w-full h-full"
        >
          {title.poster_url && !posterError ? (
            <img
              src={title.poster_url}
              alt={title.title}
              className={`w-full h-full object-cover${blurred ? " blur-xl scale-110" : ""}`}
              loading="lazy"
              width={342}
              height={513}
              onError={() => setPosterError(true)}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-muted-foreground text-sm">
              {t("titleCard.noPoster")}
            </div>
          )}
        </Link>
        {blurred && (
          <div
            data-testid="advisory-blur"
            className="absolute inset-0 bg-background/50 flex items-center justify-center pointer-events-none"
          >
            <span className="text-[11px] font-bold uppercase tracking-wide text-scrim-foreground bg-scrim px-2 py-1 rounded-sm">
              {title.age_certification ?? t("titleCard.sensitive")}
            </span>
          </div>
        )}
        {showProviderBadge && title.offers?.[0]?.provider_name && (
          <span className="absolute top-2 left-2 bg-scrim backdrop-blur-sm text-scrim-foreground font-mono text-[11px] font-semibold px-2 py-0.5 rounded-sm">
            {title.offers[0].provider_name}
          </span>
        )}
        {!hideTypeBadge &&
          !showProviderBadge &&
          title.object_type === "SHOW" && (
            <span className="absolute top-2 left-2 bg-primary text-primary-foreground text-[11px] font-bold px-1.5 py-0.5 rounded-sm">
              {t("titleCard.tv")}
            </span>
          )}
        {effectiveStatus === "completed" && (
          <>
            <div
              className="absolute inset-0 bg-success/40 pointer-events-none"
              data-testid="completed-overlay"
            />
            <StatusBadge
              colorClass="bg-emerald-600"
              label={t("status.completed")}
              check
            />
          </>
        )}
        {effectiveStatus === "caught_up" && (
          <StatusBadge
            colorClass="bg-teal-600"
            label={t("tracked.sections.caughtUp")}
          />
        )}
        {effectiveStatus === "on_hold" && (
          <StatusBadge colorClass="bg-yellow-600" label={t("status.onHold")} />
        )}
        {effectiveStatus === "dropped" && (
          <StatusBadge colorClass="bg-red-700" label={t("status.dropped")} />
        )}
        {effectiveStatus === "plan_to_watch" && (
          <StatusBadge
            colorClass="bg-blue-600"
            label={t("status.planToWatch")}
          />
        )}
        <EpisodeCountOrProgress
          title={title}
          effectiveStatus={effectiveStatus}
          showProgressBar={showProgressBar}
        />
        {!effectiveStatus && title.is_watched && (
          <StatusBadge
            colorClass="bg-emerald-500"
            label={t("episodes.watched")}
            check
          />
        )}
        {/* Score and snoozed pills share the top-right corner, so stack them. */}
        {((title.imdb_score && !showVisibilityToggle && !showRating) ||
          (isSnoozed && (showNotificationPicker || showActionsMenu))) && (
          <div
            data-testid="poster-top-right"
            className="absolute top-2 right-2 flex flex-col items-end gap-1"
          >
            {title.imdb_score && !showVisibilityToggle && !showRating && (
              <span className="bg-yellow-500 text-primary-foreground text-[11px] font-bold px-1.5 py-0.5 rounded-sm">
                {title.imdb_score.toFixed(1)}
              </span>
            )}
            {isSnoozed && (showNotificationPicker || showActionsMenu) && (
              <span className="bg-info/90 text-foreground text-[11px] font-bold px-1.5 py-0.5 rounded-sm">
                {t("titleCard.snoozed")}
              </span>
            )}
          </div>
        )}
        {showRating && (title.imdb_score ?? title.tmdb_score) && (
          <span className="absolute bottom-2 right-2 bg-scrim backdrop-blur-sm text-primary font-mono text-[11px] font-bold px-1.5 py-0.5 rounded-sm">
            ★ {(title.imdb_score ?? title.tmdb_score)?.toFixed(1)}
          </span>
        )}
        {showVisibilityToggle && (
          <VisibilityButton
            titleId={title.id}
            isPublic={title.is_public ?? true}
            isTracked={title.is_tracked}
            onToggle={(isPublic) => onVisibilityToggle?.(title.id, isPublic)}
            variant="overlay"
          />
        )}
      </div>

      {/* Info */}
      <div className="p-3 flex-1 flex flex-col gap-2">
        <div className="select-text">
          <Link
            to={`/title/${title.id}`}
            data-title-link
            className="hover:text-primary-text transition-colors"
          >
            <h3 className="font-semibold text-sm leading-tight line-clamp-2">
              {title.title}
            </h3>
          </Link>
          {title.original_title && title.original_title !== title.title && (
            <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1 italic">
              {title.original_title}
            </p>
          )}
          <p className="text-xs text-muted-foreground mt-0.5">
            {title.release_year}
            {showRating && title.genres?.[0]
              ? ` \u00B7 ${title.genres[0]}`
              : title.runtime_minutes
                ? ` \u00B7 ${t("stats.time.minutes", { m: title.runtime_minutes })}`
                : ""}
          </p>
          {showActionsMenu && title.notes && (
            <p className="text-xs text-foreground-secondary mt-1 line-clamp-2 italic break-words">
              {title.notes}
            </p>
          )}
        </div>

        {/* Buttons — always anchored at bottom */}
        <div className="mt-auto flex flex-col gap-2">
          <WatchButtonGroup offers={title.offers} variant="dropdown" />
          {showActionsMenu && title.is_tracked ? (
            <div className="flex items-center gap-1">
              <div className="flex-1 min-w-0 flex flex-col">{trackButton}</div>
              <TrackedActionsMenu
                title={title}
                onChange={() => onTrackToggle?.()}
              />
            </div>
          ) : (
            trackButton
          )}
          {title.is_tracked &&
            !showActionsMenu &&
            (showProgressBar || showStatusPicker) && (
              <StatusPicker
                titleId={title.id}
                title={title.title}
                notes={title.notes}
                objectType={title.object_type}
                currentStatus={
                  userStatus as
                    | "plan_to_watch"
                    | "watching"
                    | "on_hold"
                    | "dropped"
                    | "completed"
                    | null
                }
                onStatusChange={(s) => setUserStatus(s)}
              />
            )}
          {title.is_tracked && !showActionsMenu && showNotificationPicker && (
            <NotificationModePicker
              titleId={title.id}
              currentMode={notifMode}
              onModeChange={(m) => setNotifMode(m)}
              snoozeUntil={snoozeUntil}
              remindOnRelease={remindOnRelease}
              releaseDate={title.release_date}
              onSnoozed={() => {
                // Refresh local snooze state — we don't know the new value until we refetch
                // For now, trigger the parent's onTrackToggle if available, otherwise do a soft refresh
                onTrackToggle?.();
              }}
              onRemindOnReleaseChange={(enabled) => setRemindOnRelease(enabled)}
            />
          )}
          {title.is_tracked && !showActionsMenu && showTags && (
            <TagList titleId={title.id} tags={tags} onTagsChange={setTags} />
          )}
        </div>
      </div>
    </article>
  );
});

export default TitleCard;
