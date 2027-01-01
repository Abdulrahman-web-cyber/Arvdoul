// src/utils/networkQuality.js
//
// One network-quality signal and one adaptive timeout budget. A fixed short
// timeout fails otherwise-healthy reads on 2G/3G (measured via
// navigator.connection.effectiveType); a fast connection should still fail
// fast. Tests always use factor 1 so timing assertions stay deterministic.

let currentQuality = 'good';

const FACTORS = { good: 1, moderate: 1.6, poor: 2.5 };

export function setNetworkQuality(next) {
  currentQuality = next === 'poor' || next === 'moderate' ? next : 'good';
}

export function getNetworkQuality() {
  return currentQuality;
}

export function networkTimeoutFactor() {
  if (typeof process !== 'undefined' && process.env?.NODE_ENV === 'test') return 1;
  return FACTORS[currentQuality] ?? 1;
}

export function adaptiveTimeoutMs(baseMs, { minMs = 1000, maxMs = 60000 } = {}) {
  const base = Number(baseMs);
  if (!Number.isFinite(base) || base <= 0) return minMs;
  return Math.min(maxMs, Math.max(minMs, Math.round(base * networkTimeoutFactor())));
}

export default { setNetworkQuality, getNetworkQuality, networkTimeoutFactor, adaptiveTimeoutMs };
