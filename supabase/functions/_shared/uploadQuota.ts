// supabase/functions/_shared/uploadQuota.ts
//
// One authoritative server-side daily upload counter per media namespace. The
// client never writes quota state. A reservation is a Firestore commit that
// creates an idempotency claim and increments the counter atomically; a retry
// with the same claim returns the existing count without a second increment.
// A failed upload releases both the claim and the increment exactly once.

import {
  encodeFirestoreFields,
  firestoreCommitWrites,
  firestoreGetDoc,
  fullFirestoreDocResourceName,
  isFirestoreConflictError,
} from './firebaseAdminRest.ts';
import { GatewayHttpError } from './supabaseClient.ts';
import videoConfig from './videoConfig.cjs';

export interface UploadQuotaReservation {
  date: string;
  bucket: string;
  limit: number;
  count: number;
  claimId: string | null;
}

const SPARK_BUCKETS = new Set(['videos', 'sparks-media', 'post-videos', 'vibes-media']);

export function resolveDailyUploadLimit(userDoc: Record<string, unknown>, bucket = 'videos'): number {
  if (SPARK_BUCKETS.has(String(bucket))) return videoConfig.getDailyUploadLimit(userDoc);
  return videoConfig.getNonSparkUploadLimit(bucket);
}

function utcDate(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function quotaPathFor(uid: string, date: string, bucket: string): string {
  // Keep the legacy Spark path so existing counters and dashboards stay valid;
  // every other namespace gets its own counter and cannot exhaust Spark quota.
  return SPARK_BUCKETS.has(bucket)
    ? `daily_upload_counters/${uid}_${date}`
    : `daily_upload_counters/${uid}_${date}_${bucket.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40)}`;
}

async function claimIdFor(uid: string, date: string, bucket: string, claimKey: string): Promise<string> {
  const material = `${uid}|${date}|${bucket}|${claimKey}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
  const bytes = Array.from(new Uint8Array(digest));
  return `quota_${bytes.map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function readClaim(claimPath: string): Promise<Record<string, unknown> | null> {
  return firestoreGetDoc(claimPath, { useAdmin: true }).catch(() => null);
}

export async function reserveUploadQuota(
  uid: string,
  userDoc: Record<string, unknown>,
  { bucket = 'videos', claimKey = null }: { bucket?: string; claimKey?: string | null } = {},
): Promise<UploadQuotaReservation> {
  const cleanBucket = String(bucket || 'videos');
  const limit = resolveDailyUploadLimit(userDoc, cleanBucket);
  const date = utcDate();
  const quotaPath = quotaPathFor(uid, date, cleanBucket);
  const claimId = claimKey ? await claimIdFor(uid, date, cleanBucket, claimKey) : null;
  const claimPath = claimId ? `upload_quota_claims/${claimId}` : null;

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const [current, existingClaim] = await Promise.all([
      firestoreGetDoc(quotaPath, { useAdmin: true }).catch(() => null),
      claimPath ? readClaim(claimPath) : Promise.resolve(null),
    ]);
    if (existingClaim) {
      return {
        date: String(existingClaim.date || date),
        bucket: cleanBucket,
        limit: Number(existingClaim.limit) || limit,
        count: Number(existingClaim.count) || 0,
        claimId,
      };
    }
    const currentCount = Number(current?.count) || 0;
    if (currentCount >= limit) {
      throw new GatewayHttpError(429, 'functions/resource-exhausted', `Daily upload limit (${limit}) reached for ${cleanBucket}.`);
    }
    const nextCount = currentCount + 1;
    const now = new Date();
    const writes: Array<Record<string, unknown>> = [{
      update: {
        name: fullFirestoreDocResourceName(quotaPath),
        fields: encodeFirestoreFields({
          userId: uid,
          date,
          bucket: cleanBucket,
          count: nextCount,
          limit,
          updatedAt: now,
          expireAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
        }),
      },
      updateMask: { fieldPaths: ['userId', 'date', 'bucket', 'count', 'limit', 'updatedAt', 'expireAt'] },
      ...(current && typeof current.__updateTime === 'string'
        ? { currentDocument: { updateTime: current.__updateTime } }
        : { currentDocument: { exists: false } }),
    }];
    if (claimPath) {
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(claimPath),
          fields: encodeFirestoreFields({
            uid,
            date,
            bucket: cleanBucket,
            count: nextCount,
            limit,
            createdAt: now,
            expireAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
          }),
        },
        updateMask: { fieldPaths: ['uid', 'date', 'bucket', 'count', 'limit', 'createdAt', 'expireAt'] },
        currentDocument: { exists: false },
      });
    }
    try {
      await firestoreCommitWrites(writes);
      return { date, bucket: cleanBucket, limit, count: nextCount, claimId };
    } catch (err) {
      if (!isFirestoreConflictError(err) || attempt === 5) throw err;
    }
  }
  throw new GatewayHttpError(409, 'functions/aborted', 'Upload quota changed concurrently. Retry.');
}

export async function releaseUploadQuota(
  uid: string,
  date: string,
  { bucket = 'videos', claimId = null }: { bucket?: string; claimId?: string | null } = {},
): Promise<void> {
  const cleanBucket = String(bucket || 'videos');
  const quotaPath = quotaPathFor(uid, date, cleanBucket);
  const claimPath = claimId ? `upload_quota_claims/${claimId}` : null;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const [current, claim] = await Promise.all([
      firestoreGetDoc(quotaPath, { useAdmin: true }).catch(() => null),
      claimPath ? readClaim(claimPath) : Promise.resolve(null),
    ]);
    // A release without the claim is a duplicate release; never decrement twice.
    if (claimPath && !claim) return;
    if (!current) {
      if (claimPath) {
        await firestoreCommitWrites([{ delete: fullFirestoreDocResourceName(claimPath) }]).catch(() => null);
      }
      return;
    }
    const nextCount = Math.max(0, (Number(current.count) || 0) - 1);
    const writes: Array<Record<string, unknown>> = [{
      update: {
        name: fullFirestoreDocResourceName(quotaPath),
        fields: encodeFirestoreFields({ count: nextCount, updatedAt: new Date() }),
      },
      updateMask: { fieldPaths: ['count', 'updatedAt'] },
      ...(typeof current.__updateTime === 'string'
        ? { currentDocument: { updateTime: current.__updateTime } }
        : { currentDocument: { exists: true } }),
    }];
    if (claimPath) writes.push({ delete: fullFirestoreDocResourceName(claimPath) });
    try {
      await firestoreCommitWrites(writes);
      return;
    } catch (err) {
      if (!isFirestoreConflictError(err) || attempt === 3) throw err;
    }
  }
}
