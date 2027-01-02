// src/routes/AppRoutes.jsx

import { Suspense, useState, useEffect } from "react";
import { logIgnored } from '../utils/logIgnored.js';
import { Routes, Route, Navigate, Outlet, useParams, useLocation, useMatch } from "react-router-dom";
import AppStateGuard from "../app/AppStateGuard.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import SplashScreen from "../screens/SplashScreen.jsx";
import AccountStatusScreen from "../screens/AccountStatusScreen.jsx";
import logger from "../utils/Logger.js";
import { lazyWithRetry } from "../utils/lazyWithRetry.js";

import { useTheme } from "../context/ThemeContext.jsx";
const MainLayout = lazyWithRetry(() => import("../layouts/MainLayout.jsx"), "MainLayout", "/src/layouts/MainLayout.jsx");

const IntroScreen = lazyWithRetry(() => import("../screens/IntroScreen.jsx"), "IntroScreen", "/src/screens/IntroScreen.jsx");
const LoginScreen = lazyWithRetry(() => import("../screens/LoginScreen.jsx"), "LoginScreen", "/src/screens/LoginScreen.jsx");
const HomeScreen = lazyWithRetry(() => import("../screens/HomeScreen.jsx"), "HomeScreen", "/src/screens/HomeScreen.jsx");
const VideosScreen = lazyWithRetry(() => import("../screens/VideosScreen.jsx"), "VideosScreen", "/src/screens/VideosScreen.jsx");
const MessagingScreen = lazyWithRetry(() => import("../screens/MessagingScreen.jsx"), "MessagingScreen", "/src/screens/MessagingScreen.jsx");
const NotificationsScreen = lazyWithRetry(() => import("../screens/NotificationsScreen.jsx"), "NotificationsScreen", "/src/screens/NotificationsScreen.jsx");
const ProfileScreen = lazyWithRetry(() => import("../screens/Profile/ProfileScreen.jsx"), "ProfileScreen", "/src/screens/Profile/ProfileScreen.jsx");
const ProfilePublicScreen = lazyWithRetry(() => import("../screens/Profile/ProfilePublicScreen.jsx"), "ProfilePublicScreen", "/src/screens/Profile/ProfilePublicScreen.jsx");
const ProfileMyScreen = lazyWithRetry(() => import("../screens/Profile/ProfileMyScreen.jsx"), "ProfileMyScreen", "/src/screens/Profile/ProfileMyScreen.jsx");
const EditProfile = lazyWithRetry(() => import("../screens/Profile/EditProfileScreen.jsx"), "EditProfile", "/src/screens/Profile/EditProfileScreen.jsx");
const CreatorDashboardScreen = lazyWithRetry(() => import("../screens/Profile/CreatorDashboardScreen.jsx"), "CreatorDashboardScreen", "/src/screens/Profile/CreatorDashboardScreen.jsx");
const FollowersScreen = lazyWithRetry(() => import("../screens/Profile/FollowersScreen.jsx"), "FollowersScreen", "/src/screens/Profile/FollowersScreen.jsx");
const FollowingScreen = lazyWithRetry(() => import("../screens/Profile/FollowingScreen.jsx"), "FollowingScreen", "/src/screens/Profile/FollowingScreen.jsx");
const FriendsScreen = lazyWithRetry(() => import("../screens/Profile/FriendsScreen.jsx"), "FriendsScreen", "/src/screens/Profile/FriendsScreen.jsx");
const ConnectionsScreen = lazyWithRetry(() => import("../screens/Profile/ConnectionsScreen.jsx"), "ConnectionsScreen", "/src/screens/Profile/ConnectionsScreen.jsx");
const PassportScreen = lazyWithRetry(() => import("../screens/Citizenship/PassportScreen.jsx"), "PassportScreen", "/src/screens/Citizenship/PassportScreen.jsx");

