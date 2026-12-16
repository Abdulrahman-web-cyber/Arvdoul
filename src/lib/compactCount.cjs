// src/lib/compactCount.cjs
//
// The one compaction policy for counts (1.2K / 3.4M). CommonJS with zero deps so
// both an ESM module and a CJS-loaded `.jsx` module can use it: a `.jsx` that
// requires an ESM module trips Jest's require(esm) cycle guard.

function compactCount(value, fallback = '—') {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const abs = Math.abs(n);
  if (abs >= 1000000) return `${(n / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

module.exports = { compactCount };
