/**
 * Locale-aware formatting. Canonical values (timestamps, counters, currency
 * amounts) stay numeric; only this module decides how they are displayed.
 * Never infer a currency from a language: callers must pass the currency they
 * actually settled in.
 */
import i18n from './index.js';
import { logIgnored } from '../utils/logIgnored.js';

export const FALLBACK_LOCALE = 'en';

export function normalizeLocale(locale) {
  const raw = String(locale || '').trim().replace(/_/g, '-');
  if (!raw) return FALLBACK_LOCALE;
  const parts = raw.split('-');
  if (parts.length > 1 && parts[1].length === 2) {
    parts[1] = parts[1].toUpperCase();
  }
  return parts.join('-');
}

export function currentLocale() {
  try {
    return normalizeLocale(i18n?.language || FALLBACK_LOCALE);
  } catch {
    return FALLBACK_LOCALE;
  }
}

export function isRtlLocale(locale = currentLocale()) {
  try {
    return new Intl.Locale(normalizeLocale(locale)).textInfo.direction === 'rtl';
  } catch {
    return /^(ar|he|fa|ur)\b/i.test(String(locale || ''));
  }
}

function toDate(value) {
  if (value instanceof Date) return value;
  if (typeof value === 'number') return new Date(value);
  if (value && typeof value.toDate === 'function') return value.toDate();
  if (value && typeof value === 'object' && typeof value.seconds === 'number') {
    return new Date(value.seconds * 1000);
  }
  return new Date(value);
}

function validDate(value) {
  const date = toDate(value);
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

export function formatNumber(value, options = {}) {
  const { locale = currentLocale(), ...intlOptions } = options;
  if (value === null || value === undefined) return '—';
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  try {
    return new Intl.NumberFormat(normalizeLocale(locale), intlOptions).format(number);
  } catch {
    return String(number);
  }
}

export function formatCompactNumber(value, options = {}) {
  return formatNumber(value, {
    notation: 'compact',
    compactDisplay: 'short',
    maximumFractionDigits: 1,
    ...options,
  });
}

export function formatDate(value, options = {}) {
  const { locale = currentLocale(), ...intlOptions } = options;
  const date = validDate(value);
  if (!date) return '—';
  try {
    // Intl rejects dateStyle/timeStyle combined with explicit date fields.
    const hasStyle = Boolean(intlOptions.dateStyle || intlOptions.timeStyle);
    return new Intl.DateTimeFormat(normalizeLocale(locale), {
      ...(hasStyle ? {} : { year: 'numeric', month: 'short', day: 'numeric' }),
      ...intlOptions,
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function formatDateTime(value, options = {}) {
  return formatDate(value, { dateStyle: 'medium', timeStyle: 'short', ...options });
}

export function formatCurrency(value, options = {}) {
  const { locale = currentLocale(), currency, ...intlOptions } = options;
  if (!currency) throw new Error('formatCurrency requires an explicit currency');
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  try {
    return new Intl.NumberFormat(normalizeLocale(locale), {
      style: 'currency',
      currency,
      ...intlOptions,
    }).format(number);
  } catch {
    return '—';
  }
}

export function formatRelativeTime(value, options = {}) {
  const { locale = currentLocale(), now = Date.now() } = options;
  const date = validDate(value);
  if (!date) return null;
  const deltaSeconds = Math.round((date.getTime() - now) / 1000);
  const abs = Math.abs(deltaSeconds);
  const units = [
    ['year', 365 * 24 * 60 * 60],
    ['month', 30 * 24 * 60 * 60],
    ['week', 7 * 24 * 60 * 60],
    ['day', 24 * 60 * 60],
    ['hour', 60 * 60],
    ['minute', 60],
    ['second', 1],
  ];
  const [unit, seconds] = units.find(([, size]) => abs >= size) || ['second', 1];
  const amount = Math.round(deltaSeconds / seconds);
  try {
    return new Intl.RelativeTimeFormat(normalizeLocale(locale), { numeric: 'auto' }).format(amount, unit);
  } catch {
    return null;
  }
}

/** ISO weekday: 1 = Monday, 7 = Sunday. Falls back only when Intl has no weekInfo. */
export function getWeekStart(locale = currentLocale()) {
  try {
    const firstDay = new Intl.Locale(normalizeLocale(locale)).weekInfo?.firstDay;
    if (Number.isInteger(firstDay) && firstDay >= 1 && firstDay <= 7) return firstDay;
  } catch (weekError) {
    // Older engines do not implement Intl.Locale#weekInfo.
    logIgnored('src/i18n/format.js:weekInfo')(weekError);
  }
  const normalized = normalizeLocale(locale);
  const language = normalized.split('-')[0];
  if (normalized === 'en-US' || normalized === 'en-CA') return 7;
  return ['ar', 'he', 'fa', 'ur'].includes(language) ? 6 : 1;
}

export default {
  currentLocale,
  formatCompactNumber,
  formatCurrency,
  formatDate,
  formatDateTime,
  formatNumber,
  formatRelativeTime,
  getWeekStart,
  isRtlLocale,
  normalizeLocale,
};