const SubscriptionScreen = lazyWithRetry(() => import("../screens/SubscriptionScreen.jsx"), "SubscriptionScreen", "/src/screens/SubscriptionScreen.jsx");
const DataUsageScreen = lazyWithRetry(() => import("../screens/DataUsageScreen.jsx"), "DataUsageScreen", "/src/screens/DataUsageScreen.jsx");
const BlockedAccountsScreen = lazyWithRetry(() => import("../screens/BlockedAccountsScreen.jsx"), "BlockedAccountsScreen", "/src/screens/BlockedAccountsScreen.jsx");
const ProjectDashboardScreen = lazyWithRetry(() => import("../screens/Collaboration/ProjectDashboardScreen.jsx"), "ProjectDashboardScreen", "/src/screens/Collaboration/ProjectDashboardScreen.jsx");
const ProjectDetailScreen = lazyWithRetry(() => import("../screens/Collaboration/ProjectDetailScreen.jsx"), "ProjectDetailScreen", "/src/screens/Collaboration/ProjectDetailScreen.jsx");
const SignupStep1Personal = lazyWithRetry(() => import("../screens/SignupStep1Personal.jsx"), "SignupStep1Personal", "/src/screens/SignupStep1Personal.jsx");
const SignupStep2VerifyContact = lazyWithRetry(() => import("../screens/SignupStep2VerifyContact.jsx"), "SignupStep2VerifyContact", "/src/screens/SignupStep2VerifyContact.jsx");
const OtpVerification = lazyWithRetry(() => import("../screens/OtpVerification.jsx"), "OtpVerification", "/src/screens/OtpVerification.jsx");
const VerifyEmailScreen = lazyWithRetry(() => import("../screens/VerifyEmailScreen.jsx"), "VerifyEmailScreen", "/src/screens/VerifyEmailScreen.jsx");
const ForgotPasswordScreen = lazyWithRetry(() => import("../screens/ForgotPassword.jsx"), "ForgotPasswordScreen", "/src/screens/ForgotPassword.jsx");
const ResetPasswordScreen = lazyWithRetry(() => import("../screens/ResetPassword.jsx"), "ResetPasswordScreen", "/src/screens/ResetPassword.jsx");
const SetupProfile = lazyWithRetry(() => import("../screens/SetupProfile.jsx"), "SetupProfile", "/src/screens/SetupProfile.jsx");
const ChatScreen = lazyWithRetry(() => import("../screens/ChatScreen.jsx"), "ChatScreen", "/src/screens/ChatScreen.jsx");
const NewConversationScreen = lazyWithRetry(() => import("../screens/NewConversationScreen.jsx"), "NewConversationScreen", "/src/screens/NewConversationScreen.jsx");
const GroupInfoScreen = lazyWithRetry(() => import("../screens/GroupInfoScreen.jsx"), "GroupInfoScreen", "/src/screens/GroupInfoScreen.jsx");
const JoinGroupScreen = lazyWithRetry(() => import("../screens/JoinGroupScreen.jsx"), "JoinGroupScreen", "/src/screens/JoinGroupScreen.jsx");
const ConversationSettingsScreen = lazyWithRetry(() => import("../screens/ConversationSettingsScreen.jsx"), "ConversationSettingsScreen", "/src/screens/ConversationSettingsScreen.jsx");
const CreatePost = lazyWithRetry(() => import("../screens/CreatePost.jsx"), "CreatePost", "/src/screens/CreatePost.jsx");
const CoinsScreen = lazyWithRetry(() => import("../screens/CoinsScreen.jsx"), "CoinsScreen", "/src/screens/CoinsScreen.jsx");
const CreateStory = lazyWithRetry(() => import("../screens/CreateStory.jsx"), "CreateStory", "/src/screens/CreateStory.jsx");
const StoriesScreen = lazyWithRetry(() => import("../screens/StoriesScreen.jsx"), "StoriesScreen", "/src/screens/StoriesScreen.jsx");
// Profile secondary screens
const HighlightsScreen = lazyWithRetry(() => import("../screens/Profile/HighlightsScreen.jsx"), "HighlightsScreen", "/src/screens/Profile/HighlightsScreen.jsx");
const AboutScreen = lazyWithRetry(() => import("../screens/Profile/AboutScreen.jsx"), "AboutScreen", "/src/screens/Profile/AboutScreen.jsx");
const ProfilePreviewScreen = lazyWithRetry(() => import("../screens/Profile/ProfilePreviewScreen.jsx"), "ProfilePreviewScreen", "/src/screens/Profile/ProfilePreviewScreen.jsx");
const LevelRoadmapScreen = lazyWithRetry(() => import("../screens/Profile/LevelRoadmapScreen.jsx"), "LevelRoadmapScreen", "/src/screens/Profile/LevelRoadmapScreen.jsx");
// Legacy / detail screens
const PostDetails = lazyWithRetry(() => import("../screens/PostDetails.jsx"), "PostDetails", "/src/screens/PostDetails.jsx");
const SettingsScreen = lazyWithRetry(() => import("../screens/SettingsScreen.jsx"), "SettingsScreen", "/src/screens/SettingsScreen.jsx");
const SearchScreen = lazyWithRetry(() => import("../screens/SearchScreen.jsx"), "SearchScreen", "/src/screens/SearchScreen.jsx");
const ExploreScreen = lazyWithRetry(() => import("../screens/ExploreScreen.jsx"), "ExploreScreen", "/src/screens/ExploreScreen.jsx");
const SavedScreen = lazyWithRetry(() => import("../screens/SavedScreen.jsx"), "SavedScreen", "/src/screens/SavedScreen.jsx");
const CollectionsScreen = lazyWithRetry(() => import("../screens/CollectionsScreen.jsx"), "CollectionsScreen", "/src/screens/CollectionsScreen.jsx");
const LiveScreen = lazyWithRetry(() => import("../screens/LiveScreen.jsx"), "LiveScreen", "/src/screens/LiveScreen.jsx");
// Video & Post Analytics
const VideoAnalyticsScreen = lazyWithRetry(() => import("../screens/VideoAnalyticsScreen.jsx"), "VideoAnalyticsScreen", "/src/screens/VideoAnalyticsScreen.jsx");
const PostAnalyticsScreen = lazyWithRetry(() => import("../screens/PostAnalyticsScreen.jsx"), "PostAnalyticsScreen", "/src/screens/PostAnalyticsScreen.jsx");
const ReelsScreen = lazyWithRetry(() => import("../screens/ReelsScreen.jsx"), "ReelsScreen", "/src/screens/ReelsScreen.jsx");
const VideoDetailScreen = lazyWithRetry(() => import("../screens/VideoDetailScreen.jsx"), "VideoDetailScreen", "/src/screens/VideoDetailScreen.jsx");
const CallScreen = lazyWithRetry(() => import("../screens/CallScreen.jsx"), "CallScreen", "/src/screens/CallScreen.jsx");
const GiftScreen = lazyWithRetry(() => import("../screens/GiftScreen.jsx"), "GiftScreen", "/src/screens/GiftScreen.jsx");

// Community Screens
const CommunityDirectoryScreen = lazyWithRetry(() => import("../screens/Community/CommunityDirectoryScreen.jsx"), "CommunityDirectoryScreen", "/src/screens/Community/CommunityDirectoryScreen.jsx");
const CreateCommunityScreen = lazyWithRetry(() => import("../screens/Community/CreateCommunityScreen.jsx"), "CreateCommunityScreen", "/src/screens/Community/CreateCommunityScreen.jsx");
const CommunityDetailScreen = lazyWithRetry(() => import("../screens/Community/CommunityDetailScreen.jsx"), "CommunityDetailScreen", "/src/screens/Community/CommunityDetailScreen.jsx");
const CommunitySettingsScreen = lazyWithRetry(() => import("../screens/Community/CommunitySettingsScreen.jsx"), "CommunitySettingsScreen", "/src/screens/Community/CommunitySettingsScreen.jsx");

// Event Screens
const EventDiscoveryScreen = lazyWithRetry(() => import("../screens/Event/EventDiscoveryScreen.jsx"), "EventDiscoveryScreen", "/src/screens/Event/EventDiscoveryScreen.jsx");
const CreateEventScreen = lazyWithRetry(() => import("../screens/Event/CreateEventScreen.jsx"), "CreateEventScreen", "/src/screens/Event/CreateEventScreen.jsx");
const EventDetailScreen = lazyWithRetry(() => import("../screens/Event/EventDetailScreen.jsx"), "EventDetailScreen", "/src/screens/Event/EventDetailScreen.jsx");

