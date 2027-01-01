import { useState, useEffect, useRef } from "react";
import { useSearchParams, Link } from "react-router";
import { Trans, useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  Plus,
  Trash2,
  Clock,
  CheckCircle2,
  XCircle,
  UserPlus,
} from "lucide-react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import * as api from "../api";
import { useAuth } from "../context/AuthContext";
import type { InvitationItem } from "../types";
import ShareButton from "../components/ShareButton";
import { formatDate } from "../components/title-detail/utils";

type RedeemResult =
  | { status: "success"; inviterName: string }
  | { status: "error"; message: string }
  | null;

function getInviteUrl(code: string): string {
  return `${window.location.origin}/invite?code=${code}`;
}

function getStatus(inv: InvitationItem): "pending" | "used" | "expired" {
  if (inv.used_at) return "used";
  if (new Date(inv.expires_at) < new Date()) return "expired";
  return "pending";
}

export default function InvitePage() {
  const { t } = useTranslation();
  const { providers } = useAuth();
  const requiredProvider =
    providers?.local === false ? providers.oidc?.name : undefined;
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [redeemResult, setRedeemResult] = useState<RedeemResult>(null);
  const [redeeming, setRedeeming] = useState(false);
  const submittedCode = useRef<string | null>(null);

  const { data: invitationsData, isLoading } = useQuery({
    queryKey: ["invitations"],
    queryFn: ({ signal }) => api.getInvitations(signal),
  });

  const invitations = (invitationsData?.invitations ?? [])
    .slice()
    .sort(
      (a, b) =>
        new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    );

  const createMutation = useMutation({
    mutationFn: () => api.createInvitation(),
    onSuccess: () => toast.success(t("invite.created")),
    onError: (err: unknown) =>
      toast.error(err instanceof Error ? err.message : String(err)),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["invitations"] }),
  });

  // Revoking a pending invitation and removing an expired one are the same
  // DELETE; only the confirmation text differs.
  const revokeMutation = useMutation({
    mutationFn: ({ id }: { id: string; expired: boolean }) =>
      api.revokeInvitation(id),
    onSuccess: (_data, { expired }) =>
      toast.success(t(expired ? "invite.removed" : "invite.revoked")),
    onError: (err: unknown) =>
      toast.error(err instanceof Error ? err.message : String(err)),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["invitations"] }),
  });

  // Auto-redeem from URL query parameter
  useEffect(() => {
    const code = searchParams.get("code");
    if (!code) {
      submittedCode.current = null;
      return;
    }
    // The router can still show the old URL after the request finishes.
    // Send each one-time code only once, including under React Strict Mode.
    if (redeeming || submittedCode.current === code) return;
    submittedCode.current = code;

    setRedeeming(true); // eslint-disable-line react-hooks/set-state-in-effect -- URL-driven request
    api
      .redeemInvitation(code)
      .then((result) => {
        const inviterName =
          result.inviter.display_name || result.inviter.username;
        setRedeemResult({ status: "success", inviterName });
        toast.success(t("invite.redeemSuccess", { name: inviterName }));
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        setRedeemResult({ status: "error", message });
        toast.error(message);
      })
      .finally(() => {
        setRedeeming(false);
        // Remove code from URL
        setSearchParams({}, { replace: true });
      });
  }, [searchParams, setSearchParams, redeeming, t]);

  return (
    <div className="w-full max-w-2xl mx-auto space-y-6">
      <div className="flex items-center gap-3">
        <UserPlus className="size-6 text-primary-text" />
        <h1 className="text-2xl font-bold text-foreground">
          {t("invite.title")}
        </h1>
      </div>

      {/* Redeem result banner */}
      {redeemResult && (
        <div
          className={`p-4 rounded-md border text-sm ${
            redeemResult.status === "success"
              ? "bg-success/20 border-success text-success"
              : "bg-destructive-soft border-destructive/40 text-destructive"
          }`}
        >
          {redeemResult.status === "success"
            ? t("invite.redeemSuccess", { name: redeemResult.inviterName })
            : redeemResult.message}
        </div>
      )}

      {redeeming && (
        <div className="text-center py-8 text-muted-foreground">
          {t("invite.redeeming")}
        </div>
      )}

      {/* Generate button */}
      {requiredProvider && (
        <p className="text-sm text-muted-foreground">
          {t("invite.providerRequired", { provider: requiredProvider })}
        </p>
      )}
      <button
        onClick={() => createMutation.mutate()}
        disabled={createMutation.isPending}
        className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-primary hover:bg-primary/90 text-primary-foreground font-semibold rounded-md transition-colors disabled:opacity-50 cursor-pointer"
      >
        <Plus className="size-4" />
        {createMutation.isPending
          ? t("invite.creating")
          : t("invite.createLink")}
      </button>

      {/* Invitations list */}
      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="bg-card rounded-md p-4 animate-pulse h-24"
            />
          ))}
        </div>
      ) : invitations.length === 0 ? (
        <p className="text-center py-8 text-muted-foreground">
          {t("invite.empty")}
        </p>
      ) : (
        <div className="space-y-3">
          {invitations.map((inv) => (
            <InvitationCard
              key={inv.id}
              invitation={inv}
              requiredProvider={requiredProvider}
              revoking={
                revokeMutation.isPending &&
                revokeMutation.variables?.id === inv.id
              }
              onRevoke={(id, expired) => revokeMutation.mutate({ id, expired })}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function InvitationCard({
  invitation,
  requiredProvider,
  revoking,
  onRevoke,
}: {
  invitation: InvitationItem;
  requiredProvider?: string;
  revoking: boolean;
  onRevoke: (id: string, expired: boolean) => void;
}) {
  const { t } = useTranslation();
  const status = getStatus(invitation);
  // ponytail: the code itself is not shown; Share hands out the full link.
  const inviteUrl = getInviteUrl(invitation.code);

  return (
    <div
      className={`rounded-md p-4 border transition-colors ${
        status === "used"
          ? "bg-success/20 border-success/40"
          : "bg-card border-border"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <StatusBadge status={status} usedBy={invitation.used_by} />
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>
            {t("invite.created_at")}:{" "}
            {formatDate(invitation.created_at, { withTime: true })}
          </span>
          {status === "used" ? (
            <span>
              {t("invite.used_at")}:{" "}
              {formatDate(invitation.used_at, { withTime: true })}
            </span>
          ) : (
            <span>
              {t("invite.expires_at")}:{" "}
              {formatDate(invitation.expires_at, { withTime: true })}
            </span>
          )}
        </div>
      </div>

      {status === "pending" && (
        <div className="flex items-center gap-2 mt-3">
          <ShareButton
            title={t("invite.shareTitle")}
            text={
              requiredProvider
                ? t("invite.shareViaProvider", { provider: requiredProvider })
                : t("invite.shareText")
            }
            url={inviteUrl}
          />
          <button
            onClick={() => onRevoke(invitation.id, false)}
            disabled={revoking}
            className="min-h-8 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm text-xs font-medium transition-colors cursor-pointer bg-destructive-soft text-destructive hover:bg-destructive-soft/80 hover:text-destructive disabled:opacity-50"
          >
            <Trash2 className="size-3.5" />
            {revoking ? t("invite.revoking") : t("invite.revoke")}
          </button>
        </div>
      )}

      {status === "expired" && (
        <div className="flex items-center gap-2 mt-3">
          <button
            onClick={() => onRevoke(invitation.id, true)}
            disabled={revoking}
            className="min-h-8 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm text-xs font-medium transition-colors cursor-pointer bg-muted text-muted-foreground hover:bg-muted-hover hover:text-foreground disabled:opacity-50"
          >
            <Trash2 className="size-3.5" />
            {revoking ? t("invite.removing") : t("invite.remove")}
          </button>
        </div>
      )}
    </div>
  );
}

function StatusBadge({
  status,
  usedBy,
}: {
  status: "pending" | "used" | "expired";
  usedBy: InvitationItem["used_by"];
}) {
  const { t } = useTranslation();

  if (status === "used") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
        <CheckCircle2 className="size-3.5" />
        {usedBy ? (
          <span>
            <Trans
              i18nKey="invite.statusUsed"
              values={{ username: usedBy.username }}
              components={{
                profile: (
                  <Link
                    to={`/user/${usedBy.username}`}
                    className="text-primary-text hover:underline"
                  />
                ),
              }}
            />
          </span>
        ) : (
          t("invite.statusUsedDeleted")
        )}
      </span>
    );
  }

  if (status === "expired") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
        <XCircle className="size-3.5" />
        {t("invite.statusExpired")}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-primary-text">
      <Clock className="size-3.5" />
      {t("invite.statusPending")}
    </span>
  );
}
