import { useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertDialog,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogClose,
} from "../ui/alert-dialog";
import { SButton } from "./kit";

/** An SButton that asks before acting. */
export function ConfirmButton({
  title,
  description,
  confirmLabel,
  onConfirm,
  ...button
}: Omit<ComponentProps<typeof SButton>, "onClick" | "type"> & {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  function handleConfirm() {
    // The popup stays clickable while it animates out; ignore a second click.
    if (!open) return;
    setOpen(false);
    onConfirm();
  }

  return (
    <>
      <SButton {...button} onClick={() => setOpen(true)} />
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <AlertDialogClose className="inline-flex items-center justify-center rounded-sm px-3 py-1.5 text-xs font-medium bg-muted text-muted-foreground hover:bg-muted-hover cursor-pointer transition-colors">
              {t("common.cancel")}
            </AlertDialogClose>
            <SButton small danger onClick={handleConfirm}>
              {confirmLabel}
            </SButton>
          </div>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