// Admin Screens
const AdminDashboardScreen = lazyWithRetry(() => import("../screens/Admin/AdminDashboardScreen.jsx"), "AdminDashboardScreen", "/src/screens/Admin/AdminDashboardScreen.jsx");
const AdminUserManagementScreen = lazyWithRetry(() => import("../screens/Admin/AdminUserManagementScreen.jsx"), "AdminUserManagementScreen", "/src/screens/Admin/AdminUserManagementScreen.jsx");
const AdminContentManagementScreen = lazyWithRetry(() => import("../screens/Admin/AdminContentManagementScreen.jsx"), "AdminContentManagementScreen", "/src/screens/Admin/AdminContentManagementScreen.jsx");
const AdminModerationQueueScreen = lazyWithRetry(() => import("../screens/Admin/AdminModerationQueueScreen.jsx"), "AdminModerationQueueScreen", "/src/screens/Admin/AdminModerationQueueScreen.jsx");
const AdminEconomyScreen = lazyWithRetry(() => import("../screens/Admin/AdminEconomyScreen.jsx"), "AdminEconomyScreen", "/src/screens/Admin/AdminEconomyScreen.jsx");
const AdminVerificationScreen = lazyWithRetry(() => import("../screens/Admin/AdminVerificationScreen.jsx"), "AdminVerificationScreen", "/src/screens/Admin/AdminVerificationScreen.jsx");
const AdminFeatureFlagsScreen = lazyWithRetry(() => import("../screens/Admin/AdminFeatureFlagsScreen.jsx"), "AdminFeatureFlagsScreen", "/src/screens/Admin/AdminFeatureFlagsScreen.jsx");
const AdminSystemHealthScreen = lazyWithRetry(() => import("../screens/Admin/AdminSystemHealthScreen.jsx"), "AdminSystemHealthScreen", "/src/screens/Admin/AdminSystemHealthScreen.jsx");
const AdminGrowthScreen = lazyWithRetry(() => import("../screens/Admin/AdminGrowthScreen.jsx"), "AdminGrowthScreen", "/src/screens/Admin/AdminGrowthScreen.jsx");
const AdminAuditLogsScreen = lazyWithRetry(() => import("../screens/Admin/AdminAuditLogsScreen.jsx"), "AdminAuditLogsScreen", "/src/screens/Admin/AdminAuditLogsScreen.jsx");
const AdminSupportTicketsScreen = lazyWithRetry(() => import("../screens/Admin/AdminSupportTicketsScreen.jsx"), "AdminSupportTicketsScreen", "/src/screens/Admin/AdminSupportTicketsScreen.jsx");
const AdminCommunityManagementScreen = lazyWithRetry(() => import("../screens/Admin/AdminCommunityManagementScreen.jsx"), "AdminCommunityManagementScreen", "/src/screens/Admin/AdminCommunityManagementScreen.jsx");
const AdminAccessScreen = lazyWithRetry(() => import("../screens/Admin/AdminAccessScreen.jsx"), "AdminAccessScreen", "/src/screens/Admin/AdminAccessScreen.jsx");

// Creative Studio & Rankings
const VideoEditorScreen = lazyWithRetry(() => import("../screens/VideoEditor/VideoEditorScreen.jsx"), "VideoEditorScreen", "/src/screens/VideoEditor/VideoEditorScreen.jsx");
const AudioEditorScreen = lazyWithRetry(() => import("../screens/AudioEditor/AudioEditorScreen.jsx"), "AudioEditorScreen", "/src/screens/AudioEditor/AudioEditorScreen.jsx");
const ThumbnailDesignerScreen = lazyWithRetry(() => import("../screens/ThumbnailDesigner/ThumbnailDesignerScreen.jsx"), "ThumbnailDesignerScreen", "/src/screens/ThumbnailDesigner/ThumbnailDesignerScreen.jsx");
const RankingsScreen = lazyWithRetry(() => import("../screens/Rankings/RankingsScreen.jsx"), "RankingsScreen", "/src/screens/Rankings/RankingsScreen.jsx");
const ReputationScreen = lazyWithRetry(() => import("../screens/Rankings/ReputationScreen.jsx"), "ReputationScreen", "/src/screens/Rankings/ReputationScreen.jsx");

// Progression, Achievements, Titles, Creator Onboarding, Wallet
const ProgressScreen = lazyWithRetry(() => import("../screens/Progression/ProgressScreen.jsx"), "ProgressScreen", "/src/screens/Progression/ProgressScreen.jsx");
const PerksRewardsScreen = lazyWithRetry(() => import("../screens/Progression/PerksRewardsScreen.jsx"), "PerksRewardsScreen", "/src/screens/Progression/PerksRewardsScreen.jsx");
const AchievementsScreen = lazyWithRetry(() => import("../screens/Achievements/AchievementsScreen.jsx"), "AchievementsScreen", "/src/screens/Achievements/AchievementsScreen.jsx");
const TitlesScreen = lazyWithRetry(() => import("../screens/Titles/TitlesScreen.jsx"), "TitlesScreen", "/src/screens/Titles/TitlesScreen.jsx");
const CreatorOnboardingScreen = lazyWithRetry(() => import("../screens/Creator/CreatorOnboardingScreen.jsx"), "CreatorOnboardingScreen", "/src/screens/Creator/CreatorOnboardingScreen.jsx");
const WalletScreen = lazyWithRetry(() => import("../screens/Economy/WalletScreen.jsx"), "WalletScreen", "/src/screens/Economy/WalletScreen.jsx");

// Menu, Offline, Ads
const MenuScreen = lazyWithRetry(() => import("../screens/Menu/MenuScreen.jsx"), "MenuScreen", "/src/screens/Menu/MenuScreen.jsx");
const OfflineStatusScreen = lazyWithRetry(() => import("../screens/OfflineStatusScreen.jsx"), "OfflineStatusScreen", "/src/screens/OfflineStatusScreen.jsx");
const ConflictResolutionScreen = lazyWithRetry(() => import("../screens/ConflictResolutionScreen.jsx"), "ConflictResolutionScreen", "/src/screens/ConflictResolutionScreen.jsx");
const CreatorPayoutScreen = lazyWithRetry(() => import("../screens/CreatorPayoutScreen.jsx"), "CreatorPayoutScreen", "/src/screens/CreatorPayoutScreen.jsx");
const AdvertisingDashboardScreen = lazyWithRetry(() => import("../screens/Advertising/AdvertisingDashboardScreen.jsx"), "AdvertisingDashboardScreen", "/src/screens/Advertising/AdvertisingDashboardScreen.jsx");
const CampaignBuilderScreen = lazyWithRetry(() => import("../screens/Advertising/CampaignBuilderScreen.jsx"), "CampaignBuilderScreen", "/src/screens/Advertising/CampaignBuilderScreen.jsx");
const AdBillingScreen = lazyWithRetry(() => import("../screens/Advertising/AdBillingScreen.jsx"), "AdBillingScreen", "/src/screens/Advertising/AdBillingScreen.jsx");
const AdAnalyticsScreen = lazyWithRetry(() => import("../screens/Advertising/AdAnalyticsScreen.jsx"), "AdAnalyticsScreen", "/src/screens/Advertising/AdAnalyticsScreen.jsx");
const AdReviewQueueScreen = lazyWithRetry(() => import("../screens/Advertising/AdReviewQueueScreen.jsx"), "AdReviewQueueScreen", "/src/screens/Advertising/AdReviewQueueScreen.jsx");

