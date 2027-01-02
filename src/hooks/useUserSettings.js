import { logger as __log, setTelemetryEnabled } from '../utils/Logger.js';
import { useEffect, useState } from 'react';
import { settingsService, mergeSettings } from '../services/settingsService.js';
import { setSoundFxEnabled } from './useSound.js';

/**
 * Load the signed-in user's persisted settings and apply the document-level
 * effects for the whole session.
 *
 * `appearance.reduceMotion` was only applied while the Settings screen was
 * mounted, so a persisted "reduce motion" preference was lost on navigation.
 * This hook is mounted once per session (inside AuthProvider) so the preference
 * survives every route. It reads once at sign-in rather than opening a realtime
 * listener — reduce-motion does not need cross-device push, and a new listener
 * is a billing change the cost guard rejects.
 */
export function useUserSettings(uid) {
  const [settings, setSettings] = useState(() => mergeSettings(null));
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  useEffect(() => {
    if (!uid) {
      setSettings(mergeSettings(null));
      setSettingsLoaded(false);
      return undefined;
    }
    let mounted = true;
    settingsService.getSettings(uid)
      .then((loaded) => {
        if (mounted) {
          setSettings(loaded);
          setSettingsLoaded(true);
        }
      })
      .catch((err) => __log.warn('[Settings] load failed; showing defaults', err?.message));
    const onSettingsUpdated = (e) => {
      if (mounted && e?.detail?.userId === uid && e?.detail?.settings) {
        setSettings(mergeSettings(e.detail.settings));
        setSettingsLoaded(true);
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('arvdoul:settings_updated', onSettingsUpdated);
    }
    return () => {
      mounted = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener('arvdoul:settings_updated', onSettingsUpdated);
      }
    };
  }, [uid]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.classList.toggle(
      'arvdoul-reduce-motion',
      Boolean(settings?.appearance?.reduceMotion)
    );
  }, [settings?.appearance?.reduceMotion]);

  useEffect(() => {
    setSoundFxEnabled(settings?.notifications?.soundFx !== false);
  }, [settings?.notifications?.soundFx]);

  // The account setting is canonical across devices. Apply it once the real
  // settings document has loaded, not while `settings` is still the default
  // object, and never reset the locale on sign-out.
  useEffect(() => {
    if (!uid || !settingsLoaded) return undefined;
    const language = settings?.appearance?.language;
    if (!language) return undefined;
    let cancelled = false;
    import('../i18n/index.js')
      .then(({ applyUserLanguage }) => {
        if (!cancelled) {
          return applyUserLanguage(language).then((applied) => {
            if (!applied) __log.warn('[Settings] account language is not shipped', { language });
            return applied;
          });
        }
        return false;
      })
      .catch((err) => __log.warn('[Settings] account language could not be applied', err?.message));
    return () => { cancelled = true; };
  }, [uid, settingsLoaded, settings?.appearance?.language]);

  // Telemetry consent. Both services are imported dynamically so the settings
  // hook stays out of their module graph, and both default to enabled only
  // until the signed-in user's real preference is known.
  const shareUsageData = settings?.privacy?.shareUsageData !== false;
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      import('../services/metricsService.js'),
      import('../services/crashReportingService.js'),
    ]).then(([{ default: metricsService }, { crashReportingService }]) => {
      if (cancelled) return;
      metricsService.setEnabled(shareUsageData);
      crashReportingService.setEnabled(shareUsageData);
      setTelemetryEnabled(shareUsageData);
    }).catch((err) => __log.warn('[Settings] telemetry consent not applied', err?.message));
    return () => { cancelled = true; };
  }, [shareUsageData]);

  return settings;
}

export default useUserSettings;
