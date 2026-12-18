// src/context/ConsentContext.jsx
//
// React context binding consentService into AppBootstrap, SettingsScreen,
// ConsentBanner, and LegalDocumentScreen.

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { consentService } from '../services/consentService.js';

const ConsentContext = createContext(null);

export function ConsentProvider({ children }) {
  const [decision, setDecision] = useState(() => consentService.getDecision());
  const [preferencesOpen, setPreferencesOpen] = useState(false);

  useEffect(() => {
    setDecision(consentService.getDecision());
    return consentService.subscribe((next) => {
      setDecision(next);
    });
  }, []);

  const openPreferences = useCallback(() => {
    setPreferencesOpen(true);
  }, []);

  const closePreferences = useCallback(() => {
    setPreferencesOpen(false);
  }, []);

  const acceptAll = useCallback(() => {
    const next = consentService.acceptAll();
    setDecision(next);
    setPreferencesOpen(false);
    return next;
  }, []);

  const acceptEssentialOnly = useCallback(() => {
    const next = consentService.acceptEssentialOnly();
    setDecision(next);
    setPreferencesOpen(false);
    return next;
  }, []);

  const savePreferences = useCallback((prefs) => {
    const next = consentService.savePreferences(prefs);
    setDecision(next);
    setPreferencesOpen(false);
    return next;
  }, []);

  const withdrawConsent = useCallback(() => {
    const next = consentService.withdrawConsent();
    setDecision(next);
    setPreferencesOpen(false);
    return next;
  }, []);

  const value = useMemo(
    () => ({
      decision,
      preferencesOpen,
      showBanner: Boolean(decision?.bannerRequired && decision?.state === 'UNKNOWN'),
      openPreferences,
      closePreferences,
      acceptAll,
      acceptEssentialOnly,
      savePreferences,
      withdrawConsent,
    }),
    [
      decision,
      preferencesOpen,
      openPreferences,
      closePreferences,
      acceptAll,
      acceptEssentialOnly,
      savePreferences,
      withdrawConsent,
    ]
  );

  return <ConsentContext.Provider value={value}>{children}</ConsentContext.Provider>;
}

export function useConsent() {
  const ctx = useContext(ConsentContext);
  if (ctx) return ctx;
  // Safe fallback for isolated component tests rendering without ConsentProvider
  return {
    decision: consentService.getDecision(),
    preferencesOpen: false,
    showBanner: false,
    openPreferences: () => {},
    closePreferences: () => {},
    acceptAll: () => consentService.acceptAll(),
    acceptEssentialOnly: () => consentService.acceptEssentialOnly(),
    savePreferences: (prefs) => consentService.savePreferences(prefs),
    withdrawConsent: () => consentService.withdrawConsent(),
  };
}

export default ConsentContext;
