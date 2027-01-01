import { invalidateLibrary } from "../../lib/invalidateLibrary";
import { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import * as api from "../../api";
import type { Integration, PlexServer } from "../../api";
import {
  SCard,
  SStatusPill,
  SHint,
  SButton,
  SInput,
  SLabel,
  SMessage,
} from "../../components/settings/kit";
import QueryError from "../../components/QueryError";
import { ConfirmButton } from "../../components/settings/ConfirmButton";
import { cn } from "@/lib/utils";

type ConnectStep =
  | { type: "idle" }
  | { type: "waiting"; pinId: number; authUrl: string }
  | { type: "pick_server"; authToken: string; servers: PlexServer[] };

const PLEX_POPUP_FEATURES =
  "width=800,height=700,menubar=no,toolbar=no,location=no,status=no";
const PIN_POLL_INTERVAL_MS = 2000;

function PlexSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [step, setStep] = useState<ConnectStep>({ type: "idle" });
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState<string | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);
  const [refreshingServers, setRefreshingServers] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const [selectedServer, setSelectedServer] = useState<PlexServer | null>(null);
  const [selectedUri, setSelectedUri] = useState("");
  const [syncMovies, setSyncMovies] = useState(true);
  const [syncEpisodes, setSyncEpisodes] = useState(true);

  const { data, isLoading: loading } = useQuery({
    queryKey: ["integrations"],
    queryFn: ({ signal }) => api.getIntegrations(signal),
  });

  const integrations = (data?.integrations ?? []).filter(
    (i) => i.provider === "plex",
  );

  const deleteIntegrationMutation = useMutation({
    mutationFn: (id: string) => api.deleteIntegration(id),
    onSuccess: () => setMsg(t("settings.plex.disconnected")),
    onError: () => {
      setErr(t("settings.plex.disconnectError"));
      toast.error(t("settings.plex.disconnectError"));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["integrations"] }),
  });

  useEffect(() => {
    if (step.type !== "waiting") return;
    const timer = setInterval(async () => {
      try {
        const result = await api.checkPlexPin(step.pinId);
        if (!result.resolved) return;
        clearInterval(timer);
        const servers = result.servers ?? [];
        if (servers.length === 0) {
          setErr(t("settings.plex.noServers"));
          setStep({ type: "idle" });
          return;
        }
        setStep({ type: "pick_server", authToken: result.authToken!, servers });
        setSelectedServer(servers[0]);
        const firstConn =
          servers[0].connections.find((c) => !c.relay) ??
          servers[0].connections[0];
        setSelectedUri(firstConn?.uri ?? "");
      } catch {
        // Silently retry on next interval
      }
    }, PIN_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [step, t]);

  async function handleConnect() {
    setMsg("");
    setErr("");
    try {
      const { pinId, authUrl } = await api.createPlexPin();
      window.open(authUrl, "plex_auth", PLEX_POPUP_FEATURES);
      setStep({ type: "waiting", pinId, authUrl });
    } catch {
      setErr(t("settings.plex.authError"));
    }
  }

  function handleCancelConnect() {
    setStep({ type: "idle" });
    setSelectedServer(null);
    setSelectedUri("");
    setErr("");
  }

  function selectServer(server: PlexServer) {
    setSelectedServer(server);
    const firstConn =
      server.connections.find((c) => !c.relay) ?? server.connections[0];
    setSelectedUri(firstConn?.uri ?? "");
  }

  async function handleRefreshServers() {
    if (step.type !== "pick_server") return;
    setRefreshingServers(true);
    setErr("");
    try {
      const { servers } = await api.refreshPlexServers(step.authToken);
      setStep({ type: "pick_server", authToken: step.authToken, servers });
      if (servers.length > 0) {
        const current = selectedServer
          ? servers.find(
              (s) => s.clientIdentifier === selectedServer.clientIdentifier,
            )
          : null;
        selectServer(current ?? servers[0]);
      }
    } catch {
      setErr(t("settings.plex.refreshError"));
    } finally {
      setRefreshingServers(false);
    }
  }

  async function handleSaveServer() {
    if (step.type !== "pick_server" || !selectedServer || !selectedUri) return;
    setSaving(true);
    setErr("");
    try {
      await api.createIntegration({
        provider: "plex",
        config: {
          plexToken: step.authToken,
          serverUrl: selectedUri,
          serverId: selectedServer.clientIdentifier,
          serverName: selectedServer.name,
          syncMovies,
          syncEpisodes,
        },
      });
      setStep({ type: "idle" });
      setMsg(t("settings.plex.connected"));
      void qc.invalidateQueries({ queryKey: ["integrations"] });
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : t("settings.plex.saveError"));
    } finally {
      setSaving(false);
    }
  }

  async function handleSync(id: string) {
    setMsg("");
    setErr("");
    setSyncing(id);
    try {
      const result = await api.triggerPlexSync(id);
      if (result.success) {
        setMsg(
          t("settings.plex.syncComplete", {
            movies: result.moviesMarked ?? 0,
            episodes: result.episodesMarked ?? 0,
          }),
        );
      } else {
        setErr(result.error ?? t("settings.plex.syncError"));
      }
      void qc.invalidateQueries({ queryKey: ["integrations"] });
    } catch {
      setErr(t("settings.plex.syncError"));
    } finally {
      setSyncing(null);
    }
  }

  async function handleToggle(integration: Integration) {
    setMsg("");
    setErr("");
    setToggling(integration.id);
    try {
      await api.updateIntegration(integration.id, {
        enabled: !integration.enabled,
      });
      void qc.invalidateQueries({ queryKey: ["integrations"] });
    } catch {
      setErr(t("settings.plex.updateError"));
    } finally {
      setToggling(null);
    }
  }

  async function handleDelete(id: string) {
    setMsg("");
    setErr("");
    deleteIntegrationMutation.mutate(id);
  }

  function formatSyncTime(iso: string | null) {
    if (!iso) return t("settings.plex.never");
    try {
      return new Date(iso).toLocaleString();
    } catch {
      return iso;
    }
  }

  if (loading) return null;

  return (
    <SCard title="Plex" subtitle={t("settings.plex.subtitle")}>
      <div className="space-y-3">
        {msg && <SMessage kind="success">{msg}</SMessage>}
        {err && <SMessage kind="error">{err}</SMessage>}

        {integrations.length > 0 && (
          <div className="space-y-2">
            {integrations.map((integration) => (
              <div
                key={integration.id}
                className="p-3.5 bg-muted border border-border rounded-[10px] flex flex-col sm:flex-row sm:items-center gap-3"
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap mb-1">
                    <div className="text-sm font-bold text-foreground truncate">
                      {integration.name}
                    </div>
                    <SStatusPill kind={integration.enabled ? "ok" : "neutral"}>
                      {integration.enabled
                        ? t("settings.enabled")
                        : t("settings.disabled")}
                    </SStatusPill>
                  </div>
                  <div className="text-[11px] text-muted-foreground font-mono space-y-0.5">
                    <div className="truncate">
                      {integration.config.serverUrl}
                    </div>
                    <div>
                      {t("settings.plex.lastSync", {
                        time: formatSyncTime(integration.last_sync_at),
                      })}
                    </div>
                    {integration.last_sync_error && (
                      <div className="text-destructive">
                        {t("settings.plex.lastError", {
                          message: integration.last_sync_error,
                        })}
                      </div>
                    )}
                    <div className="flex gap-3 pt-1">
                      <span
                        className={
                          integration.config.syncMovies
                            ? "text-foreground-secondary"
                            : "text-muted-foreground"
                        }
                      >
                        {t("settings.plex.movies")}
                      </span>
                      <span
                        className={
                          integration.config.syncEpisodes
                            ? "text-foreground-secondary"
                            : "text-muted-foreground"
                        }
                      >
                        {t("settings.plex.episodes")}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5 shrink-0">
                  <SButton
                    variant="ghost"
                    small
                    onClick={() => handleToggle(integration)}
                    disabled={toggling === integration.id}
                  >
                    {toggling === integration.id
                      ? "..."
                      : integration.enabled
                        ? t("profile.disablePush")
                        : t("profile.enablePush")}
                  </SButton>
                  <SButton
                    small
                    onClick={() => handleSync(integration.id)}
                    disabled={
                      syncing === integration.id || !integration.enabled
                    }
                  >
                    {syncing === integration.id
                      ? t("settings.plex.syncing")
                      : t("settings.plex.syncNow")}
                  </SButton>
                  <SButton
                    variant="outline"
                    small
                    danger
                    onClick={() => handleDelete(integration.id)}
                  >
                    {t("settings.plex.disconnect")}
                  </SButton>
                </div>
              </div>
            ))}
          </div>
        )}

        {step.type === "idle" && (
          <SButton onClick={handleConnect}>
            {t("settings.plex.connect")}
          </SButton>
        )}

        {step.type === "waiting" && (
          <SHint kind="amber">
            <div className="mb-2">{t("settings.plex.waiting")}</div>
            <div className="text-[11px] text-muted-foreground mb-3">
              {t("settings.plex.popupBlocked")}{" "}
              <a
                href={step.authUrl}
                target="plex_auth"
                rel="noopener noreferrer"
                className="text-primary-text hover:text-primary-text underline"
              >
                {t("settings.plex.openAuthPage")}
              </a>
            </div>
            <SButton variant="ghost" small onClick={handleCancelConnect}>
              {t("common.cancel")}
            </SButton>
          </SHint>
        )}

        {step.type === "pick_server" && (
          <div className="bg-muted rounded-[10px] p-4 space-y-4">
            <div className="text-sm font-semibold text-foreground">
              {t("settings.plex.selectServer")}
            </div>

            <div className="space-y-2">
              {step.servers.map((server) => (
                <label
                  key={server.clientIdentifier}
                  className="flex items-center gap-3 cursor-pointer"
                >
                  <input
                    type="radio"
                    name="plex_server"
                    checked={
                      selectedServer?.clientIdentifier ===
                      server.clientIdentifier
                    }
                    onChange={() => selectServer(server)}
                    className="accent-primary"
                  />
                  <span className="text-sm text-foreground">{server.name}</span>
                </label>
              ))}
            </div>

            {selectedServer && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <SLabel>{t("settings.plex.connectionUrl")}</SLabel>
                  <button
                    onClick={handleRefreshServers}
                    disabled={refreshingServers}
                    className="text-[11px] text-primary-text hover:text-primary-text transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {refreshingServers
                      ? t("settings.plex.refreshing")
                      : t("settings.plex.refresh")}
                  </button>
                </div>
                <select
                  value={selectedUri}
                  onChange={(e) => setSelectedUri(e.target.value)}
                  className="w-full px-3 py-2.5 bg-muted border border-border rounded-md text-foreground text-[13px] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-border"
                >
                  {selectedServer.connections.map((conn) => (
                    <option key={conn.uri} value={conn.uri}>
                      {conn.uri}
                      {conn.local
                        ? ` (${t("settings.plex.local")})`
                        : conn.relay
                          ? ` (${t("settings.plex.relay")})`
                          : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <SLabel>{t("settings.plex.syncOptions")}</SLabel>
              <div className="space-y-2">
                <label className="flex items-center gap-2 text-sm text-foreground-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={syncMovies}
                    onChange={(e) => setSyncMovies(e.target.checked)}
                    className="accent-primary"
                  />
                  {t("settings.plex.syncMovies")}
                </label>
                <label className="flex items-center gap-2 text-sm text-foreground-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={syncEpisodes}
                    onChange={(e) => setSyncEpisodes(e.target.checked)}
                    className="accent-primary"
                  />
                  {t("settings.plex.syncEpisodes")}
                </label>
              </div>
            </div>

            <div className="flex gap-2 flex-wrap">
              <SButton
                onClick={handleSaveServer}
                disabled={saving || !selectedServer || !selectedUri}
              >
                {saving
                  ? t("settings.plex.connecting")
                  : t("settings.plex.connectServer")}
              </SButton>
              <SButton variant="ghost" onClick={handleCancelConnect}>
                {t("common.cancel")}
              </SButton>
            </div>
          </div>
        )}
      </div>
    </SCard>
  );
}

function JellyfinSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [profileName, setProfileName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["jellyfin-profile"],
    queryFn: ({ signal }) => api.getJellyfinProfile(signal),
  });

  const profileNameValue = profileName ?? data?.profileName ?? "";

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    setMsg("");
    setErr("");
    setSaving(true);
    try {
      const result = await api.updateJellyfinProfile(profileNameValue.trim());
      setProfileName(result.profileName);
      setMsg(
        result.syncQueued
          ? t("settings.jellyfin.syncQueued")
          : t("settings.jellyfin.saved"),
      );
      void qc.invalidateQueries({ queryKey: ["jellyfin-profile"] });
    } catch (error: unknown) {
      setErr(
        error instanceof Error
          ? error.message
          : t("settings.jellyfin.saveError"),
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleSync() {
    setMsg("");
    setErr("");
    setSyncing(true);
    try {
      await api.triggerJellyfinSync();
      setMsg(t("settings.jellyfin.syncQueued"));
    } catch (error: unknown) {
      setErr(
        error instanceof Error
          ? error.message
          : t("settings.jellyfin.syncError"),
      );
    } finally {
      setSyncing(false);
    }
  }

  if (isLoading) return null;

  return (
    <SCard title="Jellyfin" subtitle={t("settings.jellyfin.subtitle")}>
      <div className="space-y-3">
        {msg && (
          <div role="status">
            <SMessage kind="success">{msg}</SMessage>
          </div>
        )}
        {err && (
          <div role="alert">
            <SMessage kind="error">{err}</SMessage>
          </div>
        )}
        {isError ? (
          <QueryError onRetry={() => void refetch()} />
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              {data?.serverConfigured
                ? t("settings.jellyfin.serverConfigured")
                : t("settings.jellyfin.serverNotConfigured")}
            </p>
            <form
              onSubmit={(event) => void handleSave(event)}
              className="space-y-3"
            >
              <div>
                <SLabel htmlFor="jellyfin-profile-name">
                  {t("settings.jellyfin.profileName")}
                </SLabel>
                <SInput
                  id="jellyfin-profile-name"
                  value={profileNameValue}
                  onChange={setProfileName}
                  autoComplete="off"
                  placeholder={t("settings.jellyfin.profilePlaceholder")}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <SButton type="submit" disabled={saving}>
                  {saving
                    ? t("settings.jellyfin.saving")
                    : t("settings.jellyfin.save")}
                </SButton>
                <SButton
                  type="button"
                  variant="outline"
                  onClick={() => void handleSync()}
                  disabled={
                    !data?.serverConfigured ||
                    !profileNameValue.trim() ||
                    syncing
                  }
                >
                  {syncing
                    ? t("settings.jellyfin.syncing")
                    : t("settings.jellyfin.syncNow")}
                </SButton>
              </div>
            </form>
          </>
        )}
      </div>
    </SCard>
  );
}

type FeedFlavor = {
  key: string;
  labelKey: string;
  path: string;
};

const FEED_FLAVORS: FeedFlavor[] = [
  { key: "combined", labelKey: "feed.combined", path: "calendar.ics" },
  { key: "episodes", labelKey: "feed.episodesOnly", path: "episodes.ics" },
  { key: "releases", labelKey: "feed.releasesOnly", path: "releases.ics" },
  { key: "streaming", labelKey: "feed.streamingAlerts", path: "streaming.ics" },
];

function CalendarFeedSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const {
    data,
    isLoading: loadingToken,
    isLoadingError,
    refetch,
  } = useQuery({
    queryKey: ["feed-token"],
    queryFn: ({ signal }) => api.getFeedToken(signal),
  });
  const token = data?.token ?? null;

  const regenerateMutation = useMutation({
    mutationFn: () => api.regenerateFeedToken(),
    onError: () => toast.error(t("feed.regenerateError")),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["feed-token"] }),
  });

  async function handleCopy(key: string, url: string) {
    await navigator.clipboard.writeText(url);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  }

  return (
    <SCard title={t("feed.title")} subtitle={t("feed.description")}>
      {loadingToken ? (
        <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
      ) : isLoadingError ? (
        // Not Generate: that would replace a live token without asking.
        <QueryError onRetry={() => void refetch()} />
      ) : token ? (
        <div className="space-y-3">
          {FEED_FLAVORS.map((flavor) => {
            const url = `${window.location.origin}/api/feed/${flavor.path}?token=${token}`;
            return (
              <div key={flavor.key} className="space-y-1">
                <div className="text-xs text-muted-foreground font-medium">
                  {t(flavor.labelKey)}
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <SInput
                    value={url}
                    mono
                    readOnly
                    aria-label={t(flavor.labelKey)}
                  />
                  <div className="flex gap-2 shrink-0">
                    <SButton
                      variant="ghost"
                      small
                      onClick={() => handleCopy(flavor.key, url)}
                    >
                      {copiedKey === flavor.key
                        ? t("feed.copied")
                        : t("feed.copyUrl")}
                    </SButton>
                  </div>
                </div>
              </div>
            );
          })}
          <div className="flex gap-2 pt-1">
            <ConfirmButton
              variant="ghost"
              small
              title={t("feed.regenerateConfirmTitle")}
              description={t("feed.regenerateConfirmDescription")}
              confirmLabel={t("feed.regenerate")}
              onConfirm={() => regenerateMutation.mutate()}
              disabled={regenerateMutation.isPending}
            >
              {regenerateMutation.isPending
                ? t("feed.regenerating")
                : t("feed.regenerate")}
            </ConfirmButton>
          </div>
          <SHint kind="info">{t("feed.warning")}</SHint>
        </div>
      ) : (
        <SButton
          onClick={() => regenerateMutation.mutate()}
          disabled={regenerateMutation.isPending}
        >
          {regenerateMutation.isPending
            ? t("feed.generating")
            : t("feed.generate")}
        </SButton>
      )}
    </SCard>
  );
}

function KioskSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);

  const {
    data,
    isLoading: loadingToken,
    isLoadingError,
    refetch,
  } = useQuery({
    queryKey: ["kiosk-token"],
    queryFn: ({ signal }) => api.getKioskToken(signal),
  });
  const token = data?.token ?? null;

  const regenerateMutation = useMutation({
    mutationFn: () => api.regenerateKioskToken(),
    onError: () => toast.error(t("kiosk.regenerateError")),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["kiosk-token"] }),
  });

  const revokeMutation = useMutation({
    mutationFn: () => api.revokeKioskToken(),
    onError: () => toast.error(t("kiosk.revokeError")),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["kiosk-token"] }),
  });

  async function handleCopy(url: string) {
    await navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <SCard title={t("kiosk.title")} subtitle={t("kiosk.description")}>
      {loadingToken ? (
        <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
      ) : isLoadingError ? (
        <QueryError onRetry={() => void refetch()} />
      ) : token ? (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <SInput
              value={`${window.location.origin}/kiosk/${token}`}
              mono
              readOnly
              aria-label={t("kiosk.title")}
            />
            <div className="flex gap-2 shrink-0">
              <SButton
                variant="ghost"
                small
                onClick={() =>
                  handleCopy(`${window.location.origin}/kiosk/${token}`)
                }
              >
                {copied ? t("kiosk.copied") : t("kiosk.copyUrl")}
              </SButton>
              <ConfirmButton
                variant="ghost"
                small
                title={t("kiosk.regenerateConfirmTitle")}
                description={t("kiosk.regenerateConfirmDescription")}
                confirmLabel={t("kiosk.regenerate")}
                onConfirm={() => regenerateMutation.mutate()}
                disabled={regenerateMutation.isPending}
              >
                {regenerateMutation.isPending
                  ? t("kiosk.regenerating")
                  : t("kiosk.regenerate")}
              </ConfirmButton>
              <ConfirmButton
                variant="ghost"
                small
                title={t("kiosk.revokeConfirmTitle")}
                description={t("kiosk.revokeConfirmDescription")}
                confirmLabel={t("kiosk.revoke")}
                onConfirm={() => revokeMutation.mutate()}
                disabled={revokeMutation.isPending}
              >
                {revokeMutation.isPending
                  ? t("kiosk.revoking")
                  : t("kiosk.revoke")}
              </ConfirmButton>
            </div>
          </div>
          <SHint kind="info">{t("kiosk.warning")}</SHint>
        </div>
      ) : (
        <SButton
          onClick={() => regenerateMutation.mutate()}
          disabled={regenerateMutation.isPending}
        >
          {regenerateMutation.isPending
            ? t("kiosk.generating")
            : t("kiosk.generate")}
        </SButton>
      )}
    </SCard>
  );
}

function WatchlistShareSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);

  const {
    data,
    isLoading: loadingToken,
    isLoadingError,
    refetch,
  } = useQuery({
    queryKey: ["watchlist-share-token"],
    queryFn: ({ signal }) => api.getWatchlistShareToken(signal),
  });
  const token = data?.token ?? null;

  const regenerateMutation = useMutation({
    mutationFn: () => api.regenerateWatchlistShareToken(),
    onError: () => toast.error(t("share.regenerateError")),
    onSettled: () =>
      void qc.invalidateQueries({ queryKey: ["watchlist-share-token"] }),
  });

  const revokeMutation = useMutation({
    mutationFn: () => api.revokeWatchlistShareToken(),
    onError: () => toast.error(t("share.revokeError")),
    onSettled: () =>
      void qc.invalidateQueries({ queryKey: ["watchlist-share-token"] }),
  });

  async function handleCopy(url: string) {
    await navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <SCard title={t("share.title")} subtitle={t("share.description")}>
      {loadingToken ? (
        <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
      ) : isLoadingError ? (
        <QueryError onRetry={() => void refetch()} />
      ) : token ? (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <SInput
              value={`${window.location.origin}/share/watchlist/${token}`}
              mono
              readOnly
              aria-label={t("share.title")}
            />
            <div className="flex gap-2 shrink-0">
              <SButton
                variant="ghost"
                small
                onClick={() =>
                  handleCopy(
                    `${window.location.origin}/share/watchlist/${token}`,
                  )
                }
              >
                {copied ? t("share.copied") : t("share.copyUrl")}
              </SButton>
              <ConfirmButton
                variant="ghost"
                small
                title={t("share.regenerateConfirmTitle")}
                description={t("share.regenerateConfirmDescription")}
                confirmLabel={t("share.regenerate")}
                onConfirm={() => regenerateMutation.mutate()}
                disabled={regenerateMutation.isPending}
              >
                {regenerateMutation.isPending
                  ? t("share.regenerating")
                  : t("share.regenerate")}
              </ConfirmButton>
              <ConfirmButton
                variant="ghost"
                small
                title={t("share.revokeConfirmTitle")}
                description={t("share.revokeConfirmDescription")}
                confirmLabel={t("share.revoke")}
                onConfirm={() => revokeMutation.mutate()}
                disabled={revokeMutation.isPending}
              >
                {revokeMutation.isPending
                  ? t("share.revoking")
                  : t("share.revoke")}
              </ConfirmButton>
            </div>
          </div>
          <SHint kind="info">{t("share.warning")}</SHint>
        </div>
      ) : (
        <SButton
          onClick={() => regenerateMutation.mutate()}
          disabled={regenerateMutation.isPending}
        >
          {regenerateMutation.isPending
            ? t("share.generating")
            : t("share.generate")}
        </SButton>
      )}
    </SCard>
  );
}