// ARVDOUL ADVANCED SUITE SCREENS
const AIStudioScreen = lazyWithRetry(() => import("../screens/AIStudio/AIStudioScreen.jsx"), "AIStudioScreen", "/src/screens/AIStudio/AIStudioScreen.jsx");
const SpacesScreen = lazyWithRetry(() => import("../screens/Spaces/SpacesScreen.jsx"), "SpacesScreen", "/src/screens/Spaces/SpacesScreen.jsx");
const SoundsScreen = lazyWithRetry(() => import("../screens/Sounds/SoundsScreen.jsx"), "SoundsScreen", "/src/screens/Sounds/SoundsScreen.jsx");
const MarketplaceScreen = lazyWithRetry(() => import("../screens/Marketplace/MarketplaceScreen.jsx"), "MarketplaceScreen", "/src/screens/Marketplace/MarketplaceScreen.jsx");
const PollsScreen = lazyWithRetry(() => import("../screens/Polls/PollsScreen.jsx"), "PollsScreen", "/src/screens/Polls/PollsScreen.jsx");
const NotFoundScreen = lazyWithRetry(() => import("../screens/NotFoundScreen.jsx"), "NotFoundScreen", "/src/screens/NotFoundScreen.jsx");
const HelpCenterScreen = lazyWithRetry(() => import("../screens/Help/HelpCenterScreen.jsx"), "HelpCenterScreen", "/src/screens/Help/HelpCenterScreen.jsx");
const PublicAboutScreen = lazyWithRetry(() => import("../screens/Public/AboutScreen.jsx"), "PublicAboutScreen", "/src/screens/Public/AboutScreen.jsx");
const PublicLegalDocumentScreen = lazyWithRetry(() => import("../screens/Public/LegalDocumentScreen.jsx"), "PublicLegalDocumentScreen", "/src/screens/Public/LegalDocumentScreen.jsx");
const PublicContactScreen = lazyWithRetry(() => import("../screens/Public/ContactScreen.jsx"), "PublicContactScreen", "/src/screens/Public/ContactScreen.jsx");

import {
  SectionErrorBoundary,
  FeedErrorBoundary,
  ProfileErrorBoundary,
  ChatErrorBoundary,
  CreatorErrorBoundary,
  PostErrorBoundary,
} from "../components/ErrorBoundary/SectionErrorBoundary.jsx";
import { TopAppLoadingBanner } from "../components/Navigation/RouteProgressBar.jsx";
import { RouteSkeletonFallback } from "../components/UI/Skeleton.jsx";
import FeatureGate from "../components/Shared/FeatureGate.jsx";
import { readWarmAdminStatus, writeWarmAdminStatus } from "../utils/localContentCache.js";

function useDelayedVisibility(delayMs = 150) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs]);
  return visible;
}

// In-app route fallback inside MainLayout: delayed 120ms so prefetched/cached routes
// mount with zero flash, then displays a route-matched dual-theme skeleton + progress bar.
const RouteLoadingFallback = () => {
  const { isDark } = useTheme();
  const location = useLocation();
  const showFallback = useDelayedVisibility(120);
  if (!showFallback) return null;
  return (
    <div
      className="relative w-full"
      aria-busy="true"
      aria-label="Loading page"
    >
      <TopAppLoadingBanner isAnimating={true} />
      <RouteSkeletonFallback pathname={location.pathname} isDark={isDark} />
    </div>
  );
};
const RouteFallback = RouteLoadingFallback;

// Layoutless routes (Intro, Login, Signup, Join Group) match Arvdoul's exact
// background theme without flashing an extra full-screen BrandBootCanvas.
const PublicRouteFallback = () => {
  const showBar = useDelayedVisibility(150);
  return (
    <div
      className="arv-page min-h-[100dvh] w-full transition-colors"
      aria-busy={showBar ? "true" : undefined}
    >
      {showBar && <TopAppLoadingBanner isAnimating={true} />}
    </div>
  );
};

const RedirectChatToMessages = () => {
  const { conversationId } = useParams();
  return <Navigate to={conversationId ? `/messages/${conversationId}` : "/messages"} replace />;
};

const PublicRoute = ({ children }) => {
  return <AppStateGuard>{children}</AppStateGuard>;
};

const ProtectedRoute = ({ children }) => {
  return (
    <AppStateGuard>
      <Suspense fallback={<RouteLoadingFallback />}>
        <MainLayout>{children}</MainLayout>
      </Suspense>
    </AppStateGuard>
  );
};

// Special layout for messaging that handles split-pane desktop workspace and mobile full-screen subroutes
const MessagingLayout = ({ children }) => {
  const location = useLocation();
  const match = useMatch("/messages/:conversationId/*");
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 1024px)").matches
      : false
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const mql = window.matchMedia("(min-width: 1024px)");
    const onChange = (e) => setIsDesktop(e.matches);
    setIsDesktop(mql.matches);
    if (mql.addEventListener) {
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, []);

  const isIndexRoute = location.pathname === "/messages" || location.pathname === "/messages/";
  const activeConversationId =
    match?.params?.conversationId && match.params.conversationId !== "new"
      ? match.params.conversationId
      : null;

  return (
    <AppStateGuard>
      <Suspense fallback={<RouteLoadingFallback />}>
        <MainLayout>
          {isDesktop && !isIndexRoute ? (
            <div className="flex flex-1 min-h-0 w-full h-full overflow-hidden">
              <aside
                aria-label="Conversations sidebar"
                className="w-[360px] xl:w-[392px] shrink-0 h-full min-h-0 flex flex-col border-r border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08]"
              >
                <Suspense fallback={<RouteLoadingFallback />}>
                  <MessagingScreen sidebarMode activeConversationId={activeConversationId} />
                </Suspense>
              </aside>
              <div className="flex-1 min-w-0 h-full min-h-0 flex flex-col overflow-hidden">
                <Suspense fallback={<RouteLoadingFallback />}>
                  {children}
                </Suspense>
              </div>
            </div>
          ) : (
            <Suspense fallback={<RouteLoadingFallback />}>
              {children}
            </Suspense>
          )}
        </MainLayout>
      </Suspense>
    </AppStateGuard>
  );
};

