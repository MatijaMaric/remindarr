import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ShowDetailsResponse, Title } from "../../types";
import { useIsMobile } from "../../hooks/useIsMobile";
import TrackButton from "../TrackButton";
import PinButton from "../PinButton";
import VisibilityButton from "../VisibilityButton";
import WatchButtonGroup from "../WatchButtonGroup";
import { getUniqueProviders } from "../EpisodeComponents";
import EpisodeCountdown from "../EpisodeCountdown";
import { Chip, Kicker } from "../design";
import { NetworkList } from "./NetworkList";
import { RatingBadge } from "./RatingBadge";
import {
  backdropUrl as mkBackdropUrl,
  posterUrl as mkPosterUrl,
} from "../../lib/tmdb-images";
import { formatRuntime, getCertification } from "./utils";
import { formatEta } from "../../pages/StatsPage";
import TrailerEmbed, { hasTrailer } from "./TrailerEmbed";

export interface ShowHeroProps {
  title: Title;
  tmdb: ShowDetailsResponse["tmdb"];
  country: string;
}

export default function ShowHero({ title, tmdb, country }: ShowHeroProps) {
  const { t } = useTranslation();
  const [showTrailer, setShowTrailer] = useState(false);
  const isMobile = useIsMobile();
  const videos = tmdb?.videos?.results ?? [];
  const trailerAvailable = hasTrailer(videos);
  const genres = tmdb?.genres?.map((g) => g.name) || title.genres;
  const certification =
    getCertification(tmdb?.content_ratings?.results, country) ||
    title.age_certification;
  const backdropUrl = mkBackdropUrl(tmdb?.backdrop_path, "w1280") ?? null;
  const posterUrl = mkPosterUrl(tmdb?.poster_path, "w500") ?? title.poster_url;
  const playableOffers = getUniqueProviders(title.offers);
  const displayTitle = tmdb?.name || title.title;
  const originalTitle = tmdb?.original_name || title.original_title;

  const visibilityButton = (
    <VisibilityButton
      titleId={title.id}
      isPublic={title.is_public ?? true}
      isTracked={title.is_tracked}
    />
  );
  const trailerButton = trailerAvailable && (
    <button
      type="button"
      aria-expanded={showTrailer}
      onClick={() => setShowTrailer((prev) => !prev)}
      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium bg-fill-subtle hover:bg-accent border border-border text-foreground-secondary transition-colors"
    >
      <svg
        className="w-4 h-4"
        viewBox="0 0 16 16"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M3 3.5A1.5 1.5 0 0 1 4.5 2h7A1.5 1.5 0 0 1 13 3.5v9A1.5 1.5 0 0 1 11.5 14h-7A1.5 1.5 0 0 1 3 12.5v-9ZM6 5.5v5l4.5-2.5L6 5.5Z" />
      </svg>
      {showTrailer
        ? t("titleDetail.trailer.hide")
        : t("titleDetail.trailer.watch")}
    </button>
  );

  if (isMobile) {
    return (
      <>
        {/* Flowing content can grow for long titles and enlarged text. */}
        <div
          className="dark-section relative -mx-4 -mt-6 overflow-hidden flex items-end bg-[#09090b]"
          style={{ minHeight: "min(55svh, 460px)" }}
        >
          {backdropUrl ? (
            <img
              src={backdropUrl}
              alt=""
              className="absolute inset-0 w-full h-full object-cover object-top"
            />
          ) : (
            <div className="absolute inset-0 bg-gradient-to-b from-muted to-background" />
          )}
          <div
            className="absolute inset-0"
            style={{
              background:
                "linear-gradient(180deg, rgba(9,9,11,0.3), #09090b 90%)",
            }}
          />
          {/* Bottom-anchored poster + title row */}
          <div className="relative w-full flex items-end gap-3 px-4 pb-5 pt-10 bg-gradient-to-t from-[#09090b] via-[#09090b]/90 to-transparent">
            <div className="w-[24%] max-w-[108px] shrink-0">
              {posterUrl ? (
                <img
                  src={posterUrl}
                  alt={title.title}
                  className="w-full rounded-lg shadow-2xl"
                  width={500}
                  height={750}
                  loading="eager"
                />
              ) : (
                <div className="aspect-[2/3] bg-muted rounded-lg" />
              )}
            </div>
            <div className="flex-1 min-w-0 pb-1">
              <div className="text-xs text-foreground-secondary font-medium mb-1">
                <span className="uppercase">{t("calendar.show")}</span> ·{" "}
                {title.release_year ?? tmdb?.first_air_date?.slice(0, 4) ?? ""}
                {title.offers[0]?.provider_name
                  ? ` · ${title.offers[0].provider_name}`
                  : ""}
              </div>
              <h1 className="text-[1.625rem] leading-tight font-bold text-foreground break-words">
                {displayTitle}
              </h1>
              <div className="flex flex-wrap gap-1.5 mt-2">
                {genres.slice(0, 3).map((g) => (
                  <span
                    key={g}
                    className="bg-accent border border-border text-foreground-secondary text-[11px] px-2 py-0.5 rounded-full"
                  >
                    {g}
                  </span>
                ))}
                {title.imdb_score && (
                  <span className="bg-primary-soft border border-primary-border text-primary-text text-[11px] px-2 py-0.5 rounded-full">
                    ★ {title.imdb_score.toFixed(1)}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
        {/* Mobile CTA row */}
        <div className="flex flex-wrap gap-2 -mt-2">
          <div className="flex-1 min-w-[180px]">
            {playableOffers.length > 0 ? (
              <WatchButtonGroup offers={playableOffers} size="lg" fullWidth />
            ) : (
              <div className="flex items-center justify-center gap-2 bg-accent border border-border text-muted-foreground px-4 py-3 rounded-lg text-[14px] font-bold">
                {t("watchAction.noStream")}
              </div>
            )}
          </div>
          <TrackButton
            titleId={title.id}
            isTracked={title.is_tracked}
            titleData={title}
          />
          <PinButton titleId={title.id} isPinned={title.is_pinned} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {visibilityButton}
          {trailerButton}
        </div>
        {showTrailer && trailerAvailable && <TrailerEmbed videos={videos} />}
        {title.is_tracked && title.eta_days != null && (
          <div className="text-xs text-muted-foreground text-center">
            {t("titleDetail.finishIn", { eta: formatEta(title.eta_days) })}
          </div>
        )}
        {title.next_episode_air_date && (
          <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <span>{t("titleDetail.nextEpisode")}</span>
            <EpisodeCountdown airDate={title.next_episode_air_date} />
          </div>
        )}
      </>
    );
  }

  return (
    <div
      className="relative -mx-4 -mt-6 px-4 pt-6 pb-8 sm:px-8 sm:pt-10 sm:pb-10 lg:px-16 lg:pt-14 lg:pb-12 dark-section bg-[#030712]"
      style={
        backdropUrl
          ? {
              backgroundImage: `linear-gradient(to bottom, rgba(3,7,18,0.6), rgba(3,7,18,1)), url(${backdropUrl})`,
              backgroundSize: "cover",
              backgroundPosition: "center top",
            }
          : undefined
      }
    >
      {showTrailer && trailerAvailable && (
        <div className="mb-6 sm:mb-8 lg:mb-10 max-w-[1100px] mx-auto">
          <TrailerEmbed videos={videos} />
        </div>
      )}
      <div className="flex flex-col sm:flex-row gap-6 sm:gap-8 lg:gap-10 items-end">
        <div className="w-48 sm:w-56 lg:w-60 shrink-0 mx-auto sm:mx-0">
          {posterUrl ? (
            <img
              src={posterUrl}
              alt={title.title}
              className="w-full rounded-lg shadow-[0_24px_70px_rgba(0,0,0,0.7)] border border-border"
              width={500}
              height={750}
              loading="eager"
            />
          ) : (
            <div className="aspect-[2/3] bg-muted rounded-lg flex items-center justify-center text-muted-foreground border border-border">
              {t("titleCard.noPoster")}
            </div>
          )}
        </div>

        <div className="flex-1 space-y-3 max-w-[820px]">
          <div>
            {tmdb?.tagline && (
              <p className="text-sm text-primary-text italic mb-1 select-text">
                {tmdb.tagline}
              </p>
            )}
            <Kicker className="mb-2">
              {t("titleDetail.tvShow")}
              {title.offers[0]?.provider_name
                ? ` · ${title.offers[0].provider_name}`
                : ""}
            </Kicker>
            <h1 className="text-[30px] sm:text-[56px] lg:text-[64px] leading-none tracking-[-0.035em] font-extrabold text-foreground select-text">
              {displayTitle}
            </h1>
            {originalTitle && originalTitle !== displayTitle && (
              <p className="text-sm text-muted-foreground mt-1 select-text">
                {originalTitle}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span className="bg-primary text-primary-foreground text-xs font-bold px-1.5 py-0.5 rounded-sm">
              {t("titleCard.tv")}
            </span>
            {tmdb?.first_air_date && (
              <span>{tmdb.first_air_date.slice(0, 4)}</span>
            )}
            {tmdb?.last_air_date &&
              tmdb.first_air_date?.slice(0, 4) !==
                tmdb.last_air_date.slice(0, 4) && (
                <span>– {tmdb.last_air_date.slice(0, 4)}</span>
              )}
            {tmdb?.episode_run_time?.[0] && (
              <>
                <span className="text-muted-foreground">·</span>
                <span>
                  {t("titleDetail.runtimePerEpisode", {
                    runtime: formatRuntime(tmdb.episode_run_time[0]),
                  })}
                </span>
              </>
            )}
            {certification && (
              <>
                <span className="text-muted-foreground">·</span>
                <span className="border border-border px-1.5 py-0.5 rounded-sm text-xs">
                  {certification}
                </span>
              </>
            )}
            {tmdb?.status && (
              <>
                <span className="text-muted-foreground">·</span>
                <span>
                  {t(`titleDetail.status.${tmdb.status}`, tmdb.status)}
                </span>
              </>
            )}
            {tmdb && (
              <>
                <span className="text-muted-foreground">·</span>
                <span>
                  {t("titleDetail.seasonCount", {
                    count: tmdb.number_of_seasons,
                  })}
                </span>
                <span className="text-muted-foreground">·</span>
                <span>
                  {t("season.episodeCount", { count: tmdb.number_of_episodes })}
                </span>
              </>
            )}
          </div>

          {genres.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {genres.map((g) => (
                <Chip key={g} variant="default">
                  {g}
                </Chip>
              ))}
            </div>
          )}

          {/* Networks */}
          {tmdb?.networks && tmdb.networks.length > 0 && (
            <NetworkList networks={tmdb.networks} />
          )}

          <div className="flex items-center gap-6 pt-2">
            <RatingBadge label="IMDb" score={title.imdb_score} />
            <RatingBadge
              label="TMDB"
              score={tmdb?.vote_average ?? title.tmdb_score}
            />
          </div>

          <div className="pt-2 flex flex-wrap items-center gap-2">
            <TrackButton
              titleId={title.id}
              isTracked={title.is_tracked}
              titleData={title}
            />
            <PinButton titleId={title.id} isPinned={title.is_pinned} />
            {visibilityButton}
            <WatchButtonGroup
              offers={title.offers}
              variant="inline"
              maxVisible={3}
            />
            {trailerButton}
          </div>
          {title.is_tracked && title.eta_days != null && (
            <div className="text-xs text-muted-foreground">
              {t("titleDetail.finishIn", { eta: formatEta(title.eta_days) })}
            </div>
          )}
          {title.next_episode_air_date && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>{t("titleDetail.nextEpisode")}</span>
              <EpisodeCountdown airDate={title.next_episode_air_date} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
