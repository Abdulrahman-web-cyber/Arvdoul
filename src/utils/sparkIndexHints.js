// src/utils/sparkIndexHints.js
//
// Shared 24-hour Spark missing-index hint cache backed by in-memory Map +
// localStorage (`arvdoul_spark_idx_hints`). When running on Firebase Spark (no
// composite indexes deployed), queries that combine equality + range/orderBy fail
// with `failed-precondition`. Remembering which shapes lack an index prevents
// hammering Firestore with failing queries on every screen transition or scroll.

import { logIgnored } from './logIgnored.js';
const STORAGE_KEY = 'arvdoul_spark_idx_hints';
const HINT_TTL_MS = 24 * 60 * 60 * 1000;

const memHints = new Map();
let hydratedFromStorage = false;

function hydrateMem() {
  if (hydratedFromStorage) return;
  hydratedFromStorage = true;
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;
    const now = Date.now();
    for (const [k, ts] of Object.entries(parsed)) {
      if (typeof ts === 'number' && now - ts < HINT_TTL_MS) {
        memHints.set(k, ts);
      }
    }
  } catch (err) {
    logIgnored('src/utils/sparkIndexHints.js:hydrateMem')(err);
  }
}

export function isMissingIndexError(err) {
  if (!err) return false;
  const code = String(err.code || '').toLowerCase();
  if (code === 'failed-precondition') return true;
  const msg = String(err.message || '').toLowerCase();
  return msg.includes('requires an index') || msg.includes('failed-precondition') || msg.includes('composite index');
}

export function hasSparkIndexHint(hintKey) {
  if (!hintKey) return false;
  hydrateMem();
  const ts = memHints.get(hintKey);
  if (typeof ts !== 'number') return false;
  if (Date.now() - ts >= HINT_TTL_MS) {
    memHints.delete(hintKey);
    return false;
  }
  return true;
}

export function markSparkIndexMissing(hintKey) {
  if (!hintKey) return;
  hydrateMem();
  const now = Date.now();
  memHints.set(hintKey, now);
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const next = parsed && typeof parsed === 'object' ? { ...parsed } : {};
    for (const [k, ts] of Object.entries(next)) {
      if (typeof ts !== 'number' || now - ts >= HINT_TTL_MS) {
        delete next[k];
      }
    }
    next[hintKey] = now;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch (err) {
    logIgnored('src/utils/sparkIndexHints.js:markMissing')(err);
  }
}

export function sortDocsByTimestampDesc(docs, field = 'createdAt') {
  if (!Array.isArray(docs) || docs.length <= 1) return docs || [];
  const toMs = (raw) => {
    if (!raw) return 0;
    if (typeof raw?.toMillis === 'function') return raw.toMillis();
    if (typeof raw?.toDate === 'function') return raw.toDate().getTime();
    if (typeof raw?.seconds === 'number') return raw.seconds * 1000;
    const ms = new Date(raw).getTime();
    return Number.isFinite(ms) ? ms : 0;
  };
  return [...docs].sort((a, b) => {
    const aData = typeof a?.data === 'function' ? a.data() : a;
    const bData = typeof b?.data === 'function' ? b.data() : b;
    return toMs(bData?.[field]) - toMs(aData?.[field]);
  });
}
