/**
 * i18n is an architecture capability, not a settings-screen decoration.
 * These tests pin the pieces a second language cannot work without: lazy
 * bundles, a device fallback, an account preference, missing-key fallback,
 * RTL metadata and locale-aware canonical-value formatting.
 */
import i18n, {
  PENDING_LOCALES,
  SUPPORTED_LOCALES,
  applyLocaleDirection,
  applyUserLanguage,
  detectDeviceLocale,
  initI18n,
  loadLocale,
  resolveLocale,
} from '../i18n/index.js';
import {
  formatCompactNumber,
  formatCurrency,
  formatDate,
  formatDateTime,
  formatNumber,
  formatRelativeTime,
  getWeekStart,
  isRtlLocale,
} from '../i18n/format.js';

describe('i18n architecture', () => {
  test('English is the synchronous source; every other shipped locale is lazy', () => {
    expect(i18n.isInitialized).toBe(true);
    expect(i18n.t('nav.home')).toBe('Home');
    expect(SUPPORTED_LOCALES.map((l) => l.code)).toEqual(['en', 'es', 'fr', 'de', 'pt', 'hi', 'ar']);
    for (const code of ['es', 'fr', 'de', 'pt', 'hi', 'ar']) {
      expect(i18n.hasResourceBundle(code, 'translation')).toBe(false);
    }
  });

  test('loading a locale registers it and resolves real strings', async () => {
    await expect(loadLocale('es')).resolves.toBe(true);
    expect(i18n.t('nav.home', { lng: 'es' })).toBe('Inicio');
    expect(i18n.t('nav.sparks', { lng: 'es' })).toBe('Sparks');
  });

  test('a loaded locale survives a lost chunk as a bounded device cache', async () => {
    await expect(loadLocale('es')).resolves.toBe(true);
    expect(localStorage.getItem('arvdoul_locale_bundle_es')).toContain('Inicio');
    i18n.removeResourceBundle('es', 'translation');
    await expect(loadLocale('es')).resolves.toBe(true);
    expect(i18n.t('nav.home', { lng: 'es' })).toBe('Inicio');
    localStorage.removeItem('arvdoul_locale_bundle_es');
  });

  test('unsupported and pending languages are not silently activated', async () => {
    expect(resolveLocale('ha')).toBeNull();
    expect(resolveLocale('yo-NG')).toBeNull();
    await expect(applyUserLanguage('ha')).resolves.toBe(false);
    expect(PENDING_LOCALES.map((l) => l.code)).toEqual(['ha', 'yo', 'ig', 'sw']);
  });

  test('account language changes the runtime, persists the device fallback and sets RTL', async () => {
    await expect(applyUserLanguage('ar')).resolves.toBe(true);
    expect(i18n.t('nav.home')).toBe('الرئيسية');
    expect(localStorage.getItem('arvdoul_locale')).toBe('ar');
    applyLocaleDirection('ar');
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');
    expect(document.documentElement.getAttribute('lang')).toBe('ar');
    applyLocaleDirection('en-NG');
    expect(document.documentElement.getAttribute('dir')).toBe('ltr');
    expect(document.documentElement.getAttribute('lang')).toBe('en');
  });

  test('device detection falls back through local storage and navigator', async () => {
    localStorage.setItem('arvdoul_locale', 'fr-FR');
    expect(detectDeviceLocale()).toBe('fr');
    localStorage.removeItem('arvdoul_locale');
    await expect(initI18n()).resolves.toBe(i18n);
    expect(typeof i18n.language).toBe('string');
  });

  test('missing keys fall back to the source language and never crash', () => {
    expect(i18n.t('this.key.does.not.exist', { lng: 'en' })).toBe('this.key.does.not.exist');
    expect(i18n.exists('this.key.does.not.exist')).toBe(false);
  });
});

describe('locale-aware formatting keeps canonical values canonical', () => {
  test('numbers and compact numbers use locale separators', () => {
    expect(formatNumber(1234567.5, { locale: 'en-NG' })).toBe('1,234,567.5');
    expect(formatNumber(1234567.5, { locale: 'de-DE' })).toContain('.');
    expect(formatCompactNumber(1200, { locale: 'en-NG' })).toContain('K');
    expect(formatNumber(null, { locale: 'en-NG' })).toBe('—');
    expect(formatNumber(Number.NaN, { locale: 'en-NG' })).toBe('—');
  });

  test('currency requires an explicit currency and never infers one from language', () => {
    expect(() => formatCurrency(10, { locale: 'en-NG' })).toThrow(/currency/);
    expect(formatCurrency(1500, { locale: 'en-NG', currency: 'NGN' })).toContain('1,500');
    expect(formatCurrency(1500, { locale: 'en-NG', currency: 'USD' })).not.toContain('₦');
  });

  test('dates and relative times are formatted, not stored formatted', () => {
    const stamp = '2026-01-02T00:00:00Z';
    expect(formatDate(stamp, { locale: 'en-GB' })).toContain('2026');
    expect(formatDate('not-a-date', { locale: 'en-GB' })).toBe('—');
    expect(formatDateTime(stamp, { locale: 'en-GB' })).toMatch(/2026/);
    const relative = formatRelativeTime(Date.now() - 60_000, { locale: 'fr-FR' });
    expect(relative).toMatch(/minute/i);
  });

  test('RTL and week-start decisions come from locale metadata', () => {
    expect(isRtlLocale('ar')).toBe(true);
    expect(isRtlLocale('he')).toBe(true);
    expect(isRtlLocale('en-NG')).toBe(false);
    expect(getWeekStart('en-US')).toBe(7);
    expect(getWeekStart('ar-EG')).toBe(6);
  });
});
