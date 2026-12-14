import { unknownNumber } from './unknownNumber.js';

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

export default { formatMoneyMinor, formatCountUnknown };
