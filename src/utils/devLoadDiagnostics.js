// src/utils/devLoadDiagnostics.js
//
// Development-only load & bottleneck diagnostics engine.
// Completely tree-shaken / no-op in production builds and unit tests (`!IS_DEV`).
// Surfaces exact real-time reasons why any boot step, chunk load, Firestore query,
// Edge RPC, or screen hydration is taking time when running in development mode.

import { logIgnored } from './logIgnored.js';
import { useSyncExternalStore } from 'react';

const IS_TEST = typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
// Tests that need to exercise the real span lifecycle opt in explicitly. The
// hook is inert outside the Jest environment; production still tree-shakes the
// diagnostics module behind `import.meta.env.DEV`.
const FORCE_TEST_DIAGNOSTICS = IS_TEST
  && typeof globalThis !== 'undefined'
  && globalThis.__ARVDOUL_TEST_DEV_DIAGNOSTICS__ === true;
const IS_DEV =
  FORCE_TEST_DIAGNOSTICS ||
  (
    typeof import.meta !== 'undefined' &&
    Boolean(import.meta.env?.DEV) &&
    !IS_TEST
  );

const SLOW_SPAN_THRESHOLD_MS = 220;
const CRITICAL_SPAN_THRESHOLD_MS = 900;
const MAX_ACTIVE_SPAN_AGE_MS = 120000;
const MAX_RECENT_SPANS = 90;
const MAX_BOOT_TIMELINE = 24;
// Bumped when the trace shape or timing semantics change. A trace without the
// current version cannot be compared with a trace captured after a fix.
export const DIAGNOSTICS_SCHEMA_VERSION = 4;

const BOOT_T0 = typeof performance !== 'undefined' && typeof performance.now === 'function'
  ? performance.now()
  : Date.now();

function perfNow() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function nowMs() {
  return Math.round((perfNow() - BOOT_T0) * 10) / 10;
}

function absNowMs() {
  return Date.now();
}

/**
 * Resolve a span's monotonic origin. A caller may inherit the start of the
 * shared/coalesced operation, but only when that value is a real performance
 * timestamp from this session. A missing, zero, negative or future value is a
 * broken origin, not "the beginning of time"; using it made every active span
 * report the same multi-minute elapsed time.
 */
export function resolveSpanStart({ startedAtPerf = null, currentPerf, bootT0 } = {}) {
  const perf = Number(startedAtPerf);
  const hasUsablePerf = Number.isFinite(perf) && perf > 0 && perf <= currentPerf + 1;
  const effectiveStartPerf = hasUsablePerf ? perf : currentPerf;
  // `startedAtRel` is derived from the monotonic origin. Never trust a caller
  // copy: a stale/zero relative value was how active spans lost their origin.
  return {
    startedAtPerf: effectiveStartPerf,
    startedAtRel: Math.round((effectiveStartPerf - bootT0) * 10) / 10,
  };
}

const BOTTLENECK_HINTS = {
  boot: 'App shell startup or Firebase SDK initialization.',
  auth: 'Restoring Firebase Auth persistence or syncing verified user session.',
  chunk: 'Vite dev server compiling and transforming ESM module dependencies on demand.',
  firestore: 'Network round-trip or local IndexedDB persistence read on Firestore.',
  edge: 'Remote Supabase Edge Gateway RPC (cold function or auth token exchange).',
  feed: 'Feed query, hidden-author graph resolution, or counter shard hydration.',
  profile: 'Profile document + capability projection + social graph edge check.',
  messages: 'Conversation list, unread counters, or encrypted thread hydration.',
  notifications: 'Notification feed RPC or sender safety filtering.',
  vibes: 'Stories fan-out + peer audience pull + media URL resolution.',
  sparks: 'Short video feed query, counter shard overlay, or viewer like/save lookup.',
  network: 'Waiting on remote network resource or third-party asset.',
};

const EMPTY_SNAPSHOT = Object.freeze({
  enabled: false,
  schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
  bootElapsedMs: 0,
  activeSpans: [],
  slowActiveSpans: [],
  recentSpans: [],
  milestones: [],
  primaryWaitReason: null,
  stats: {
    totalCompleted: 0,
    slowCount: 0,
    cacheHits: 0,
    networkMisses: 0,
    coalescedCount: 0,
  },
});

