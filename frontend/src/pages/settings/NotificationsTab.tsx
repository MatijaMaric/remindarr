import { useState, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import * as api from "../../api";
import type { Notifier } from "../../api";
import type { UserSettings } from "../../types";
import {
  isPushSupported,
  subscribeToPush,
  unsubscribeFromPush,
  getExistingSubscription,
} from "../../lib/push";
import {
  SCard,
  SFormRow,
  SSwitch,
  SRadioCard,
  SStatusPill,
  SDivider,
  SKeyValue,
  SButton,
  SInput,
  SLabel,
  SMessage,
} from "../../components/settings/kit";
import { ConfirmButton } from "../../components/settings/ConfirmButton";
import { currentLanguage } from "../../i18n";
import { cn } from "@/lib/utils";

const TIMEZONE_OPTIONS = (() => {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return [
      "UTC",
      "America/New_York",
      "America/Chicago",
      "America/Denver",
      "America/Los_Angeles",
      "Europe/London",
      "Europe/Berlin",
      "Europe/Zagreb",
      "Asia/Tokyo",
    ];
  }
})();

const USER_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

const PROVIDER_META: Record<
  string,
  { label: string; icon: string; color: string }
> = {
  discord: { label: "Discord", icon: "D", color: "oklch(0.6 0.18 275)" },
  telegram: { label: "Telegram", icon: "T", color: "oklch(0.72 0.13 225)" },
  ntfy: { label: "ntfy", icon: "◉", color: "oklch(0.72 0.17 25)" },
  gotify: { label: "Gotify", icon: "G", color: "oklch(0.72 0.15 85)" },
  webhook: { label: "Webhook", icon: "W", color: "oklch(0.7 0.06 200)" },
  apprise: { label: "Apprise", icon: "A", color: "oklch(0.7 0.14 155)" },
};

/** Weekday name in the UI language; 0 = Sunday, as stored by the API. */
function weekdayName(day: number, weekday: "long" | "short"): string {
  // 2023-01-01 was a Sunday.
  return new Intl.DateTimeFormat(currentLanguage(), {
    weekday,
    timeZone: "UTC",
  }).format(Date.UTC(2023, 0, 1 + day));
}

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

function providerMeta(id: string) {
  return (
    PROVIDER_META[id] ?? {
      label: id.charAt(0).toUpperCase() + id.slice(1),
      icon: id.charAt(0).toUpperCase(),
      color: "oklch(0.7 0.06 200)",
    }
  );
}

