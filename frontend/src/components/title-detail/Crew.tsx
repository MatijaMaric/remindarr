import { useTranslation } from "react-i18next";
import type { CrewMember } from "../../types";
import { Section } from "./Section";

export interface CrewProps {
  directors: CrewMember[];
  writers: CrewMember[];
}

/** TMDB lists a person once per job (Screenplay, Story…): show each name once. */
function uniqueNames(people: CrewMember[]): string {
  return [...new Map(people.map((p) => [p.id, p.name])).values()].join(", ");
}

export default function Crew({ directors, writers }: CrewProps) {
  const { t } = useTranslation();
  if (directors.length === 0 && writers.length === 0) return null;
  return (
    <Section title={t("episodes.crew")}>
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        {directors.length > 0 && (
          <div>
            <span className="text-muted-foreground">
              {t("episodes.directedBy")}{" "}
            </span>
            <span className="text-foreground">{uniqueNames(directors)}</span>
          </div>
        )}
        {writers.length > 0 && (
          <div>
            <span className="text-muted-foreground">
              {t("episodes.writtenBy")}{" "}
            </span>
            <span className="text-foreground">{uniqueNames(writers)}</span>
          </div>
        )}
      </div>
    </Section>
  );
}