// Internal mutable store (only populated when IS_DEV === true)
const activeMap = new Map();
const recentSpans = [];
const milestones = [];
const listeners = new Set();

let nextId = 1;
let diagnosticsEpoch = 0;
let tickInterval = null;
let inspectorOpenCount = 0;
let totalCompleted = 0;
let slowCount = 0;
let cacheHits = 0;
let networkMisses = 0;
let coalescedCount = 0;

let cachedSnapshot = EMPTY_SNAPSHOT;
let snapshotDirty = true;

function classifyBottleneckHint(category, reason, durationMs, cacheStatus, error = null) {
  if (cacheStatus === 'hit' || cacheStatus === 'coalesced') return null;
  // These are inferred hints, never observed facts. Keep the wording explicit
  // so a developer does not read a guess as a measurement. In particular, do
  // not infer a Firestore missing-index scan from the string "IndexedDB" in an
  // auth reason: that was the source of the false Auth persistence diagnosis.
  const infer = (text) => `Inferred: ${text}`;
  const errorCode = String(error?.code || '').toLowerCase();
  if (errorCode.includes('permission-denied') || errorCode.includes('unauthenticated')) {
    return infer('the server rejected the operation; check auth/rules rather than network speed.');
  }
  if (errorCode.includes('missing-index') || /missing[ -]index/i.test(String(reason || ''))) {
    return infer('Firestore may require a composite index; verify the query and index definition.');
  }
  if (errorCode.includes('deadline') || errorCode.includes('timeout')) {
    return infer('the operation exceeded its deadline; inspect the slow stage instead of raising the timeout.');
  }
  if (category === 'chunk' && durationMs > 400) {
    return infer('Vite dev is compiling unbundled ESM for this route; this is not production bundle time.');
  }
  if (category === 'edge' && durationMs > 800) {
    return infer('remote Edge RPC time: cold start, token exchange, database work or network RTT.');
  }
  if (category === 'auth' && durationMs > 300) {
    return infer('Auth persistence or token refresh is in progress; correlate with the auth stage spans.');
  }
  return BOTTLENECK_HINTS[category] ? infer(BOTTLENECK_HINTS[category]) : infer('Waiting on an asynchronous operation to settle.');
}

function buildPrimaryWaitReason(activeList) {
  if (!activeList.length) return null;
  // Pick the longest-running active operation so developers see the actual blocker.
  let top = activeList[0];
  for (let i = 1; i < activeList.length; i++) {
    if (activeList[i].elapsedMs > top.elapsedMs) top = activeList[i];
  }
  if (!top) return null;
  const elapsedLabel = `${Math.max(0, Math.round(top.elapsedMs))}ms`;
  const detail = top.reason || top.bottleneckHint || '';
  return {
    id: top.id,
    category: top.category,
    label: top.label,
    elapsedMs: top.elapsedMs,
    text: detail
      ? `${top.label} (${elapsedLabel}) — ${detail}`
      : `${top.label} (${elapsedLabel})`,
    shortText: `${top.label} · ${elapsedLabel}`,
    isSlow: top.elapsedMs >= SLOW_SPAN_THRESHOLD_MS,
    isCritical: top.elapsedMs >= CRITICAL_SPAN_THRESHOLD_MS,
    activeCount: activeList.length,
  };
}

function emitChange() {
  if (!IS_DEV) return;
  snapshotDirty = true;
  if (listeners.size === 0) return;
  const snap = getDevLoadSnapshot();
  listeners.forEach((cb) => {
    try {
      cb(snap);
    } catch (err) {
      logIgnored('src/utils/devLoadDiagnostics.js:listenerFanout')(err);
    }
  });
}

function syncTickLoop() {
  if (!IS_DEV || typeof window === 'undefined') return;
  const needsTick = activeMap.size > 0 || inspectorOpenCount > 0;
  if (needsTick && !tickInterval) {
    tickInterval = window.setInterval(() => {
      if (activeMap.size === 0 && inspectorOpenCount === 0) {
        window.clearInterval(tickInterval);
        tickInterval = null;
        return;
      }
      if (activeMap.size > 0) {
        emitChange();
      }
    }, 120);
  } else if (!needsTick && tickInterval) {
    window.clearInterval(tickInterval);
    tickInterval = null;
  }
}

