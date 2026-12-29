import { useTranslation } from "react-i18next";
import type { ReleaseDatesResult } from "../../types";
import { Card } from "@/components/ui/card";
import { Section } from "./Section";
import { formatDate } from "./utils";

export interface ReleaseDatesProps {
  releaseDates: ReleaseDatesResult | undefined;
}

export default function ReleaseDates({ releaseDates }: ReleaseDatesProps) {
  const { t } = useTranslation();
  if (!releaseDates || releaseDates.release_dates.length === 0) return null;
  return (
    <Section
      title={t("titleDetail.releaseDates.title", {
        country: releaseDates.iso_3166_1,
      })}
    >
      <Card padding="none" className="overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border">
              <th className="text-left py-2 px-4 text-muted-foreground font-medium">
                {t("titleDetail.releaseDates.type")}
              </th>
              <th className="text-left py-2 px-4 text-muted-foreground font-medium">
                {t("titleDetail.releaseDates.date")}
              </th>
              <th className="text-left py-2 px-4 text-muted-foreground font-medium">
                {t("titleDetail.releaseDates.certification")}
              </th>
              <th className="text-left py-2 px-4 text-muted-foreground font-medium">
                {t("titleDetail.releaseDates.note")}
              </th>
            </tr>
          </thead>
          <tbody>
            {releaseDates.release_dates.map((rd) => (
              <tr
                key={`${rd.release_date}-${rd.type}`}
                className="border-b border-border last:border-0"
              >
                <td className="py-2 px-4 text-foreground-secondary">
                  {t(
                    `titleDetail.releaseDates.types.${rd.type}`,
                    String(rd.type),
                  )}
                </td>
                <td className="py-2 px-4 text-foreground-secondary">
                  {formatDate(rd.release_date)}
                </td>
                <td className="py-2 px-4">
                  {rd.certification && (
                    <span className="border border-border px-1.5 py-0.5 rounded-sm text-xs text-foreground-secondary">
                      {rd.certification}
                    </span>
                  )}
                </td>
                <td className="py-2 px-4 text-muted-foreground text-xs">
                  {rd.note}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </Section>
  );
}
