import { unknownNumber } from './unknownNumber.js';
import compactCountModule from './compactCount.cjs';

const { compactCount } = compactCountModule;

/** Format a minor-unit money amount, or `—` when the amount is unknown. */
export function formatMoneyMinor(minor, currency = 'USD') {
  const value = unknownNumber(minor);
  if (value == null) return '—';
  const amount = (value / 100).toFixed(2);
  return currency === 'USD' ? `$${amount}` : `${currency} ${amount}`;
}

/** Format a measured count, or `—` when the count is unknown. */
export function formatCountUnknown(value, fallback = '—') {
  const count = unknownNumber(value);
  return count == null ? fallback : count.toLocaleString();
}

/**
 * Compact count for dense UI (1.2K / 3.4M). One implementation: a second
 * rounding policy elsewhere drifts (1234 showed as "1,234" on one surface and
 * "1.2K" on the next). The policy lives in `compactCount.cjs` so a CJS-loaded
 * `.jsx` module can share it without a require(esm) cycle.
 */
export function formatCompactCount(value, fallback = '—') {
  return compactCount(value, fallback);
}

export default { formatMoneyMinor, formatCountUnknown, formatCompactCount };
