import i18n, { currentLanguage } from "../../i18n";
import { languageName } from "../../lib/languageName";
import type { SpokenLanguage } from "../../types";

/** Offer types in display order; labels live under `titleDetail.offers`. */
export const MONETIZATION_ORDER = [
  "FLATRATE",
  "FREE",
  "ADS",
  "RENT",
  "BUY",
] as const;

export type MonetizationType = (typeof MONETIZATION_ORDER)[number];

export interface FormatDateOptions {
  withTime?: boolean;
  nullLabel?: string;
  utcAssumed?: boolean;
}

export function formatDate(
  dateStr: string | null | undefined,
  opts: FormatDateOptions = {},
): string {
  const { withTime = false, nullLabel = "—", utcAssumed = false } = opts;
  if (!dateStr) return nullLabel;
  let normalized = dateStr.includes("T") ? dateStr : dateStr + "T00:00:00";
  if (utcAssumed && !/(Z|[+-]\d{2}:?\d{2})$/.test(normalized))
    normalized += "Z";
  const d = new Date(normalized);
  if (isNaN(d.getTime())) return nullLabel;
  const fmtOpts: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "short",
    day: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  };
  return withTime
    ? d.toLocaleString(undefined, fmtOpts)
    : d.toLocaleDateString(undefined, fmtOpts);
}

export function formatRuntime(minutes: number | null | undefined): string {
  if (!minutes) return "";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0
    ? i18n.t("stats.time.hoursMinutes", { h, m })
    : i18n.t("stats.time.minutes", { m });
}

/** TMDB sends country names in English only; name them in the UI language. */
export function formatCountries(
  countries: { iso_3166_1: string; name: string }[],
): string {
  // fallback "none": TMDB also uses historical codes Intl cannot name (XC).
  const names = new Intl.DisplayNames([currentLanguage()], {
    type: "region",
    fallback: "none",
  });
  return countries.map((c) => names.of(c.iso_3166_1) ?? c.name).join(", ");
}

/** Same for languages, falling back to TMDB's English name. */
export function formatLanguages(languages: SpokenLanguage[]): string {
  return languages
    .map((l) => languageName(l.iso_639_1, currentLanguage()) ?? l.english_name)
    .join(", ");
}

export function formatCurrency(value: number): string {
  if (!value) return "—";
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
}

export function isToday(dateStr: string | null | undefined): boolean {
  if (!dateStr) return false;
  const d = new Date(dateStr.includes("T") ? dateStr : dateStr + "T00:00:00");
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

/** Whether an air date (YYYY-MM-DD) is on or before today, compared in UTC. */
export function isReleased(airDate: string | null | undefined): boolean {
  if (!airDate) return false;
  return airDate <= new Date().toISOString().slice(0, 10);
}

/** Whether an air date (YYYY-MM-DD) equals today's UTC date. */
export function isAiringToday(airDate: string | null | undefined): boolean {
  return !!airDate && airDate === new Date().toISOString().slice(0, 10);
}

export function getCertification(
  results: { iso_3166_1: string; rating: string }[] | undefined,
  country: string,
): string | null {
  if (!results) return null;
  const match =
    results.find((r) => r.iso_3166_1 === country) ||
    results.find((r) => r.iso_3166_1 === "US");
  return match?.rating || null;
}
