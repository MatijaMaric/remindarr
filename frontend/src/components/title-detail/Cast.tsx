import { useTranslation } from "react-i18next";
import type { CastMember } from "../../types";
import PersonCard from "../PersonCard";
import ScrollableRow from "../ScrollableRow";
import { Section } from "./Section";

export interface CastProps {
  cast: CastMember[];
}

export default function Cast({ cast }: CastProps) {
  const { t } = useTranslation();
  if (cast.length === 0) return null;
  return (
    <Section title={t("episodes.cast")}>
      <ScrollableRow
        className="gap-4 pb-2"
        focusable
        ariaLabel={t("episodes.cast")}
      >
        {cast.map((c) => (
          <PersonCard
            key={c.id}
            id={c.id}
            name={c.name}
            role={c.character}
            profilePath={c.profile_path}
          />
        ))}
      </ScrollableRow>
    </Section>
  );
}