// Sparks is one product with two views: the discovery surface and the
// full-screen player. `/reels` is a legacy deep link into the player, not a
// second feed.
const SparksRoute = () => {
  const location = useLocation();
  const view = new URLSearchParams(location.search).get('view');
  return view === 'reels' ? <ReelsScreen /> : <VideosScreen />;
};

const ReelsRedirect = () => {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  params.set('view', 'reels');
  return <Navigate to={`/sparks?${params.toString()}`} replace />;
};

// Any signed-in user reaching /admin has their own grant checked by the
// getAdminStatus callable. The client deliberately has no read access to the
// admins collection, so the roster cannot be enumerated.
const AdminRoute = ({ children }) => {
  const { user } = useAuth();
  const [allowed, setAllowed] = useState(null);

  useEffect(() => {
    let mounted = true;
    const check = async () => {
      if (!user?.uid) { if (mounted) setAllowed(false); return; }
      // A cached `true` is never authorization: only the server can grant the
      // console. A cached `false` may hide it while the check runs.
      const cached = readWarmAdminStatus(user.uid);
      if (cached === false && mounted) setAllowed(false);
      try {
        const { fetchAdminStatus } = await import('../services/callableService.js');
        const isAdmin = await fetchAdminStatus();
        writeWarmAdminStatus(user.uid, Boolean(isAdmin));
        if (mounted) setAllowed(Boolean(isAdmin));
      } catch (err) {
        // Fail closed: a revoked admin with a warm `true` cache must not keep
        // the console shell when the server check cannot confirm the grant.
        if (mounted) setAllowed(false);
      }
    };
    check();
    return () => { mounted = false; };
  }, [user?.uid]);

  if (allowed === null) {
    return (
      <AppStateGuard>
        <Suspense fallback={<RouteLoadingFallback />}>
          <MainLayout>
            <TopAppLoadingBanner isAnimating={true} label="Verifying access..." />
          </MainLayout>
        </Suspense>
      </AppStateGuard>
    );
  }
  if (!allowed) return <Navigate to="/home" replace />;
  return (
    <AppStateGuard>
      <Suspense fallback={<RouteLoadingFallback />}>
        <MainLayout>{children}</MainLayout>
      </Suspense>
    </AppStateGuard>
  );
};

function RedirectProfilePosts() {
  const { userId } = useParams();
  return <Navigate to={userId ? `/profile/${encodeURIComponent(userId)}` : '/profile'} replace />;
}

/** Legacy `/user/:id` and `/u/:id` links resolve to the canonical profile route. */
function LegacyProfileAlias() {
  const { userId } = useParams();
  const location = useLocation();
  if (!userId) return <Navigate to="/profile" replace />;
  const suffix = location.pathname.replace(/^\/(?:user|u)\/[^/]+/, '');
  return <Navigate to={`/profile/${encodeURIComponent(userId)}${suffix}`} replace />;
}

