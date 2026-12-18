// functions/observability.js
//
// Production readiness probe, single-doc O(1) Prometheus metrics endpoint,
// and 5-minute count-aggregated system snapshot (`system_metrics/current`).
// Emits every metric series referenced in `ops/prometheus/alerts.yml`.

const crypto = require('node:crypto');
const admin = require('firebase-admin');
const functions = require('firebase-functions');
const { logger } = require('./logger');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const { FieldValue } = admin.firestore;

function constantTimeTokenMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function runCountProbe(query, label) {
  try {
    const snap = await query.count().get();
    const count = Number(snap?.data?.()?.count ?? 0);
    return { ok: true, count: Number.isFinite(count) ? count : 0 };
  } catch (err) {
    logger.warn('systemHealthSnapshot count probe failed', { label, error: err?.message });
    return { ok: false, count: 0 };
  }
}

exports.healthCheck = functions.https.onRequest(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const startedAt = Date.now();
  try {
    await db.doc('system_metrics/current').get();
    const latencyMs = Date.now() - startedAt;
    res.status(200).json({
      status: 'ok',
      checks: { firestore: 'ok' },
      latencyMs,
      uptimeSeconds: Math.round(process.uptime()),
      version: process.env.K_REVISION || process.env.APP_VERSION || '1.0.0',
    });
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    logger.error('healthCheck Firestore probe failed', { error: err?.message, latencyMs });
    res.status(503).json({
      status: 'degraded',
      checks: { firestore: 'error' },
      latencyMs,
      uptimeSeconds: Math.round(process.uptime()),
    });
  }
});

exports.systemHealthSnapshot = functions.pubsub
  .schedule('every 5 minutes')
  .onRun(async () => {
    const startedAt = Date.now();
    const [pendingPush, deadPush, openReports, pendingPayouts] = await Promise.all([
      runCountProbe(db.collection('push_queue').where('status', '==', 'pending'), 'push_queue.pending'),
      runCountProbe(db.collection('push_queue').where('status', '==', 'dead_letter'), 'push_queue.dead_letter'),
      runCountProbe(db.collection('user_reports').where('status', '==', 'pending'), 'user_reports.pending'),
      runCountProbe(db.collection('creator_payouts').where('status', '==', 'pending'), 'creator_payouts.pending'),
    ]);

    const probeFailures = [pendingPush, deadPush, openReports, pendingPayouts].filter((p) => !p.ok).length;
    const latencyMs = Date.now() - startedAt;

    await db.doc('system_metrics/current').set(
      {
        pushQueuePending: pendingPush.count,
        pushQueueDeadLetter: deadPush.count,
        moderationReportsOpen: openReports.count,
        payoutsPending: pendingPayouts.count,
        probeLatencyMs: latencyMs,
        degraded: probeFailures > 0 ? 1 : 0,
        probeFailures,
        updatedAt: FieldValue.serverTimestamp(),
        updatedAtMs: Date.now(),
      },
      { merge: true }
    );
    return null;
  });

exports.systemMetrics = functions.https.onRequest(async (req, res) => {
  if (req.method !== 'GET') {
    res.status(405).send('Method not allowed\n');
    return;
  }

  const expectedToken = String(process.env.METRICS_TOKEN || '').trim();
  if (!expectedToken) {
    res.status(503).send('Metrics endpoint disabled: METRICS_TOKEN is not configured.\n');
    return;
  }

  const authHeader = String(req.headers.authorization || '');
  const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!constantTimeTokenMatch(provided, expectedToken)) {
    res.status(401).send('Unauthorized\n');
    return;
  }

  const startedAt = Date.now();
  let up = 1;
  let data = {};
  let firestoreReadLatencyMs = 0;

  try {
    const snap = await db.doc('system_metrics/current').get();
    firestoreReadLatencyMs = Date.now() - startedAt;
    data = snap.exists ? snap.data() || {} : {};
  } catch (err) {
    up = 0;
    firestoreReadLatencyMs = Date.now() - startedAt;
    logger.error('systemMetrics snapshot read failed', { error: err?.message });
  }

  const updatedAtMs = Number(data.updatedAtMs) || data.updatedAt?.toMillis?.() || 0;
  const ageSeconds = updatedAtMs > 0 ? Math.max(0, Math.floor((Date.now() - updatedAtMs) / 1000)) : 999999;
  const probeLatencyMs = Number.isFinite(Number(data.probeLatencyMs))
    ? Number(data.probeLatencyMs)
    : firestoreReadLatencyMs;
  const degraded = Number(data.degraded || 0);
  const pushPending = Number(data.pushQueuePending || 0);
  const pushDead = Number(data.pushQueueDeadLetter || 0);
  const reportsOpen = Number(data.moderationReportsOpen || 0);
  const payoutsPending = Number(data.payoutsPending || 0);
  const rssBytes = process.memoryUsage().rss;

  const lines = [
    '# HELP arvdoul_up Service liveness status (1 = up, 0 = down)',
    '# TYPE arvdoul_up gauge',
    `arvdoul_up ${up}`,
    '# HELP arvdoul_health_probe_latency_ms Firestore health probe round-trip latency in ms',
    '# TYPE arvdoul_health_probe_latency_ms gauge',
    `arvdoul_health_probe_latency_ms ${probeLatencyMs}`,
    '# HELP arvdoul_snapshot_age_seconds Age in seconds of system_metrics/current snapshot',
    '# TYPE arvdoul_snapshot_age_seconds gauge',
    `arvdoul_snapshot_age_seconds ${ageSeconds}`,
    '# HELP arvdoul_snapshot_degraded Whether any snapshot count probe failed (1 = degraded)',
    '# TYPE arvdoul_snapshot_degraded gauge',
    `arvdoul_snapshot_degraded ${degraded}`,
    '# HELP arvdoul_push_queue_pending Pending notifications awaiting push delivery',
    '# TYPE arvdoul_push_queue_pending gauge',
    `arvdoul_push_queue_pending ${pushPending}`,
    '# HELP arvdoul_push_queue_dead_letter Push notifications exhausted after retries',
    '# TYPE arvdoul_push_queue_dead_letter gauge',
    `arvdoul_push_queue_dead_letter ${pushDead}`,
    '# HELP arvdoul_moderation_reports_open Open user/content moderation reports',
    '# TYPE arvdoul_moderation_reports_open gauge',
    `arvdoul_moderation_reports_open ${reportsOpen}`,
    '# HELP arvdoul_payouts_pending Creator payouts awaiting review',
    '# TYPE arvdoul_payouts_pending gauge',
    `arvdoul_payouts_pending ${payoutsPending}`,
    '# HELP arvdoul_process_resident_memory_bytes Resident set size of the Cloud Function process',
    '# TYPE arvdoul_process_resident_memory_bytes gauge',
    `arvdoul_process_resident_memory_bytes ${rssBytes}`,
    '',
  ];

  res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(lines.join('\n'));
});
