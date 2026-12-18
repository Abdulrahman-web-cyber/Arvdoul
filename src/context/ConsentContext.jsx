// src/context/ConsentContext.jsx
import { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { consentService } from '../services/consentService.js';

const ConsentContext = createContext(null);

export function ConsentProvider({ children }) {
  const [decision, setDecision] = useState(() => consentService.getDecision());
  const [preferencesOpen, setPreferencesOpen] = useState(false);

  useEffect(() => {
    const unsub = consentService.subscribe((next) => {
      setDecision(next);
    });
    consentService.syncTcfStatus();

    const handleOpenEvent = () => setPreferencesOpen(true);
    if (typeof window !== 'undefined') {
      window.addEventListener('arvdoul:open_consent_preferences', handleOpenEvent);
    }
    return () => {
      unsub();
      if (typeof window !== 'undefined') {
        window.removeEventListener('arvdoul:open_consent_preferences', handleOpenEvent);
      }
    };
  }, []);

  const openPreferences = useCallback(() => setPreferencesOpen(true), []);
  const closePreferences = useCallback(() => setPreferencesOpen(false), []);

  const acceptPersonalized = useCallback((source = 'banner') => {
    const next = consentService.acceptPersonalized({ source });
    setPreferencesOpen(false);
    return next;
  }, []);

  const acceptNonPersonalized = useCallback((source = 'banner') => {
    const next = consentService.acceptNonPersonalized({ source });
    setPreferencesOpen(false);
    return next;
  }, []);

  const rejectAll = useCallback((source = 'banner') => {
    const next = consentService.rejectAll({ source });
    setPreferencesOpen(false);
    return next;
  }, []);

  const withdraw = useCallback((source = 'settings') => {
    const next = consentService.withdraw({ source });
    setPreferencesOpen(false);
    return next;
  }, []);

  const value = useMemo(
    () => ({
      decision,
      preferencesOpen,
      openPreferences,
      closePreferences,
      acceptPersonalized,
      acceptNonPersonalized,
      rejectAll,
      withdraw,
    }),
    [
      decision,
      preferencesOpen,
      openPreferences,
      closePreferences,
      acceptPersonalized,
      acceptNonPersonalized,
      rejectAll,
      withdraw,
    ]
  );

  return <ConsentContext.Provider value={value}>{children}</ConsentContext.Provider>;
}

export function useConsent() {
  const ctx = useContext(ConsentContext);
  if (ctx) return ctx;
  return {
    decision: consentService.getDecision(),
    preferencesOpen: false,
    openPreferences: () => {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('arvdoul:open_consent_preferences'));
      }
    },
    closePreferences: () => {},
    acceptPersonalized: (source = 'fallback') => consentService.acceptPersonalized({ source }),
    acceptNonPersonalized: (source = 'fallback') => consentService.acceptNonPersonalized({ source }),
    rejectAll: (source = 'fallback') => consentService.rejectAll({ source }),
    withdraw: (source = 'fallback') => consentService.withdraw({ source }),
  };
}