export default function AppRoutes() {
  return (
    <Routes>
      {/* ========== PUBLIC ROUTES (No Layout) ========== */}
      <Route path="/" element={
        <PublicRoute>
          <SplashScreen
            onMetrics={(m) => {
              if (typeof m.msToReady !== "number" && typeof m.msToHandoff !== "number") return;
              import("../services/metricsService.js")
                .then(({ default: metrics }) => {
                  if (typeof m.msToReady === "number") {
                    metrics.recordHistogram("splash_ms_to_ready", m.msToReady);
                  }
                  if (typeof m.msToHandoff === "number") {
                    metrics.recordHistogram("splash_ms_to_handoff", m.msToHandoff);
                  }
                })
                .catch(logIgnored('AppRoutes:prefetch'));
            }}
            onRenderError={(error, info) =>
              logger.error("Splash render error", {
                error: error?.message,
                componentStack: info?.componentStack,
              })
            }
          />
        </PublicRoute>
      } />
      
      <Route path="/intro" element={
        <PublicRoute>
          <Suspense fallback={<PublicRouteFallback />}>
            <IntroScreen />
          </Suspense>
        </PublicRoute>
      } />
      
      <Route path="/account-status" element={
        <Suspense fallback={<PublicRouteFallback />}>
          <AccountStatusScreen />
        </Suspense>
      } />

      <Route path="/login" element={
        <PublicRoute>
          <Suspense fallback={<PublicRouteFallback />}>
            <LoginScreen />
          </Suspense>
        </PublicRoute>
      } />
      
      <Route path="/signup" element={<Navigate to="/signup/step1" replace />} />

      <Route path="/signup/step1" element={
        <PublicRoute>
          <Suspense fallback={<PublicRouteFallback />}>
            <SignupStep1Personal />
          </Suspense>
        </PublicRoute>
      } />
      
      <Route path="/signup/step2" element={
        <PublicRoute>
          <Suspense fallback={<PublicRouteFallback />}>
            <SignupStep2VerifyContact />
          </Suspense>
        </PublicRoute>
      } />
      
      <Route path="/otp-verification" element={
        <PublicRoute>
          <Suspense fallback={<PublicRouteFallback />}>
            <OtpVerification />
          </Suspense>
        </PublicRoute>
      } />
      
      <Route path="/verify-email" element={
        <PublicRoute>
          <Suspense fallback={<PublicRouteFallback />}>
            <VerifyEmailScreen />
          </Suspense>
        </PublicRoute>
      } />
      
      <Route path="/forgot-password" element={
        <PublicRoute>
          <Suspense fallback={<PublicRouteFallback />}>
            <ForgotPasswordScreen />
          </Suspense>
        </PublicRoute>
      } />
      
      <Route path="/reset-password" element={
        <PublicRoute>
          <Suspense fallback={<PublicRouteFallback />}>
            <ResetPasswordScreen />
          </Suspense>
        </PublicRoute>
      } />

      <Route path="/about" element={
        <PublicRoute>
          <Suspense fallback={<PublicRouteFallback />}>
            <PublicAboutScreen />
          </Suspense>
        </PublicRoute>
      } />

      <Route path="/privacy" element={
        <PublicRoute>
          <Suspense fallback={<PublicRouteFallback />}>
            <PublicLegalDocumentScreen docType="privacy" />
          </Suspense>
        </PublicRoute>
      } />

      <Route path="/terms" element={
        <PublicRoute>
          <Suspense fallback={<PublicRouteFallback />}>
            <PublicLegalDocumentScreen docType="terms" />
          </Suspense>
        </PublicRoute>
      } />

      <Route path="/cookies" element={
        <PublicRoute>
          <Suspense fallback={<PublicRouteFallback />}>
            <PublicLegalDocumentScreen docType="cookies" />
          </Suspense>
        </PublicRoute>
      } />

      <Route path="/contact" element={
        <PublicRoute>
          <Suspense fallback={<PublicRouteFallback />}>
            <PublicContactScreen />
          </Suspense>
        </PublicRoute>
      } />
      
      {/* ========== PROTECTED ROUTES (With Layout) ========== */}
      
      {/* Core App Routes */}
      <Route path="/home" element={
        <ProtectedRoute>
          <FeedErrorBoundary>
            <Suspense fallback={<RouteLoadingFallback />}>
              <HomeScreen />
            </Suspense>
          </FeedErrorBoundary>
        </ProtectedRoute>
      } />
      
      <Route path="/videos" element={
        <ProtectedRoute>
          <SectionErrorBoundary sectionName="Videos">
            <Suspense fallback={<RouteLoadingFallback />}>
              <VideosScreen />
            </Suspense>
          </SectionErrorBoundary>
        </ProtectedRoute>
      } />
      
      {/* ========== MESSAGING ROUTES (Ultimate Professional) ========== */}
      {/* Option 1: Nested Routes for Better UX */}
      <Route path="/messages" element={
        <MessagingLayout>
          <ChatErrorBoundary>
            <Suspense fallback={<RouteLoadingFallback />}>
              <Outlet />
            </Suspense>
          </ChatErrorBoundary>
        </MessagingLayout>
      }>
        {/* Default view - conversation list */}
        <Route index element={
          <Suspense fallback={<RouteLoadingFallback />}>
            <MessagingScreen />
          </Suspense>
        } />
        
        {/* New conversation */}
        <Route path="new" element={
          <Suspense fallback={<RouteLoadingFallback />}>
            <NewConversationScreen />
          </Suspense>
        } />
        
        {/* Individual chat */}
        <Route path=":conversationId" element={
          <Suspense fallback={<RouteLoadingFallback />}>
            <ChatScreen />
          </Suspense>
        } />
        
        {/* Group info */}
        <Route path=":conversationId/info" element={
          <Suspense fallback={<RouteLoadingFallback />}>
            <GroupInfoScreen />
          </Suspense>
        } />
        
        {/* Conversation settings */}
        <Route path=":conversationId/settings" element={
          <Suspense fallback={<RouteLoadingFallback />}>
            <ConversationSettingsScreen />
          </Suspense>
        } />
      </Route>
      
      {/* Option 2: Separate Routes (Simple & Direct) */}
      {/* Uncomment if you prefer separate routes instead of nested */}
      {/*
      <Route path="/messages" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <MessagingScreen />
          </Suspense>
        </AdminRoute>
      } />
      
      <Route path="/messages/:conversationId" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <ChatScreen />
          </Suspense>
        </AdminRoute>
      } />
      */}
      
      {/* ========== SOCIAL & CONTENT ROUTES ========== */}
      <Route path="/post/:postId" element={
        <ProtectedRoute>
          <PostErrorBoundary>
            <Suspense fallback={<RouteLoadingFallback />}>
              <PostDetails />
            </Suspense>
          </PostErrorBoundary>
        </ProtectedRoute>
      } />

      <Route path="/create-post" element={
        <ProtectedRoute>
          <CreatorErrorBoundary>
            <Suspense fallback={<RouteLoadingFallback />}>
              <CreatePost />
            </Suspense>
          </CreatorErrorBoundary>
        </ProtectedRoute>
      } />
      <Route path="/create" element={<Navigate to="/create-post" replace />} />
      <Route path="/create_post" element={<Navigate to="/create-post" replace />} />
      
      <Route path="/network" element={<Navigate to="/connections" replace />} />
      <Route path="/posts" element={<Navigate to="/home" replace />} />
      <Route path="/profile/:userId/posts" element={<RedirectProfilePosts />} />
      
      <Route path="/coins" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CoinsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      <Route path="/subscription" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <SubscriptionScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      <Route path="/notifications" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <NotificationsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      <Route path="/create-story" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CreateStory />
          </Suspense>
        </ProtectedRoute>
      } />

      <Route path="/stories" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <StoriesScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      {/* Legacy highlight & story links resolve to the stories viewer. */}
      <Route path="/story/:storyId" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <StoriesScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/highlight/:highlightId" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <StoriesScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      <Route path="/vibes" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <StoriesScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      {/* ========== PROFILE ROUTES ========== */}
      <Route path="/user/:userId/*" element={<LegacyProfileAlias />} />
      <Route path="/u/:userId/*" element={<LegacyProfileAlias />} />

      {/* Main profile screen - with userId param for viewing other profiles */}
      <Route path="/profile" element={
        <ProtectedRoute>
          <ProfileErrorBoundary>
            <Suspense fallback={<RouteLoadingFallback />}>
              <ProfileMyScreen />
            </Suspense>
          </ProfileErrorBoundary>
        </ProtectedRoute>
      } />
      
      {/* My profile (owner view) */}
      <Route path="/profile/me" element={
        <ProtectedRoute>
          <ProfileErrorBoundary>
            <Suspense fallback={<RouteLoadingFallback />}>
              <ProfileMyScreen />
            </Suspense>
          </ProfileErrorBoundary>
        </ProtectedRoute>
      } />
      
      {/* Public profile view (for other users) */}
      <Route path="/profile/public/:userId" element={
        <ProtectedRoute>
          <ProfileErrorBoundary>
            <Suspense fallback={<RouteLoadingFallback />}>
              <ProfilePublicScreen />
            </Suspense>
          </ProfileErrorBoundary>
        </ProtectedRoute>
      } />
      
      {/* Profile with specific user ID */}
      <Route path="/profile/:userId" element={
        <ProtectedRoute>
          <ProfileErrorBoundary>
            <Suspense fallback={<RouteLoadingFallback />}>
              <ProfileScreen />
            </Suspense>
          </ProfileErrorBoundary>
        </ProtectedRoute>
      } />
      
      {/* Edit profile */}
      <Route path="/profile/edit" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <EditProfile />
          </Suspense>
        </ProtectedRoute>
      } />
      
      {/* Creator dashboard / analytics */}
      <Route path="/profile/analytics" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CreatorDashboardScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      {/* Highlights management */}
      <Route path="/profile/highlights" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <HighlightsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      {/* Followers list */}
      <Route path="/followers" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <FollowersScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/followers" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <FollowersScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/:userId/followers" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <FollowersScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      {/* Following list */}
      <Route path="/following" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <FollowingScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/following" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <FollowingScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/:userId/following" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <FollowingScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      {/* Friends list */}
      <Route path="/friends" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <FriendsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/friends" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <FriendsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/:userId/friends" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <FriendsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      {/* Unified Connections Screen */}
      <Route path="/connections" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <ConnectionsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/connections" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <ConnectionsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/:userId/connections" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <ConnectionsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      {/* About / profile info */}
      <Route path="/profile/about" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <AboutScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/:userId/about" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <AboutScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      {/* Profile preview */}
      <Route path="/profile/preview" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <ProfilePreviewScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      {/* Profile settings - canonical settings live at /settings */}
      <Route path="/profile/settings" element={<Navigate to="/settings" replace />} />
      
      {/* ========== SETTINGS & UTILITY ROUTES ========== */}
      <Route path="/settings" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <SettingsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      <Route path="/settings/data-usage" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <DataUsageScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      <Route path="/settings/blocked" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <BlockedAccountsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      <Route path="/search" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <SearchScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      <Route path="/saved" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <SavedScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      <Route path="/collections" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CollectionsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      <Route path="/live" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <LiveScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* Legacy `/reels` deep links open the canonical Sparks player. */}
      <Route path="/reels" element={
        <ProtectedRoute>
          <ReelsRedirect />
        </ProtectedRoute>
      } />

      {/* Group invite link landing (`/join-group?invite=<id>`). Public-ish: it
          renders a sign-in prompt when logged out and joins via the
          joinGroupViaInvite callable when signed in. */}
      <Route path="/join-group" element={
        <Suspense fallback={<PublicRouteFallback />}>
          <JoinGroupScreen />
        </Suspense>
      } />

      {/* Spark / Video detail (canonical /sparks/:videoId + legacy /video/:videoId) */}
      <Route path="/sparks/:videoId" element={
        <ProtectedRoute>
          <SectionErrorBoundary sectionName="SparkDetail">
            <Suspense fallback={<RouteFallback />}>
              <VideoDetailScreen />
            </Suspense>
          </SectionErrorBoundary>
        </ProtectedRoute>
      } />
      <Route path="/video/:videoId" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <VideoDetailScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* Call + Gift (from messaging) */}
      <Route path="/call/:conversationId" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CallScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/gift/:userId" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <GiftScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* Edit post (from PostOptionsDrawer) */}
      <Route path="/edit/:postId" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CreatePost />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* Video Analytics */}
      <Route path="/post/:postId/analytics" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <PostAnalyticsScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      <Route path="/video-analytics" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <VideoAnalyticsScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* ========== COMMUNITY ROUTES ========== */}
      <Route path="/community" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CommunityDirectoryScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      <Route path="/community/create" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CreateCommunityScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      <Route path="/community/:communityId" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CommunityDetailScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      <Route path="/community/:communityId/settings" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CommunitySettingsScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* ========== EVENT ROUTES ========== */}
      <Route path="/event" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <EventDiscoveryScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      <Route path="/event/create" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CreateEventScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      <Route path="/event/:eventId" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <EventDetailScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      <Route path="/event/:eventId/edit" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CreateEventScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* ========== ADMIN ROUTES ========== */}
      {/* FIXED: Use AdminRoute instead of ProtectedRoute to enforce server-verified admin role */}
      <Route path="/admin" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdminDashboardScreen />
          </Suspense>
        </AdminRoute>
      } />

      <Route path="/admin/users" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdminUserManagementScreen />
          </Suspense>
        </AdminRoute>
      } />

      <Route path="/admin/content" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdminContentManagementScreen />
          </Suspense>
        </AdminRoute>
      } />

      <Route path="/admin/moderation" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdminModerationQueueScreen />
          </Suspense>
        </AdminRoute>
      } />

      <Route path="/admin/economy" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdminEconomyScreen />
          </Suspense>
        </AdminRoute>
      } />

      <Route path="/admin/verification" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdminVerificationScreen />
          </Suspense>
        </AdminRoute>
      } />

      <Route path="/admin/flags" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdminFeatureFlagsScreen />
          </Suspense>
        </AdminRoute>
      } />

      <Route path="/admin/health" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdminSystemHealthScreen />
          </Suspense>
        </AdminRoute>
      } />

      <Route path="/admin/growth" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdminGrowthScreen />
          </Suspense>
        </AdminRoute>
      } />

      <Route path="/admin/audit-logs" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdminAuditLogsScreen />
          </Suspense>
        </AdminRoute>
      } />

      <Route path="/admin/tickets" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdminSupportTicketsScreen />
          </Suspense>
        </AdminRoute>
      } />

      <Route path="/admin/communities" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdminCommunityManagementScreen />
          </Suspense>
        </AdminRoute>
      } />

      {/* Admin access management. Deliberately authenticated-only (not
          AdminRoute) because this is where the platform owner claims the very
          first admin grant; the Cloud Function enforces who may actually do
          it. */}
      <Route path="/admin/access" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdminAccessScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* Video & Audio Editor Routes */}
      <Route path="/editor" element={<Navigate to="/video-editor" replace />} />
      <Route path="/video-editor" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <VideoEditorScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* Audio Editor Route */}
      <Route path="/audio-editor" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <AudioEditorScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* Thumbnail Designer route */}
      <Route path="/thumbnail-designer" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <ThumbnailDesignerScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* Rankings Routes */}
      <Route path="/rankings" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <RankingsScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      <Route path="/badges" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <AchievementsScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* Part 2: Progression & Level Detail */}
      <Route path="/progress" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <ProgressScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/progress" element={<Navigate to="/progress" replace />} />

      {/* Level, Citizenship & Royal Family Roadmap */}
      <Route path="/levels" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <LevelRoadmapScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/levels" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <LevelRoadmapScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/roadmap" element={<Navigate to="/levels" replace />} />

      {/* Part 2: Perks & Rewards Suite */}
      <Route path="/perks" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <PerksRewardsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/rewards" element={<Navigate to="/perks" replace />} />
      <Route path="/profile/perks" element={<Navigate to="/perks" replace />} />
      <Route path="/profile/rewards" element={<Navigate to="/perks" replace />} />

      {/* Part 2: Achievements Gallery */}
      <Route path="/achievements" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <AchievementsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/achievements" element={<Navigate to="/achievements" replace />} />

      {/* Part 2: Titles & Civic Provenance */}
      <Route path="/titles" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <TitlesScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/titles" element={<Navigate to="/titles" replace />} />

      {/* Part 2: Arvdoul Digital Passport & Citizenship */}
      <Route path="/passport" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <PassportScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/passport/:userId" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <PassportScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/passport" element={<Navigate to="/passport" replace />} />
      <Route path="/citizen" element={<Navigate to="/passport" replace />} />
      <Route path="/citizenship" element={<Navigate to="/passport" replace />} />
      <Route path="/citizen/:userId" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <PassportScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/citizenship/:userId" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <PassportScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* Part 2: Creator Workspace & Onboarding */}
      <Route path="/creator/onboarding" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CreatorOnboardingScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/creator/dashboard" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CreatorDashboardScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* Part 2: Sovereign Wallet & Economic Ledger */}
      <Route path="/wallet" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <WalletScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/profile/wallet" element={<Navigate to="/wallet" replace />} />

      <Route path="/reputation" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <ReputationScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/reputation/:userId" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <ReputationScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* Collaboration Routes */}
      <Route path="/collaboration" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <ProjectDashboardScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      <Route path="/collaboration/:projectId" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <ProjectDetailScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* Advertising Center Routes */}
      <Route path="/ads" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdvertisingDashboardScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/ads/campaigns" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdvertisingDashboardScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/ads/create" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CampaignBuilderScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/ads/billing" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdBillingScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/ads/analytics" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdAnalyticsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/ads/review" element={
        <AdminRoute>
          <Suspense fallback={<RouteFallback />}>
            <AdReviewQueueScreen />
          </Suspense>
        </AdminRoute>
      } />

      {/* Menu Route */}
      <Route path="/menu" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <MenuScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      {/* Offline Status Screen */}
      <Route path="/offline" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <OfflineStatusScreen />
          </Suspense>
        </ProtectedRoute>
      } />

      {/* Sync Conflict Resolution */}
      <Route path="/conflicts" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <ConflictResolutionScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/sync-conflicts" element={<Navigate to="/conflicts" replace />} />

      {/* Help Center & Support */}
      <Route path="/help" element={
        <PublicRoute>
          <Suspense fallback={<PublicRouteFallback />}>
            <HelpCenterScreen />
          </Suspense>
        </PublicRoute>
      } />

      {/* Creator Payouts */}
      <Route path="/creator-payout" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <CreatorPayoutScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/payouts" element={<Navigate to="/creator-payout" replace />} />
      <Route path="/creator-payouts" element={<Navigate to="/creator-payout" replace />} />

      {/* ========== ARVDOUL ADVANCED SUITE ROUTES ========== */}
      {/* 1. AI Creative Studio */}
      <Route path="/ai-studio" element={
        <ProtectedRoute>
          <FeatureGate flag="ai.studio">
            <Suspense fallback={<RouteFallback />}>
              <AIStudioScreen />
            </Suspense>
          </FeatureGate>
        </ProtectedRoute>
      } />
      <Route path="/ai" element={<Navigate to="/ai-studio" replace />} />

      {/* 2. Live Audio Spaces */}
      <Route path="/spaces" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <SpacesScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/voice" element={<Navigate to="/spaces" replace />} />
      <Route path="/audio-spaces" element={<Navigate to="/spaces" replace />} />

      {/* 3. Sounds & Music Discovery */}
      <Route path="/sounds" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <SoundsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/music" element={<Navigate to="/sounds" replace />} />
      <Route path="/audio-library" element={<Navigate to="/sounds" replace />} />

      {/* 4. Creator Marketplace & Digital Goods */}
      <Route path="/marketplace" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <MarketplaceScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/store" element={<Navigate to="/marketplace" replace />} />
      <Route path="/shop" element={<Navigate to="/marketplace" replace />} />

      {/* 5. Community Polls */}
      <Route path="/polls" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <PollsScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      <Route path="/predictions" element={<Navigate to="/polls" replace />} />
      <Route path="/vote" element={<Navigate to="/polls" replace />} />

      {/* ========== ONBOARDING ROUTES ========== */}
      <Route path="/setup-profile" element={
        <PublicRoute>
          <Suspense fallback={<RouteFallback />}>
            <SetupProfile />
          </Suspense>
        </PublicRoute>
      } />
      
      {/* ========== REDIRECTS ========== */}
      <Route path="/onboarding" element={<Navigate to="/setup-profile" replace />} />
      <Route path="/message" element={<Navigate to="/messages" replace />} />
      <Route path="/chat" element={<Navigate to="/messages" replace />} />
      <Route path="/chat/:conversationId" element={<RedirectChatToMessages />} />
      <Route path="/inbox" element={<Navigate to="/messages" replace />} />
      <Route path="/dm" element={<Navigate to="/messages" replace />} />
      <Route path="/requests" element={<Navigate to="/messages?tab=requests" replace />} />
      <Route path="/sparks" element={
        <ProtectedRoute>
          <SectionErrorBoundary sectionName="Sparks">
            <Suspense fallback={<RouteLoadingFallback />}>
              <SparksRoute />
            </Suspense>
          </SectionErrorBoundary>
        </ProtectedRoute>
      } />
      {/* Legacy / dead-link targets now resolve to real destinations */}
      <Route path="/challenges" element={<Navigate to="/rankings" replace />} />
      <Route path="/change-password" element={<Navigate to="/settings" replace />} />
      <Route path="/create-highlight" element={<Navigate to="/profile/highlights" replace />} />
      <Route path="/explore" element={
        <ProtectedRoute>
          <SectionErrorBoundary sectionName="Explore">
            <Suspense fallback={<RouteFallback />}>
              <ExploreScreen />
            </Suspense>
          </SectionErrorBoundary>
        </ProtectedRoute>
      } />
      <Route path="/discover" element={
        <ProtectedRoute>
          <SectionErrorBoundary sectionName="Explore">
            <Suspense fallback={<RouteFallback />}>
              <ExploreScreen />
            </Suspense>
          </SectionErrorBoundary>
        </ProtectedRoute>
      } />
      <Route path="/trending" element={<Navigate to="/home?tab=trending" replace />} />
      <Route path="/email-verification" element={<Navigate to="/verify-email" replace />} />
      <Route path="/analytics" element={<Navigate to="/profile/analytics" replace />} />
      <Route path="/auth" element={<Navigate to="/login" replace />} />
      
      {/* ========== ERROR & CATCH-ALL ========== */}
      <Route path="/404" element={
        <ProtectedRoute>
          <Suspense fallback={<RouteFallback />}>
            <NotFoundScreen />
          </Suspense>
        </ProtectedRoute>
      } />
      
      {/* Catch-all redirect */}
      <Route path="*" element={
        <Suspense fallback={<RouteFallback />}>
          <NotFoundScreen />
        </Suspense>
      } />
    </Routes>
  );
}
