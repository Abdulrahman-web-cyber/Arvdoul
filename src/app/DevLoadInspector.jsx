// src/app/DevLoadInspector.jsx
//
// Development-only performance & load bottleneck inspector HUD.
// Imported lazily ONLY when `import.meta.env.DEV` is true so zero bytes ship to production.
// Strictly uses Arvdoul's `--arv-*` tokens and `.arv-glass-*` surfaces.

import { logIgnored } from '../utils/logIgnored.js';
import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Database,
  Layers,
  RefreshCw,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  clearDevLoadDiagnostics,
  registerInspectorVisibility,
  useDevLoadStatus,
} from '../utils/devLoadDiagnostics.js';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import { cn } from '../lib/utils';

const CATEGORY_LABELS = {
  boot: 'Boot',
  auth: 'Auth',
  chunk: 'Vite Chunk',
  firestore: 'Firestore',
  edge: 'Edge RPC',
  feed: 'Feed',
  profile: 'Profile',
  messages: 'Messages',
  notifications: 'Notifications',
  vibes: 'Vibes',
  sparks: 'Sparks',
  network: 'Network',
};

function formatDuration(ms) {
  const value = Math.max(0, Math.round(Number(ms) || 0));
  if (value >= 1000) return `${(value / 1000).toFixed(2)}s`;
  return `${value}ms`;
}

function StatusIcon({ status, cacheStatus }) {
  if (cacheStatus === 'hit' || cacheStatus === 'coalesced') {
    return <Zap className="w-3.5 h-3.5 text-[var(--arv-success)] shrink-0" aria-hidden="true" />;
  }
  if (status === 'critical' || status === 'error' || status === 'stale') {
    return <AlertTriangle className="w-3.5 h-3.5 text-[var(--arv-error)] shrink-0" aria-hidden="true" />;
  }
  if (status === 'slow' || status === 'cancelled') {
    return <Clock className="w-3.5 h-3.5 text-[var(--arv-warning)] shrink-0" aria-hidden="true" />;
  }
  if (status === 'active') {
    return <RefreshCw className="w-3.5 h-3.5 text-[var(--arv-brand-violet)] animate-spin shrink-0" aria-hidden="true" />;
  }
  return <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-success)] shrink-0" aria-hidden="true" />;
}