function PushNotificationsSection() {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [enabling, setEnabling] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [pushNotifier, setPushNotifier] = useState<Notifier | null>(null);
  const [hasSubscription, setHasSubscription] = useState(false);
  const [permissionState, setPermissionState] = useState(
    Notification.permission,
  );
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [testing, setTesting] = useState(false);

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const [{ notifiers }, subscription] = await Promise.all([
          api.getNotifiers(signal),
          getExistingSubscription(),
        ]);
        if (signal?.aborted) return;
        const webpushNotifier =
          notifiers.find((n) => n.provider === "webpush") || null;

        if (webpushNotifier && !webpushNotifier.enabled) {
          try {
            await unsubscribeFromPush();
          } catch {
            /* ignore */
          }
          try {
            await api.deleteNotifier(webpushNotifier.id);
          } catch {
            /* ignore */
          }
          setPushNotifier(null);
          setHasSubscription(false);
          setErr(t("settings.push.expired"));
        } else {
          // No subscription in this browser does not mean push is off: it may be
          // on another device. Never delete the notifier just for viewing (#1415).
          setPushNotifier(webpushNotifier);
          setHasSubscription(!!subscription);
        }
        setPermissionState(Notification.permission);
      } catch {
        // ignore
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [t],
  );

  useEffect(() => {
    const controller = new AbortController();
    refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  async function handleEnable() {
    setMsg("");
    setErr("");
    setEnabling(true);
    try {
      const permission = await Notification.requestPermission();
      setPermissionState(permission);
      if (permission !== "granted") {
        setErr(t("profile.notificationDenied"));
        return;
      }

      const { publicKey } = await api.getVapidPublicKey();
      const subscription = await subscribeToPush(publicKey);

      // One webpush notifier per account: if push is on for another device,
      // move it to this one (same as usePushSubscriptionSync).
      const { notifier } = pushNotifier
        ? await api.updateNotifier(pushNotifier.id, {
            config: subscription,
            enabled: true,
          })
        : await api.createNotifier({
            provider: "webpush",
            config: subscription,
            notify_time: "09:00",
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          });

      const testResult = await api.testNotifier(notifier.id);
      if (
        !testResult.success &&
        testResult.message.toLowerCase().includes("subscription expired")
      ) {
        try {
          await unsubscribeFromPush();
        } catch {
          /* ignore */
        }
        try {
          await api.deleteNotifier(notifier.id);
        } catch {
          /* ignore */
        }
        setErr(t("settings.push.subscribeFailed"));
        await refresh();
        return;
      }

      setMsg(t("profile.pushEnabled"));
      await refresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setEnabling(false);
    }
  }

  async function handleDisable() {
    setMsg("");
    setErr("");
    setDisabling(true);
    try {
      await unsubscribeFromPush();
      if (pushNotifier) {
        await api.deleteNotifier(pushNotifier.id);
      }
      setMsg(t("profile.pushDisabled"));
      await refresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setDisabling(false);
    }
  }

  async function handleTest() {
    if (!pushNotifier) return;
    setMsg("");
    setErr("");
    setTesting(true);
    try {
      const result = await api.testNotifier(pushNotifier.id);
      if (result.success) {
        setMsg(t("settings.notifiers.testSent"));
      } else if (
        result.message.toLowerCase().includes("subscription expired")
      ) {
        try {
          await unsubscribeFromPush();
        } catch {
          /* ignore */
        }
        try {
          await api.deleteNotifier(pushNotifier.id);
        } catch {
          /* ignore */
        }
        setPushNotifier(null);
        setHasSubscription(false);
        setErr(t("settings.push.expired"));
      } else {
        setErr(result.message);
      }
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setTesting(false);
    }
  }

  if (loading) {
    return (
      <SCard
        title={t("profile.pushNotifications")}
        subtitle={t("settings.push.subtitle")}
      >
        <div className="text-muted-foreground text-sm">
          {t("profile.loadingPushStatus")}
        </div>
      </SCard>
    );
  }

  const isEnabled = !!pushNotifier && pushNotifier.enabled && hasSubscription;
  const onOtherDevice =
    !!pushNotifier && pushNotifier.enabled && !hasSubscription;
  const isDenied = permissionState === "denied";

  return (
    <SCard
      title={t("profile.pushNotifications")}
      subtitle={t("settings.push.subtitle")}
    >
      <div className="space-y-3.5">
        {msg && <SMessage kind="success">{msg}</SMessage>}
        {err && <SMessage kind="error">{err}</SMessage>}

        <div
          className={cn(
            "flex flex-col sm:flex-row sm:items-center gap-4 p-4 rounded-[10px] border",
            isEnabled
              ? "bg-gradient-to-br from-primary-soft to-primary-soft border-primary-border"
              : "bg-muted border-border",
          )}
        >
          <div
            aria-hidden="true"
            className={cn(
              "w-14 h-14 rounded-[14px] flex items-center justify-center font-mono font-extrabold text-2xl shrink-0",
              isEnabled
                ? "bg-primary text-primary-foreground"
                : "bg-muted-hover text-muted-foreground",
            )}
          >
            ◉
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2.5 mb-1 flex-wrap">
              <div className="text-base font-bold text-foreground">
                {isEnabled
                  ? t("settings.push.statusEnabled")
                  : onOtherDevice
                    ? t("settings.push.statusOtherDevice")
                    : t("settings.push.statusOff")}
              </div>
              {isEnabled && (
                <SStatusPill kind="ok">{t("settings.push.active")}</SStatusPill>
              )}
            </div>
            <div className="text-xs text-muted-foreground font-mono leading-relaxed">
              {isEnabled
                ? t("settings.push.hintEnabled")
                : isDenied
                  ? t("settings.push.hintBlocked")
                  : onOtherDevice
                    ? t("settings.push.hintOtherDevice")
                    : t("settings.push.hintOff")}
            </div>
          </div>
          <div className="flex gap-2 shrink-0">
            {onOtherDevice && (
              <SButton danger onClick={handleDisable} disabled={disabling}>
                {disabling ? t("profile.disabling") : t("profile.disablePush")}
              </SButton>
            )}
            {isEnabled ? (
              <>
                <SButton
                  variant="ghost"
                  onClick={handleTest}
                  disabled={testing}
                >
                  {testing ? t("profile.testing") : t("profile.testPush")}
                </SButton>
                <SButton danger onClick={handleDisable} disabled={disabling}>
                  {disabling
                    ? t("profile.disabling")
                    : t("profile.disablePush")}
                </SButton>
              </>
            ) : (
              <SButton onClick={handleEnable} disabled={enabling || isDenied}>
                {enabling ? t("profile.enabling") : t("profile.enablePush")}
              </SButton>
            )}
          </div>
        </div>
      </div>
    </SCard>
  );
}

function statusPillKind(rate: number): "ok" | "warning" | "error" {
  if (rate >= 90) return "ok";
  if (rate >= 60) return "warning";
  return "error";
}

function formatAttemptedAt(ts: number): string {
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(ts);
  }
}

