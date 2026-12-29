import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

interface Props {
  airDate: string | null | undefined;
}

/**
 * Compute the human-readable countdown string for a given airDate.
 * Returns null when airDate is absent or more than 15 minutes in the past.
 */
function getCountdownText(
  airDate: string | null | undefined,
  t: TFunction,
): string | null {
  if (!airDate) return null;
  const diff = new Date(airDate).getTime() - Date.now();
  // Treat episodes that aired more than 15 minutes ago as "past"
  if (diff < -15 * 60 * 1000) return null;
  if (diff <= 0) return "airing";

  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
  const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
  const seconds = Math.floor((diff % (1000 * 60)) / 1000);

  const d = t("stats.time.days", { d: days });
  const hm = t("stats.time.hoursMinutes", { h: hours, m: minutes });
  const m = t("stats.time.minutes", { m: minutes });
  const s = t("stats.time.seconds", { s: seconds });
  if (days > 0) return `${d} ${hm}`;
  if (hours > 0) return `${hm} ${s}`;
  if (minutes > 0) return `${m} ${s}`;
  return s;
}

/**
 * Live-updating countdown badge. Shows "Xd Xh Xm" until the air date,
 * or "TBA" when the air date is null / already in the past (beyond 15 minutes).
 *
 * Uses a ticker state that increments every second to trigger re-renders,
 * then derives the display text from `airDate` at render time.
 */
export default function EpisodeCountdown({ airDate }: Props) {
  const { t } = useTranslation();
  // Ticker is incremented every second to force a re-render; the actual
  // countdown text is computed from airDate at render time (no stale state).
  const [_ticker, setTicker] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      setTicker((n) => n + 1);
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const text = getCountdownText(airDate, t);

  if (!text) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-muted/80 border border-border text-muted-foreground font-mono text-[11px] font-semibold select-none">
        TBA
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-primary-soft border border-primary-border text-primary-text font-mono text-[11px] font-semibold select-none">
      <span aria-hidden="true">⏱</span>
      {text}
    </span>
  );
}
