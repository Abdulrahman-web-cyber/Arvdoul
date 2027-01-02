/**
 * Arvdoul i18n runtime.
 *
 * Design constraints:
 *  - The base instance is initialised synchronously with the English source
 *    bundle, so `useTranslation()` can never throw while the app boots.
 *  - Every other locale is a lazy chunk. Shipping all seven bundles in the
 *    entry chunk made every user download translations they never select.
 *  - A missing key falls back to English; it never renders a raw key in a
 *    production surface. Missing keys are logged for the translation workflow.
 *  - `applyUserLanguage` is the one place that resolves a persisted account
 *    preference, so sign-in can apply a language chosen on another device.
 *  - `dir`/`lang` are applied to `<html>` from the locale metadata, not guessed
 *    from a translated string.
 */
import { logIgnored } from '../utils/logIgnored.js';
import { logger as __log } from '../utils/Logger.js';

import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import React from 'react';

import en from './locales/en.json' with { type: 'json' };

export const DEFAULT_LOCALE = 'en';

export const SUPPORTED_LOCALES = Object.freeze([
  { code: 'en', label: 'English', rtl: false },
  { code: 'es', label: 'Español', rtl: false },
  { code: 'fr', label: 'Français', rtl: false },
  { code: 'de', label: 'Deutsch', rtl: false },
  { code: 'pt', label: 'Português', rtl: false },
  { code: 'hi', label: 'हिन्दी', rtl: false },
  { code: 'ar', label: 'العربية', rtl: true },
]);

/**
 * Languages the product strategy must cover, but which do not have a reviewed
 * catalog yet. They are deliberately NOT selectable: selecting a language and
 * showing English (or an unreviewed machine draft) would be a fabricated
 * translation claim. Add a code here only after a catalog and reviewer exist.
 */
export const PENDING_LOCALES = Object.freeze([
  { code: 'ha', label: 'Hausa', rtl: false, reason: 'No reviewed catalog yet' },
  { code: 'yo', label: 'Yorùbá', rtl: false, reason: 'No reviewed catalog yet' },
  { code: 'ig', label: 'Igbo', rtl: false, reason: 'No reviewed catalog yet' },
  { code: 'sw', label: 'Kiswahili', rtl: false, reason: 'No reviewed catalog yet' },
]);

const SUPPORTED_LNGS = SUPPORTED_LOCALES.map((locale) => locale.code);

/** Lazy loaders: only the selected locale chunk is fetched and parsed. */
const LOCALE_LOADERS = {
  en: () => Promise.resolve({ default: en }),
  es: () => import('./locales/es.json', { with: { type: 'json' } }),
  fr: () => import('./locales/fr.json', { with: { type: 'json' } }),
  de: () => import('./locales/de.json', { with: { type: 'json' } }),
  pt: () => import('./locales/pt.json', { with: { type: 'json' } }),
  hi: () => import('./locales/hi.json', { with: { type: 'json' } }),
  ar: () => import('./locales/ar.json', { with: { type: 'json' } }),
};

const LOADING_LOCALES = new Map();
const LOCALE_CACHE_PREFIX = 'arvdoul_locale_bundle_';
const LOCALE_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function normalizeLocale(locale) {
  const raw = String(locale || '').trim().replace(/_/g, '-');
  if (!raw) return DEFAULT_LOCALE;
  const parts = raw.split('-');
  if (parts.length > 1 && parts[1].length === 2) parts[1] = parts[1].toUpperCase();
  return parts.join('-');
}

export function resolveLocale(locale) {
  const normalized = normalizeLocale(locale);
  const base = normalized.split('-')[0].toLowerCase();
  const supported = SUPPORTED_LOCALES.some((item) => item.code === base);
  return supported ? base : null;
}

export function getLocaleMeta(locale) {
  return SUPPORTED_LOCALES.find((item) => item.code === resolveLocale(locale)) || null;
}

/** Applies dir/lang attributes to <html> for RTL correctness. */
export function applyLocaleDirection(lng) {
  try {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const meta = getLocaleMeta(lng);
    const isRtl = meta?.rtl === true;
    document.documentElement.setAttribute('dir', isRtl ? 'rtl' : 'ltr');
    document.documentElement.setAttribute('lang', resolveLocale(lng) || DEFAULT_LOCALE);
  } catch (error) {
    logIgnored('src/i18n/index.js:applyLocaleDirection')(error);
  }
}

let baseInitialized = false;
let directionListenerAttached = false;

function attachDirectionListener() {
  if (directionListenerAttached) return;
  directionListenerAttached = true;
  i18n.on('languageChanged', applyLocaleDirection);
}

try {
  i18n.use(initReactI18next).init({
    resources: { en: { translation: en } },
    lng: DEFAULT_LOCALE,
    fallbackLng: DEFAULT_LOCALE,
    supportedLngs: SUPPORTED_LNGS,
    load: 'languageOnly',
    interpolation: { escapeValue: false },
    returnNull: false,
    missingKeyHandler: (lngs, ns, key) => {
      __log.warn('[i18n] Missing translation key', {
        locales: Array.isArray(lngs) ? lngs.join(',') : String(lngs || ''),
        key,
      });
    },
    react: { useSuspense: false },
  });
  baseInitialized = true;
  attachDirectionListener();
  applyLocaleDirection(i18n.language || DEFAULT_LOCALE);
} catch (err) {
  // The app must render even when i18next itself cannot initialise.
  __log.warn('[i18n] Base initialization failed (falling back to source strings):', err?.message);
}

