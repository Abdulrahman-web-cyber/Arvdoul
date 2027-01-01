// src/layouts/MainLayout.jsx

import { useEffect, useRef } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { useTheme } from "@context/ThemeContext";
import TopAppBar from "@components/Shared/TopAppBar";
import BottomNav from "@components/Shared/BottomNav";
import DesktopNavRail from "@components/Shared/DesktopNavRail";
import useScreenView from "../hooks/useScreenView.js";
import useRouteHeadingTitle from "../hooks/useRouteHeadingTitle.js";
import { LayoutChromeProvider, useLayoutChrome } from "../context/LayoutChromeContext.jsx";
import { UnifiedSyncProgressBar } from "../components/Navigation/RouteProgressBar.jsx";
import { cn } from "../lib/utils";
import { brandCanvasBackground } from "../design-system/tokens.js";
import { logIgnored } from "../utils/logIgnored.js";
import { toast } from "sonner";
import { useAuth } from "../context/AuthContextValue.js";
import { unlockAudioContext } from "../hooks/useSound.js";

/** Accept only same-origin, in-app paths from an event payload. */
function safeInternalPath(url) {
  if (typeof url !== "string" || !url) return null;
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.origin !== window.location.origin) return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

function MainLayoutShell({ children }) {
  const { theme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const isDark = typeof ctxIsDark === "boolean"
    ? ctxIsDark
    : (theme === "dark" || theme === "midnight" || (theme === "system" && (resolvedTheme === "dark" || resolvedTheme === "midnight")));
  const mainContentRef = useRef(null);
  const scrollPositionsRef = useRef(new Map());
  const { hasTopAppBar, bottomNavSuppressed } = useLayoutChrome();
  const { user } = useAuth();

  // Screen-view analytics + RUM route timing for every routed screen
  useScreenView();
  const routeAnnouncement = useRouteHeadingTitle();

  // The shell renders its own scroll container, so capture the offset for each
  // history entry and restore it on back/forward. A new push starts at the top.
  useEffect(() => {
    const el = mainContentRef.current;
    if (!el) return undefined;
    const positions = scrollPositionsRef.current;
    const key = location.key;
    let latest = el.scrollTop;
    const handleScroll = () => { latest = el.scrollTop; };
    el.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      positions.set(key, latest);
      el.removeEventListener("scroll", handleScroll);
    };
  }, [location.key]);

  useEffect(() => {
    if (location.hash) return undefined;
    const target = navigationType === "POP" ? (scrollPositionsRef.current.get(location.key) ?? 0) : 0;
    let cancelled = false;
    let attempts = 0;
    let timer = null;

    const apply = () => {
      if (cancelled) return;
      const el = mainContentRef.current;
      if (el) el.scrollTop = target;
      if (typeof window !== "undefined") window.scrollTo(0, target);
      // A restored screen can mount before its feed/list has height. Retry
      // briefly as content arrives instead of silently snapping to the top.
      if (target > 0 && el && Math.abs(el.scrollTop - target) > 1 && attempts < 12) {
        attempts += 1;
        timer = setTimeout(apply, 150);
      }
    };

    const frame = requestAnimationFrame(() => requestAnimationFrame(apply));
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
    };
  }, [location.key, location.pathname, location.hash, navigationType]);

  // Deep links from a foreground notification click. notificationsService
  // dispatches `arvdoul:navigate` with the target URL; without this listener
  // the click focused the tab but never moved — the notification was a dead
  // link.
  const locationPathRef = useRef(location.pathname);
  locationPathRef.current = location.pathname;

  useEffect(() => {
    const handleNavigate = (event) => {
      const path = safeInternalPath(event?.detail?.url);
      if (path) navigate(path);
    };
    const handleSwMessage = (event) => {
      if (event?.data?.type === "ARVDOUL_NAVIGATE") {
        const path = safeInternalPath(event.data.url);
        if (path) navigate(path);
      }
    };
    const handleForegroundNotification = (event) => {
      const detail = event?.detail;
      if (!detail) return;
      const curPath = locationPathRef.current || "";
      if (detail.conversationId && curPath === `/messages/${detail.conversationId}`) return;
      if (curPath === "/notifications" && detail.type !== "incoming_call") return;
      const targetUrl = safeInternalPath(detail.actionUrl) || (detail.conversationId ? `/messages/${detail.conversationId}` : "/notifications");
      toast.info(detail.title || "New notification", {
        id: detail.id ? `notif_${detail.id}` : undefined,
        description: detail.message || undefined,
        duration: 6000,
        action: {
          label: "View",
          onClick: () => navigate(targetUrl),
        },
      });
    };
    window.addEventListener("arvdoul:navigate", handleNavigate);
    window.addEventListener("arvdoul:foreground-notification", handleForegroundNotification);
    navigator?.serviceWorker?.addEventListener?.("message", handleSwMessage);
    return () => {
      window.removeEventListener("arvdoul:navigate", handleNavigate);
      window.removeEventListener("arvdoul:foreground-notification", handleForegroundNotification);
      navigator?.serviceWorker?.removeEventListener?.("message", handleSwMessage);
    };
  }, [navigate]);

  useEffect(() => {
    const unlockOnce = () => {
      unlockAudioContext();
    };
    window.addEventListener("pointerdown", unlockOnce, { once: true, passive: true });
    window.addEventListener("keydown", unlockOnce, { once: true, passive: true });
    return () => {
      window.removeEventListener("pointerdown", unlockOnce);
      window.removeEventListener("keydown", unlockOnce);
    };
  }, []);

  useEffect(() => {
    if (!user?.uid) return undefined;
    let cancelled = false;
    let unsubscribe = null;
    let idleId = null;
    let timerId = null;

    const attach = () => {
      import("../services/notificationsService.js")
        .then(({ default: notificationsSvc }) => {
          if (cancelled || !notificationsSvc?.subscribeToUserNotifications) return;
          unsubscribe = notificationsSvc.subscribeToUserNotifications(user.uid, () => {});
        })
        .catch(logIgnored('src/layouts/MainLayout.jsx:notifSub'));
    };

    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      idleId = window.requestIdleCallback(attach, { timeout: 280 });
    } else {
      timerId = setTimeout(attach, 140);
    }

    return () => {
      cancelled = true;
      if (idleId !== null && typeof window !== 'undefined' && 'cancelIdleCallback' in window) {
        window.cancelIdleCallback(idleId);
      }
      if (timerId !== null) clearTimeout(timerId);
      try { unsubscribe?.(); } catch (error) { logIgnored('src/layouts/MainLayout.jsx:150')(error); }
    };
  }, [user?.uid]);

  const isImmersiveVideo = (
    location.pathname === "/sparks" ||
    location.pathname.startsWith("/videos") ||
    location.pathname.startsWith("/reels")
  );
  const isMessagesRoute = location.pathname === "/messages" || location.pathname.startsWith("/messages/");
  const isMessagesSubroute = location.pathname.startsWith("/messages/");
  const isIndividualChat = isMessagesSubroute && location.pathname !== "/messages/new";
  const isDedicatedStudioOrCall = (
    location.pathname.startsWith("/call") ||
    location.pathname.startsWith("/video-editor") ||
    location.pathname.startsWith("/audio-editor") ||
    location.pathname.startsWith("/thumbnail-designer") ||
    location.pathname.startsWith("/live") ||
    location.pathname.startsWith("/camera")
  );
  const isAdminRoute = location.pathname.startsWith("/admin");

  const isCreatePost = location.pathname.startsWith("/create-post") || location.pathname.startsWith("/edit/");
  const isCreateStory = location.pathname.startsWith("/create-story");

  const hideTopAppBar = !hasTopAppBar || bottomNavSuppressed;
  const hideTopAppBarOnDesktop = isAdminRoute || location.pathname === "/home" || location.pathname === "/";
  const hideBottomNav = isMessagesSubroute || isDedicatedStudioOrCall || isCreateStory || bottomNavSuppressed;
  const showDesktopRail = !isDedicatedStudioOrCall && !isCreateStory && !bottomNavSuppressed;
  const isFullHeightFeed = isImmersiveVideo || location.pathname === "/home" || location.pathname === "/" || isMessagesRoute;
  const isProfileRoute = (
    location.pathname === "/profile" ||
    location.pathname.startsWith("/profile/") ||
    location.pathname.startsWith("/u/")
  );

  return (
    <>
      <UnifiedSyncProgressBar />
      <div
        className={cn(
          "flex flex-col h-[100dvh] w-full overflow-hidden"
        )}
        style={{ background: brandCanvasBackground(isDark) }}
      >
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-[300] focus:rounded-xl focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-arvdoul-purple focus:shadow-lg dark:focus:bg-arv-canvas-elevated dark:focus:text-onmedia"
        >
          Skip to content
        </a>
        <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {routeAnnouncement}
        </p>

        <div className="flex flex-1 min-h-0 w-full overflow-hidden">
          {showDesktopRail && <DesktopNavRail />}

          <div className="relative flex-1 min-w-0 flex flex-col min-h-0 overflow-hidden">
            {!hideTopAppBar && (
              hideTopAppBarOnDesktop ? (
                <div className="lg:hidden shrink-0">
                  <TopAppBar contained scrollContainerRef={mainContentRef} />
                </div>
              ) : (
                <TopAppBar contained scrollContainerRef={mainContentRef} />
              )
            )}

            {isImmersiveVideo ? (
              <main ref={mainContentRef} id="main-content" tabIndex={-1} className="flex-1 w-full h-full min-h-0 relative overflow-hidden flex flex-col">
                {children}
              </main>
            ) : isIndividualChat || isDedicatedStudioOrCall || isCreateStory ? (
              <main ref={mainContentRef} id="main-content" tabIndex={-1} className="flex-1 w-full h-full min-h-0 relative overflow-hidden flex flex-col">
                {children}
              </main>
            ) : isCreatePost ? (
              <main
                ref={mainContentRef}
                id="main-content"
                tabIndex={-1}
                className={cn(
                  "flex-1 w-full min-h-0 relative overflow-y-auto overscroll-contain lg:pb-6",
                  hideBottomNav ? "pb-0" : "pb-24"
                )}
              >
                {children}
              </main>
            ) : isFullHeightFeed ? (
              <main ref={mainContentRef} id="main-content" tabIndex={-1} className="flex-1 w-full min-h-0 relative overflow-hidden flex flex-col">
                {children}
              </main>
            ) : (
              <main
                ref={mainContentRef}
                id="main-content"
                tabIndex={-1}
                className={cn(
                  "arv-scroll flex-1 overflow-y-auto overscroll-contain lg:pb-8 w-full",
                  hideBottomNav ? "pb-0" : "pb-24",
                  isProfileRoute ? "pt-1 sm:pt-2" : "pt-4"
                )}
              >
                <div className="arv-container">
                  {children}
                </div>
              </main>
            )}
          </div>
        </div>

        {/* Bottom Navigation (mobile/tablet only — desktop uses DesktopNavRail) */}
        {!hideBottomNav && (
          <div className="lg:hidden shrink-0">
            <BottomNav />
          </div>
        )}
      </div>
    </>
  );
}

export default function MainLayout({ children }) {
  const location = useLocation();
  const isDedicatedStudioOrCall = (
    location.pathname.startsWith("/call") ||
    location.pathname.startsWith("/video-editor") ||
    location.pathname.startsWith("/audio-editor") ||
    location.pathname.startsWith("/thumbnail-designer") ||
    location.pathname.startsWith("/live") ||
    location.pathname.startsWith("/camera")
  );
  const isCreateStory = location.pathname.startsWith("/create-story");
  const hasTopAppBar = !(isDedicatedStudioOrCall || isCreateStory);

  return (
    <LayoutChromeProvider hasTopAppBar={hasTopAppBar}>
      <MainLayoutShell>{children}</MainLayoutShell>
    </LayoutChromeProvider>
  );
}
