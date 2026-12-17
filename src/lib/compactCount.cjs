/**
 * src/lib/compactCount.cjs
 *
 * Canonical compact numeric count formatter shared across UI surfaces.
 * Absent or non-finite values always render as the explicit unknown fallback
 * (`—`), never a fabricated zero.
 */

function formatUnit(scaled, suffix) {
  const rounded = scaled >= 100 ? Math.round(scaled) : Math.round(scaled * 10) / 10;
  return `${String(rounded).replace(/\.0$/, '')}${suffix}`;
}

function compactCount(value, fallback = '—') {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'boolean') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;

  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}${formatUnit(abs / 1e9, 'B')}`;
  if (abs >= 1e6) return `${sign}${formatUnit(abs / 1e6, 'M')}`;
  if (abs >= 1e3) return `${sign}${formatUnit(abs / 1e3, 'K')}`;
  return String(Math.trunc(n));
}

module.exports = { compactCount };
