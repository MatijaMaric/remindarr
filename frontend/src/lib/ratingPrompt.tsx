import type { QueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import * as api from "../api";
import RatingButtons from "../components/RatingButtons";
import { Button } from "../components/ui/button";

const DURATION_MS = 20_000;
const dismissedKey = (titleId: string) => `ratingPromptDismissed:${titleId}`;
const toastId = (titleId: string) => `rating-prompt-${titleId}`;

/** Titles whose prompt is wanted: being looked up, or on screen. */
const wanted = new Set<string>();

function wasDismissed(titleId: string): boolean {
  try {
    return localStorage.getItem(dismissedKey(titleId)) !== null;
  } catch {
    return false;
  }
}

function rememberDismissed(titleId: string) {
  try {
    localStorage.setItem(dismissedKey(titleId), "1");
  } catch {
    // Storage is unavailable: the next watch asks again.
  }
}

/** Take the prompt down without counting it as dismissed by the user. */
export function closeRatingPrompt(titleId: string) {
  wanted.delete(titleId);
  toast.dismiss(toastId(titleId));
}

/**
 * Ask for a rating after a movie was marked watched. Call it once the watch is
 * saved. Does nothing if the title is rated or the user dismissed this before.
 */
export async function promptForRating(
  qc: QueryClient,
  titleId: string,
  title: string,
) {
  if (wasDismissed(titleId)) return;
  wanted.add(titleId);
  const ratings = await qc
    .fetchQuery({
      queryKey: ["title-rating", titleId],
      queryFn: ({ signal }) => api.getTitleRating(titleId, signal),
    })
    // Without the current rating we could ask about a rated title; stay quiet.
    .catch(() => null);
  if (!ratings || ratings.user_rating) wanted.delete(titleId);
  // Also false when the movie was unwatched during the lookup.
  if (!wanted.has(titleId)) return;

  toast(<RatingPrompt titleId={titleId} title={title} />, {
    id: toastId(titleId),
    duration: DURATION_MS,
    onAutoClose: () => wanted.delete(titleId),
    // Runs for swipes and "Not now", but also for closeRatingPrompt().
    onDismiss: () => {
      if (wanted.delete(titleId)) rememberDismissed(titleId);
    },
  });
}

function RatingPrompt({ titleId, title }: { titleId: string; title: string }) {
  const { t } = useTranslation();
  const question = t("titleDetail.ratePrompt.question", { title });
  return (
    <div role="group" aria-label={question} className="space-y-2">
      <p>{question}</p>
      <RatingButtons
        titleId={titleId}
        onRated={() => closeRatingPrompt(titleId)}
      />
      <div className="flex justify-end">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => toast.dismiss(toastId(titleId))}
        >
          {t("titleDetail.ratePrompt.dismiss")}
        </Button>
      </div>
    </div>
  );
}