export function isDevDiagnosticsEnabled() {
  return IS_DEV;
}

export function getDevLoadSnapshot() {
  if (!IS_DEV) return EMPTY_SNAPSHOT;
  if (!snapshotDirty) return cachedSnapshot;

  const currentPerf = perfNow();
  // No diagnostic span may stay "active" forever. A leaked promise is still a
  // bug, but it must become evidence (status `stale`) rather than a permanent
  // blocker that makes the whole trace look like one multi-minute wait.
  for (const [id, entry] of activeMap) {
    const elapsed = Math.max(0, currentPerf - entry.startedAtPerf);
    if (elapsed > MAX_ACTIVE_SPAN_AGE_MS) {
      activeMap.delete(id);
      recentSpans.unshift({
        id,
        category: entry.category,
        label: entry.label,
        reason: entry.reason || 'Span exceeded the maximum active age without finishing',
        target: entry.target,
        cacheStatus: entry.cacheStatus,
        startedAtRel: entry.startedAtRel,
        durationMs: elapsed,
        stages: entry.stages.map((stage, index) => ({
          ...stage,
          deltaMs: Math.max(0, Math.round((stage.atPerf - (index > 0 ? entry.stages[index - 1].atPerf : entry.startedAtPerf)) * 10) / 10),
        })),
        status: 'stale',
        bottleneckHint: 'Inferred: the operation never called finish; inspect the promise/abort path.',
        error: null,
        finishedAtAbs: absNowMs(),
      });
      if (recentSpans.length > MAX_RECENT_SPANS) recentSpans.length = MAX_RECENT_SPANS;
    }
  }
  const activeSpans = Array.from(activeMap.values())
    .map((entry) => {
      const elapsedMs = Math.max(0, currentPerf - entry.startedAtPerf);
      return {
        ...entry,
        elapsedMs,
        status: elapsedMs >= CRITICAL_SPAN_THRESHOLD_MS
          ? 'critical'
          : elapsedMs >= SLOW_SPAN_THRESHOLD_MS
            ? 'slow'
            : 'active',
        bottleneckHint: entry.bottleneckHint || classifyBottleneckHint(entry.category, entry.reason, elapsedMs, entry.cacheStatus, entry.error),
      };
    })
    .sort((a, b) => b.elapsedMs - a.elapsedMs);

  const slowActiveSpans = activeSpans.filter((s) => s.elapsedMs >= SLOW_SPAN_THRESHOLD_MS);
  const primaryWaitReason = buildPrimaryWaitReason(activeSpans);

  cachedSnapshot = {
    enabled: true,
    schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
    sessionEpoch: diagnosticsEpoch,
    bootElapsedMs: Math.max(0, Math.round(nowMs())),
    activeSpans,
    slowActiveSpans,
    recentSpans: [...recentSpans],
    milestones: [...milestones],
    primaryWaitReason,
    stats: {
      totalCompleted,
      slowCount,
      cacheHits,
      networkMisses,
      coalescedCount,
    },
  };
  snapshotDirty = false;
  return cachedSnapshot;
}

