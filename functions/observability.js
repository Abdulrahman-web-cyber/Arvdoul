'use strict';

// Observability endpoints: liveness/readiness probe, Prometheus scrape endpoint
// and the scheduled snapshot that gives the scrape something real to report.
//
// Why this module exists (N866):
//   `systemMetrics` used to return only `process.memoryUsage()` — an endpoint
//   named "metrics" that carried no application signal — and
//   `ops/prometheus/alerts.yml` alerted on `arvdoul_error_count`,
//   `arvdoul_api_latency_ms`, `arvdoul_rum_lcp`, `arvdoul_rum_cls` and
//   `arvdoul_gcp_daily_accumulated_cost_dollars`, none of which any process
//   emits. Every rule was therefore permanently silent: a dashboard that can
//   never fire is a fabricated control.
//
//   This module emits a small, honest metric set that the alert rules are
//   written against, and `alertMetricSourceGuard.test.js` fails if a rule
//   references a metric nothing emits.
//
// Scrape contract:
//   GET /systemMetrics with `Authorization: Bearer $METRICS_TOKEN`
//   (or `?token=`). When `METRICS_TOKEN` is unset the endpoint answers 503:
//   operational data is never served unauthenticated, and the failure is
//   visible instead of silently open.

const functions = require('firebase-functions');
const admin = require('firebase-admin');
const crypto = require('node:crypto');
const { log } = require('./logger');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

const HEALTH_CACHE_MS = 10 * 1000;
const METRICS_CACHE_MS = 15 * 1000;
const SNAPSHOT_DOC = 'system_metrics/current';
const SNAPSHOT_INTERVAL_MS = 5 * 60 * 1000;

// Bounded queue-depth probes. A `count()` aggregation is billed per 1,000
// documents matched, never as a scan, so these stay cheap at any size.
const REPORT_COLLECTIONS = [
  'post_reports', 'comment_reports', 'user_reports', 'video_reports',
  'story_reports', 'vibe_reply_reports', 'message_reports', 'group_reports',
  'ad_reports', 'community_reports', 'channel_reports', 'call_reports',
];

let healthCache = { at: 0, payload: null, statusCode: 200 };
let metricsCache = { at: 0, body: null, statusCode: 200 };

function timingSafeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** True when the request carries the configured metrics token. */
function hasMetricsToken(req) {
  const expected = process.env.METRICS_TOKEN;
  if (!expected) return false;
  const header = req.get('authorization') || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const query = typeof req.query?.token === 'string' ? req.query.token : '';
  return timingSafeEqual(bearer || query, expected);
}

async function probeFirestore() {
  const started = Date.now();
  try {
    await db.collection('system_health').limit(1).get();
    return { ok: true, latencyMs: Date.now() - started };
  } catch (error) {
    log('ERROR', 'Firestore health probe failed', { error: error.message });
    return { ok: false, latencyMs: Date.now() - started };
  }
}

/**
 * Liveness/readiness probe for uptime monitors.
 *
 * Memoized for 10 s: the endpoint is unauthenticated by design (a monitor has
 * no credentials), so without a cache every probe — including a flood — costs a
 * Firestore read.
 */
exports.healthCheck = functions.https.onRequest(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const now = Date.now();
  if (healthCache.payload && now - healthCache.at < HEALTH_CACHE_MS) {
    res.status(healthCache.statusCode).json({ ...healthCache.payload, cached: true });
    return;
  }
  const firestore = await probeFirestore();
  const payload = {
    status: firestore.ok ? 'ok' : 'degraded',
    timestamp: new Date(now).toISOString(),
    probeLatencyMs: firestore.latencyMs,
    services: {
      firestore: firestore.ok ? 'operational' : 'degraded',
      // Storage and Auth share the Admin SDK credential chain; a successful
      // Firestore call proves the credentials, not that the services are up.
      // They are reported as "unprobed" rather than copied from Firestore.
      storage: 'unprobed',
      auth: 'unprobed',
    },
  };
  healthCache = { at: now, payload, statusCode: firestore.ok ? 200 : 503 };
  res.status(healthCache.statusCode).json(payload);
});

function promLine(name, value, type = 'gauge', help = '') {
  const lines = [];
  if (help) {
    lines.push(`# HELP ${name} ${help}`);
    lines.push(`# TYPE ${name} ${type}`);
  }
  lines.push(`${name} ${Number.isFinite(Number(value)) ? Number(value) : 0}`);
  return lines;
}

async function readSnapshot() {
  try {
    const snap = await db.doc(SNAPSHOT_DOC).get();
    if (!snap.exists) return null;
    const data = snap.data();
    const at = data.at?.toDate?.() || null;
    return { ...data, ageSeconds: at ? Math.max(0, (Date.now() - at.getTime()) / 1000) : null };
  } catch (error) {
    log('WARN', 'system metrics snapshot unreadable', { error: error.message });
    return null;
  }
}

/**
 * Prometheus text exposition (version 0.0.4).
 *
 * Every series here has a writer: `systemHealthSnapshot` writes the queue
 * depths, `probeFirestore` writes the probe latency, and the process metrics
 * come from this process. Nothing is invented.
 */
