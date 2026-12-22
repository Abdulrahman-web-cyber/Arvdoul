// supabase/functions/_shared/creatorEarnings.ts
//
// One cash-earnings writer for every coin-consuming creator path (gift, tip,
// pay-per-view, marketplace sale). Coins are purchased credits; a creator is
// paid in cash from `creator_balances`, never by moving coins to their wallet.
// The Firestore ledger row and the balance projection commit atomically, and a
// deterministic idempotency key makes a retry a no-op.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  encodeFirestoreFields,
  firestoreCommitWrites,
  firestoreGetDoc,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
} from './firebaseAdminRest.ts';

export const SYSTEM_REVENUE_UID = 'system:platform_revenue';

function safeKey(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 180);
}

function isConflict(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /ABORTED|FAILED_PRECONDITION|ALREADY_EXISTS|409|412|conflict/i.test(message);
}

export async function creditCreatorCashEarnings(
  supabase: SupabaseClient,
  params: {
    creatorUid: string;
    creatorEarningsMinor: number;
    platformEarningsMinor: number;
    grossMinor: number;
    currency?: string;
    sourceType: string;
    sourceId: string;
    idempotencyKey: string;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  const creatorUid = String(params.creatorUid || '').trim();
  const creatorShare = Math.max(0, Math.round(Number(params.creatorEarningsMinor) || 0));
  if (!creatorUid || creatorShare <= 0) return;
  if (!getFirebaseAdminAvailability().configured) return;

  const currency = String(params.currency || 'USD').toUpperCase();
  const key = safeKey(params.idempotencyKey);
  const ledgerId = `ce_${key}`;
  const ledgerPath = `creator_earnings_ledger/${ledgerId}`;
  const balancePath = `creator_balances/${creatorUid}`;
  const now = new Date();

  const { error: revenueError } = await supabase.from('platform_revenue_entries').upsert({
    idempotency_key: ledgerId,
    entry_type: 'creator_earning',
    accounting_category: 'creator_revenue',
    firebase_uid: creatorUid,
    reference_type: params.sourceType,
    reference_id: params.sourceId,
    currency,
    gross_minor: Math.max(0, Math.round(Number(params.grossMinor) || 0)),
    stripe_fee_minor: 0,
    reserve_minor: 0,
    coin_liability_minor: 0,
    creator_share_minor: creatorShare,
    net_revenue_minor: Math.max(0, Math.round(Number(params.grossMinor) || 0)),
    net_profit_minor: Math.max(0, Math.round(Number(params.platformEarningsMinor) || 0)),
    margin_bps: Math.max(0, Math.round(Number(params.grossMinor) || 0) > 0
      ? (Math.max(0, Math.round(Number(params.platformEarningsMinor) || 0)) * 10000) / Math.max(1, Math.round(Number(params.grossMinor) || 0))
      : 0),
    metadata: { ...(params.metadata || {}), sourceId: params.sourceId },
  }, { onConflict: 'idempotency_key', ignoreDuplicates: true });
  if (revenueError) throw new Error(`platform revenue record failed: ${revenueError.message}`);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const balance = await firestoreGetDoc(balancePath, { useAdmin: true }).catch(() => null);
    const writes: Array<Record<string, unknown>> = [
      {
        update: {
          name: fullFirestoreDocResourceName(ledgerPath),
          fields: encodeFirestoreFields({
            creatorId: creatorUid,
            creatorUid,
            sourceType: params.sourceType,
            sourceId: params.sourceId,
            grossValueMinor: Math.max(0, Math.round(Number(params.grossMinor) || 0)),
            amountMinor: creatorShare,
            amountCents: creatorShare,
            creatorShareMinor: creatorShare,
            platformShareMinor: Math.max(0, Math.round(Number(params.platformEarningsMinor) || 0)),
            platformAmountMinor: Math.max(0, Math.round(Number(params.platformEarningsMinor) || 0)),
            currency,
            status: 'pending',
            availableAt: now,
            idempotencyKey: key,
            metadata: params.metadata || {},
            createdAt: now,
            updatedAt: now,
          }),
        },
        currentDocument: { exists: false },
      },
      {
        update: {
          name: fullFirestoreDocResourceName(balancePath),
          fields: encodeFirestoreFields({ currency, updatedAt: now }),
        },
        updateMask: { fieldPaths: ['currency', 'updatedAt'] },
        updateTransforms: [
          { fieldPath: 'pendingMinor', increment: { integerValue: String(creatorShare) } },
          { fieldPath: 'lifetimeEarnedMinor', increment: { integerValue: String(creatorShare) } },
          { fieldPath: 'projectionVersion', increment: { integerValue: '1' } },
        ],
        ...(balance?.__updateTime
          ? { currentDocument: { updateTime: String(balance.__updateTime) } }
          : { currentDocument: { exists: false } }),
      },
    ];

    try {
      await firestoreCommitWrites(writes);
      return;
    } catch (err) {
      if (!isConflict(err)) throw err;
      const existing = await firestoreGetDoc(ledgerPath, { useAdmin: true }).catch(() => null);
      if (existing) return;
    }
  }
  throw new Error('creator earning could not be committed after retries');
}