function WatchlistSection() {
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const { t } = useTranslation();

  async function handleExport() {
    setMsg("");
    setErr("");
    setExporting(true);
    try {
      await api.exportWatchlist();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  }

  async function handleImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setMsg("");
    setErr("");
    setImporting(true);
    try {
      const result = await api.importWatchlist(file);
      await invalidateLibrary(qc);
      setMsg(
        t("profile.importComplete", {
          imported: result.imported,
          skippedText:
            result.skipped > 0
              ? t("profile.importSkipped", { count: result.skipped })
              : "",
        }),
      );
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting(false);
      e.target.value = "";
    }
  }

  return (
    <SCard
      title={t("profile.watchlist")}
      subtitle={t("settings.dataTransfer.subtitle")}
    >
      <div className="space-y-3">
        <div role="status">
          {msg && <SMessage kind="success">{msg}</SMessage>}
        </div>
        <div role="alert">{err && <SMessage kind="error">{err}</SMessage>}</div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="p-4 bg-muted border border-border rounded-[10px]">
            <div className="text-sm font-bold text-foreground mb-1">
              {t("profile.exportWatchlist")}
            </div>
            <div className="text-xs text-muted-foreground mb-3 leading-relaxed">
              {t("profile.exportDescription")}
            </div>
            <SButton icon="↓" onClick={handleExport} disabled={exporting}>
              {exporting ? t("profile.exporting") : t("profile.export")}
            </SButton>
          </div>
          <div className="p-4 bg-muted border border-border rounded-[10px]">
            <div className="text-sm font-bold text-foreground mb-1">
              {t("profile.importWatchlist")}
            </div>
            <div className="text-xs text-muted-foreground mb-3 leading-relaxed">
              {t("profile.importDescription")}
            </div>
            <button
              type="button"
              aria-disabled={importing}
              aria-busy={importing}
              onClick={() => {
                if (!importing) fileInputRef.current?.click();
              }}
              className={cn(
                "inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold rounded-md bg-fill-subtle text-foreground-secondary border border-border hover:bg-accent transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-primary",
                importing && "opacity-50 cursor-wait",
              )}
            >
              <span aria-hidden="true">↑</span>
              {importing ? t("profile.importing") : t("profile.import")}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImport}
              className="hidden"
              disabled={importing}
              aria-label={t("profile.importWatchlist")}
            />
          </div>
        </div>
      </div>
    </SCard>
  );
}

