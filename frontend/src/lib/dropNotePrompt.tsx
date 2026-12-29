import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import * as api from "../api";
import { Button } from "../components/ui/button";
import { invalidateLibrary } from "./invalidateLibrary";

/** Server limit, see notesSchema in server/routes/track.ts. */
const MAX_NOTE_LENGTH = 500;
const toastId = (titleId: string) => `drop-note-${titleId}`;

export function closeDropNotePrompt(titleId: string) {
  toast.dismiss(toastId(titleId));
}

/** Offer an optional note after a show was dropped. The drop is saved already. */
export function promptForDropNote(
  titleId: string,
  title: string,
  notes: string | null | undefined,
) {
  toast(
    <DropNotePrompt titleId={titleId} title={title} initial={notes ?? ""} />,
    {
      id: toastId(titleId),
      // Never time out or swipe away while someone is typing.
      duration: Infinity,
      dismissible: false,
    },
  );
}

function DropNotePrompt({
  titleId,
  title,
  initial,
}: {
  titleId: string;
  title: string;
  initial: string;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const inputId = useId();
  const [note, setNote] = useState(initial);

  const saveMutation = useMutation({
    mutationFn: () => api.updateTrackedNotes(titleId, note.trim() || null),
    onSuccess: () => {
      closeDropNotePrompt(titleId);
      void invalidateLibrary(qc);
    },
    onError: () => toast.error(t("tracked.dropNote.error")),
  });

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!saveMutation.isPending) saveMutation.mutate();
      }}
    >
      <label htmlFor={inputId} className="block">
        {t("tracked.dropNote.question", { title })}
      </label>
      <input
        id={inputId}
        type="text"
        value={note}
        maxLength={MAX_NOTE_LENGTH}
        placeholder={t("tracked.dropNote.placeholder")}
        onChange={(e) => setNote(e.target.value)}
        className="w-full min-h-10 rounded-sm border border-border bg-muted px-3 text-sm font-normal text-foreground"
      />
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => closeDropNotePrompt(titleId)}
        >
          {t("tracked.dropNote.skip")}
        </Button>
        <Button type="submit" size="sm" disabled={saveMutation.isPending}>
          {t("common.save")}
        </Button>
      </div>
    </form>
  );
}
