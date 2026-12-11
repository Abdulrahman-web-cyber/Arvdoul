// functions/mediaCosts.js — Modeled media transcoding, storage & delivery telemetry.
//
// Tracks Mux asset lifecycle events (asset ready / deleted) into an
// idempotent `media_cost_ledger` and maintains cumulative estimates in
// `system/media_cost_summary`. Values are explicitly tagged as modeled
// engineering estimates (`costBasis: 'modeled_mux_estimate'`), never billed
// live Mux invoice amounts.

const admin = require('firebase-admin');
const { logger } = require('./logger');

const db = admin.firestore();
const { FieldValue } = admin.firestore;

const MODELED_MUX_UNIT_RATES_CENTS = Object.freeze({
  encodePerMinuteCents: 2,
  storagePerGbMonthCents: 2,
  deliveryPerMinuteCents: 1,
});

function computeModeledMediaCostCents({
  eventType = 'asset_ready',
  durationSeconds = 0,
  storageBytes = 0,
} = {}) {
  const safeDuration = Math.max(0, Number(durationSeconds) || 0);
  const safeBytes = Math.max(0, Number(storageBytes) || 0);

  if (eventType === 'asset_deleted') {
    return 0;
  }

  const minutes = safeDuration > 0 ? safeDuration / 60 : 0.5;
  const gb = safeBytes > 0 ? safeBytes / (1024 * 1024 * 1024) : 0;
  const encodeCents = Math.max(1, Math.ceil(minutes * MODELED_MUX_UNIT_RATES_CENTS.encodePerMinuteCents));
  const storageReserveCents = gb > 0 ? Math.ceil(gb * MODELED_MUX_UNIT_RATES_CENTS.storagePerGbMonthCents) : 0;
  return encodeCents + storageReserveCents;
}

async function recordMediaCostEvent({
  assetId,
  playbackId = null,
  ownerId = null,
  postId = null,
  eventType = 'asset_ready',
  durationSeconds = 0,
  storageBytes = 0,
  metadata = {},
} = {}) {
  const cleanAssetId = String(assetId || '').trim();
  const cleanEventType = String(eventType || 'asset_ready').trim().replace(/[^a-z0-9_]/gi, '_');
  if (!cleanAssetId) {
    return { recorded: false, reason: 'missing_asset_id' };
  }

  const ledgerDocId = `${cleanEventType}_${cleanAssetId}`.slice(0, 140);
  const ledgerRef = db.collection('media_cost_ledger').doc(ledgerDocId);
  const summaryRef = db.collection('system').doc('media_cost_summary');

  const safeDuration = Math.max(0, Math.round(Number(durationSeconds) || 0));
  const safeBytes = Math.max(0, Math.round(Number(storageBytes) || 0));
  const estimatedCostCents = computeModeledMediaCostCents({
    eventType: cleanEventType,
    durationSeconds: safeDuration,
    storageBytes: safeBytes,
  });

  try {
    const outcome = await db.runTransaction(async (tx) => {
      const existing = await tx.get(ledgerRef);
      if (existing.exists) {
        return { recorded: false, duplicate: true, id: ledgerDocId };
      }

      tx.set(ledgerRef, {
        assetId: cleanAssetId,
        playbackId: playbackId || null,
        ownerId: ownerId || null,
        postId: postId || null,
        eventType: cleanEventType,
        durationSeconds: safeDuration,
        storageBytes: safeBytes,
        estimatedCostCents,
        isEstimated: true,
        costBasis: 'modeled_mux_estimate',
        unitRatesCents: MODELED_MUX_UNIT_RATES_CENTS,
        metadata: metadata && typeof metadata === 'object' ? metadata : {},
        createdAt: FieldValue.serverTimestamp(),
      });

      const summaryPatch = {
        isEstimated: true,
        costBasis: 'modeled_mux_estimate',
        totalEvents: FieldValue.increment(1),
        totalEstimatedCostCents: FieldValue.increment(estimatedCostCents),
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (cleanEventType === 'asset_ready') {
        summaryPatch.assetsReadyCount = FieldValue.increment(1);
        if (safeDuration > 0) {
          summaryPatch.totalTranscodedSeconds = FieldValue.increment(safeDuration);
        }
        if (safeBytes > 0) {
          summaryPatch.totalTrackedStorageBytes = FieldValue.increment(safeBytes);
        }
      } else if (cleanEventType === 'asset_deleted') {
        summaryPatch.assetsDeletedCount = FieldValue.increment(1);
      }

      tx.set(summaryRef, summaryPatch, { merge: true });
      return { recorded: true, id: ledgerDocId, estimatedCostCents };
    });
    return outcome;
  } catch (err) {
    logger.warn('Failed to record media cost event', {
      assetId: cleanAssetId,
      eventType: cleanEventType,
      error: err?.message,
    });
    return { recorded: false, error: err?.message || 'write_failed' };
  }
}

module.exports = {
  MODELED_MUX_UNIT_RATES_CENTS,
  computeModeledMediaCostCents,
  recordMediaCostEvent,
};