function CsvImportSection() {
  const qc = useQueryClient();
  const [importing, setImporting] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function handleFile(file: File) {
    setMsg("");
    setErr("");
    setImporting(true);
    try {
      const result = await api.importCsv(file);
      await invalidateLibrary(qc);
      setMsg(
        t("settings.dataTransfer.csvComplete", {
          count: result.imported,
          failedText:
            result.failed > 0
              ? t("settings.dataTransfer.csvFailed", { count: result.failed })
              : "",
          skippedText:
            result.skipped > 0
              ? t("profile.importSkipped", { count: result.skipped })
              : "",
        }),
      );
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  function handleInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) void handleFile(file);
  }

  function handleDrop(e: React.DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFile(file);
  }

  return (
    <SCard title={t("import.title")} subtitle={t("import.description")}>
      <div className="space-y-3.5">
        {msg && <SMessage kind="success">{msg}</SMessage>}
        {err && <SMessage kind="error">{err}</SMessage>}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          {[
            { n: "Letterboxd", hint: t("import.letterboxdHint") },
            { n: "IMDB", hint: t("import.imdbHint") },
            { n: "Trakt", hint: t("import.traktHint") },
            { n: "TV Time", hint: t("import.tvtimeHint") },
          ].map((s) => (
            <div
              key={s.n}
              className="p-3.5 bg-muted border border-border rounded-[10px]"
            >
              <div className="text-[13px] font-bold text-foreground mb-1">
                {s.n}
              </div>
              <div className="text-[11px] text-muted-foreground font-mono leading-relaxed">
                {s.hint}
              </div>
            </div>
          ))}
        </div>

        {/* One picker: click, keyboard (the sr-only input stays focusable) or drop. */}
        <label
          className={cn(
            "block p-10 text-center border-2 border-dashed rounded-lg transition-colors cursor-pointer focus-within:ring-2 focus-within:ring-primary",
            dragOver
              ? "border-primary bg-primary-soft"
              : "border-border hover:border-input bg-fill-subtle",
            importing && "opacity-50 pointer-events-none",
          )}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
        >
          <div className="w-11 h-11 mx-auto mb-3 rounded-[10px] bg-muted text-primary-text font-mono text-xl flex items-center justify-center">
            ↓
          </div>
          <div className="text-sm font-semibold text-foreground mb-1">
            {importing ? t("import.importing") : t("import.dropHint")}
          </div>
          <div className="text-[11px] text-muted-foreground font-mono">
            .csv
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={handleInputChange}
            className="sr-only"
            disabled={importing}
          />
        </label>
      </div>
    </SCard>
  );
}

export default function IntegrationsTab() {
  return (
    <>
      <JellyfinSection />
      <PlexSection />
      <CalendarFeedSection />
      <KioskSection />
      <WatchlistShareSection />
      <WatchlistSection />
      <CsvImportSection />
    </>
  );
}
