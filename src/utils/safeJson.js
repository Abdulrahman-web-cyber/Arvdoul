// src/utils/safeJson.js
//
// Crash-proof JSON parsing for device storage and navigation state.
//
// localStorage/sessionStorage are shared, long-lived and user-writable: a
// truncated write, a quota failure mid-write, another tab, or a browser
// extension can leave invalid JSON behind. An unguarded JSON.parse on a render
// path then throws and takes the whole screen down (the verification success
// handler was one such site). Callers get an explicit fallback instead.

import { logIgnored } from './logIgnored.js';

export function safeJsonParse(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return fallback;
  try {
    return JSON.parse(value);
  } catch (error) {
    logIgnored('src/utils/safeJson.js:18')(error);
    return fallback;
  }
}

export default safeJsonParse;
