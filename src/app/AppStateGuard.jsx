// src/app/AppStateGuard.jsx

import { useEffect, useMemo } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";
import {
  resolvePostAuthDestination,
  safeReturnPath,
  isGuestRoute,
  isVerificationRoute,
  isSetupRoute,
} from "../utils/profileCompletion.js";
import { hasStoredAuthSession } from "../utils/security.js";
import { useTheme } from "../context/ThemeContext.jsx";
import AuthPendingCanvas from "../components/Shared/AuthPendingCanvas.jsx";

export default function AppStateGuard({ children }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const {
    user,
    loading: authLoading,
    isAuthenticated,
    authInitialized,
    profileResolved,
    needsOnboarding,
  } = useAuth();

  const needsEmailVerification = useMemo(() => {
    if (!user) return false;
    const provider = (user.authProvider || "").toLowerCase();
    const hasVerifiedOAuthProvider = Array.isArray(user.providerData) && user.providerData.some((p) => {
      const id = String(p?.providerId || "").toLowerCase();
      return id === "google.com" || id === "apple.com" || id === "phone";
    });
    if (hasVerifiedOAuthProvider || provider.includes("google") || provider.includes("phone") || provider.includes("apple")) {
      return false;
    }
    return (
      (provider === "email" || provider === "password" || provider === "unknown") &&
      !!user.email &&
      !user.emailVerified
    );
  }, [user]);

  const decision = useMemo(() => {
    return resolvePostAuthDestination({
      pathname: location.pathname,
      isAuthenticated,
      authInitialized,
      authLoading,
      profileResolved,
      needsEmailVerification,
      needsOnboarding,
      isSplash: location.pathname === "/",
    });
  }, [
    location.pathname,
    isAuthenticated,
    authInitialized,
    authLoading,
    profileResolved,
    needsEmailVerification,
    needsOnboarding,
  ]);

  useEffect(() => {
    if (decision.destination && !decision.wait) {
      const target =
        decision.destination === "/home"
          ? safeReturnPath(new URLSearchParams(window.location.search).get("from"))
          : decision.destination;
      const navState =
        target === "/verify-email"
          ? { email: user?.email, userId: user?.uid, fromSignup: true }
          : undefined;
      navigate(target, { replace: true, state: navState });
    }
  }, [decision, navigate, user]);

  // Warm returning sessions render cached screen content immediately on frame 1
  // instead of blocking behind an auth-pending overlay; unauthenticated
  // or first-time sessions still gate safely until auth state settles.
  if (decision.wait) {
    if (location.pathname === "/") {
      return children;
    }
    const onSpecialAuthRoute =
      isGuestRoute(location.pathname) ||
      isVerificationRoute(location.pathname) ||
      isSetupRoute(location.pathname);
    if (!onSpecialAuthRoute && (isAuthenticated || hasStoredAuthSession())) {
      return children;
    }
    return (
      <AuthPendingCanvas
        isDark={isDark}
        showProgress={true}
        label="Preparing screen"
      />
    );
  }

  if (decision.destination && !decision.wait) {
    return null;
  }

  return children;
}
