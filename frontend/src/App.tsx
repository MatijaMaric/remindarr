import { Suspense, useState } from "react";
import {
  Routes,
  Route,
  NavLink,
  Link,
  Navigate,
  useLocation,
  useNavigate,
} from "react-router";
import { Toaster } from "sonner";
import { useTranslation } from "react-i18next";
import { useAuth } from "./context/AuthContext";
import RequireAuth from "./components/RequireAuth";
import ErrorBoundary from "./components/ErrorBoundary";
import BottomTabBar from "./components/BottomTabBar";
import UnreadBadge from "./components/UnreadBadge";
import { useUnreadRecommendationCount } from "./hooks/useUnreadRecommendationCount";
import ScrollToTop from "./components/ScrollToTop";
import OfflineIndicator from "./components/OfflineIndicator";
import InstallPrompt from "./components/InstallPrompt";
import NotificationPrompt from "./components/NotificationPrompt";
import AchievementToast from "./components/profile/AchievementToast";
import { ExternalLink, Search, Settings } from "lucide-react";
import { navLinkClass } from "./nav-utils";
import { usePushSubscriptionSync } from "./hooks/usePushSubscriptionSync";
import { useKeyboardShortcut } from "./hooks/useKeyboardShortcut";
import { useTheme } from "./hooks/useTheme";
import { useAppearance } from "./hooks/useAppearance";
import { lazyWithRetry } from "./lib/lazyWithRetry";

const KeyboardShortcutsModal = lazyWithRetry(
  () => import("./components/KeyboardShortcutsModal"),
);
const HomeRoute = lazyWithRetry(() => import("./routes/HomeRoute"));
const BrowsePage = lazyWithRetry(() => import("./pages/BrowsePage"));
const TrackedPage = lazyWithRetry(() => import("./pages/TrackedPage"));
const CalendarPage = lazyWithRetry(() => import("./pages/CalendarPage"));
const LoginPage = lazyWithRetry(() => import("./pages/LoginPage"));
const SignupPage = lazyWithRetry(() => import("./pages/SignupPage"));
const ProfilePage = lazyWithRetry(() => import("./pages/ProfilePage"));
const UserProfilePage = lazyWithRetry(() => import("./pages/UserProfilePage"));
const SettingsPage = lazyWithRetry(() => import("./pages/SettingsPage"));
const TitleDetailPage = lazyWithRetry(() => import("./pages/TitleDetailPage"));
const SeasonDetailPage = lazyWithRetry(
  () => import("./pages/SeasonDetailPage"),
);
const EpisodeDetailPage = lazyWithRetry(
  () => import("./pages/EpisodeDetailPage"),
);
const PersonPage = lazyWithRetry(() => import("./pages/PersonPage"));
const ReelsPage = lazyWithRetry(() => import("./pages/ReelsPage"));
const DiscoveryPage = lazyWithRetry(() => import("./pages/DiscoveryPage"));
const InvitePage = lazyWithRetry(() => import("./pages/InvitePage"));
const AdminUsersPage = lazyWithRetry(() => import("./pages/AdminUsersPage"));
const NotFoundPage = lazyWithRetry(() => import("./pages/NotFoundPage"));
const MorePage = lazyWithRetry(() => import("./pages/MorePage"));
const KioskPage = lazyWithRetry(() => import("./pages/KioskPage"));
const SharedWatchlistPage = lazyWithRetry(
  () => import("./pages/SharedWatchlistPage"),
);
const WrappedPage = lazyWithRetry(() => import("./pages/WrappedPage"));
const SharedWrappedPage = lazyWithRetry(
  () => import("./pages/SharedWrappedPage"),
);
const UserOverlapPage = lazyWithRetry(() => import("./pages/UserOverlapPage"));
const LeaderboardPage = lazyWithRetry(() => import("./pages/LeaderboardPage"));
const AchievementsPage = lazyWithRetry(
  () => import("./pages/AchievementsPage"),
);
const AchievementDetailPage = lazyWithRetry(
  () => import("./pages/AchievementDetailPage"),
);
const PrivacyPolicyPage = lazyWithRetry(
  () => import("./pages/PrivacyPolicyPage"),
);
const TermsOfServicePage = lazyWithRetry(
  () => import("./pages/TermsOfServicePage"),
);