export default function DevLoadInspector() {
  const [expanded, setExpanded] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [tab, setTab] = useState('blockers'); // 'blockers' | 'timeline' | 'milestones'
  const [copied, setCopied] = useState(false);
  const snapshot = useDevLoadStatus();

  useEffect(() => {
    return registerInspectorVisibility(expanded);
  }, [expanded]);

  const sortedRecent = useMemo(() => {
    const items = [...(snapshot.recentSpans || [])];
    if (tab === 'blockers') {
      return items.sort((a, b) => (b.durationMs || 0) - (a.durationMs || 0));
    }
    return items;
  }, [snapshot.recentSpans, tab]);

  if (!snapshot.enabled || minimized) {
    if (!snapshot.enabled) return null;
    return (
      <button
        type="button"
        onClick={() => setMinimized(false)}
        title="Show Dev Load Inspector"
        className="fixed bottom-20 left-3 lg:bottom-4 lg:left-4 z-[9995] arv-glass-c px-2.5 py-1.5 rounded-xl text-[11px] font-semibold text-arv-ink flex items-center gap-1.5 shadow-lg cursor-pointer"
      >
        <Activity className="w-3.5 h-3.5 text-[var(--arv-brand-violet)]" aria-hidden="true" />
        <span>Perf</span>
      </button>
    );
  }

  const activeCount = snapshot.activeSpans.length;
  const primary = snapshot.primaryWaitReason;
  const hasSlowWait = Boolean(primary?.isSlow);
  const hasCriticalWait = Boolean(primary?.isCritical);
  const cacheTotal = snapshot.stats.cacheHits + snapshot.stats.networkMisses + snapshot.stats.coalescedCount;
  const cacheRate = cacheTotal > 0
    ? Math.round(((snapshot.stats.cacheHits + snapshot.stats.coalescedCount) / cacheTotal) * 100)
    : 100;

  const handleCopyTrace = async () => {
    try {
      const payload = {
        capturedAt: new Date().toISOString(),
        schemaVersion: snapshot.schemaVersion,
        sessionEpoch: snapshot.sessionEpoch,
        milestones: snapshot.milestones,
        activeSpans: snapshot.activeSpans,
        slowestRecent: [...(snapshot.recentSpans || [])]
          .sort((a, b) => (b.durationMs || 0) - (a.durationMs || 0))
          .slice(0, 25),
        stats: snapshot.stats,
      };
      await navigator.clipboard?.writeText(JSON.stringify(payload, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch (err) {
      logIgnored('src/app/DevLoadInspector.jsx:copyDiagnostics')(err);
    }
  };

  return (
    <div
      className="fixed bottom-20 left-3 lg:bottom-4 lg:left-4 z-[9995] max-w-[calc(100vw-24px)] select-none"
      role="region"
      aria-label="Development load bottleneck profiler"
    >
      {expanded && (
        <div className="mb-2 w-[min(460px,calc(100vw-24px))] max-h-[68vh] arv-glass-f rounded-2xl shadow-2xl overflow-hidden flex flex-col text-arv-ink">
          {/* Header */}
          <div className="px-3.5 py-2.5 border-b border-[var(--arv-border-subtle)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div
                className="w-6 h-6 rounded-lg flex items-center justify-center text-[var(--arv-text-on-media)] shrink-0"
                style={{ background: BRAND_GRADIENT }}
              >
                <Activity className="w-3.5 h-3.5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold truncate">Dev Load Profiler</div>
                <div className="text-[10px] text-arv-ink-muted truncate">
                  {activeCount > 0
                    ? `${activeCount} in flight · Cache hit ${cacheRate}%`
                    : `${snapshot.stats.totalCompleted} ops · ${snapshot.stats.slowCount} slow · Cache ${cacheRate}%`}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={handleCopyTrace}
                className="px-2 py-1 rounded-lg text-[11px] font-medium hover:bg-[var(--arv-surface-hover)] flex items-center gap-1 cursor-pointer"
                title="Copy JSON timing trace"
              >
                <Copy className="w-3 h-3" aria-hidden="true" />
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
              <button
                type="button"
                onClick={clearDevLoadDiagnostics}
                className="p-1.5 rounded-lg hover:bg-[var(--arv-surface-hover)] cursor-pointer"
                title="Clear recorded trace"
              >
                <Trash2 className="w-3.5 h-3.5 text-arv-ink-muted" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                className="p-1.5 rounded-lg hover:bg-[var(--arv-surface-hover)] cursor-pointer"
                title="Collapse profiler"
              >
                <X className="w-3.5 h-3.5 text-arv-ink-muted" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Navigation tabs */}
          <div className="px-3 pt-2 pb-1.5 border-b border-[var(--arv-border-subtle)] flex items-center gap-1.5 text-[11px] font-semibold">
            {[
              { id: 'blockers', label: `Slowest (${snapshot.stats.slowCount})` },
              { id: 'timeline', label: `Timeline (${snapshot.recentSpans.length})` },
              { id: 'milestones', label: `Boot (${snapshot.milestones.length})` },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={cn(
                  'px-2.5 py-1 rounded-lg transition-colors cursor-pointer',
                  tab === item.id
                    ? 'bg-[color-mix(in_srgb,var(--arv-brand-violet)_15%,transparent)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]'
                    : 'text-arv-ink-muted hover:text-arv-ink'
                )}
              >
                {item.label}
              </button>
            ))}
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto p-3 space-y-2.5 text-xs">
            {/* Active operations right now */}
            {snapshot.activeSpans.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-arv-ink-muted flex items-center gap-1">
                  <Clock className="w-3 h-3" aria-hidden="true" />
                  <span>Currently Waiting On ({snapshot.activeSpans.length})</span>
                </div>
                {snapshot.activeSpans.map((span) => (
                  <div
                    key={span.id}
                    className={cn(
                      'p-2.5 rounded-xl border space-y-1',
                      span.status === 'critical'
                        ? 'border-[color-mix(in_srgb,var(--arv-error)_40%,transparent)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]'
                        : span.status === 'slow'
                          ? 'border-[color-mix(in_srgb,var(--arv-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)]'
                          : 'border-[var(--arv-border-subtle)] arv-surface-inset'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0 font-semibold">
                        <StatusIcon status={span.status} cacheStatus={span.cacheStatus} />
                        <span className="truncate">{span.label}</span>
                      </div>
                      <span className="text-[11px] font-mono font-bold tabular-nums shrink-0">
                        {formatDuration(span.elapsedMs)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[10px] text-arv-ink-muted">
                      <span>{CATEGORY_LABELS[span.category] || span.category}</span>
                      <span>{span.cacheStatus === 'hit' ? 'Cache hit' : span.cacheStatus === 'coalesced' ? 'Coalesced' : 'Live IO'}</span>
                    </div>
                    {(span.reason || span.bottleneckHint) && (
                      <p className="text-[11px] text-arv-ink-secondary leading-snug">
                        {span.reason || span.bottleneckHint}
                      </p>
                    )}
                    {Array.isArray(span.stages) && span.stages.length > 0 && (
                      <p className="text-[10px] text-arv-ink-muted leading-snug font-mono">
                        {span.stages.map((stage) => `${stage.name}${stage.deltaMs != null ? ` +${formatDuration(stage.deltaMs)}` : ''}`).join(' · ')}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {tab === 'milestones' ? (
              <div className="space-y-1.5">
                {snapshot.milestones.length === 0 ? (
                  <p className="text-[11px] text-arv-ink-muted py-4 text-center">No boot milestones captured yet.</p>
                ) : (
                  snapshot.milestones.map((m) => (
                    <div
                      key={m.name}
                      className="px-2.5 py-2 rounded-xl border border-[var(--arv-border-subtle)] arv-surface-inset flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[11px] truncate">{m.name}</div>
                        {m.detail && <div className="text-[10px] text-arv-ink-muted truncate">{m.detail}</div>}
                      </div>
                      <span className="text-[11px] font-mono font-bold tabular-nums text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] shrink-0">
                        +{formatDuration(m.deltaMs ?? m.elapsedMs)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                {sortedRecent.length === 0 ? (
                  <p className="text-[11px] text-arv-ink-muted py-4 text-center">
                    Navigate or refresh feeds to inspect load timings.
                  </p>
                ) : (
                  sortedRecent.slice(0, 40).map((span) => (
                    <div
                      key={span.id}
                      className={cn(
                        'p-2 rounded-xl border space-y-0.5',
                        span.status === 'error' || span.status === 'critical' || span.status === 'stale'
                          ? 'border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-error)_5%,transparent)]'
                          : span.status === 'slow' || span.status === 'cancelled'
                            ? 'border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_5%,transparent)]'
                            : 'border-[var(--arv-border-subtle)] arv-surface-inset'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <StatusIcon status={span.status} cacheStatus={span.cacheStatus} />
                          <span className="font-semibold text-[11px] truncate">{span.label}</span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-[10px] uppercase tracking-wide text-arv-ink-muted">
                            {span.status === 'cancelled' ? 'CANCELLED' : span.status === 'stale' ? 'STALE' : span.cacheStatus === 'hit' ? 'CACHE' : span.cacheStatus === 'coalesced' ? 'DEDUP' : CATEGORY_LABELS[span.category] || span.category}
                          </span>
                          <span className="text-[11px] font-mono font-bold tabular-nums">
                            {formatDuration(span.durationMs)}
                          </span>
                        </div>
                      </div>
                      {(span.error || span.reason || (span.status === 'slow' || span.status === 'critical' || span.status === 'stale') && span.bottleneckHint) && (
                        <p className="text-[10px] text-arv-ink-muted leading-snug pl-5">
                          {span.error ? `Error: ${span.error}` : span.reason || span.bottleneckHint}
                        </p>
                      )}
                      {Array.isArray(span.stages) && span.stages.length > 0 && (
                        <p className="text-[10px] text-arv-ink-muted leading-snug pl-5 font-mono">
                          {span.stages.map((stage) => `${stage.name}${stage.deltaMs != null ? ` +${formatDuration(stage.deltaMs)}` : ''}`).join(' · ')}
                        </p>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Compact Always-Visible Dev Status Pill */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className={cn(
            'arv-glass-f px-3 py-1.5 rounded-xl shadow-lg flex items-center gap-2 text-[11px] font-semibold text-arv-ink cursor-pointer transition-all max-w-[330px]',
            hasCriticalWait && 'ring-1 ring-[color-mix(in_srgb,var(--arv-error)_60%,transparent)]',
            !hasCriticalWait && hasSlowWait && 'ring-1 ring-[color-mix(in_srgb,var(--arv-warning)_60%,transparent)]'
          )}
        >
          {activeCount > 0 ? (
            <RefreshCw
              className={cn(
                'w-3.5 h-3.5 animate-spin shrink-0',
                hasCriticalWait ? 'text-[var(--arv-error)]' : hasSlowWait ? 'text-[var(--arv-warning)]' : 'text-[var(--arv-brand-violet)]'
              )}
              aria-hidden="true"
            />
          ) : (
            <Layers className="w-3.5 h-3.5 text-[var(--arv-success)] shrink-0" aria-hidden="true" />
          )}
          <span className="truncate">
            {primary
              ? `Wait: ${primary.shortText}`
              : `Dev Perf · ${snapshot.stats.slowCount} slow · ${cacheRate}% cached`}
          </span>
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-arv-ink-muted shrink-0" aria-hidden="true" />
          ) : (
            <ChevronUp className="w-3.5 h-3.5 text-arv-ink-muted shrink-0" aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          onClick={() => setMinimized(true)}
          className="arv-glass-c p-1.5 rounded-xl text-arv-ink-muted hover:text-arv-ink shadow cursor-pointer"
          title="Minimize Dev Load Inspector"
          aria-label="Minimize Dev Load Inspector"
        >
          <Database className="w-3 h-3" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