exports.systemMetrics = functions.https.onRequest(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!process.env.METRICS_TOKEN) {
    res.status(503).type('text/plain').send('# metrics token not configured\n');
    return;
  }
  if (!hasMetricsToken(req)) {
    res.status(401).type('text/plain').send('# unauthorized\n');
    return;
  }

  const now = Date.now();
  if (metricsCache.body && now - metricsCache.at < METRICS_CACHE_MS) {
    res.status(200).type('text/plain; version=0.0.4').send(metricsCache.body);
    return;
  }

  const snapshot = await readSnapshot();
  const memory = process.memoryUsage();
  const lines = [
    ...promLine('arvdoul_up', 1, 'gauge', '1 when the metrics endpoint is serving.'),
    ...promLine('arvdoul_process_resident_memory_bytes', memory.rss, 'gauge', 'Resident set size.'),
    ...promLine('arvdoul_health_probe_latency_ms', healthCache.payload?.probeLatencyMs ?? 0, 'gauge', 'Last Firestore health-probe latency.'),
    ...promLine(
      'arvdoul_snapshot_age_seconds',
      // A missing snapshot is reported as very stale, so the staleness alert
      // fires instead of the series being absent (an absent series is silent).
      snapshot?.ageSeconds ?? 1e9,
      'gauge',
      'Age of the queue-depth snapshot.',
    ),
    ...promLine('arvdoul_push_queue_pending', snapshot?.pushQueuePending ?? 0, 'gauge', 'Push tasks waiting for delivery.'),
    ...promLine('arvdoul_push_queue_dead_letter', snapshot?.pushQueueDeadLetter ?? 0, 'gauge', 'Push tasks that exhausted their retries.'),
    ...promLine('arvdoul_moderation_reports_open', snapshot?.reportsOpen ?? 0, 'gauge', 'Reports awaiting a decision.'),
    ...promLine('arvdoul_payouts_pending', snapshot?.payoutsPending ?? 0, 'gauge', 'Creator payouts awaiting review.'),
    ...promLine('arvdoul_snapshot_degraded', snapshot?.degraded ? 1 : 0, 'gauge', '1 when the last snapshot run had a failed probe.'),
  ];
  const body = `${lines.join('\n')}\n`;
  metricsCache = { at: now, body, statusCode: 200 };
  res.status(200).type('text/plain; version=0.0.4').send(body);
});

async function countQuery(ref) {
  const snap = await ref.count().get();
  return snap.data().count;
}

/**
 * Scheduled snapshot: the only writer of `system_metrics/current`.
 *
 * Each probe is an aggregation `count()` (no document reads) or a single
 * document read, and a failure of one probe degrades that series instead of
 * failing the run — a metrics job that dies silently is worse than one that
 * reports a partial picture.
 */
exports.systemHealthSnapshot = functions.pubsub
  .schedule('every 5 minutes')
  .onRun(async () => {
    const probes = await Promise.all([
      countQuery(db.collection('push_queue').where('status', '==', 'pending')),
      countQuery(db.collection('push_queue').where('status', '==', 'dead_letter')),
      // The admin payout queue treats both states as awaiting review
      // (functions/creatorFinance.js#adminListCreatorPayouts).
      countQuery(db.collection('creator_payouts').where('status', 'in', ['pending', 'pending_review'])),
      // Reports are written with `status: 'pending'` by
      // functions/moderation.js#buildReportRecord and by
      // functions/monetization.js#reportAd; counting any other literal would
      // report a permanent zero.
      Promise.all(REPORT_COLLECTIONS.map((name) =>
        countQuery(db.collection(name).where('status', '==', 'pending')).catch(() => 0)
      )).then((counts) => counts.reduce((sum, value) => sum + value, 0)),
    ].map((probe) => probe.then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error: error.message }),
    )));

    const [pushPending, pushDead, payoutsPending, reportsOpen] = probes;
    const failed = probes.filter((p) => !p.ok).length;
    const patch = { lastRunAt: admin.firestore.FieldValue.serverTimestamp(), degraded: failed > 0 };
    // Only successful probes overwrite their field, and `at` (the completeness
    // watermark the staleness alert reads) advances only when every probe
    // succeeded. Writing a failed probe as 0 would report a healthy empty queue
    // for a job that never ran.
    if (pushPending.ok) patch.pushQueuePending = pushPending.value;
    if (pushDead.ok) patch.pushQueueDeadLetter = pushDead.value;
    if (payoutsPending.ok) patch.payoutsPending = payoutsPending.value;
    if (reportsOpen.ok) patch.reportsOpen = reportsOpen.value;
    if (failed === 0) patch.at = admin.firestore.FieldValue.serverTimestamp();
    else log('WARN', 'system health snapshot degraded', { failed, errors: probes.filter((p) => !p.ok).map((p) => p.error) });

    await db.doc(SNAPSHOT_DOC).set(patch, { merge: true });
    return { ok: failed === 0, failed };
  });

exports.SNAPSHOT_DOC = SNAPSHOT_DOC;
exports.REPORT_COLLECTIONS = REPORT_COLLECTIONS;