export function subscribeDevLoadDiagnostics(listener) {
  if (!IS_DEV || typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function registerInspectorVisibility(isOpen) {
  if (!IS_DEV) return () => {};
  if (isOpen) {
    inspectorOpenCount += 1;
    syncTickLoop();
    emitChange();
  }
  return () => {
    if (isOpen) {
      inspectorOpenCount = Math.max(0, inspectorOpenCount - 1);
      syncTickLoop();
    }
  };
}

export function markAppMilestone(name, detail = '') {
  if (!IS_DEV || !name) return;
  const elapsed = Math.max(0, Math.round(nowMs()));
  // Boot milestones are first-write-wins. A reattached listener or a token
  // callback must not replace the boot-time row with a later timestamp (that
  // is what made a healthy attach look like a 100 s+ boot stage).
  if (milestones.some((m) => m.name === name)) return;
  const previous = milestones[milestones.length - 1] || null;
  const entry = {
    name,
    // Absolute boot offset. `deltaMs` is the interval since the preceding
    // milestone, which is what the timeline should show; using the absolute
    // offset made a 2.5 s timeout look like a 191 s timeout.
    elapsedMs: elapsed,
    deltaMs: previous ? Math.max(0, elapsed - previous.elapsedMs) : elapsed,
    detail: String(detail || ''),
    atAbs: absNowMs(),
  };
  milestones.push(entry);
  if (milestones.length > MAX_BOOT_TIMELINE) {
    milestones.shift();
  }
  emitChange();
}

export function startLoadSpan({
  category = 'network',
  label = 'Loading',
  reason = '',
  target = '',
  cacheStatus = 'network',
  startedAtPerf = null,
  startedAtRel = null,
} = {}) {
  if (!IS_DEV) {
    return () => {};
  }

  const id = nextId++;
  const epoch = diagnosticsEpoch;
  const currentPerf = perfNow();
  const { startedAtPerf: effectiveStartPerf, startedAtRel: effectiveStartRel } = resolveSpanStart({
    startedAtPerf,
    startedAtRel,
    currentPerf,
    bootT0: BOOT_T0,
  });
  let ended = false;

  const stages = [];
  const spanRecord = {
    id,
    category,
    label: String(label || 'Operation'),
    reason: String(reason || ''),
    target: String(target || ''),
    cacheStatus,
    startedAtRel: effectiveStartRel,
    startedAtPerf: effectiveStartPerf,
    startedAtAbs: absNowMs(),
    stages,
    bottleneckHint: classifyBottleneckHint(category, reason, 0, cacheStatus),
  };

  activeMap.set(id, spanRecord);
  syncTickLoop();
  emitChange();

  function finishSpan(finishMeta = {}) {
    if (ended) return;
    ended = true;
    activeMap.delete(id);
    // A reset (sign-out/account switch) invalidates spans from the previous
    // session; they must not be counted into the new session's diagnostics.
    if (epoch !== diagnosticsEpoch) {
      syncTickLoop();
      emitChange();
      return;
    }

    const endPerf = perfNow();
    const durationMs = Math.max(0, Math.round((endPerf - effectiveStartPerf) * 10) / 10);
    const resolvedCacheStatus = finishMeta.cacheStatus || spanRecord.cacheStatus || 'network';
    const resolvedReason = finishMeta.reason || spanRecord.reason;
    const explicitStatus = typeof finishMeta.status === 'string' ? finishMeta.status : null;
    const errorMsg = finishMeta.error
      ? (typeof finishMeta.error === 'string' ? finishMeta.error : finishMeta.error?.message || 'failed')
      : null;

    const isCancelled = explicitStatus === 'cancelled';
    totalCompleted += 1;
    if (resolvedCacheStatus === 'hit') cacheHits += 1;
    else if (resolvedCacheStatus === 'coalesced') coalescedCount += 1;
    else if (resolvedCacheStatus === 'network') networkMisses += 1;

    // A caller cancellation is neither a network miss nor a slow response. It
    // is an intentional lifecycle event; counting it as either inflates the
    // cache-miss and slow-operation dashboard.
    const isSlow = !isCancelled && durationMs >= SLOW_SPAN_THRESHOLD_MS && resolvedCacheStatus !== 'hit';
    if (isSlow) slowCount += 1;

    recentSpans.unshift({
      id,
      category: spanRecord.category,
      label: finishMeta.label || spanRecord.label,
      reason: resolvedReason,
      target: finishMeta.target || spanRecord.target,
      cacheStatus: resolvedCacheStatus,
      startedAtRel: effectiveStartRel,
      durationMs,
      stages: stages.map((stage, index) => ({
        ...stage,
        deltaMs: Math.max(0, Math.round((stage.atPerf - (index > 0 ? stages[index - 1].atPerf : effectiveStartPerf)) * 10) / 10),
      })),
      status: explicitStatus || (errorMsg
        ? 'error'
        : durationMs >= CRITICAL_SPAN_THRESHOLD_MS && resolvedCacheStatus !== 'hit'
          ? 'critical'
          : isSlow
            ? 'slow'
            : 'done'),
      bottleneckHint: isCancelled
        ? null
        : classifyBottleneckHint(spanRecord.category, resolvedReason, durationMs, resolvedCacheStatus, finishMeta.error),
      error: errorMsg,
      finishedAtAbs: absNowMs(),
    });
    if (recentSpans.length > MAX_RECENT_SPANS) {
      recentSpans.length = MAX_RECENT_SPANS;
    }

    syncTickLoop();
    emitChange();
  }

  // Stage marks split one span into causally ordered phases. They are recorded
  // only in dev; the finish handle remains the same callable surface.
  finishSpan.markStage = (name, detail = '') => {
    if (ended || !name) return;
    stages.push({
      name: String(name),
      detail: String(detail || ''),
      atPerf: perfNow(),
    });
    snapshotDirty = true;
    emitChange();
  };

  return finishSpan;
}

export async function trackLoadSpan(meta, asyncFn) {
  if (!IS_DEV) {
    return asyncFn({
      markCacheHit: () => {},
      markCoalesced: () => {},
      setReason: () => {},
      setTarget: () => {},
      setOutcome: () => {},
      markStage: () => {},
    });
  }

  let cacheStatusOverride = meta?.cacheStatus;
  let reasonOverride = meta?.reason;
  let targetOverride = meta?.target;
  const finish = startLoadSpan(meta);

  const tracker = {
    markCacheHit: (detail) => {
      cacheStatusOverride = 'hit';
      if (detail) reasonOverride = detail;
    },
    markCoalesced: (detail) => {
      cacheStatusOverride = 'coalesced';
      if (detail) reasonOverride = detail;
    },
    setReason: (detail) => {
      if (detail) reasonOverride = detail;
    },
    setTarget: (target) => {
      if (target) targetOverride = target;
    },
    // Services call `span?.setOutcome?.('hit'|'coalesced'|...)`; without this the
    // cache-hit path threw `setOutcome is not a function` in every environment.
    setOutcome: (outcome) => {
      if (outcome === 'hit') cacheStatusOverride = 'hit';
      else if (outcome === 'coalesced') cacheStatusOverride = 'coalesced';
      else if (outcome === 'network') cacheStatusOverride = 'network';
      else if (outcome) reasonOverride = outcome;
    },
    markStage: (name, detail = '') => finish.markStage?.(name, detail),
  };

  const signal = meta?.signal;
  let abortListener = null;
  const abortPromise = signal
    ? new Promise((_, reject) => {
        if (signal.aborted) {
          const aborted = new Error('Operation aborted');
          aborted.name = 'AbortError';
          reject(aborted);
          return;
        }
        abortListener = () => {
          const aborted = new Error('Operation aborted');
          aborted.name = 'AbortError';
          reject(aborted);
        };
        signal.addEventListener('abort', abortListener, { once: true });
      })
    : null;

  try {
    const result = await (abortPromise ? Promise.race([asyncFn(tracker), abortPromise]) : asyncFn(tracker));
    finish({
      cacheStatus: cacheStatusOverride,
      reason: reasonOverride,
      target: targetOverride,
    });
    return result;
  } catch (err) {
    const cancelled = err?.name === 'AbortError';
    finish({
      cacheStatus: cancelled ? 'cancelled' : cacheStatusOverride,
      reason: cancelled ? 'Cancelled by caller' : reasonOverride,
      target: targetOverride,
      status: cancelled ? 'cancelled' : undefined,
      error: cancelled ? null : err,
    });
    throw err;
  } finally {
    if (signal && abortListener) signal.removeEventListener('abort', abortListener);
  }
}

export function clearDevLoadDiagnostics() {
  if (!IS_DEV) return;
  diagnosticsEpoch += 1;
  activeMap.clear();
  recentSpans.length = 0;
  milestones.length = 0;
  totalCompleted = 0;
  slowCount = 0;
  cacheHits = 0;
  networkMisses = 0;
  coalescedCount = 0;
  if (tickInterval) {
    if (typeof window !== 'undefined') window.clearInterval(tickInterval);
    tickInterval = null;
  }
  emitChange();
}

export function useDevLoadStatus() {
  return useSyncExternalStore(
    subscribeDevLoadDiagnostics,
    getDevLoadSnapshot,
    () => EMPTY_SNAPSHOT
  );
}
