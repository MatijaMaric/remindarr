import { useState, useEffect } from "react";
import { Link } from "react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import * as api from "../../api";
import {
  SCard,
  SStatusPill,
  SDivider,
  SButton,
  SInput,
  SLabel,
  SMessage,
  SSwitch,
} from "../../components/settings/kit";
import { ConfirmButton } from "../../components/settings/ConfirmButton";
import { formatDate } from "../../components/title-detail/utils";

function formatJobName(name: string): string {
  return name
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function JobStatusBadge({ status }: { status: string }) {
  const kindMap: Record<string, "ok" | "amber" | "neutral" | "error"> = {
    pending: "amber",
    running: "amber",
    completed: "ok",
    failed: "error",
  };
  return (
    <SStatusPill kind={kindMap[status] ?? "neutral"}>{status}</SStatusPill>
  );
}

function BackgroundJobsSection({
  data,
  loading,
}: {
  data?: api.JobsResponse;
  loading: boolean;
}) {
  const qc = useQueryClient();
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const triggerJobMutation = useMutation({
    mutationFn: (name: string) => api.triggerJob(name),
    onSuccess: (_data, name) =>
      setMsg(`Job "${formatJobName(name)}" queued successfully`),
    onError: (e: unknown) => {
      setErr(e instanceof Error ? e.message : String(e));
      toast.error("Failed to trigger job");
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["admin-jobs"] }),
  });

  if (loading) {
    return (
      <SCard title="Background jobs">
        <div className="text-muted-foreground text-sm">Loading jobs...</div>
      </SCard>
    );
  }

  return (
    <SCard
      title="Background jobs"
      subtitle="Local schedules and queue history refresh every 15 seconds."
    >
      <div className="space-y-3">
        {msg && <SMessage kind="success">{msg}</SMessage>}
        {err && <SMessage kind="error">{err}</SMessage>}

        {!data && <SMessage kind="error">Could not load jobs.</SMessage>}
        {data && !data.backgroundJobsEnabled && (
          <p className="text-muted-foreground text-sm">
            Background jobs are disabled. Set ENABLE_BACKGROUND_JOBS=true and
            restart to resume them.
          </p>
        )}
        {data?.backgroundJobsEnabled && data.crons.length === 0 && (
          <p className="text-muted-foreground text-sm">
            No scheduled jobs configured.
          </p>
        )}

        {data?.backgroundJobsEnabled && data.crons.length > 0 && (
          <>
            <div className="hidden lg:grid grid-cols-[1.5fr_1fr_1.5fr_90px_100px] gap-3 px-3.5 pb-2 text-xs font-medium text-muted-foreground">
              <div>Job</div>
              <div>Schedule</div>
              <div>Last run</div>
              <div>Status</div>
              <div />
            </div>
            <div className="space-y-1">
              {data.crons.map((cron) => {
                const stats = data.stats[cron.name];
                const isRunning = stats?.running > 0;
                const failed = stats && stats.failed > 0;
                const pillKind = !cron.enabled
                  ? "neutral"
                  : isRunning
                    ? "amber"
                    : failed
                      ? "error"
                      : "ok";
                const pillText = !cron.enabled
                  ? "Off"
                  : isRunning
                    ? "Running"
                    : failed
                      ? "Fail"
                      : "OK";
                return (
                  <div
                    key={cron.name}
                    className="px-3.5 py-3 bg-muted border border-border rounded-[10px] grid grid-cols-1 lg:grid-cols-[1.5fr_1fr_1.5fr_90px_100px] gap-2 lg:gap-3 lg:items-center"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-foreground truncate">
                        {formatJobName(cron.name)}
                      </div>
                      <div className="text-[11px] text-muted-foreground font-mono truncate lg:hidden">
                        {cron.cron}
                      </div>
                    </div>
                    <code className="hidden lg:block text-[12px] text-muted-foreground font-mono truncate">
                      {cron.cron}
                    </code>
                    <div className="text-[11px] text-muted-foreground font-mono">
                      <div>
                        Last:{" "}
                        {formatDate(cron.last_run, {
                          withTime: true,
                          nullLabel: "Never",
                          utcAssumed: true,
                        })}
                      </div>
                      <div className="text-muted-foreground">
                        Next:{" "}
                        {formatDate(cron.next_run, {
                          withTime: true,
                          nullLabel: "Never",
                          utcAssumed: true,
                        })}
                      </div>
                      {stats &&
                        (stats.pending > 0 ||
                          stats.running > 0 ||
                          stats.failed > 0) && (
                          <div className="flex gap-2 mt-0.5">
                            {stats.pending > 0 && (
                              <span className="text-yellow-400">
                                {stats.pending} pending
                              </span>
                            )}
                            {stats.running > 0 && (
                              <span className="text-info">
                                {stats.running} running
                              </span>
                            )}
                            {stats.failed > 0 && (
                              <span className="text-destructive">
                                {stats.failed} failed
                              </span>
                            )}
                          </div>
                        )}
                    </div>
                    <div className="flex flex-col gap-1">
                      <SStatusPill kind={pillKind}>{pillText}</SStatusPill>
                    </div>
                    <div>
                      <SButton
                        variant="ghost"
                        small
                        onClick={() => triggerJobMutation.mutate(cron.name)}
                        disabled={
                          !cron.enabled ||
                          (triggerJobMutation.isPending &&
                            triggerJobMutation.variables === cron.name)
                        }
                      >
                        {triggerJobMutation.isPending &&
                        triggerJobMutation.variables === cron.name
                          ? "Queuing..."
                          : "Run now"}
                      </SButton>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {data?.recentJobs && data.recentJobs.length > 0 && (
          <>
            <SDivider label="Recent history" />
            <div className="overflow-x-auto -mx-1">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left">
                    <th className="pb-2 px-2 text-xs font-medium text-muted-foreground">
                      Job
                    </th>
                    <th className="pb-2 px-2 text-xs font-medium text-muted-foreground">
                      Status
                    </th>
                    <th className="pb-2 px-2 text-xs font-medium text-muted-foreground">
                      Started
                    </th>
                    <th className="pb-2 px-2 text-xs font-medium text-muted-foreground">
                      Completed
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.recentJobs.map((job) => (
                    <tr key={job.id}>
                      <td className="py-2 px-2 text-foreground text-sm">
                        {formatJobName(job.name)}
                      </td>
                      <td className="py-2 px-2">
                        <JobStatusBadge status={job.status} />
                      </td>
                      <td className="py-2 px-2 text-muted-foreground text-xs font-mono">
                        {formatDate(job.started_at, {
                          withTime: true,
                          nullLabel: "Never",
                          utcAssumed: true,
                        })}
                      </td>
                      <td className="py-2 px-2 text-muted-foreground text-xs font-mono">
                        {formatDate(job.completed_at, {
                          withTime: true,
                          nullLabel: "Never",
                          utcAssumed: true,
                        })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </SCard>
  );
}

function SettingField({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
  source,
  envValue,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  source?: string;
  envValue?: string;
}) {
  const isEnv = source === "env";

  return (
    <div>
      <div className="flex items-center gap-2 mb-1.5">
        <SLabel>{label}</SLabel>
        {isEnv && <SStatusPill kind="amber">ENV</SStatusPill>}
      </div>
      {isEnv ? (
        <div className="px-3 py-2.5 bg-muted/50 border border-border rounded-md text-muted-foreground text-[13px]">
          {envValue}{" "}
          <span className="text-muted-foreground">
            (set via environment variable)
          </span>
        </div>
      ) : (
        <SInput
          type={type}
          aria-label={label}
          value={value}
          onChange={onChange}
          placeholder={placeholder}
        />
      )}
    </div>
  );
}

function AdminSection() {
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const [issuerUrl, setIssuerUrl] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [redirectUri, setRedirectUri] = useState("");

  const { data: settings, isLoading: loading } = useQuery({
    queryKey: ["admin-settings"],
    queryFn: ({ signal }) => api.getAdminSettings(signal),
  });

  useEffect(() => {
    if (settings) {
      setIssuerUrl(
        settings.oidc.issuer_url.source !== "env"
          ? settings.oidc.issuer_url.value
          : "",
      );
      setClientId(
        settings.oidc.client_id.source !== "env"
          ? settings.oidc.client_id.value
          : "",
      );
      setClientSecret("");
      setRedirectUri(
        settings.oidc.redirect_uri.source !== "env"
          ? settings.oidc.redirect_uri.value
          : "",
      );
    }
  }, [settings]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setMsg("");
    setErr("");
    setSaving(true);
    try {
      const body: Record<string, string> = {};
      if (settings?.oidc.issuer_url.source !== "env")
        body.oidc_issuer_url = issuerUrl.trim();
      if (settings?.oidc.client_id.source !== "env")
        body.oidc_client_id = clientId.trim();
      if (settings?.oidc.redirect_uri.source !== "env")
        body.oidc_redirect_uri = redirectUri.trim();
      if (clientSecret && settings?.oidc.client_secret.source !== "env") {
        body.oidc_client_secret = clientSecret;
      }
      const result = await api.updateAdminSettings(body);
      setMsg(
        result.oidc_configured
          ? "OIDC settings saved. Reload the page to manage linked accounts."
          : "Settings saved",
      );
      void qc.invalidateQueries({ queryKey: ["admin-settings"] });
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <SCard title="OpenID Connect">
        <div className="text-muted-foreground text-sm">Loading settings...</div>
      </SCard>
    );
  }
  if (!settings) {
    return (
      <SCard title="OpenID Connect">
        <SMessage kind="error">
          Could not load OIDC settings. Reload to try again.
        </SMessage>
      </SCard>
    );
  }

  return (
    <SCard
      title="OpenID Connect"
      subtitle="Configure OIDC to enable SSO login. Values already set via environment variable are locked."
      action={
        <SStatusPill kind={settings?.oidc_configured ? "ok" : "neutral"}>
          {settings?.oidc_configured ? "Configured" : "Not configured"}
        </SStatusPill>
      }
    >
      <form onSubmit={handleSave} className="space-y-3.5">
        {msg && <SMessage kind="success">{msg}</SMessage>}
        {err && <SMessage kind="error">{err}</SMessage>}

        <SettingField
          label="Issuer URL"
          value={issuerUrl}
          onChange={setIssuerUrl}
          placeholder="https://auth.example.com"
          source={settings?.oidc.issuer_url.source}
          envValue={
            settings?.oidc.issuer_url.source === "env"
              ? settings.oidc.issuer_url.value
              : undefined
          }
        />
        <SettingField
          label="Client ID"
          value={clientId}
          onChange={setClientId}
          placeholder="my-client-id"
          source={settings?.oidc.client_id.source}
          envValue={
            settings?.oidc.client_id.source === "env"
              ? settings.oidc.client_id.value
              : undefined
          }
        />
        <SettingField
          label="Client Secret"
          value={clientSecret}
          onChange={setClientSecret}
          placeholder={
            settings?.oidc.client_secret.source !== "unset"
              ? "••••••••  (leave blank to keep)"
              : ""
          }
          type="password"
          source={settings?.oidc.client_secret.source}
          envValue={
            settings?.oidc.client_secret.source === "env"
              ? "********"
              : undefined
          }
        />
        <SettingField
          label="Redirect URI"
          value={redirectUri}
          onChange={setRedirectUri}
          placeholder={`${window.location.origin}/api/auth/callback/pocketid`}
          source={settings?.oidc.redirect_uri.source}
          envValue={
            settings?.oidc.redirect_uri.source === "env"
              ? settings.oidc.redirect_uri.value
              : undefined
          }
        />

        <p className="text-sm text-muted-foreground">
          Leave the redirect URI blank to use the callback under BASE_URL.
          Register the exact callback URL with your provider.
        </p>
        <div>
          <SButton type="submit" disabled={saving}>
            {saving ? "Saving..." : "Save OIDC settings"}
          </SButton>
        </div>
      </form>
    </SCard>
  );
}

function RegistrationSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [inviteOnlyOverride, setInviteOnlyOverride] = useState<boolean | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const { data: settings, isLoading } = useQuery({
    queryKey: ["admin-settings"],
    queryFn: ({ signal }) => api.getAdminSettings(signal),
  });

  async function handleChange(signupInviteOnly: boolean) {
    setMsg("");
    setErr("");
    setSaving(true);
    try {
      await api.updateAdminSettings({ signup_invite_only: signupInviteOnly });
      setInviteOnlyOverride(signupInviteOnly);
      setMsg(t("settings.registration.saved"));
      void qc.invalidateQueries({ queryKey: ["admin-settings"] });
    } catch (error: unknown) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  const inviteOnly =
    inviteOnlyOverride ?? settings?.signup_invite_only ?? false;

  if (isLoading) {
    return (
      <SCard title={t("settings.registration.title")}>
        <div className="text-muted-foreground text-sm">
          {t("settings.registration.loading")}
        </div>
      </SCard>
    );
  }
  if (!settings) {
    return (
      <SCard title={t("settings.registration.title")}>
        <SMessage kind="error">{t("settings.registration.loadError")}</SMessage>
      </SCard>
    );
  }

  return (
    <SCard
      title={t("settings.registration.title")}
      subtitle={t("settings.registration.subtitle")}
    >
      {msg && <SMessage kind="success">{msg}</SMessage>}
      {err && <SMessage kind="error">{err}</SMessage>}
      <SSwitch
        label={t("settings.registration.inviteOnly")}
        sub={t("settings.registration.inviteOnlyDescription")}
        on={inviteOnly}
        onChange={(value) => void handleChange(value)}
        disabled={saving}
      />
    </SCard>
  );
}

function JellyfinSection() {
  const qc = useQueryClient();
  const [serverUrl, setServerUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const { data: settings, isLoading } = useQuery({
    queryKey: ["admin-settings"],
    queryFn: ({ signal }) => api.getAdminSettings(signal),
  });

  useEffect(() => {
    if (settings?.jellyfin) {
      setServerUrl(settings.jellyfin.server_url.value);
      setApiKey("");
    }
  }, [settings]);

  async function saveConnection() {
    setMsg("");
    setErr("");
    setSaving(true);
    try {
      await api.updateAdminSettings({
        jellyfin_server_url: serverUrl.trim(),
        ...(apiKey.trim() ? { jellyfin_api_key: apiKey.trim() } : {}),
      });
      setApiKey("");
      setMsg("Jellyfin connection saved.");
      void qc.invalidateQueries({ queryKey: ["admin-settings"] });
    } catch (error: unknown) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  async function clearApiKey() {
    setMsg("");
    setErr("");
    setSaving(true);
    try {
      await api.updateAdminSettings({ jellyfin_api_key: null });
      setApiKey("");
      setMsg("Jellyfin API key removed.");
      void qc.invalidateQueries({ queryKey: ["admin-settings"] });
    } catch (error: unknown) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  if (isLoading) {
    return (
      <SCard title="Jellyfin">
        <div className="text-muted-foreground text-sm">Loading settings...</div>
      </SCard>
    );
  }
  if (!settings) {
    return (
      <SCard title="Jellyfin">
        <SMessage kind="error">
          Could not load Jellyfin settings. Reload to try again.
        </SMessage>
      </SCard>
    );
  }

  const configured =
    settings.jellyfin.api_key_configured &&
    Boolean(settings.jellyfin.server_url.value);

  return (
    <SCard
      title="Jellyfin"
      subtitle="Configure the shared Jellyfin server. Users select their own Jellyfin profile in Integrations."
      action={
        <SStatusPill kind={configured ? "ok" : "neutral"}>
          {configured ? "Configured" : "Not configured"}
        </SStatusPill>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void saveConnection();
        }}
        className="space-y-3.5"
      >
        {msg && <SMessage kind="success">{msg}</SMessage>}
        {err && <SMessage kind="error">{err}</SMessage>}

        <div>
          <SLabel htmlFor="jellyfin-server-url">Server URL</SLabel>
          <SInput
            id="jellyfin-server-url"
            type="url"
            value={serverUrl}
            onChange={setServerUrl}
            placeholder="http://jellyfin:8096"
          />
        </div>
        <div>
          <SLabel htmlFor="jellyfin-api-key">API key</SLabel>
          <SInput
            id="jellyfin-api-key"
            type="password"
            value={apiKey}
            onChange={setApiKey}
            placeholder={
              settings.jellyfin.api_key_configured
                ? "Saved — leave blank to keep"
                : ""
            }
            autoComplete="new-password"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <SButton type="submit" disabled={saving}>
            {saving ? "Saving..." : "Save Jellyfin connection"}
          </SButton>
          {settings.jellyfin.api_key_configured && (
            <ConfirmButton
              variant="ghost"
              small
              danger
              disabled={saving}
              title="Remove Jellyfin API key?"
              description="Favorite syncing will stop until a new key is saved."
              confirmLabel="Remove API key"
              onConfirm={() => void clearApiKey()}
            >
              Remove API key
            </ConfirmButton>
          )}
        </div>
      </form>
    </SCard>
  );
}

function RuntimeConfigSection() {
  const { data: config, isLoading: loading } = useQuery({
    queryKey: ["admin-config"],
    queryFn: ({ signal }) => api.getAdminConfig(signal),
  });

  return (
    <SCard
      title="Runtime configuration"
      subtitle="Current server config. Secret values show only whether they are set."
    >
      {loading && (
        <div className="text-muted-foreground text-sm">Loading...</div>
      )}
      {config && (
        <div className="space-y-4">
          <div>
            <div className="grid grid-cols-[1fr_1fr_80px] gap-2 px-2 pb-1 text-xs font-medium text-muted-foreground">
              <div>Key</div>
              <div>Value</div>
              <div>Source</div>
            </div>
            <div className="space-y-0.5">
              {config.safe.map((entry) => (
                <div
                  key={entry.key}
                  className="grid grid-cols-[1fr_1fr_80px] gap-2 px-2 py-1.5 bg-muted/60 rounded-sm text-sm font-mono"
                >
                  <span className="text-foreground-secondary truncate">
                    {entry.key}
                  </span>
                  <span className="text-muted-foreground truncate">
                    {String(entry.value) || (
                      <span className="text-muted-foreground italic">
                        empty
                      </span>
                    )}
                  </span>
                  <SStatusPill
                    kind={entry.source === "env" ? "amber" : "neutral"}
                  >
                    {entry.source}
                  </SStatusPill>
                </div>
              ))}
            </div>
          </div>
          {config.secrets.length > 0 && (
            <div>
              <div className="text-xs font-medium text-muted-foreground px-2 pb-1">
                Secrets
              </div>
              <div className="space-y-0.5">
                {config.secrets.map((entry) => (
                  <div
                    key={entry.key}
                    className="grid grid-cols-[1fr_1fr_80px] gap-2 px-2 py-1.5 bg-muted/60 rounded-sm text-sm font-mono"
                  >
                    <span className="text-foreground-secondary truncate">
                      {entry.key}
                    </span>
                    <span className="text-muted-foreground italic">
                      {entry.source === "env" ? "•••••• (set)" : "not set"}
                    </span>
                    <SStatusPill
                      kind={entry.source === "env" ? "ok" : "neutral"}
                    >
                      {entry.source}
                    </SStatusPill>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </SCard>
  );
}

const LOG_LEVEL_COLORS: Record<string, string> = {
  debug: "text-muted-foreground",
  info: "text-foreground-secondary",
  warn: "text-yellow-400",
  error: "text-destructive",
};

function LogTailSection() {
  const [levelFilter, setLevelFilter] = useState<string>("");

  const { data, isLoading: loading } = useQuery({
    queryKey: ["admin-logs", levelFilter],
    queryFn: ({ signal }) =>
      api.getAdminLogs({ limit: 50, level: levelFilter || undefined }, signal),
    refetchInterval: 5_000,
  });

  const entries = data?.entries ?? [];

  return (
    <SCard
      title="Server logs"
      subtitle="Last 50 log entries from this server instance. Auto-refreshes every 5 seconds."
    >
      <div className="space-y-3">
        <div className="flex gap-2">
          {(["", "debug", "info", "warn", "error"] as const).map((lvl) => (
            <button
              key={lvl || "all"}
              onClick={() => setLevelFilter(lvl)}
              className={`px-2.5 py-1 rounded-sm text-[11px] font-mono font-semibold transition-colors ${
                levelFilter === lvl
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:text-foreground-secondary"
              }`}
            >
              {lvl || "all"}
            </button>
          ))}
        </div>
        {loading && (
          <div className="text-muted-foreground text-sm">Loading logs...</div>
        )}
        {!loading && entries.length === 0 && (
          <div className="text-muted-foreground text-sm font-mono italic">
            No entries
          </div>
        )}
        {entries.length > 0 && (
          <pre className="overflow-auto max-h-96 rounded-sm bg-card p-3 text-[11px] font-mono space-y-0.5">
            {entries.map((e, i) => (
              <div key={i} className="flex gap-2 min-w-0">
                <span className="text-muted-foreground shrink-0">
                  {e.time.slice(11, 19)}
                </span>
                <span
                  className={`uppercase w-[38px] shrink-0 ${LOG_LEVEL_COLORS[e.level] ?? "text-muted-foreground"}`}
                >
                  {e.level}
                </span>
                {e.module && (
                  <span className="text-muted-foreground shrink-0">
                    [{String(e.module)}]
                  </span>
                )}
                <span className="text-foreground-secondary break-all">
                  {e.msg}
                </span>
              </div>
            ))}
          </pre>
        )}
      </div>
    </SCard>
  );
}

function MaintenanceSection({ backupEnabled }: { backupEnabled?: boolean }) {
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  async function run(action: string, fn: () => Promise<unknown>) {
    setMsg("");
    setErr("");
    setBusy(action);
    try {
      await fn();
      setMsg(action);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <SCard
      title="Maintenance"
      subtitle="One-click server operations. Each action will ask for confirmation."
    >
      <div className="space-y-3">
        {msg && <SMessage kind="success">{msg}</SMessage>}
        {err && <SMessage kind="error">{err}</SMessage>}
        <div className="flex flex-wrap gap-2">
          <SButton
            variant="ghost"
            onClick={() => {
              if (
                confirm(
                  "Flush all cache entries? Active requests may slow down briefly.",
                )
              ) {
                run("Cache flushed", api.flushCache);
              }
            }}
            disabled={busy !== null}
          >
            {busy === "Cache flushed" ? "Flushing..." : "Flush cache"}
          </SButton>
          <SButton
            variant="ghost"
            onClick={() => {
              if (confirm("Trigger a database backup now?")) {
                run("Backup queued", api.triggerBackup);
              }
            }}
            disabled={busy !== null || !backupEnabled}
          >
            {busy === "Backup queued" ? "Queuing..." : "Backup now"}
          </SButton>
        </div>
        {backupEnabled === false && (
          <p className="text-sm text-muted-foreground">
            Backups require a writable BACKUP_DIR and enabled background jobs.
          </p>
        )}
      </div>
    </SCard>
  );
}

export default function AdminTab() {
  const { data: jobs, isLoading } = useQuery({
    queryKey: ["admin-jobs"],
    queryFn: ({ signal }) => api.getJobs(signal),
    refetchInterval: 15_000,
  });
  return (
    <>
      <Link
        to="/admin/users"
        className="flex items-center justify-between gap-3 mb-4 p-4 bg-card border border-border rounded-[10px] hover:bg-accent transition-colors"
      >
        <span className="text-sm font-semibold text-foreground">
          Manage users
        </span>
        <span aria-hidden="true" className="text-primary-text font-mono">
          →
        </span>
      </Link>
      <BackgroundJobsSection data={jobs} loading={isLoading} />
      <AdminSection />
      <RegistrationSection />
      <JellyfinSection />
      <RuntimeConfigSection />
      <LogTailSection />
      <MaintenanceSection
        backupEnabled={jobs && jobs.backgroundJobsEnabled && jobs.backupEnabled}
      />
    </>
  );
}
