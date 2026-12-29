import { useState } from "react";
import { useTranslation } from "react-i18next";
import { logoUrl } from "../../lib/tmdb-images";

const NETWORK_DISPLAY_LIMIT = 5;

export function NetworkList({
  networks,
}: {
  networks: { id: number; name: string; logo_path: string | null }[];
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const hasMore = networks.length > NETWORK_DISPLAY_LIMIT;
  const visible = expanded
    ? networks
    : networks.slice(0, NETWORK_DISPLAY_LIMIT);
  return (
    <div className="flex flex-wrap items-center gap-3">
      {visible.map((n) => (
        <div key={n.id} className="flex items-center gap-1.5">
          {n.logo_path && (
            <img
              src={logoUrl(n.logo_path, "w92") ?? ""}
              alt={n.name}
              className="h-5 object-contain brightness-0 invert opacity-70"
              loading="lazy"
              width={92}
              height={20}
            />
          )}
          <span className="text-sm text-muted-foreground">{n.name}</span>
        </div>
      ))}
      {hasMore && (
        <button
          onClick={() => setExpanded(!expanded)}
          className="text-sm text-primary-text hover:text-primary-text transition-colors"
        >
          {expanded
            ? t("titleDetail.networksLess")
            : t("titleDetail.networksMore", {
                count: networks.length - NETWORK_DISPLAY_LIMIT,
              })}
        </button>
      )}
    </div>
  );
}