function NotifierDeliveryHistory({ notifierId }: { notifierId: string }) {
  const { t } = useTranslation();
  const { data: history, isLoading: loading } = useQuery({
    queryKey: ["notifier-history", notifierId],
    queryFn: ({ signal }) => api.getNotifierHistory(notifierId, signal),
  });

  if (loading) {
    return (
      <div className="text-muted-foreground text-xs font-mono mt-3">
        {t("settings.notifiers.historyLoading")}
      </div>
    );
  }

  if (!history || history.rows.length === 0) {
    return (
      <div className="mt-3 pt-3 border-t border-border">
        <div className="text-xs font-medium text-muted-foreground mb-1.5">
          {t("settings.notifiers.historyTitle")}
        </div>
        <div className="text-muted-foreground text-xs font-mono">
          {t("settings.notifiers.historyEmpty")}
        </div>
      </div>
    );
  }

  return (
    <div className="mt-3 pt-3 border-t border-border">
      <div className="flex items-center gap-2 mb-2">
        <div className="text-xs font-medium text-muted-foreground">
          {t("settings.notifiers.historyTitle")}
        </div>
        <SStatusPill kind={statusPillKind(history.successRate)}>
          {t("settings.notifiers.successRate", { rate: history.successRate })}
        </SStatusPill>
      </div>
      <div className="space-y-1">
        {history.rows.map((row) => (
          <div
            key={row.id}
            className="flex items-start gap-2 text-xs font-mono py-1 border-b border-border last:border-b-0"
          >
            <span
              className={cn(
                "shrink-0 w-2 h-2 rounded-full mt-0.5",
                row.status === "success"
                  ? "bg-emerald-400"
                  : row.status === "failure"
                    ? "bg-red-400"
                    : "bg-muted-hover",
              )}
            />
            <span className="text-muted-foreground shrink-0">
              {formatAttemptedAt(row.attemptedAt)}
            </span>
            {row.eventKind && (
              <span className="text-muted-foreground shrink-0">
                {t(`settings.notifiers.events.${row.eventKind}`, {
                  defaultValue: row.eventKind,
                })}
              </span>
            )}
            {row.latencyMs != null && (
              <span className="text-muted-foreground shrink-0">
                {row.latencyMs}ms
              </span>
            )}
            {row.status === "failure" && row.errorMessage && (
              <span
                className="text-destructive truncate"
                title={row.errorMessage}
              >
                {row.errorMessage}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function NotificationsSection() {
  const qc = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [testing, setTesting] = useState<string | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [previewContent, setPreviewContent] = useState<
    Record<string, import("../../api").NotificationContent>
  >({});

  const [formProvider, setFormProvider] = useState("discord");
  const [formWebhookUrl, setFormWebhookUrl] = useState("");
  const [formUrl, setFormUrl] = useState("");
  const [formToken, setFormToken] = useState("");
  const [formSecret, setFormSecret] = useState("");
  const [formBotToken, setFormBotToken] = useState("");
  const [formChatId, setFormChatId] = useState("");
  const [formKey, setFormKey] = useState("");
  const [formTags, setFormTags] = useState("");
  const [formUrls, setFormUrls] = useState("");
  const [formTime, setFormTime] = useState("09:00");
  const [formTimezone, setFormTimezone] = useState(USER_TIMEZONE);
  const [formDigestMode, setFormDigestMode] = useState<
    "daily" | "weekly" | "off"
  >("daily");
  const [formDigestDay, setFormDigestDay] = useState<number>(1);
  const [formStreamingAlerts, setFormStreamingAlerts] = useState(true);
  const [formQuietStart, setFormQuietStart] = useState("");
  const [formQuietEnd, setFormQuietEnd] = useState("");
  const [formQuietDays, setFormQuietDays] = useState<number[]>([]);
  const [formAchievements, setFormAchievements] = useState(false);
  const [saving, setSaving] = useState(false);

  const { t } = useTranslation();
  const {
    data: notifiersData,
    isLoading: notifiersLoading,
    isError: notifiersError,
    refetch: refetchNotifiers,
  } = useQuery({
    queryKey: ["notifiers"],
    queryFn: ({ signal }) => api.getNotifiers(signal),
  });

  const { data: providersData, isLoading: providersLoading } = useQuery({
    queryKey: ["notifier-providers"],
    queryFn: ({ signal }) => api.getNotifierProviders(signal),
  });

  const notifiers = (notifiersData?.notifiers ?? []).filter(
    (x) => x.provider !== "webpush",
  );
  const providers = (providersData?.providers ?? []).filter(
    (x) => x !== "webpush",
  );
  const loading = notifiersLoading || providersLoading;

  const deleteNotifierMutation = useMutation({
    mutationFn: (id: string) => api.deleteNotifier(id),
    onError: () => toast.error(t("settings.notifiers.deleteError")),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["notifiers"] }),
  });

  function resetForm() {
    setFormProvider("discord");
    setFormWebhookUrl("");
    setFormUrl("");
    setFormToken("");
    setFormSecret("");
    setFormBotToken("");
    setFormChatId("");
    setFormKey("");
    setFormTags("");
    setFormUrls("");
    setFormTime("09:00");
    setFormTimezone(USER_TIMEZONE);
    setFormDigestMode("daily");
    setFormDigestDay(1);
    setFormStreamingAlerts(true);
    setFormQuietStart("");
    setFormQuietEnd("");
    setFormQuietDays([]);
    setFormAchievements(false);
    setShowForm(false);
    setEditingId(null);
  }

  function startEdit(n: Notifier) {
    setEditingId(n.id);
    setFormProvider(n.provider);
    setFormWebhookUrl(n.config.webhookUrl || "");
    setFormUrl(n.config.url || "");
    setFormToken(n.config.token || "");
    setFormSecret(n.config.secret || "");
    setFormBotToken(n.config.botToken || "");
    setFormChatId(n.config.chatId || "");
    setFormKey(n.config.key || "");
    setFormTags(n.config.tags || "");
    setFormUrls(n.config.urls || "");
    setFormTime(n.notify_time);
    setFormTimezone(n.timezone);
    setFormDigestMode(
      n.digest_mode === "weekly"
        ? "weekly"
        : n.digest_mode === "off"
          ? "off"
          : "daily",
    );
    setFormDigestDay(n.digest_day ?? 1);
    setFormStreamingAlerts(n.streaming_alerts_enabled !== false);
    setFormQuietStart(n.quiet_hours_start ?? "");
    setFormQuietEnd(n.quiet_hours_end ?? "");
    setFormQuietDays(
      n.quiet_hours_days
        ? n.quiet_hours_days
            .split(",")
            .map(Number)
            .filter((d) => d >= 0 && d <= 6)
        : [],
    );
    setFormAchievements(n.achievements_enabled === true);
    setShowForm(true);
    setMsg("");
    setErr("");
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setMsg("");
    setErr("");
    setSaving(true);

    const config: Record<string, string> = {};
    if (formProvider === "discord") {
      config.webhookUrl = formWebhookUrl;
    } else if (formProvider === "ntfy") {
      config.url = formUrl;
      if (formToken) config.token = formToken;
    } else if (formProvider === "webhook") {
      config.url = formUrl;
      if (formSecret) config.secret = formSecret;
    } else if (formProvider === "telegram") {
      config.botToken = formBotToken;
      config.chatId = formChatId;
    } else if (formProvider === "gotify") {
      config.url = formUrl;
      config.token = formToken;
    } else if (formProvider === "apprise") {
      config.url = formUrl;
      if (formKey) {
        config.key = formKey;
        if (formTags) config.tags = formTags;
      } else {
        config.urls = formUrls;
      }
    }

    const digestModeValue = formDigestMode === "daily" ? null : formDigestMode;
    const digestDayValue = formDigestMode === "weekly" ? formDigestDay : null;

    try {
      const quietFields = {
        quiet_hours_start: formQuietStart || null,
        quiet_hours_end: formQuietEnd || null,
        quiet_hours_days: formQuietDays.length > 0 ? formQuietDays : undefined,
        achievements_enabled: formAchievements,
      };
      if (editingId) {
        await api.updateNotifier(editingId, {
          config,
          notify_time: formTime,
          timezone: formTimezone,
          digest_mode: digestModeValue,
          digest_day: digestDayValue,
          streaming_alerts_enabled: formStreamingAlerts,
          ...quietFields,
        });
        setMsg(t("settings.notifiers.updated"));
      } else {
        await api.createNotifier({
          provider: formProvider,
          config,
          notify_time: formTime,
          timezone: formTimezone,
          digest_mode: digestModeValue,
          digest_day: digestDayValue,
          streaming_alerts_enabled: formStreamingAlerts,
          ...quietFields,
        });
        setMsg(t("settings.notifiers.created"));
      }
      resetForm();
      void qc.invalidateQueries({ queryKey: ["notifiers"] });
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    setMsg("");
    setErr("");
    deleteNotifierMutation.mutate(id, {
      onSuccess: () => setMsg(t("settings.notifiers.deleted")),
    });
  }

  async function handleTest(id: string) {
    setMsg("");
    setErr("");
    setTesting(id);
    try {
      const result = await api.testNotifier(id);
      if (result.success) {
        setMsg(t("settings.notifiers.testSent"));
      } else {
        setErr(result.message);
      }
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setTesting(null);
      void qc.invalidateQueries({ queryKey: ["notifier-history", id] });
    }
  }

  async function handlePreview(id: string) {
    setMsg("");
    setErr("");
    setPreviewing(id);
    try {
      const content = await api.previewNotifier(id);
      setPreviewContent((prev) => ({ ...prev, [id]: content }));
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setPreviewing(null);
    }
  }

  async function handleToggle(n: Notifier) {
    setMsg("");
    setErr("");
    setToggling(n.id);
    try {
      await api.updateNotifier(n.id, { enabled: !n.enabled });
      void qc.invalidateQueries({ queryKey: ["notifiers"] });
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setToggling(null);
    }
  }

  if (loading) {
    return (
      <SCard
        title={t("settings.notifiers.title")}
        subtitle={t("settings.notifiers.subtitle")}
      >
        <div className="text-muted-foreground text-sm">
          {t("settings.notifiers.loading")}
        </div>
      </SCard>
    );
  }

  function describeDigest(n: Notifier) {
    if (n.digest_mode === "weekly") {
      return t("settings.notifiers.weeklyOn", {
        day: weekdayName(n.digest_day ?? 1, "long"),
      });
    }
    if (n.digest_mode === "off") return t("settings.notifiers.perEvent");
    return t("settings.notifiers.daily");
  }

  return (
    <>
      <SCard
        title={t("settings.notifiers.title")}
        subtitle={t("settings.notifiers.subtitle")}
        action={
          !showForm && (
            <SButton
              icon="+"
              onClick={() => {
                resetForm();
                setShowForm(true);
                setMsg("");
                setErr("");
              }}
            >
              {t("settings.notifiers.add")}
            </SButton>
          )
        }
      >
        <div className="space-y-2.5">
          {msg && <SMessage kind="success">{msg}</SMessage>}
          {err && <SMessage kind="error">{err}</SMessage>}

          {/* A failed load must not read as "none configured", or users add duplicates. */}
          {notifiersError && (
            <SMessage kind="error">
              {t("common.error")}{" "}
              <button
                type="button"
                onClick={() => void refetchNotifiers()}
                className="underline cursor-pointer"
              >
                {t("common.retry")}
              </button>
            </SMessage>
          )}

          {!notifiersError && notifiers.length === 0 && !showForm && (
            <p className="text-muted-foreground text-sm py-1">
              {t("settings.notifiers.empty")}
            </p>
          )}

          {notifiers.map((n) => {
            const meta = providerMeta(n.provider);
            return (
              <div
                key={n.id}
                className={cn(
                  "p-4 bg-muted border border-border rounded-[10px]",
                  !n.enabled && "opacity-60",
                )}
              >
                <div className="flex items-center gap-3 mb-3 flex-wrap">
                  <div
                    aria-hidden="true"
                    className="w-9 h-9 rounded-md flex items-center justify-center font-mono font-extrabold text-primary-foreground text-sm shrink-0"
                    style={{ background: meta.color }}
                  >
                    {meta.icon}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                      <div className="text-[15px] font-bold text-foreground">
                        {meta.label}
                      </div>
                      <SStatusPill kind={n.enabled ? "ok" : "neutral"}>
                        {n.enabled
                          ? t("settings.enabled")
                          : t("settings.disabled")}
                      </SStatusPill>
                      {n.streaming_alerts_enabled !== false && (
                        <SStatusPill kind="amber">
                          {t("settings.notifiers.streamingPill")}
                        </SStatusPill>
                      )}
                    </div>
                  </div>
                  <div className="flex gap-1.5 shrink-0 flex-wrap">
                    <SButton
                      variant="ghost"
                      small
                      onClick={() => handleToggle(n)}
                      disabled={toggling === n.id}
                    >
                      {toggling === n.id
                        ? "..."
                        : n.enabled
                          ? t("profile.disablePush")
                          : t("profile.enablePush")}
                    </SButton>
                    <SButton
                      small
                      onClick={() => handleTest(n.id)}
                      disabled={testing === n.id}
                    >
                      {testing === n.id
                        ? t("settings.notifiers.sending")
                        : t("profile.testPush")}
                    </SButton>
                    <SButton
                      variant="ghost"
                      small
                      onClick={() => handlePreview(n.id)}
                      disabled={previewing === n.id}
                    >
                      {previewing === n.id
                        ? t("common.loading")
                        : t("settings.notifiers.preview")}
                    </SButton>
                    <SButton variant="ghost" small onClick={() => startEdit(n)}>
                      {t("settings.notifiers.edit")}
                    </SButton>
                    <ConfirmButton
                      variant="outline"
                      small
                      danger
                      title={t("settings.notifiers.deleteConfirmTitle", {
                        name: meta.label,
                      })}
                      description={t(
                        "settings.notifiers.deleteConfirmDescription",
                      )}
                      confirmLabel={t("settings.notifiers.delete")}
                      onConfirm={() => handleDelete(n.id)}
                    >
                      {t("settings.notifiers.delete")}
                    </ConfirmButton>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-border">
                  <SKeyValue
                    k={t("settings.notifiers.time")}
                    v={`${n.notify_time} ${n.timezone}`}
                  />
                  <SKeyValue
                    k={t("settings.notifiers.frequency")}
                    v={describeDigest(n)}
                  />
                  <SKeyValue
                    k={t("settings.notifiers.lastSent")}
                    v={n.last_sent_date ?? "—"}
                  />
                </div>
                {previewContent[n.id] && (
                  <div className="mt-3 pt-3 border-t border-border">
                    <div className="text-xs font-medium text-muted-foreground mb-2">
                      {t("settings.notifiers.previewTitle", {
                        date: previewContent[n.id].date,
                      })}
                    </div>
                    <pre className="text-[11px] text-foreground-secondary font-mono whitespace-pre-wrap overflow-auto max-h-48 bg-card rounded-md p-3 leading-relaxed">
                      {JSON.stringify(previewContent[n.id], null, 2)}
                    </pre>
                    <button
                      type="button"
                      className="mt-1.5 text-[11px] text-muted-foreground hover:text-foreground-secondary font-mono transition-colors"
                      onClick={() =>
                        setPreviewContent((prev) => {
                          const next = { ...prev };
                          delete next[n.id];
                          return next;
                        })
                      }
                    >
                      {t("settings.notifiers.dismissPreview")}
                    </button>
                  </div>
                )}
                <NotifierDeliveryHistory notifierId={n.id} />
              </div>
            );
          })}
        </div>
      </SCard>

      {showForm && (
        <SCard
          title={
            editingId
              ? t("settings.notifiers.editTitle")
              : t("settings.notifiers.addTitle")
          }
          subtitle={t("settings.notifiers.formSubtitle")}
        >
          <form onSubmit={handleSave} className="space-y-0">
            <SLabel>{t("settings.notifiers.provider")}</SLabel>
            <div className="flex gap-2 mb-5 flex-wrap">
              {providers.map((p) => {
                const meta = providerMeta(p);
                const isActive = formProvider === p;
                return (
                  <button
                    key={p}
                    type="button"
                    disabled={!!editingId && !isActive}
                    onClick={() => !editingId && setFormProvider(p)}
                    className={cn(
                      "px-3.5 py-2 rounded-md text-[13px] font-semibold transition-colors cursor-pointer",
                      isActive
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-foreground-secondary border border-border hover:bg-accent",
                      !!editingId &&
                        !isActive &&
                        "opacity-30 cursor-not-allowed",
                    )}
                  >
                    {meta.label}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {formProvider === "discord" && (
                <SFormRow
                  label={t("settings.notifiers.webhookUrl")}
                  hint={<span>{t("settings.notifiers.required")}</span>}
                  className="sm:col-span-2"
                >
                  <SInput
                    type="url"
                    value={formWebhookUrl}
                    onChange={setFormWebhookUrl}
                    placeholder="https://discord.com/api/webhooks/..."
                    mono
                    required
                  />
                </SFormRow>
              )}

              {(formProvider === "ntfy" ||
                formProvider === "webhook" ||
                formProvider === "gotify" ||
                formProvider === "apprise") && (
                <SFormRow
                  label={
                    formProvider === "ntfy"
                      ? t("settings.notifiers.topicUrl")
                      : formProvider === "gotify" || formProvider === "apprise"
                        ? t("settings.notifiers.serverUrl")
                        : t("settings.notifiers.webhookUrl")
                  }
                  hint={<span>{t("settings.notifiers.required")}</span>}
                  className="sm:col-span-2"
                >
                  <SInput
                    type="url"
                    value={formUrl}
                    onChange={setFormUrl}
                    placeholder={
                      formProvider === "ntfy"
                        ? "https://ntfy.sh/my-topic"
                        : formProvider === "gotify"
                          ? "https://gotify.example.com"
                          : formProvider === "apprise"
                            ? "https://apprise.example.com"
                            : "https://your-server.com/hook"
                    }
                    mono
                    required
                  />
                </SFormRow>
              )}

              {(formProvider === "ntfy" || formProvider === "gotify") && (
                <SFormRow
                  label={
                    formProvider === "gotify"
                      ? t("settings.notifiers.applicationToken")
                      : t("settings.notifiers.accessToken")
                  }
                  hint={
                    formProvider === "ntfy" ? (
                      <span>{t("common.optional")}</span>
                    ) : undefined
                  }
                  className="sm:col-span-2"
                >
                  <SInput
                    type="password"
                    value={formToken}
                    onChange={setFormToken}
                    placeholder={
                      formProvider === "gotify"
                        ? t("settings.notifiers.applicationTokenPlaceholder")
                        : t("settings.notifiers.accessTokenPlaceholder")
                    }
                    required={formProvider === "gotify"}
                  />
                </SFormRow>
              )}

              {formProvider === "webhook" && (
                <SFormRow
                  label={t("settings.notifiers.signingSecret")}
                  hint={
                    <span>{t("settings.notifiers.signingSecretHint")}</span>
                  }
                  className="sm:col-span-2"
                >
                  <SInput
                    type="password"
                    value={formSecret}
                    onChange={setFormSecret}
                    placeholder={t(
                      "settings.notifiers.signingSecretPlaceholder",
                    )}
                  />
                </SFormRow>
              )}

              {formProvider === "apprise" && (
                <>
                  <SFormRow
                    label={t("settings.notifiers.appriseKey")}
                    hint={<span>{t("settings.notifiers.appriseKeyHint")}</span>}
                  >
                    <SInput
                      type="password"
                      value={formKey}
                      onChange={setFormKey}
                      required={!formUrls}
                    />
                  </SFormRow>
                  <SFormRow
                    label={t("settings.notifiers.appriseTags")}
                    hint={<span>{t("common.optional")}</span>}
                  >
                    <SInput
                      value={formTags}
                      onChange={setFormTags}
                      placeholder={t(
                        "settings.notifiers.appriseTagsPlaceholder",
                      )}
                      disabled={!formKey}
                    />
                  </SFormRow>
                  <SFormRow
                    label={t("settings.notifiers.appriseUrls")}
                    hint={
                      <span>{t("settings.notifiers.appriseUrlsHint")}</span>
                    }
                    className="sm:col-span-2"
                  >
                    <SInput
                      type="password"
                      value={formUrls}
                      onChange={setFormUrls}
                      placeholder="mailto://user:password@example.com"
                      disabled={!!formKey}
                      required={!formKey}
                    />
                  </SFormRow>
                </>
              )}

              {formProvider === "telegram" && (
                <>
                  <SFormRow
                    label={t("settings.notifiers.botToken")}
                    hint={<span>{t("settings.notifiers.required")}</span>}
                  >
                    <SInput
                      type="password"
                      value={formBotToken}
                      onChange={setFormBotToken}
                      placeholder="123456789:ABCdef..."
                      required
                    />
                  </SFormRow>
                  <SFormRow
                    label={t("settings.notifiers.chatId")}
                    hint={<span>{t("settings.notifiers.required")}</span>}
                  >
                    <SInput
                      value={formChatId}
                      onChange={setFormChatId}
                      placeholder="-1001234567890"
                      required
                    />
                  </SFormRow>
                </>
              )}

              <SFormRow label={t("settings.notifiers.notificationTime")}>
                <SInput
                  type="time"
                  value={formTime}
                  onChange={setFormTime}
                  mono
                  required
                />
              </SFormRow>
              <SFormRow label={t("settings.notifiers.timezone")}>
                <SInput
                  value={formTimezone}
                  onChange={setFormTimezone}
                  list="timezone-list"
                  mono
                  required
                />
                <datalist id="timezone-list">
                  {TIMEZONE_OPTIONS.map((tz) => (
                    <option key={tz} value={tz} />
                  ))}
                </datalist>
              </SFormRow>
            </div>

            <SDivider label={t("settings.notifiers.frequency")} />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mb-3.5">
              <SRadioCard
                selected={formDigestMode === "daily"}
                title={t("settings.notifiers.dailyDigest")}
                desc={t("settings.notifiers.dailyDigestDesc")}
                onClick={() => setFormDigestMode("daily")}
              />
              <SRadioCard
                selected={formDigestMode === "weekly"}
                title={t("settings.notifiers.weeklyDigest")}
                desc={t("settings.notifiers.weeklyDigestDesc")}
                onClick={() => setFormDigestMode("weekly")}
              />
              <SRadioCard
                selected={formDigestMode === "off"}
                title={t("settings.notifiers.perEvent")}
                desc={t("settings.notifiers.perEventDesc")}
                onClick={() => setFormDigestMode("off")}
              />
            </div>

            {formDigestMode === "weekly" && (
              <SFormRow label={t("settings.notifiers.sendDigestOn")}>
                <select
                  value={formDigestDay}
                  onChange={(e) => setFormDigestDay(Number(e.target.value))}
                  className="w-full px-3 py-2.5 bg-muted border border-border rounded-md text-foreground text-[13px] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-border"
                >
                  {WEEKDAYS.map((day) => (
                    <option key={day} value={day}>
                      {weekdayName(day, "long")}
                    </option>
                  ))}
                </select>
                <div className="text-[11px] text-muted-foreground mt-1 font-mono">
                  {t("settings.notifiers.weeklyCoverage")}
                </div>
              </SFormRow>
            )}

            <SDivider label={t("settings.notifiers.quietHours")} />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 mb-2">
              <SFormRow
                label={t("settings.notifiers.quietStart")}
                hint={<span>{t("common.optional")}</span>}
              >
                <SInput
                  type="time"
                  value={formQuietStart}
                  onChange={setFormQuietStart}
                  mono
                />
              </SFormRow>
              <SFormRow
                label={t("settings.notifiers.quietEnd")}
                hint={<span>{t("common.optional")}</span>}
              >
                <SInput
                  type="time"
                  value={formQuietEnd}
                  onChange={setFormQuietEnd}
                  mono
                />
              </SFormRow>
            </div>
            <div className="mb-1">
              <SLabel>{t("settings.notifiers.quietDays")}</SLabel>
              <div className="text-[11px] text-muted-foreground mb-2">
                {t("settings.notifiers.quietDaysHint")}
              </div>
              <div className="flex gap-1.5 flex-wrap">
                {WEEKDAYS.map((day) => (
                  <button
                    key={day}
                    type="button"
                    onClick={() =>
                      setFormQuietDays((prev) =>
                        prev.includes(day)
                          ? prev.filter((d) => d !== day)
                          : [...prev, day],
                      )
                    }
                    className={cn(
                      "px-2.5 py-1 rounded-sm text-[12px] font-semibold transition-colors cursor-pointer",
                      formQuietDays.includes(day)
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-foreground-secondary border border-border hover:bg-accent",
                    )}
                  >
                    {weekdayName(day, "short")}
                  </button>
                ))}
              </div>
            </div>

            <SDivider label={t("settings.notifiers.triggers")} />
            <SSwitch
              label={t("settings.notifiers.streamingAlerts")}
              sub={t("settings.notifiers.streamingAlertsDesc")}
              on={formStreamingAlerts}
              onChange={setFormStreamingAlerts}
            />
            <SSwitch
              label={t("settings.notifiers.achievements")}
              sub={t("settings.notifiers.achievementsDesc")}
              on={formAchievements}
              onChange={setFormAchievements}
            />

            <div className="flex gap-2 mt-5 flex-wrap">
              <SButton type="submit" disabled={saving}>
                {saving
                  ? t("common.saving")
                  : editingId
                    ? t("settings.notifiers.update")
                    : t("settings.notifiers.create")}
              </SButton>
              <SButton type="button" variant="ghost" onClick={resetForm}>
                {t("common.cancel")}
              </SButton>
            </div>
          </form>
        </SCard>
      )}
    </>
  );
}

const DEPARTURE_LEAD_DAY_OPTIONS = [1, 3, 7, 14, 30];

function DepartureAlertsControls({
  initialData,
}: {
  initialData: UserSettings;
}) {
  const { t } = useTranslation();
  const [departuresEnabled, setDeparturesEnabled] = useState(
    initialData.streamingDeparturesEnabled,
  );
  const [leadDays, setLeadDays] = useState(initialData.departureAlertLeadDays);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function handleToggle(val: boolean) {
    setMsg("");
    setErr("");
    setDeparturesEnabled(val);
    try {
      const updated = await api.updateDepartureAlertSettings({
        streamingDeparturesEnabled: val,
      });
      setDeparturesEnabled(updated.streamingDeparturesEnabled);
      setMsg(t("settings.departures.saved"));
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function handleLeadDaysChange(val: number) {
    setMsg("");
    setErr("");
    setLeadDays(val);
    try {
      const updated = await api.updateDepartureAlertSettings({
        departureAlertLeadDays: val,
      });
      setLeadDays(updated.departureAlertLeadDays);
      setMsg(t("settings.departures.saved"));
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <SCard
      title={t("settings.departures.title")}
      subtitle={t("settings.departures.subtitle")}
    >
      <div className="space-y-4">
        {msg && <SMessage kind="success">{msg}</SMessage>}
        {err && <SMessage kind="error">{err}</SMessage>}

        <SSwitch
          label={t("settings.departures.enable")}
          sub={t("settings.departures.enableDesc")}
          on={departuresEnabled}
          onChange={handleToggle}
        />

        {departuresEnabled && (
          <SFormRow label={t("settings.departures.leadTime")}>
            <select
              value={leadDays}
              onChange={(e) => handleLeadDaysChange(Number(e.target.value))}
              className="w-full px-3 py-2.5 bg-muted border border-border rounded-md text-foreground text-[13px] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-border"
            >
              {DEPARTURE_LEAD_DAY_OPTIONS.map((d) => (
                <option key={d} value={d}>
                  {t("settings.departures.daysBefore", { count: d })}
                </option>
              ))}
            </select>
            <div className="text-[11px] text-muted-foreground mt-1 font-mono">
              {t("settings.departures.leadTimeHint")}
            </div>
          </SFormRow>
        )}
      </div>
    </SCard>
  );
}

function DepartureAlertsSection() {
  const { t } = useTranslation();
  const { data, isLoading: loading } = useQuery({
    queryKey: ["departure-alert-settings"],
    queryFn: ({ signal }) => api.getDepartureAlertSettings(signal),
  });

  if (loading) {
    return (
      <SCard
        title={t("settings.departures.title")}
        subtitle={t("settings.departures.subtitle")}
      >
        <div className="text-muted-foreground text-sm">
          {t("common.loading")}
        </div>
      </SCard>
    );
  }

  if (!data) return null;

  return <DepartureAlertsControls initialData={data} />;
}

export default function NotificationsTab() {
  return (
    <>
      {isPushSupported() && <PushNotificationsSection />}
      <NotificationsSection />
      <DepartureAlertsSection />
    </>
  );
}
