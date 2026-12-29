import { useTranslation } from "react-i18next";

/** A failed load with a way out. Works as a page body or an inline notice. */
export default function QueryError({
  message,
  onRetry,
}: {
  message?: string;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 bg-destructive-soft border border-destructive/40 text-destructive px-4 py-2 rounded-md text-sm"
    >
      <span>{message ?? t("common.error")}</span>
      <button
        type="button"
        onClick={onRetry}
        className="min-h-8 font-semibold underline underline-offset-2 cursor-pointer"
      >
        {t("common.retry")}
      </button>
    </div>
  );
}
