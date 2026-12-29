import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import * as api from "../../api";
import ScrollableRow from "../ScrollableRow";
import { TitleCardSkeleton } from "../SkeletonComponents";
import { Section } from "./Section";
import SectionErrorBoundary from "../SectionErrorBoundary";

interface SuggestionsRowProps {
  titleId: string;
  type: "movie" | "show";
}

function SuggestionsRowInner({ titleId, type }: SuggestionsRowProps) {
  const { t } = useTranslation();

  const { data, isLoading } = useQuery({
    queryKey: ["title-suggestions", type, titleId],
    queryFn: ({ signal }) => api.getTitleSuggestions(type, titleId, 1, signal),
  });

  const titles = data?.titles.slice(0, 20) ?? [];

  if (!isLoading && titles.length === 0) return null;

  return (
    <Section title={t("suggestions.alsoLike")}>
      {isLoading ? (
        <div className="flex gap-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="w-28 flex-shrink-0">
              <TitleCardSkeleton />
            </div>
          ))}
        </div>
      ) : (
        <ScrollableRow className="gap-3 pb-1">
          {titles.map((title) => (
            <Link
              key={title.id}
              to={`/title/${title.id}`}
              className="w-28 flex-shrink-0 group"
            >
              <div className="aspect-[2/3] rounded-md overflow-hidden bg-muted">
                {title.posterUrl ? (
                  <img
                    src={title.posterUrl}
                    alt={title.title}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                    loading="lazy"
                    width={112}
                    height={168}
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-muted-foreground text-xs">
                    {t("titleDetail.noImage")}
                  </div>
                )}
              </div>
              <p className="text-xs text-foreground-secondary mt-1.5 line-clamp-2 group-hover:text-primary-text transition-colors">
                {title.title}
              </p>
              {title.releaseYear && (
                <p className="font-mono text-[11px] text-muted-foreground">
                  {title.releaseYear}
                </p>
              )}
            </Link>
          ))}
        </ScrollableRow>
      )}
    </Section>
  );
}

export default function SuggestionsRow(props: SuggestionsRowProps) {
  return (
    <SectionErrorBoundary label="suggestions">
      <SuggestionsRowInner {...props} />
    </SectionErrorBoundary>
  );
}
