// src/app/AppStateGuard.jsx

import { useEffect, useMemo } from "react";
import { useLocation, useNavigate, Navigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";
import {
  resolvePostAuthDestination,
  safeReturnPath,
} from "../utils/profileCompletion.js";
import { useTheme } from "../context/ThemeContext.jsx";
import AuthPendingCanvas from "../components/Shared/AuthPendingCanvas.jsx";
import { getAccountRestriction } from "../utils/accountRestriction.js";

export default function AppStateGuard({ children }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const {
    user,
    authState,
    loading: authLoading,
    isAuthenticated,
    authInitialized,
    profileResolved,
    needsOnboarding,
  } = useAuth();

  const restriction = getAccountRestriction();
  const restricted = authState === 'banned'
    || authState === 'suspended'
    || Boolean(restriction && (!user?.uid || !restriction.uid || restriction.uid === user.uid));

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

  if (restricted && location.pathname !== '/account-status') {
    return <Navigate to="/account-status" replace />;
  }

  // Warm returning sessions render cached screen content immediately on frame 1
  // instead of blocking behind an auth-pending overlay; unauthenticated
  // or first-time sessions still gate safely until auth state settles.
  if (decision.wait) {
    if (location.pathname === "/") {
      return children;
    }
    // Warm sessions arrive through `initialWarmSession` as authenticated + profile
    // resolved, so they do not take this branch. A bare localStorage session is
    // not proof of auth and must never render privileged route children.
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
