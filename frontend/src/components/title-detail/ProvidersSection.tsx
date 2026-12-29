import { useTranslation } from "react-i18next";
import type { OwnedFormat, Title, WatchProviderCountry } from "../../types";
import {
  PLEX_PROVIDER_ID,
  getPlexPlatform,
  plexDeepLink,
} from "../WatchButton";
import { getProviderColor } from "../../data/providerColors";
import { Section } from "./Section";
import StreamingRegion from "../StreamingRegion";
import { logoUrl } from "../../lib/tmdb-images";
import { MONETIZATION_ORDER, type MonetizationType } from "./utils";
import OwnedMediaRow from "./OwnedMediaRow";

function OfferChip({ offer }: { offer: Title["offers"][number] }) {
  const color = getProviderColor(offer.provider_id);
  const isPlex = offer.provider_id === PLEX_PROVIDER_ID;
  const platform = isPlex ? getPlexPlatform() : "desktop";
  const useMobileDeepLink = platform === "ios" || platform === "android";
  const url = useMobileDeepLink ? plexDeepLink(offer.url, platform) : offer.url;
  return (
    <a
      href={url}
      target={useMobileDeepLink ? undefined : "_blank"}
      rel="noopener noreferrer"
      className="inline-flex items-center gap-2 rounded-md px-2.5 py-1.5 hover:opacity-90 transition-opacity"
      style={{
        backgroundColor: `${color.bg}20`,
        borderLeft: `3px solid ${color.bg}`,
      }}
      title={offer.provider_name}
    >
      <img
        src={offer.provider_icon_url}
        alt={offer.provider_name}
        className="w-6 h-6 rounded-sm"
        loading="lazy"
      />
      <span className="text-sm text-foreground-secondary">
        {offer.provider_name}
      </span>
    </a>
  );
}

function TmdbProviderChip({
  provider,
  watchLink,
}: {
  provider: { logo_path: string; provider_name: string; provider_id: number };
  watchLink?: string;
}) {
  const color = getProviderColor(provider.provider_id);
  const chip = (
    <div
      className="inline-flex items-center gap-2 rounded-md px-2.5 py-1.5"
      style={{
        backgroundColor: `${color.bg}20`,
        borderLeft: `3px solid ${color.bg}`,
      }}
    >
      <img
        src={logoUrl(provider.logo_path, "w45") ?? ""}
        alt={provider.provider_name}
        className="w-6 h-6 rounded-sm"
        loading="lazy"
        width={45}
        height={45}
      />
      <span className="text-sm text-foreground-secondary">
        {provider.provider_name}
      </span>
    </div>
  );
  if (watchLink) {
    return (
      <a
        href={watchLink}
        target="_blank"
        rel="noopener noreferrer"
        className="hover:opacity-90 transition-opacity"
      >
        {chip}
      </a>
    );
  }
  return chip;
}

function ProviderRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3.5">
      <div className="w-[70px] shrink-0 pt-1.5 text-sm text-muted-foreground">
        {label}
      </div>
      <div className="flex flex-wrap gap-2 items-center min-h-8">
        {children}
      </div>
    </div>
  );
}

export function groupOffersByType(offers: Title["offers"]) {
  const groups: { type: string; offers: Title["offers"] }[] = [];
  for (const type of MONETIZATION_ORDER) {
    const deduped = new Map<number, Title["offers"][0]>();
    for (const o of offers) {
      if (o.monetization_type === type && !deduped.has(o.provider_id)) {
        deduped.set(o.provider_id, o);
      }
    }
    if (deduped.size > 0) {
      groups.push({ type, offers: Array.from(deduped.values()) });
    }
  }
  return groups;
}

export interface ProvidersSectionProps {
  country?: string;
  offers: Title["offers"];
  watchProviders: WatchProviderCountry | undefined;
  watchLink: string | undefined;
  /** Pass for a signed-in user to show the editable "Owned" row. */
  owned?: { titleId: string; formats: OwnedFormat[] };
}

export default function ProvidersSection({
  offers,
  watchProviders,
  watchLink,
  owned,
  country,
}: ProvidersSectionProps) {
  const { t } = useTranslation();
  const offerGroups = groupOffersByType(offers);
  const hasOffers = offerGroups.length > 0;
  const hasProviders = !!watchProviders;
  if (!hasOffers && !hasProviders && !owned) return null;

  const providerMap: Record<
    MonetizationType,
    "flatrate" | "free" | "ads" | "rent" | "buy"
  > = {
    FLATRATE: "flatrate",
    FREE: "free",
    ADS: "ads",
    RENT: "rent",
    BUY: "buy",
  };

  return (
    <Section title={t("titleDetail.whereToWatch")}>
      <StreamingRegion country={country} />
      <div className="flex flex-col gap-3 max-w-4xl">
        {owned && (
          <OwnedMediaRow titleId={owned.titleId} formats={owned.formats} />
        )}
        {(hasOffers || hasProviders) &&
          MONETIZATION_ORDER.map((type) => {
            const groupOffers = hasOffers
              ? (offerGroups.find((g) => g.type === type)?.offers ?? [])
              : [];
            const tmdbKey = providerMap[type];
            const tmdbProviders =
              !hasOffers && hasProviders && watchProviders
                ? (watchProviders[tmdbKey] ?? [])
                : [];
            // Rows with nothing to offer are hidden rather than listed as empty.
            if (groupOffers.length === 0 && tmdbProviders.length === 0)
              return null;
            return (
              <ProviderRow key={type} label={t(`titleDetail.offers.${type}`)}>
                {groupOffers.map((offer) => (
                  <OfferChip key={offer.id} offer={offer} />
                ))}
                {tmdbProviders.map((p) => (
                  <TmdbProviderChip
                    key={p.provider_id}
                    provider={p}
                    watchLink={watchLink}
                  />
                ))}
              </ProviderRow>
            );
          })}
      </div>
    </Section>
  );
}
