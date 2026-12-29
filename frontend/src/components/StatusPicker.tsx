import { useState } from "react";
import { Menu } from "@base-ui/react/menu";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as api from "../api";
import { closeDropNotePrompt, promptForDropNote } from "../lib/dropNotePrompt";
import { closeRatingPrompt, promptForRating } from "../lib/ratingPrompt";

type UserStatus =
  | "plan_to_watch"
  | "watching"
  | "on_hold"
  | "dropped"
  | "completed";

interface Props {
  titleId: string;
  title: string;
  /** Existing note, prefilled when the show is dropped. */
  notes: string | null | undefined;
  objectType: "MOVIE" | "SHOW";
  currentStatus: UserStatus | null | undefined;
  onStatusChange: (status: UserStatus | null) => void;
}

interface StatusOption {
  value: UserStatus | null;
  labelKey: string;
  color: string;
}

const SHOW_OPTIONS: StatusOption[] = [
  { value: null, labelKey: "status.auto", color: "text-muted-foreground" },
  {
    value: "watching",
    labelKey: "status.watching",
    color: "text-primary-text",
  },
  {
    value: "plan_to_watch",
    labelKey: "status.planToWatch",
    color: "text-info",
  },
  { value: "on_hold", labelKey: "status.onHold", color: "text-yellow-400" },
  { value: "dropped", labelKey: "status.dropped", color: "text-destructive" },
  {
    value: "completed",
    labelKey: "status.completed",
    color: "text-success",
  },
];

const MOVIE_OPTIONS: StatusOption[] = [
  { value: null, labelKey: "status.auto", color: "text-muted-foreground" },
  {
    value: "plan_to_watch",
    labelKey: "status.planToWatch",
    color: "text-info",
  },
  {
    value: "completed",
    labelKey: "status.completed",
    color: "text-success",
  },
];

export default function StatusPicker({
  titleId,
  title,
  notes,
  objectType,
  currentStatus,
  onStatusChange,
}: Props) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  const qc = useQueryClient();

  const options = objectType === "SHOW" ? SHOW_OPTIONS : MOVIE_OPTIONS;
  const activeOption =
    options.find((o) => o.value === (currentStatus ?? null)) ?? options[0];

  const statusMutation = useMutation({
    mutationFn: (status: UserStatus | null) =>
      api.updateTrackedStatus(titleId, status),
    onSuccess: (_data, status) => {
      onStatusChange(status);
      if (status === "dropped") promptForDropNote(titleId, title, notes);
      else closeDropNotePrompt(titleId);
      // The server marks a movie watched when it is completed, and unwatched
      // for every other status.
      if (objectType === "MOVIE" && status === "completed")
        void promptForRating(qc, titleId, title);
      else closeRatingPrompt(titleId);
    },
    onError: () => toast.error("Failed to update status"),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["tracked"] }),
  });

  return (
    <Menu.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen || !statusMutation.isPending) setOpen(nextOpen);
      }}
    >
      <Menu.Trigger
        aria-expanded={open}
        aria-disabled={statusMutation.isPending}
        aria-busy={statusMutation.isPending}
        className={`w-full text-left text-xs min-h-10 px-2 py-1 rounded-sm bg-muted hover:bg-muted-hover transition-colors flex items-center gap-1.5 ${activeOption.color}`}
      >
        <span className="flex-1 truncate">{t(activeOption.labelKey)}</span>
        <svg
          className="w-3 h-3 flex-shrink-0 text-muted-foreground"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M19 9l-7 7-7-7"
          />
        </svg>
      </Menu.Trigger>

      <Menu.Portal>
        <Menu.Positioner
          side="top"
          align="start"
          sideOffset={4}
          className="z-50"
        >
          <Menu.Popup className="min-w-[140px] bg-muted border border-border rounded-md shadow-xl overflow-hidden">
            <Menu.RadioGroup value={currentStatus ?? "auto"}>
              {options.map((opt) => (
                <Menu.RadioItem
                  key={String(opt.value)}
                  value={opt.value ?? "auto"}
                  closeOnClick
                  onClick={() => statusMutation.mutate(opt.value)}
                  className={`w-full text-left text-xs px-3 py-2 outline-none data-[highlighted]:bg-muted-hover transition-colors ${opt.color} ${opt.value === (currentStatus ?? null) ? "bg-muted-hover" : ""}`}
                >
                  {t(opt.labelKey)}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
