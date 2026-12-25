// src/screens/Admin/AdminSystemHealthScreen.jsx

import { logIgnored } from '../../utils/logIgnored.js';
import { useState, useEffect, useCallback } from "react";
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  RefreshCw,
  Database,
  Shield,
  Wifi,
  HardDrive,
  Cpu,
  Radio,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { rumService } from '../../services/rumService.js';
import { backfillPostPrivacy, callFunction, fetchAdminStatus, FUNCTIONS } from '../../services/callableService.js';
import PermissionDenied from '../../design-system/PermissionDenied.jsx';
import AdminNavHeader from '../../components/Admin/AdminNavHeader.jsx';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const AdminSystemHealthScreen = () => {
  const navigate = useNavigate();
  const { user, authInitialized } = useAuth();
  const [denied, setDenied] = useState(false);
  const [runningDiagnostics, setRunningDiagnostics] = useState(false);
  const [lastCheckTime, setLastCheckTime] = useState(new Date().toLocaleTimeString());
  const [backfillRunning, setBackfillRunning] = useState(false);
  const [backfillResult, setBackfillResult] = useState(null);
  const [migrationBatchSize, setMigrationBatchSize] = useState(50);
  const [migrationResetCursor, setMigrationResetCursor] = useState(false);
  const [migrationRunning, setMigrationRunning] = useState(false);
  const [migrationResult, setMigrationResult] = useState(null);
  const [rollbackVideoId, setRollbackVideoId] = useState('');
  const [rollbackRunning, setRollbackRunning] = useState(false);
  const [rollbackResult, setRollbackResult] = useState(null);

  const [services, setServices] = useState([
    { id: 'db', name: 'Firestore Database', icon: Database, status: 'unknown', latency: null, details: 'Not probed yet — run a health check.' },
    { id: 'auth', name: 'Firebase Identity & Auth', icon: Shield, status: 'unknown', latency: null, details: 'Sign-in is validated by the current session.' },
    { id: 'storage', name: 'Cloud Media Storage', icon: HardDrive, status: 'unknown', latency: null, details: 'Upload path is exercised when a file is sent.' },
    { id: 'streaming', name: 'Live Streaming Engine', icon: Radio, status: 'unknown', latency: null, details: 'WebRTC ingest reports its own connection state.' },
    { id: 'editor', name: 'Video/Audio Rendering Engine', icon: Cpu, status: 'unknown', latency: null, details: 'Client-side WebCodecs pipeline.' },
    { id: 'cdn', name: 'Edge Cache & Reverse Proxy', icon: Wifi, status: 'unknown', latency: null, details: 'Static bundle served from the CDN edge.' },
  ]);

  const [telemetry, setTelemetry] = useState({
    avgLatency: null,
    activeConnections: null,
    memoryHeapMb: null,
    fcpMs: null,
    lcpMs: null,
    longTasks: null,
    errorRate: null,
  });

  const networkType = (() => {
    try {
      return navigator?.connection?.effectiveType || 'unknown';
    } catch {
      return 'unknown';
    }
  })();

  const readSessionTelemetry = useCallback(() => {
    let fcp = null;
    let lcp = null;
    try {
      const paints = performance.getEntriesByType('paint') || [];
      const fcpEntry = paints.find((p) => p.name === 'first-contentful-paint');
      if (fcpEntry) fcp = Math.round(fcpEntry.startTime);
      const vitals = rumService.getWebVitals();
      lcp = vitals?.lcp != null ? Math.round(vitals.lcp) : null;
      setTelemetry((prev) => ({
        ...prev,
        fcpMs: fcp,
        lcpMs: lcp,
        memoryHeapMb: typeof performance.memory?.usedJSHeapSize === 'number'
          ? Math.round(performance.memory.usedJSHeapSize / (1024 * 1024))
          : null,
        longTasks: vitals?.longTasks ?? null,
      }));
    } catch (error) { logIgnored('src/screens/Admin/AdminSystemHealthScreen.jsx:82')(error);
      // Browser APIs unavailable — leave values as unknown.
    }
  }, []);

  useEffect(() => {
    if (!authInitialized) return;
    const check = async () => {
      setDenied(false);
      const isAdmin = user?.uid
        ? await raceWithTimeout(fetchAdminStatus(), 8000, { fallback: false })
        : false;
      if (!isAdmin) {
        setDenied(true);
        return;
      }
      readSessionTelemetry();
    };
    check();
  }, [authInitialized, user?.uid, readSessionTelemetry]);

  const runPrivacyBackfill = async () => {
    setBackfillRunning(true);
    setBackfillResult(null);
    toast.info('Re-syncing post privacy flags…');
    try {
      const res = await backfillPostPrivacy();
      setBackfillResult(res || { usersScanned: null, postsUpdated: null });
      toast.success(`Scanned ${res?.usersScanned ?? '—'} users; updated ${res?.postsUpdated ?? '—'} posts.`);
    } catch (err) {
      toast.error(err?.message || 'Privacy backfill could not run.');
    } finally {
      setBackfillRunning(false);
    }
  };

  const runVideoMigration = async (dryRun = false) => {
    setMigrationRunning(true);
    setMigrationResult(null);
    toast.info(dryRun ? 'Running Sparks migration dry-run…' : 'Migrating legacy videos to canonical posts…');
    try {
      const res = await callFunction(FUNCTIONS.MIGRATE_LEGACY_VIDEOS_TO_POSTS, {
        dryRun,
        batchSize: migrationBatchSize,
        resetCursor: migrationResetCursor,
      });
      setMigrationResult(res || null);
      if (migrationResetCursor) setMigrationResetCursor(false);
      toast.success(
        dryRun
          ? `Dry run: ${res?.migrated ?? 0} would migrate, ${res?.alreadyMigrated ?? 0} already migrated.`
          : `Migrated ${res?.migrated ?? 0} of ${res?.processed ?? 0} legacy videos.`,
      );
    } catch (err) {
      toast.error(err?.message || 'Legacy video migration failed.');
    } finally {
      setMigrationRunning(false);
    }
  };

  const runVideoMigrationRollback = async () => {
    const targetId = rollbackVideoId.trim();
    if (!targetId) {
      toast.error('Enter a legacy video ID to roll back.');
      return;
    }
    setRollbackRunning(true);
    setRollbackResult(null);
    try {
      const res = await callFunction(FUNCTIONS.ROLLBACK_LEGACY_VIDEO_MIGRATION, {
        legacyVideoId: targetId,
      });
      setRollbackResult(res || null);
      toast.success(`Rolled back migration for ${targetId}.`);
    } catch (err) {
      toast.error(err?.message || 'Rollback failed.');
    } finally {
      setRollbackRunning(false);
    }
  };

  const runLiveDiagnostics = async () => {
    setRunningDiagnostics(true);
    toast.info('Running live platform health probe…');

    try {
      const [{ getAdminService }, { storageService }] = await Promise.all([
        import('../../services/adminService.js'),
        import('../../services/storageService.js'),
      ]);

      const storageStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const [dbProbe, storageHealth] = await Promise.all([
        getAdminService().probeDatabase(),
        storageService.checkHealth().catch((err) => ({ status: 'unhealthy', error: err?.message })),
      ]);
      const storageLatency = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - storageStart);

      const dbStatus = dbProbe?.status || 'degraded';
      const dbLatency = dbProbe?.latencyMs ?? null;
      const gatewayHealthy = Boolean(storageHealth?.gateway?.healthy);
      const storageStatus =
        storageHealth?.status === 'healthy' || gatewayHealthy
          ? 'operational'
          : storageHealth?.status === 'unhealthy' || storageHealth?.status === 'degraded'
            ? 'degraded'
            : 'unknown';

      const storageDetails = gatewayHealthy
        ? 'Media gateway (/api/media/health) responded and Supabase storage is configured.'
        : storageHealth?.gateway?.reason ||
          storageHealth?.error ||
          'Media gateway is unconfigured or unreachable from this host.';

      setServices((prev) =>
        prev.map((s) => {
          if (s.id === 'db') {
            return {
              ...s,
              latency: dbLatency,
              status: dbStatus,
              details:
                dbStatus === 'operational'
                  ? 'Round-trip to Firestore measured just now.'
                  : 'Last probe failed; retry to re-measure.',
            };
          }
          if (s.id === 'auth') {
            return {
              ...s,
              status: user?.uid ? 'operational' : 'degraded',
              details: user?.uid
                ? 'Active Firebase Auth session verified.'
                : 'No active Firebase Auth session.',
            };
          }
          if (s.id === 'storage') {
            return {
              ...s,
              latency: storageLatency,
              status: storageStatus,
              details: storageDetails,
            };
          }
          return s;
        })
      );

      if (dbLatency !== null) setTelemetry((prev) => ({ ...prev, avgLatency: dbLatency }));

      readSessionTelemetry();
      setLastCheckTime(new Date().toLocaleTimeString());
      if (dbStatus === 'operational' && storageStatus === 'operational') {
        toast.success('Firestore & Media Gateway probes succeeded.');
      } else if (dbStatus === 'operational') {
        toast.warning('Firestore operational; Media Gateway reported degraded/unconfigured.');
      } else {
        toast.warning('Platform probe completed with degraded services.');
      }
    } catch {
      toast.error('Diagnostic probe could not run.');
    } finally {
      setRunningDiagnostics(false);
    }
  };

  if (denied) {
    return <PermissionDenied onGoHome={() => navigate('/')} />;
  }

  return (
    <div id="admin-health-screen" className="min-h-[100dvh] bg-arv-surface-inset text-arv-ink dark:text-arv-ink">
      <AdminNavHeader
        title="System Health & Telemetry"
        subtitle="Real-time browser vitals, database round-trip probes, and privacy maintenance"
        actions={
          <button
            id="run-diagnostics-btn"
            type="button"
            onClick={runLiveDiagnostics}
            disabled={runningDiagnostics}
            className="flex items-center gap-2 px-3.5 py-2 text-xs font-semibold bg-[var(--arv-bg-dark)] dark:bg-white text-onmedia dark:text-arv-ink-muted hover:opacity-90 rounded-lg transition disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${runningDiagnostics ? 'animate-spin' : ''}`} />
            <span>Run Health Check</span>
          </button>
        }
      />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
          <div className="bg-arv-surface-raised p-4 rounded-xl border border-arv-line dark:border-arv-line">
            <span className="text-xs text-arv-ink-secondary">Firestore Round-trip</span>
            <div className="text-xl font-bold mt-1 tabular-nums">
              {telemetry.avgLatency === null ? '—' : `${telemetry.avgLatency} ms`}
            </div>
          </div>
          <div className="bg-arv-surface-raised p-4 rounded-xl border border-arv-line dark:border-arv-line">
            <span className="text-xs text-arv-ink-secondary">Long Tasks</span>
            <div className="text-xl font-bold mt-1 tabular-nums">
              {telemetry.longTasks === null ? '—' : telemetry.longTasks}
            </div>
          </div>
          <div className="bg-arv-surface-raised p-4 rounded-xl border border-arv-line dark:border-arv-line">
            <span className="text-xs text-arv-ink-secondary">Client Memory</span>
            <div className="text-xl font-bold mt-1 tabular-nums">
              {telemetry.memoryHeapMb === null ? '—' : `${telemetry.memoryHeapMb} MB`}
            </div>
          </div>
          <div className="bg-arv-surface-raised p-4 rounded-xl border border-arv-line dark:border-arv-line">
            <span className="text-xs text-arv-ink-secondary">First Contentful Paint</span>
            <div className="text-xl font-bold mt-1 tabular-nums">
              {telemetry.fcpMs === null ? '—' : `${telemetry.fcpMs} ms`}
            </div>
          </div>
          <div className="bg-arv-surface-raised p-4 rounded-xl border border-arv-line dark:border-arv-line">
            <span className="text-xs text-arv-ink-secondary">Largest Contentful Paint</span>
            <div className="text-xl font-bold mt-1 tabular-nums">
              {telemetry.lcpMs === null ? '—' : `${telemetry.lcpMs} ms`}
            </div>
          </div>
          <div className="bg-arv-surface-raised p-4 rounded-xl border border-arv-line dark:border-arv-line">
            <span className="text-xs text-arv-ink-secondary">Network</span>
            <div className="text-xl font-bold mt-1">
              {networkType}
            </div>
          </div>
        </div>

        <div className="bg-arv-surface-raised rounded-xl border border-arv-line dark:border-arv-line p-5">
          <div className="flex items-center justify-between mb-5">
            <h2 className="text-base font-semibold">Infrastructure Components</h2>
            <span className="text-xs text-arv-ink-secondary tabular-nums">Last checked: {lastCheckTime}</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {services.map((svc) => {
              const Icon = svc.icon;
              return (
                <div
                  key={svc.id}
                  className="p-4 rounded-xl border border-arv-line dark:border-arv-line flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center gap-3 mb-2">
                      <div className="p-2 rounded-lg bg-arv-surface-inset text-arv-ink dark:text-arv-ink">
                        <Icon className="w-4 h-4" />
                      </div>
                      <div>
                        <h3 className="font-semibold text-sm">{svc.name}</h3>
                        <span
                          className={`text-xs font-medium capitalize ${
                            svc.status === 'operational'
                              ? 'text-[var(--arv-success)] dark:text-[var(--arv-success)]'
                              : svc.status === 'degraded'
                                ? 'text-[var(--arv-warning)] dark:text-[var(--arv-warning)]'
                                : 'text-arv-ink-secondary dark:text-arv-ink-secondary'
                          }`}
                        >
                          {svc.status}
                        </span>
                      </div>
                    </div>
                    <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-1">{svc.details}</p>
                  </div>

                  <div className="mt-4 pt-3 border-t border-arv-line dark:border-arv-line flex items-center justify-between text-xs text-arv-ink-secondary tabular-nums">
                    <span>Latency: <strong className="text-arv-ink dark:text-onmedia">{svc.latency === null ? '—' : `${svc.latency}ms`}</strong></span>
                    <span className="capitalize">{svc.status}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="bg-arv-surface-raised rounded-xl border border-arv-line dark:border-arv-line p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-base font-semibold">Maintenance Operations</h2>
            <span className="text-xs text-arv-ink-secondary">Admin-only · recorded in audit log</span>
          </div>
          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            <div className="flex-1">
              <h3 className="font-semibold text-sm">Re-sync post privacy flags</h3>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-1">
                Rewrites the denormalised <code>authorIsPrivate</code> flag on posts published before the field
                existed, so a private account&apos;s history is not left world-readable. Paged and resumable —
                re-run until it reports zero updates.
              </p>
              {backfillResult && (
                <p className="text-xs text-arv-ink-secondary dark:text-arv-ink mt-2 tabular-nums">
                  Scanned <strong>{backfillResult.usersScanned === null ? '—' : backfillResult.usersScanned}</strong> users
                  {' · '}updated <strong>{backfillResult.postsUpdated === null ? '—' : backfillResult.postsUpdated}</strong> posts
                </p>
              )}
            </div>
            <button
              id="run-privacy-backfill-btn"
              type="button"
              onClick={runPrivacyBackfill}
              disabled={backfillRunning}
              className="flex items-center gap-2 px-3.5 py-2 text-xs font-semibold bg-[var(--arv-info)] hover:bg-[var(--arv-info)] text-onmedia rounded-lg transition disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Database className="w-3.5 h-3.5" />
              {backfillRunning ? 'Running…' : 'Run privacy backfill'}
            </button>
          </div>

          <div className="mt-6 pt-5 border-t border-arv-line dark:border-arv-line space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center gap-4">
              <div className="flex-1">
                <h3 className="font-semibold text-sm">Legacy Videos → Canonical Sparks Migration</h3>
                <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-1">
                  Idempotent, checkpointed migration from legacy <code>videos/{'{id}'}</code> records to canonical{' '}
                  <code>posts/{'{postId}'}</code> documents and <code>video_migration_map</code>.
                </p>
                <div className="flex flex-wrap items-center gap-3 mt-2.5 text-xs">
                  <label className="flex items-center gap-1.5 text-arv-ink-secondary dark:text-arv-ink">
                    <span>Batch size</span>
                    <select
                      aria-label="Migration batch size"
                      value={migrationBatchSize}
                      onChange={(e) => setMigrationBatchSize(Number(e.target.value))}
                      className="px-2 py-1 rounded border border-arv-line dark:border-arv-line bg-arv-surface-raised text-xs"
                    >
                      <option value={25}>25</option>
                      <option value={50}>50</option>
                      <option value={100}>100</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-1.5 text-arv-ink-secondary dark:text-arv-ink cursor-pointer">
                    <input
                      type="checkbox"
                      checked={migrationResetCursor}
                      onChange={(e) => setMigrationResetCursor(e.target.checked)}
                      className="rounded border-arv-line dark:border-arv-line"
                    />
                    <span>Reset checkpoint cursor</span>
                  </label>
                </div>
                {migrationResult && (
                  <p className="text-xs text-arv-ink-secondary dark:text-arv-ink mt-2 tabular-nums">
                    {migrationResult.dryRun ? '[Dry Run] ' : ''}
                    Processed <strong>{migrationResult.processed ?? 0}</strong> · Migrated{' '}
                    <strong>{migrationResult.migrated ?? 0}</strong> · Already migrated{' '}
                    <strong>{migrationResult.alreadyMigrated ?? 0}</strong> · Skipped{' '}
                    <strong>{migrationResult.skipped ?? 0}</strong>
                    {migrationResult.lastDocId ? ` · Cursor: ${migrationResult.lastDocId}` : ''}
                    {migrationResult.hasMore ? ' · More batches remaining' : ' · End of cursor'}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  id="dry-run-video-migration-btn"
                  type="button"
                  onClick={() => runVideoMigration(true)}
                  disabled={migrationRunning}
                  className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-arv-line dark:border-arv-line hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] transition disabled:opacity-50 cursor-pointer"
                >
                  {migrationRunning ? 'Running…' : 'Dry Run'}
                </button>
                <button
                  id="run-video-migration-btn"
                  type="button"
                  onClick={() => runVideoMigration(false)}
                  disabled={migrationRunning}
                  className="flex items-center gap-2 px-3.5 py-2 text-xs font-semibold bg-[var(--arv-info)] hover:bg-[var(--arv-info)] text-onmedia rounded-lg transition disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Database className="w-3.5 h-3.5" />
                  {migrationRunning ? 'Migrating…' : 'Run Migration Batch'}
                </button>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 pt-2">
              <input
                type="text"
                aria-label="Legacy video ID to roll back"
                value={rollbackVideoId}
                onChange={(e) => setRollbackVideoId(e.target.value)}
                placeholder="Legacy video ID for single-item rollback"
                className="flex-1 max-w-sm px-3 py-2 text-xs rounded-lg border border-arv-line dark:border-arv-line bg-arv-surface-raised outline-none focus:border-[var(--arv-error)]"
              />
              <button
                id="rollback-video-migration-btn"
                type="button"
                onClick={runVideoMigrationRollback}
                disabled={rollbackRunning || !rollbackVideoId.trim()}
                className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia transition disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {rollbackRunning ? 'Rolling back…' : 'Rollback Legacy ID'}
              </button>
              {rollbackResult && (
                <span className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                  Reverted <code>{rollbackResult.legacyVideoId}</code> → <code>{rollbackResult.canonicalPostId}</code>
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AdminSystemHealthScreen;
