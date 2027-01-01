import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from "react";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { authClient, getSignupFetchOptions } from "../lib/auth-client";
import { createQueryClient } from "../lib/queryClient";
import { AUTH_CHANGE_KEY, cancelIdentityRequests } from "../lib/identity";
import { clearPrivateData } from "../lib/swControl";
import { getSubscriptions } from "../api";
import { resolveSession } from "../lib/sessionBootstrap";
import type { UserSubscriptions } from "../types";
import {
  offlineSession,
  rememberSession,
  clearOfflineData,
  setOfflineAccount,
  replayWatchlist,
} from "../lib/offline";

interface User {
  id: string;
  username: string;
  display_name: string | null;
  auth_provider: string;
  has_email?: boolean;
  is_admin: boolean;
}

interface AuthProviders {
  local: boolean;
  oidc: { name: string; providerId: string } | null;
  passkey?: boolean;
  signupInviteOnly?: boolean;
}

// Keep sign-in forms hidden until the server confirms the enabled methods.
// A transient failure must never expose local credentials on an SSO-only host.
async function loadProviders(): Promise<AuthProviders> {
  try {
    const response = await fetch("/api/auth/custom/providers", {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      const { local, oidc, passkey, signupInviteOnly } = await response.json();
      return {
        local: local === true,
        passkey: local === true && passkey === true,
        signupInviteOnly: signupInviteOnly === true,
        oidc:
          typeof oidc?.name === "string" && typeof oidc.providerId === "string"
            ? { name: oidc.name, providerId: oidc.providerId }
            : null,
      };
    }
  } catch {
    // Login provides a retry action when no methods could be loaded.
  }
  return {
    local: false,
    passkey: false,
    oidc: null,
    signupInviteOnly: false,
  };
}

export type SessionStatus =
  | "authenticated"
  | "unauthenticated"
  | "unknown"
  | "offline";

interface AuthContextType {
  user: User | null;
  providers: AuthProviders | null;
  loading: boolean;
  sessionStatus: SessionStatus;
  subscriptions: UserSubscriptions | null;
  subscriptionsStatus: "idle" | "loading" | "success" | "error";
  refreshSubscriptions: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  signup: (
    username: string,
    email: string,
    password: string,
    name: string,
    invitationCode?: string,
  ) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextType>(null!);

export function useAuth() {
  return useContext(AuthContext);
}

interface BetterAuthSessionData {
  session?: { expiresAt?: string };
  user?: {
    id: string;
    name?: string | null;
    username?: string | null;
    email?: string | null;
    role?: string | null;
  } | null;
}

function mapSessionToUser(session: BetterAuthSessionData | null): User | null {
  if (!session?.user) return null;
  const u = session.user;
  return {
    id: u.id,
    username: u.username || u.name || "",
    display_name: u.name || null,
    auth_provider: "local",
    // The bootstrap admin has no email to match. Keep the actual address
    // out of the offline session saved by this provider.
    has_email: Boolean(u.email),
    is_admin: u.role === "admin",
  };
}

function announceIdentity(
  phase: "changing" | "settled",
  nonce = crypto.randomUUID(),
) {
  try {
    localStorage.setItem(AUTH_CHANGE_KEY, JSON.stringify({ phase, nonce }));
  } catch {
    // Storage-disabled browsers still isolate this tab; focus rechecks the session.
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [identity, setIdentity] = useState(() => ({
    user: null as User | null,
    client: createQueryClient(null),
    epoch: 0,
  }));
  const current = useRef(identity);
  const sessionRequest = useRef(0);
  const changing = useRef(false);
  const [providers, setProviders] = useState<AuthProviders | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionStatus, setSessionStatus] = useState<SessionStatus>("unknown");
  const [subscriptions, setSubscriptions] = useState<UserSubscriptions | null>(
    null,
  );

  const [subscriptionsStatus, setSubscriptionsStatus] =
    useState<AuthContextType["subscriptionsStatus"]>("idle");
  const subscriptionsRequest = useRef<AbortController | null>(null);

  const replaceIdentity = useCallback((user: User | null) => {
    setOfflineAccount(user?.id ?? null);
    cancelIdentityRequests();
    subscriptionsRequest.current?.abort();
    void current.current.client.cancelQueries();
    current.current.client.clear();
    // Open toasts outlive the remount below and may hold private text.
    toast.dismiss();
    const next = {
      user,
      client: createQueryClient(user?.id ?? null),
      epoch: current.current.epoch + 1,
    };
    current.current = next;
    setIdentity(next);
    setSubscriptions(null);
    setSubscriptionsStatus("idle");
    void clearPrivateData();
    return next.epoch;
  }, []);

  const refreshSubscriptions = useCallback(async () => {
    const epoch = current.current.epoch;
    if (!current.current.user) return;
    // A settings save must read fresh preferences, even if an older focus
    // refresh is still pending. Only the newest request may publish its result.
    subscriptionsRequest.current?.abort();
    const controller = new AbortController();
    subscriptionsRequest.current = controller;
    setSubscriptionsStatus("loading");
    try {
      const data = await getSubscriptions(controller.signal);
      if (epoch !== current.current.epoch || controller.signal.aborted) return;
      setSubscriptions(data);
      setSubscriptionsStatus("success");
    } catch {
      if (epoch !== current.current.epoch || controller.signal.aborted) return;
      setSubscriptionsStatus("error");
    }
  }, []);

  const refreshSession = useCallback(
    async (announce = true) => {
      const request = ++sessionRequest.current;
      const epoch = current.current.epoch;
      const { verdict, data } = navigator.onLine
        ? await resolveSession(() =>
            authClient.getSession({
              query: { disableCookieCache: true },
              fetchOptions: { timeout: 5000 },
            }),
          )
        : { verdict: "indeterminate" as const, data: null };
      const saved = verdict === "authenticated" ? await offlineSession() : null;
      if (request !== sessionRequest.current || epoch !== current.current.epoch)
        return;
      if (verdict !== "indeterminate") {
        const user =
          verdict === "authenticated"
            ? mapSessionToUser(data as BetterAuthSessionData | null)
            : null;
        if (user?.id !== current.current.user?.id) {
          // A pageshow/focus check can win startup before the in-memory user is
          // restored. Revalidating that same saved account must not invalidate
          // its offline revision and discard durable pending writes.
          if (announce && (!user || user.id !== saved?.user.id))
            announceIdentity("settled");
          replaceIdentity(user);
        } else {
          const next = { ...current.current, user };
          current.current = next;
          setIdentity(next);
        }
        setSessionStatus(user ? "authenticated" : "unauthenticated");
        if (user) {
          await rememberSession(
            user,
            (data as BetterAuthSessionData)?.session?.expiresAt,
          ).catch(() => {});
          if (request !== sessionRequest.current || changing.current) return;
          void replayWatchlist(user.id).catch(() =>
            window.dispatchEvent(new Event("offline:sync-error")),
          );
        } else {
          await clearOfflineData().catch(() => {});
        }
        void refreshSubscriptions();
      } else if (!changing.current) {
        const saved = await offlineSession();
        if (
          request !== sessionRequest.current ||
          epoch !== current.current.epoch
        )
          return;
        if (saved) {
          if (saved.user.id !== current.current.user?.id)
            replaceIdentity(saved.user);
          setOfflineAccount(saved.user.id);
          setSessionStatus("offline");
        } else {
          replaceIdentity(null);
          setSessionStatus("unknown");
        }
      }
      setLoading(false);
    },
    [replaceIdentity, refreshSubscriptions],
  );

  const refresh = useCallback(() => refreshSession(), [refreshSession]);
  useEffect(() => {
    if (sessionStatus !== "offline") return;
    const interval = setInterval(() => {
      void refreshSession(false);
    }, 30_000);
    return () => clearInterval(interval);
  }, [sessionStatus, refreshSession]);
  const cancelRefresh = useCallback(() => {
    ++sessionRequest.current;
  }, []);

  useEffect(() => {
    let cancelled = false;
    void clearPrivateData();
    void refreshSession(false);
    void loadProviders().then((data) => {
      if (!cancelled) setProviders(data);
    });
    return () => {
      cancelled = true;
      cancelRefresh();
    };
  }, [refreshSession, cancelRefresh]);

  useEffect(() => {
    const unauthorized = () => {
      void clearOfflineData().catch(() => {});
      replaceIdentity(null);
      setSessionStatus("unauthenticated");
      setLoading(false);
      announceIdentity("settled");
    };
    const storage = (event: StorageEvent) => {
      if (event.key !== AUTH_CHANGE_KEY) return;
      replaceIdentity(null);
      setSessionStatus("unknown");
      setLoading(true);
      // Clear immediately, then wait for the cookie-changing operation to finish.
      try {
        changing.current =
          JSON.parse(event.newValue ?? "null")?.phase === "changing";
        if (changing.current) return;
      } catch {
        changing.current = false;
        /* Revalidate malformed/cleared revision markers too. */
      }
      void refreshSession(false);
    };
    const revalidate = () => {
      if (!changing.current) void refreshSession();
    };
    window.addEventListener("auth:unauthorized", unauthorized);
    window.addEventListener("storage", storage);
    window.addEventListener("focus", revalidate);
    window.addEventListener("pageshow", revalidate);
    window.addEventListener("online", revalidate);
    window.addEventListener("offline", revalidate);
    window.addEventListener("offline:retry", revalidate);
    const synced = () => {
      void current.current.client.invalidateQueries();
    };
    window.addEventListener("offline:synced", synced);
    return () => {
      window.removeEventListener("auth:unauthorized", unauthorized);
      window.removeEventListener("storage", storage);
      window.removeEventListener("focus", revalidate);
      window.removeEventListener("pageshow", revalidate);
      window.removeEventListener("online", revalidate);
      window.removeEventListener("offline", revalidate);
      window.removeEventListener("offline:retry", revalidate);
      window.removeEventListener("offline:synced", synced);
    };
  }, [replaceIdentity, refreshSession]);

  const changeSession = async (
    operation: () => Promise<{ error?: { message?: string } | null }>,
  ) => {
    const nonce = crypto.randomUUID();
    changing.current = true;
    announceIdentity("changing", nonce);
    // Keep a signed-out form mounted so it can display failed login/signup
    // errors. A successful identity change remounts the complete private tree.
    if (current.current.user) {
      replaceIdentity(null);
      setLoading(true);
      setSessionStatus("unknown");
    }
    try {
      await clearOfflineData().catch(() => {});
      await clearPrivateData();
      const result = await operation();
      if (result.error)
        throw new Error(result.error.message || "Authentication failed");
    } finally {
      changing.current = false;
      await refreshSession(false);
      announceIdentity("settled", nonce);
    }
  };

  const login = (username: string, password: string) =>
    changeSession(() => authClient.signIn.username({ username, password }));
  const signup = (
    username: string,
    email: string,
    password: string,
    name: string,
    invitationCode?: string,
  ) =>
    changeSession(() =>
      authClient.signUp.email(
        { username, email, password, name },
        getSignupFetchOptions(invitationCode),
      ),
    );
  const logout = () => changeSession(() => authClient.signOut());

  return (
    <AuthContext
      value={{
        user: identity.user,
        providers,
        loading,
        sessionStatus,
        subscriptions,
        subscriptionsStatus,
        refreshSubscriptions,
        login,
        signup,
        logout,
        refresh,
      }}
    >
      <QueryClientProvider key={identity.epoch} client={identity.client}>
        {loading ? (
          <div
            role="status"
            aria-label="Loading Remindarr"
            className="flex min-h-dvh flex-col items-center justify-center gap-6 px-6"
            style={{
              background: "var(--background)",
              color: "var(--foreground)",
            }}
          >
            <div className="flex items-center gap-3" aria-hidden="true">
              <div className="flex size-10 items-center justify-center rounded-lg bg-primary text-xl font-extrabold text-primary-foreground">
                R
              </div>
              <span className="text-2xl font-bold tracking-tight">
                Remindarr
              </span>
            </div>
            <div
              aria-hidden="true"
              className="size-5 rounded-full border-2 border-current border-t-transparent opacity-50 motion-safe:animate-spin"
            />
          </div>
        ) : (
          children
        )}
        {import.meta.env.DEV && <ReactQueryDevtools initialIsOpen={false} />}
      </QueryClientProvider>
    </AuthContext>
  );
}