function readCachedLocaleBundle(code) {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(`${LOCALE_CACHE_PREFIX}${code}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.v !== 1 || typeof parsed.data !== 'object') return null;
    if (!Number.isFinite(parsed.ts) || Date.now() - parsed.ts > LOCALE_CACHE_TTL_MS) {
      localStorage.removeItem(`${LOCALE_CACHE_PREFIX}${code}`);
      return null;
    }
    return parsed.data;
  } catch (cacheError) {
    logIgnored('src/i18n/index.js:localeCacheRead')(cacheError);
    return null;
  }
}

function writeCachedLocaleBundle(code, bundle) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(
      `${LOCALE_CACHE_PREFIX}${code}`,
      JSON.stringify({ v: 1, ts: Date.now(), data: bundle }),
    );
  } catch (cacheError) {
    // A full/blocked device store must not break language selection.
    logIgnored('src/i18n/index.js:localeCacheWrite')(cacheError);
  }
}

/** Load one locale chunk and register it. Safe to call repeatedly. */
export async function loadLocale(locale) {
  const code = resolveLocale(locale);
  if (!code) return false;
  if (i18n.hasResourceBundle(code, 'translation')) return true;
  if (LOADING_LOCALES.has(code)) return LOADING_LOCALES.get(code);

  const promise = (async () => {
    try {
      // A previously selected locale is kept on the device so an offline first
      // paint can still use it. The cache is bounded by a 30-day TTL and is
      // only a copy of the shipped catalog, never user content.
      const cached = readCachedLocaleBundle(code);
      if (cached) {
        i18n.addResourceBundle(code, 'translation', cached, true, true);
        return true;
      }
      const loaded = await LOCALE_LOADERS[code]?.();
      const bundle = loaded?.default ?? loaded;
      if (!bundle || typeof bundle !== 'object') return false;
      i18n.addResourceBundle(code, 'translation', bundle, true, true);
      if (code !== DEFAULT_LOCALE) writeCachedLocaleBundle(code, bundle);
      return true;
    } catch (err) {
      __log.warn('[i18n] Locale load failed; keeping English fallback', {
        locale: code,
        error: err?.message,
      });
      return false;
    } finally {
      LOADING_LOCALES.delete(code);
    }
  })();

  LOADING_LOCALES.set(code, promise);
  return promise;
}

/**
 * Best-effort device detection. The account preference is applied separately
 * after sign-in by `applyUserLanguage`; this only chooses the first paint on a
 * device that has no account preference yet.
 */
export function detectDeviceLocale() {
  try {
    if (typeof localStorage !== 'undefined') {
      const stored = resolveLocale(localStorage.getItem('arvdoul_locale'));
      if (stored) return stored;
    }
  } catch (storageError) {
    // Sandboxed iframe or blocked storage: fall through to navigator.
    logIgnored('src/i18n/index.js:deviceStorage')(storageError);
  }
  try {
    const candidates = [
      ...(Array.isArray(navigator?.languages) ? navigator.languages : []),
      navigator?.language,
    ];
    for (const candidate of candidates) {
      const resolved = resolveLocale(candidate);
      if (resolved) return resolved;
    }
  } catch (navigatorError) {
    // navigator is absent in some server/test environments.
    logIgnored('src/i18n/index.js:deviceNavigator')(navigatorError);
  }
  return DEFAULT_LOCALE;
}

export async function initI18n() {
  const detected = detectDeviceLocale();
  const loaded = await loadLocale(detected);
  if (loaded && i18n.language !== detected) {
    try {
      await i18n.changeLanguage(detected);
    } catch (err) {
      __log.warn('[i18n] Device locale could not be activated', { locale: detected, error: err?.message });
    }
  }
  applyLocaleDirection(i18n.language || DEFAULT_LOCALE);
  return i18n;
}

/**
 * Apply a persisted account preference after sign-in. The setting is canonical
 * for the account; the browser/localStorage value is only the device fallback.
 */
export async function applyUserLanguage(locale) {
  const code = resolveLocale(locale);
  if (!code) return false;
  const loaded = await loadLocale(code);
  if (!loaded) return false;
  if (i18n.language !== code) await i18n.changeLanguage(code);
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem('arvdoul_locale', code);
  } catch (storageError) {
    // The account setting remains canonical; a blocked device store is not fatal.
    logIgnored('src/i18n/index.js:persistLocale')(storageError);
  }
  applyLocaleDirection(code);
  return true;
}

export { baseInitialized };

/**
 * HOC that re-renders a class component when the language changes.
 * Injects `t` (i18next.t), `i18n` and `language` into props.
 */
export function withLanguage(WrappedComponent) {
  return class WithLanguage extends React.Component {
    constructor(props) {
      super(props);
      this.state = { language: i18n?.language || DEFAULT_LOCALE };
    }

    componentDidMount() {
      try {
        this._unsubscribe = i18n?.on?.('languageChanged', (lng) =>
          this.setState({ language: lng })
        );
      } catch (error) {
        logIgnored('src/i18n/index.js:withLanguage')(error);
      }
    }

    componentWillUnmount() {
      try {
        if (typeof this._unsubscribe === 'function') this._unsubscribe();
      } catch (error) {
        logIgnored('src/i18n/index.js:withLanguageUnmount')(error);
      }
    }

    render() {
      const t = i18n?.t ? i18n.t.bind(i18n) : (key) => key;
      return React.createElement(WrappedComponent, {
        ...this.props,
        t,
        i18n,
        language: this.state.language,
      });
    }
  };
}

export default i18n;