// Wraps a route element in an inline ErrorBoundary so a single page crash
// shows a contained fallback instead of taking down the whole shell.
function Page({ children }: { children: React.ReactNode }) {
  return <ErrorBoundary variant="inline">{children}</ErrorBoundary>;
}

function focusOrNavigateSearch(
  navigate: ReturnType<typeof useNavigate>,
  currentPath: string,
) {
  if (currentPath === "/browse") {
    const input = document.getElementById(
      "search-input",
    ) as HTMLInputElement | null;
    if (input) {
      input.focus();
      input.select();
    }
  } else {
    navigate("/browse?focus=search");
  }
}

export default function App() {
  const { user, loading, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const isReelsPage = location.pathname === "/reels";
  const isKioskPage = location.pathname.startsWith("/kiosk/");
  usePushSubscriptionSync(!!user);
  const unreadCount = useUnreadRecommendationCount();

  const { theme } = useTheme();
  // Density, accent, motion and contrast apply on every route, not only after
  // the Appearance settings tab has loaded.
  useAppearance();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  useKeyboardShortcut("?", () => setShortcutsOpen((v) => !v));
  useKeyboardShortcut("/", () =>
    focusOrNavigateSearch(navigate, location.pathname),
  );

  return (
    <div
      className={`bg-background text-foreground w-full ${isReelsPage || isKioskPage ? "h-[100dvh] overflow-hidden" : "min-h-screen"}`}
      style={{ background: "var(--background)", color: "var(--foreground)" }}
    >
      {/* Skip to main content link */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-[100] focus:bg-primary focus:text-primary-foreground focus:px-4 focus:py-2 focus:rounded-sm focus:text-sm focus:font-medium"
      >
        {t("nav.skipToMain")}
      </a>
      {/* Hide top nav on reels page (mobile) and kiosk page (all sizes) */}
      <nav
        aria-label="Main navigation"
        className={`bg-background/80 backdrop-blur-xl border-b border-border sticky top-0 z-50 safe-top ${isKioskPage ? "hidden" : isReelsPage ? "hidden md:block" : ""}`}
      >
        <div className="max-w-[1440px] mx-auto px-4 flex items-center gap-4 2xl:gap-8 h-14">
          {/* Logo */}
          <Link
            to="/"
            className="flex items-center gap-2 shrink-0 hover:opacity-90 transition-opacity"
          >
            <img
              src="/favicon.png"
              alt=""
              width={24}
              height={24}
              className="size-6 rounded-sm select-none"
            />
            <span className="text-base font-bold text-foreground tracking-tight">
              Remindarr
            </span>
          </Link>
          {/* Desktop nav links */}
          <div className="hidden md:flex items-center gap-1">
            <NavLink
              to="/"
              end
              className={({ isActive }) => navLinkClass(isActive)}
            >
              {t("nav.home")}
            </NavLink>
            <NavLink
              to="/browse"
              className={({ isActive }) => navLinkClass(isActive)}
            >
              {t("nav.browse")}
            </NavLink>
            {user && (
              <>
                <NavLink
                  to="/calendar"
                  className={({ isActive }) => navLinkClass(isActive)}
                >
                  {t("nav.calendar")}
                </NavLink>
                <NavLink
                  to="/tracked"
                  className={({ isActive }) => navLinkClass(isActive)}
                >
                  {t("nav.tracked")}
                </NavLink>
                <NavLink
                  to="/discovery"
                  className={({ isActive }) => navLinkClass(isActive)}
                >
                  {t("nav.discovery")}
                  <UnreadBadge count={unreadCount} className="ml-1.5" />
                </NavLink>
              </>
            )}
          </div>
          <div className="flex-1" />
          {/* Search trigger: an icon from md (the Browse tab covers phones),
              the full field from lg. */}
          <button
            type="button"
            aria-keyshortcuts="/"
            aria-label={t("search.titles")}
            onClick={() => focusOrNavigateSearch(navigate, location.pathname)}
            className="hidden md:flex items-center justify-center lg:justify-start gap-2 size-9 lg:h-9 lg:w-[220px] shrink-0 lg:bg-fill-subtle lg:border border-border rounded-md lg:px-3 text-sm text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
          >
            <Search className="size-4 shrink-0" aria-hidden="true" />
            <span className="hidden lg:block flex-1 text-left">
              {t("search.titles")}
            </span>
            <span
              aria-hidden="true"
              className="hidden lg:block font-mono text-[11px]"
            >
              /
            </span>
          </button>
          {/* Desktop user section */}
          <div className="hidden md:flex items-center gap-3 shrink-0">
            {loading ? null : user ? (
              <>
                <Link
                  to={`/user/${user.username}`}
                  className="w-8 h-8 rounded-full flex items-center justify-center bg-muted font-semibold text-sm text-foreground hover:bg-muted-hover transition-colors shrink-0"
                  aria-label={user.display_name || user.username}
                  title={user.display_name || user.username}
                >
                  {(user.display_name || user.username).charAt(0).toUpperCase()}
                </Link>
                <Link
                  to="/settings"
                  className="text-muted-foreground hover:text-foreground transition-colors"
                  aria-label={t("nav.settings")}
                >
                  <Settings className="size-4" />
                </Link>
                <button
                  onClick={logout}
                  className="text-sm text-foreground-secondary hover:text-foreground transition-colors cursor-pointer"
                >
                  {t("nav.logout")}
                </button>
              </>
            ) : (
              !["/login", "/signup"].includes(location.pathname) && (
                <NavLink
                  to="/login"
                  className="text-sm text-muted-foreground hover:text-foreground transition-colors"
                >
                  {t("nav.signIn")}
                </NavLink>
              )
            )}
          </div>
        </div>
      </nav>
      <ScrollToTop />
      {!isKioskPage && <InstallPrompt />}
      <main
        id="main-content"
        className={
          isReelsPage || isKioskPage
            ? ""
            : "max-w-[1440px] mx-auto px-4 py-6 pb-28 md:pb-6"
        }
      >
        {user && !isKioskPage && <NotificationPrompt />}
        <Suspense
          fallback={
            <div className="text-center py-12 text-muted-foreground">
              Loading...
            </div>
          }
        >
          <Routes>
            <Route path="/" element={<HomeRoute />} />
            <Route
              path="/browse"
              element={
                <Page>
                  <BrowsePage />
                </Page>
              }
            />
            <Route
              path="/login"
              element={
                <Page>
                  <LoginPage />
                </Page>
              }
            />
            <Route
              path="/signup"
              element={
                <Page>
                  <SignupPage />
                </Page>
              }
            />
            <Route
              path="/tracked"
              element={
                <RequireAuth>
                  <Page>
                    <TrackedPage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/calendar"
              element={
                <RequireAuth>
                  <Page>
                    <CalendarPage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/reels"
              element={
                <RequireAuth>
                  <Page>
                    <ReelsPage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/upcoming"
              element={
                <RequireAuth>
                  <Navigate to="/calendar" replace />
                </RequireAuth>
              }
            />
            <Route
              path="/more"
              element={
                <RequireAuth>
                  <Page>
                    <MorePage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/discovery"
              element={
                <RequireAuth>
                  <Page>
                    <DiscoveryPage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/suggestions"
              element={<Navigate to="/discovery" replace />}
            />
            <Route
              path="/invite"
              element={
                <RequireAuth>
                  <Page>
                    <InvitePage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/stats"
              element={<Navigate to="/tracked?view=stats" replace />}
            />
            <Route
              path="/wrapped/:year"
              element={
                <RequireAuth>
                  <Page>
                    <WrappedPage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/wrapped"
              element={
                <RequireAuth>
                  <Page>
                    <WrappedPage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/admin/users"
              element={
                <RequireAuth>
                  <Page>
                    <AdminUsersPage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/leaderboard"
              element={
                <RequireAuth>
                  <Page>
                    <LeaderboardPage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/user/:username"
              element={
                <Page>
                  <UserProfilePage />
                </Page>
              }
            />
            <Route
              path="/u/:username/overlap/:friendUsername"
              element={
                <RequireAuth>
                  <Page>
                    <UserOverlapPage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/u/:username/achievements"
              element={
                <RequireAuth>
                  <Page>
                    <AchievementsPage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/achievements"
              element={
                <RequireAuth>
                  <Page>
                    <AchievementsPage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/achievements/:key"
              element={
                <RequireAuth>
                  <Page>
                    <AchievementDetailPage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/u/:username/achievements/:key"
              element={
                <RequireAuth>
                  <Page>
                    <AchievementDetailPage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/settings"
              element={
                <RequireAuth>
                  <Page>
                    <SettingsPage />
                  </Page>
                </RequireAuth>
              }
            />
            <Route
              path="/profile"
              element={
                <Page>
                  <ProfilePage />
                </Page>
              }
            />
            <Route
              path="/title/:id"
              element={
                <Page>
                  <TitleDetailPage />
                </Page>
              }
            />
            <Route
              path="/title/:id/season/:season"
              element={
                <Page>
                  <SeasonDetailPage />
                </Page>
              }
            />
            <Route
              path="/title/:id/season/:season/episode/:episode"
              element={
                <Page>
                  <EpisodeDetailPage />
                </Page>
              }
            />
            <Route
              path="/person/:personId"
              element={
                <Page>
                  <PersonPage />
                </Page>
              }
            />
            <Route
              path="/kiosk/:token"
              element={
                <Page>
                  <KioskPage />
                </Page>
              }
            />
            <Route
              path="/share/watchlist/:token"
              element={
                <Page>
                  <SharedWatchlistPage />
                </Page>
              }
            />
            <Route
              path="/share/wrapped/:token/:year"
              element={
                <Page>
                  <SharedWrappedPage />
                </Page>
              }
            />
            <Route
              path="/privacy"
              element={
                <Page>
                  <PrivacyPolicyPage />
                </Page>
              }
            />
            <Route
              path="/terms"
              element={
                <Page>
                  <TermsOfServicePage />
                </Page>
              }
            />
            <Route
              path="*"
              element={
                <Page>
                  <NotFoundPage />
                </Page>
              }
            />
          </Routes>
        </Suspense>
      </main>
      <footer
        className={`border-t border-border py-6 mt-8 ${isReelsPage || isKioskPage ? "hidden" : "hidden md:block"}`}
      >
        <div className="max-w-[1440px] mx-auto px-4 flex items-center justify-between text-sm text-muted-foreground">
          <span>&copy; {new Date().getFullYear()} Remindarr</span>
          <div className="flex items-center gap-4">
            <Link
              to="/privacy"
              className="text-muted-foreground hover:text-foreground transition-colors"
            >
              {t("legal.privacy")}
            </Link>
            <Link
              to="/terms"
              className="text-muted-foreground hover:text-foreground transition-colors"
            >
              {t("legal.terms")}
            </Link>
            <a
              href="https://github.com/MatijaMaric/remindarr"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground transition-colors"
            >
              <ExternalLink className="size-4" />
              GitHub
            </a>
          </div>
        </div>
      </footer>
      {!isKioskPage && <BottomTabBar />}
      <OfflineIndicator />
      {user && <AchievementToast />}
      <Toaster
        theme={theme === "light" ? "light" : "dark"}
        position="bottom-center"
        offset={{ bottom: "var(--bottom-nav-clearance)" }}
        mobileOffset={{ bottom: "var(--bottom-nav-clearance)" }}
        richColors
      />
      {shortcutsOpen && (
        <Suspense fallback={null}>
          <KeyboardShortcutsModal
            open
            onClose={() => setShortcutsOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
