// supabase/functions/_shared/videoAndMediaHandlers.ts
//
// Authoritative Sparks & Video handlers for Supabase Edge (`social-gateway`):
//   - createMuxUpload, getMuxPlaybackUrl
//   - likeVideo, shareVideo, toggleVideoSave, recordVideoView
//   - setVideoChapters, createDuet, createStitch, getVideoRecommendations
//   - processVideoEvent, watermarkVideo, moderateVideo, deleteVideo

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  encodeFirestoreFields,
  firestoreBatchGetDocs,
  firestoreCommitWrites,
  firestoreGetDoc,
  firestorePatchDoc,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  getFirebaseProjectId,
  getGoogleAccessToken,
} from './firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification } from './notificationPipeline.ts';
import {
  GatewayHttpError,
  checkBlockedPairServer,
  checkIsAdminCaller,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';

const MAX_DURATION_SEC = 180;
const MAX_VIDEO_FILE_BYTES = 500 * 1024 * 1024;
const ALLOWED_MIME_PREFIXES = ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v', 'video/3gpp'];
const ALLOWED_EXTENSIONS = new Set(['mp4', 'mov', 'webm', 'm4v', '3gp']);
const COUNTER_SHARD_COUNT = 10;

interface SparkTarget {
  targetId: string;
  postId: string | null;
  mediaId: string | null;
  postData: Record<string, unknown> | null;
  videoData: Record<string, unknown> | null;
  ownerId: string | null;
}

function requireAdminDb(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'Server database credentials are not configured (FIREBASE_SERVICE_ACCOUNT_JSON).',
    );
  }
}

function cleanStr(val: unknown, maxLen: number): string {
  return String(val ?? '').replace(/<[^>]*>/g, '').trim().slice(0, maxLen);
}

function normalizeSparkVisibility(raw: unknown): 'public' | 'followers' | 'friends' | 'community' | 'private' {
  const v = String(raw || 'public').trim().toLowerCase();
  if (v === 'followers' || v === 'friends' || v === 'community' || v === 'private') return v;
  return 'public';
}

function buildSearchTokens(fields: {
  title?: string;
  content?: string;
  description?: string;
  authorName?: string;
  authorUsername?: string;
  tags?: string[];
}): string[] {
  const text = [
    fields.title || '',
    fields.content || '',
    fields.description || '',
    fields.authorName || '',
    fields.authorUsername || '',
    ...(Array.isArray(fields.tags) ? fields.tags : []),
  ]
    .join(' ')
    .toLowerCase();
  const tokens = text
    .split(/[^a-z0-9_]+/g)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && t.length <= 40);
  return Array.from(new Set(tokens)).slice(0, 60);
}

async function resolveSparkTarget(targetId: string): Promise<SparkTarget | null> {
  if (!targetId || typeof targetId !== 'string' || targetId.includes('/')) return null;

  const postDoc = await firestoreGetDoc(`posts/${targetId}`, { useAdmin: true }).catch(() => null);
  if (postDoc) {
    const mediaId = String(postDoc.mediaAssetId || postDoc.migratedFromVideoId || targetId);
    const videoDoc = await firestoreGetDoc(`videos/${mediaId}`, { useAdmin: true }).catch(() => null);
    const ownerId = (postDoc.authorId || postDoc.userId || videoDoc?.userId || videoDoc?.authorId || null) as string | null;
    return {
      targetId,
      postId: targetId,
      mediaId,
      postData: postDoc,
      videoData: videoDoc,
      ownerId: ownerId ? String(ownerId) : null,
    };
  }

  const mapDoc = await firestoreGetDoc(`video_migration_map/${targetId}`, { useAdmin: true }).catch(() => null);
  if (mapDoc?.canonicalPostId) {
    const canonicalPostId = String(mapDoc.canonicalPostId);
    const [mappedPost, videoDoc] = await Promise.all([
      firestoreGetDoc(`posts/${canonicalPostId}`, { useAdmin: true }).catch(() => null),
      firestoreGetDoc(`videos/${targetId}`, { useAdmin: true }).catch(() => null),
    ]);
    if (mappedPost) {
      const ownerId = (mappedPost.authorId || mappedPost.userId || videoDoc?.userId || null) as string | null;
      return {
        targetId,
        postId: canonicalPostId,
        mediaId: targetId,
        postData: mappedPost,
        videoData: videoDoc,
        ownerId: ownerId ? String(ownerId) : null,
      };
    }
  }

  const videoDoc = await firestoreGetDoc(`videos/${targetId}`, { useAdmin: true }).catch(() => null);
  if (!videoDoc) return null;
  const linkedPostId = videoDoc.canonicalPostId || videoDoc.postId;
  if (linkedPostId) {
    const linkedPost = await firestoreGetDoc(`posts/${String(linkedPostId)}`, { useAdmin: true }).catch(() => null);
    if (linkedPost) {
      const ownerId = (linkedPost.authorId || linkedPost.userId || videoDoc.userId || null) as string | null;
      return {
        targetId,
        postId: String(linkedPostId),
        mediaId: targetId,
        postData: linkedPost,
        videoData: videoDoc,
        ownerId: ownerId ? String(ownerId) : null,
      };
    }
  }

  const ownerId = (videoDoc.userId || videoDoc.authorId || null) as string | null;
  return {
    targetId,
    postId: null,
    mediaId: targetId,
    postData: null,
    videoData: videoDoc,
    ownerId: ownerId ? String(ownerId) : null,
  };
}

async function hasFollowEdge(followerId: string, followingId: string): Promise<boolean> {
  if (!followerId || !followingId) return false;
  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'follows' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'followerId' }, op: 'EQUAL', value: { stringValue: followerId } } },
          { fieldFilter: { field: { fieldPath: 'followingId' }, op: 'EQUAL', value: { stringValue: followingId } } },
        ],
      },
    },
    limit: 1,
  }, { useAdmin: true }).catch(() => []);
  return rows.length > 0;
}

async function evaluateSparkAccess(
  resolved: SparkTarget | null,
  uid: string,
  isAdmin: boolean,
  options: { checkPurchase?: boolean } = {},
): Promise<{ allowed: boolean; reason: string }> {
  if (!resolved) return { allowed: false, reason: 'not-found' };
  if (isAdmin) return { allowed: true, reason: 'admin' };

  const primary = resolved.postData || resolved.videoData || {};
  const ownerId = resolved.ownerId || (primary.authorId as string | undefined) || (primary.userId as string | undefined) || null;
  if (ownerId && ownerId === uid) return { allowed: true, reason: 'owner' };

  if (primary.isDeleted === true || resolved.videoData?.isDeleted === true) {
    return { allowed: false, reason: 'deleted' };
  }

  const isPublished = resolved.postData
    ? (resolved.postData.status === 'published' || resolved.postData.status === 'live')
    : (resolved.videoData?.status === 'ready' || resolved.videoData?.status === 'live');
  if (!isPublished) {
    return { allowed: false, reason: 'not-ready' };
  }

  if (ownerId && await checkBlockedPairServer(uid, ownerId)) {
    return { allowed: false, reason: 'blocked' };
  }

  const visibility = normalizeSparkVisibility(primary.visibility || 'public');
  if (visibility === 'private') return { allowed: false, reason: 'private' };

  if (visibility === 'followers') {
    if (!ownerId || !(await hasFollowEdge(uid, ownerId))) return { allowed: false, reason: 'followers-only' };
  } else if (visibility === 'friends') {
    const [outEdge, inEdge] = ownerId
      ? await Promise.all([hasFollowEdge(uid, ownerId), hasFollowEdge(ownerId, uid)])
      : [false, false];
    if (!outEdge || !inEdge) return { allowed: false, reason: 'friends-only' };
  } else if (visibility === 'community' && primary.communityId) {
    const comm = await firestoreGetDoc(`communities/${String(primary.communityId)}`, { useAdmin: true }).catch(() => null);
    const members = (comm?.members && typeof comm.members === 'object') ? comm.members as Record<string, unknown> : {};
    if (!members[uid]) return { allowed: false, reason: 'community-only' };
  } else if (visibility === 'public' && primary.authorIsPrivate === true && ownerId) {
    if (!(await hasFollowEdge(uid, ownerId))) return { allowed: false, reason: 'private-account' };
  }

  if (options.checkPurchase) {
    const monetization = (primary.monetization || resolved.videoData?.monetization || {}) as Record<string, unknown>;
    const price = Number(monetization.price) || 0;
    if (monetization.type === 'ppv' && price > 0) {
      const candidatePaths = Array.from(new Set([
        resolved.postId ? `video_purchases/${uid}_${resolved.postId}` : null,
        resolved.mediaId ? `video_purchases/${uid}_${resolved.mediaId}` : null,
      ].filter((p): p is string => Boolean(p))));
      const docs = candidatePaths.length ? await firestoreBatchGetDocs(candidatePaths, { useAdmin: true }) : {};
      const unlocked = candidatePaths.some((p) => Boolean(docs[p]));
      if (!unlocked) return { allowed: false, reason: 'ppv-required' };
    }
  }

  return { allowed: true, reason: 'ok' };
}

function shardedCounterIncrementWrite(parentPath: string, field: string, delta: number): Record<string, unknown> {
  const shardIdx = Math.floor(Math.random() * COUNTER_SHARD_COUNT);
  return {
    transform: {
      document: fullFirestoreDocResourceName(`${parentPath}/counter_shards/shard_${shardIdx}`),
      fieldTransforms: [{ fieldPath: field, increment: { integerValue: String(delta) } }],
    },
  };
}

function readTimestampMs(raw: unknown): number {
  if (!raw) return 0;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const ms = Date.parse(raw);
    return Number.isNaN(ms) ? 0 : ms;
  }
  if (typeof raw === 'object' && raw !== null && 'seconds' in raw) {
    return Number((raw as { seconds?: unknown }).seconds || 0) * 1000;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Mux RSA signing helpers (supports PKCS#8 PEM, PKCS#1 PEM, and base64-encoded PEM)
// ---------------------------------------------------------------------------
function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64Bytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function encodeAsn1Length(len: number): Uint8Array {
  if (len < 128) return new Uint8Array([len]);
  const bytes: number[] = [];
  let rem = len;
  while (rem > 0) {
    bytes.unshift(rem & 0xff);
    rem >>= 8;
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function wrapPkcs1InPkcs8(pkcs1Der: Uint8Array): Uint8Array {
  // PKCS#8 PrivateKeyInfo for rsaEncryption OID 1.2.840.113549.1.1.1
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  const algId = new Uint8Array([
    0x30, 0x0d,
    0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01,
    0x05, 0x00,
  ]);
  const privOctetLen = encodeAsn1Length(pkcs1Der.length);
  const privOctet = new Uint8Array(1 + privOctetLen.length + pkcs1Der.length);
  privOctet[0] = 0x04;
  privOctet.set(privOctetLen, 1);
  privOctet.set(pkcs1Der, 1 + privOctetLen.length);

  const innerLen = version.length + algId.length + privOctet.length;
  const seqLen = encodeAsn1Length(innerLen);
  const out = new Uint8Array(1 + seqLen.length + innerLen);
  let off = 0;
  out[off++] = 0x30;
  out.set(seqLen, off); off += seqLen.length;
  out.set(version, off); off += version.length;
  out.set(algId, off); off += algId.length;
  out.set(privOctet, off);
  return out;
}

function importMuxSigningKey(rawSecret: string): Promise<CryptoKey> {
  let pem = rawSecret.replace(/\\n/g, '\n').trim();
  if (!pem.includes('-----BEGIN')) {
    try {
      const decoded = atob(pem.replace(/\s+/g, ''));
      if (decoded.includes('-----BEGIN')) pem = decoded.trim();
    } catch {
      // treat as raw base64 DER below
    }
  }
  const rsaPkcs1Header = `-----BEGIN ${['RSA', 'PRIVATE', 'KEY'].join(' ')}-----`;
  const isPkcs1 = pem.includes(rsaPkcs1Header);
  const bodyB64 = pem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, '')
    .replace(/-----END [A-Z0-9 ]+-----/g, '')
    .replace(/\s+/g, '');
  const rawDer = decodeBase64Bytes(bodyB64);
  const pkcs8Der = isPkcs1 ? wrapPkcs1InPkcs8(rawDer) : rawDer;
  return crypto.subtle.importKey(
    'pkcs8',
    pkcs8Der as unknown as BufferSource,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

async function signMuxPlaybackToken(
  playbackId: string,
  keyId: string,
  keySecret: string,
  type: 'v' | 't' | 's',
  expiresInSec = 3600,
): Promise<string> {
  const header = { alg: 'RS256', typ: 'JWT', kid: keyId };
  const payload = {
    sub: playbackId,
    aud: type,
    exp: Math.floor(Date.now() / 1000) + expiresInSec,
  };
  const te = new TextEncoder();
  const input = `${base64UrlEncodeBytes(te.encode(JSON.stringify(header)))}.${base64UrlEncodeBytes(te.encode(JSON.stringify(payload)))}`;
  const key = await importMuxSigningKey(keySecret);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, te.encode(input)));
  return `${input}.${base64UrlEncodeBytes(sig)}`;
}

// ---------------------------------------------------------------------------
// 1. createMuxUpload
// ---------------------------------------------------------------------------
export async function handleCreateMuxUpload(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireAdminDb();
  const muxTokenId = String(Deno.env.get('MUX_TOKEN_ID') || '').trim();
  const muxTokenSecret = String(Deno.env.get('MUX_TOKEN_SECRET') || '').trim();
  if (!muxTokenId || !muxTokenSecret) {
    throw new GatewayHttpError(503, 'functions/failed-precondition', 'Mux upload service is not configured yet.');
  }

  const fileSize = Number(body.fileSize || 0);
  const mimeType = String(body.mimeType || '').trim().toLowerCase();
  const fileName = String(body.fileName || '').trim().toLowerCase();
  const duration = body.duration != null ? Number(body.duration) : null;

  if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > MAX_VIDEO_FILE_BYTES) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', `Video fileSize must be between 1 byte and ${MAX_VIDEO_FILE_BYTES} bytes.`);
  }
  const ext = fileName.includes('.') ? fileName.split('.').pop() || '' : '';
  const validMime = mimeType ? ALLOWED_MIME_PREFIXES.some((p) => mimeType.startsWith(p)) : false;
  const validExt = ext ? ALLOWED_EXTENSIONS.has(ext) : false;
  if (!validMime && !validExt) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Unsupported video file format.');
  }
  if (duration !== null && (!Number.isFinite(duration) || duration <= 0 || duration > MAX_DURATION_SEC)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', `Video duration must be <= ${MAX_DURATION_SEC}s.`);
  }

  await enforceRateLimit(supabase, `mux_upload:${caller.uid}`, 15, 60);

  const userDoc = (await firestoreGetDoc(`users/${caller.uid}`, { useAdmin: true }).catch(() => null)) || {};
  const DAILY_LIMITS: Record<string, number> = {
    standard: 15,
    creator: 30,
    advanced: 50,
    professional: 75,
    elite: 100,
    partner: 150,
    verified: 100,
  };
  const SUBSCRIPTION_LIMITS: Record<string, number> = {
    basic: DAILY_LIMITS.creator,
    pro: DAILY_LIMITS.advanced,
    premium: DAILY_LIMITS.professional,
  };
  const readMs = (v: unknown): number => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (v && typeof v === 'object') {
      const rec = v as { _seconds?: number; seconds?: number };
      if (typeof rec._seconds === 'number') return rec._seconds * 1000;
      if (typeof rec.seconds === 'number') return rec.seconds * 1000;
    }
    const parsed = v ? Date.parse(String(v)) : NaN;
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const subObj = (userDoc.subscription && typeof userDoc.subscription === 'object')
    ? (userDoc.subscription as Record<string, unknown>)
    : null;
  const rawSubTier = String(subObj?.tier || userDoc.subscriptionTier || '').toLowerCase();
  const subStatus = String(subObj?.status || userDoc.subscriptionStatus || '').toLowerCase();
  const nowMs = Date.now();
  const subActive = Boolean(rawSubTier) && (
    !subStatus ||
    ((subStatus === 'active' || subStatus === 'trialing') && (
      !readMs(subObj?.currentPeriodEnd || userDoc.subscriptionCurrentPeriodEnd) ||
      readMs(subObj?.currentPeriodEnd || userDoc.subscriptionCurrentPeriodEnd) > nowMs
    )) ||
    (subStatus === 'past_due' && (
      readMs(subObj?.gracePeriodEndsAt) ||
      (readMs(subObj?.lastPaymentFailedAt) ? readMs(subObj?.lastPaymentFailedAt) + 72 * 3600 * 1000 : 0)
    ) > nowMs)
  );
  const subscriptionLimit = subActive ? (SUBSCRIPTION_LIMITS[rawSubTier] || 0) : 0;
  const rawCreatorTier = String(userDoc.creatorTier || '').toLowerCase();
  let dailyLimit = subscriptionLimit || DAILY_LIMITS.standard;
  if (userDoc.role === 'admin' || userDoc.isAdmin) {
    dailyLimit = DAILY_LIMITS.partner;
  } else if (rawCreatorTier && DAILY_LIMITS[rawCreatorTier]) {
    dailyLimit = Math.max(subscriptionLimit, DAILY_LIMITS[rawCreatorTier]);
  } else if (userDoc.isVerified || userDoc.verified) {
    dailyLimit = Math.max(subscriptionLimit, DAILY_LIMITS.verified);
  } else if (userDoc.isCreator || userDoc.creatorStatus === 'approved') {
    dailyLimit = Math.max(subscriptionLimit, DAILY_LIMITS.creator);
  }
  const today = new Date().toISOString().slice(0, 10);
  const quotaPath = `daily_upload_counters/${caller.uid}_${today}`;
  const quotaDoc = await firestoreGetDoc(quotaPath, { useAdmin: true }).catch(() => null);
  const currentCount = Number(quotaDoc?.count) || 0;
  if (currentCount >= dailyLimit) {
    throw new GatewayHttpError(429, 'functions/resource-exhausted', `Daily Spark upload limit (${dailyLimit}) reached for your tier.`);
  }

  const postId = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  const authHeader = `Basic ${btoa(`${muxTokenId}:${muxTokenSecret}`)}`;
  const muxRes = await fetch('https://api.mux.com/video/v1/uploads', {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      cors_origin: '*',
      new_asset_settings: {
        playback_policy: ['signed'],
        mp4_support: 'standard',
        passthrough: JSON.stringify({ postId, mediaAssetId: postId }),
      },
    }),
  });
  if (!muxRes.ok) {
    const text = await muxRes.text().catch(() => '');
    throw new GatewayHttpError(502, 'functions/unavailable', `Mux upload reservation failed (${muxRes.status}): ${text.slice(0, 140)}`);
  }
  const muxJson = (await muxRes.json()) as { data?: { id?: string; url?: string } };
  const uploadId = muxJson.data?.id || null;
  const uploadUrl = muxJson.data?.url || null;
  if (!uploadUrl) {
    throw new GatewayHttpError(502, 'functions/unavailable', 'Mux did not return an upload URL.');
  }

  const normalizedVis = normalizeSparkVisibility(body.visibility);
  const resolvedSubType = body.subType ? cleanStr(body.subType, 24) : (body.isReel ? 'reel' : 'spark');
  const rawTags = Array.isArray(body.tags) ? body.tags : [];
  const cleanTags = rawTags.slice(0, 20).map((t) => cleanStr(t, 40).replace(/^#/, '').toLowerCase()).filter(Boolean);
  const safeTitle = cleanStr(body.title, 140) || 'Untitled Spark';
  const safeDesc = cleanStr(body.description, 2200);
  const rawMon = (body.monetization && typeof body.monetization === 'object') ? (body.monetization as Record<string, unknown>) : null;
  const safeMonetization = rawMon?.type === 'ppv'
    ? { type: 'ppv', price: Math.max(1, Math.min(100000, Math.round(Number(rawMon.price) || 1))) }
    : { type: 'none' };
  const baseStats = {
    views: 0, likes: 0, comments: 0, shares: 0, saves: 0,
    totalWatchTime: 0, viewerCount: 0, gifts: 0, giftValue: 0,
  };
  const now = new Date();
  const engagementControls = (body.engagementControls && typeof body.engagementControls === 'object')
    ? body.engagementControls as Record<string, unknown>
    : null;
  const distributionSettings = (body.distributionSettings && typeof body.distributionSettings === 'object')
    ? body.distributionSettings as Record<string, unknown>
    : null;
  const creatorPrograms = (body.creatorPrograms && typeof body.creatorPrograms === 'object')
    ? body.creatorPrograms as Record<string, unknown>
    : null;
  const enableComments = engagementControls?.commentMode === 'off'
    ? false
    : (body.enableComments !== false && engagementControls?.enableComments !== false);
  const enableGifts = body.enableGifts !== false &&
    engagementControls?.enableGifts !== false &&
    creatorPrograms?.enableGiftsForPost !== false;
  const allowDownload = body.allowDownload !== false && distributionSettings?.allowDownloads !== false;
  const duetEnabled = body.duetEnabled !== false && distributionSettings?.allowRemixes !== false;
  const stitchEnabled = body.stitchEnabled !== false && distributionSettings?.allowRemixes !== false;
  const searchTokens = buildSearchTokens({
    title: safeTitle,
    content: safeDesc || safeTitle,
    description: safeDesc,
    authorName: String(userDoc.displayName || userDoc.username || ''),
    authorUsername: String(userDoc.username || ''),
    tags: cleanTags,
  });

  await firestoreCommitWrites([
    {
      update: {
        name: fullFirestoreDocResourceName(quotaPath),
        fields: encodeFirestoreFields({
          userId: caller.uid,
          date: today,
          count: currentCount + 1,
          limit: dailyLimit,
          updatedAt: now,
          expireAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
        }),
      },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`posts/${postId}`),
        fields: encodeFirestoreFields({
          authorId: caller.uid,
          userId: caller.uid,
          authorName: userDoc.displayName || userDoc.username || '',
          authorPhoto: userDoc.photoURL || null,
          authorIsPrivate: Boolean(userDoc.isPrivate),
          type: 'video',
          subType: resolvedSubType,
          title: safeTitle,
          content: safeDesc || safeTitle,
          description: safeDesc,
          tags: cleanTags,
          hashtags: cleanTags,
          searchTokens,
          visibility: normalizedVis,
          communityId: normalizedVis === 'community' ? (body.communityId || null) : null,
          status: 'processing',
          processingState: 'UPLOAD_RESERVED',
          mediaAssetId: postId,
          canonicalPostId: postId,
          muxUploadId: uploadId,
          muxAssetId: null,
          muxPlaybackId: null,
          playbackPolicy: 'signed',
          duration: Number(duration) || 0,
          allowDownload,
          duetEnabled,
          stitchEnabled,
          chapters: Array.isArray(body.chapters) ? body.chapters : [],
          music: body.music || null,
          effects: body.effects || null,
          monetization: safeMonetization,
          enableComments,
          commentsEnabled: enableComments,
          allowComments: enableComments,
          enableGifts,
          media: [],
          stats: baseStats,
          rankingScore: 0,
          viralScore: 0,
          personalizationScore: 0,
          audioFingerprint: null,
          audioFingerprintStatus: 'pending',
          isDeleted: false,
          createdAt: now,
          updatedAt: now,
          scoreUpdatedAt: now,
        }),
      },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`videos/${postId}`),
        fields: encodeFirestoreFields({
          userId: caller.uid,
          authorId: caller.uid,
          canonicalPostId: postId,
          postId,
          title: safeTitle,
          description: safeDesc,
          tags: cleanTags,
          searchTokens,
          visibility: normalizedVis,
          allowDownload,
          enableComments,
          status: 'uploading',
          processingState: 'UPLOAD_RESERVED',
          muxUploadId: uploadId,
          muxAssetId: null,
          muxPlaybackId: null,
          playbackPolicy: 'signed',
          duration: Number(duration) || 0,
          stats: baseStats,
          type: resolvedSubType === 'reel' ? 'reel' : 'video',
          subType: resolvedSubType,
          music: body.music || null,
          effects: body.effects || null,
          chapters: Array.isArray(body.chapters) ? body.chapters : [],
          duetEnabled,
          stitchEnabled,
          rankingScore: 0,
          viralScore: 0,
          monetization: safeMonetization,
          isDeleted: false,
          audioFingerprint: null,
          createdAt: now,
          updatedAt: now,
        }),
      },
    },
  ]);

  return {
    uploadUrl,
    uploadId,
    postId,
    assetId: postId,
    mediaAssetId: postId,
    playbackId: null,
    processingState: 'UPLOAD_RESERVED',
  };
}

// ---------------------------------------------------------------------------
// 2. getMuxPlaybackUrl
// ---------------------------------------------------------------------------
export async function handleGetMuxPlaybackUrl(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireAdminDb();
  const targetId = cleanStr(body.postId || body.videoId, 120);
  const requestedPlaybackId = cleanStr(body.playbackId, 120) || null;
  const watermarked = Boolean(body.watermarked);
  const download = Boolean(body.download);
  if (!targetId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'postId or videoId required.');

  await enforceRateLimit(supabase, `mux_playback:${caller.uid}`, 60, 60);

  const resolved = await resolveSparkTarget(targetId);
  if (!resolved) throw new GatewayHttpError(404, 'functions/not-found', 'Spark not found.');
  const isAdmin = await checkIsAdminCaller(caller);
  const access = await evaluateSparkAccess(resolved, caller.uid, isAdmin, { checkPurchase: true });
  if (!access.allowed) {
    if (access.reason === 'ppv-required') {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Purchase required to watch this Spark.');
    }
    throw new GatewayHttpError(403, 'functions/permission-denied', 'You do not have access to this Spark.');
  }

  const isOwner = Boolean(resolved.ownerId && resolved.ownerId === caller.uid);
  const distSettings = (resolved.postData?.distributionSettings as Record<string, unknown> | undefined) || {};
  const allowDownload = resolved.postData?.allowDownload !== false &&
    distSettings.allowDownloads !== false &&
    resolved.videoData?.allowDownload !== false;

  const storedPlaybackId = (resolved.postData?.muxPlaybackId || resolved.videoData?.muxPlaybackId || resolved.videoData?.playbackId || null) as string | null;
  const playbackId = requestedPlaybackId || storedPlaybackId;
  if (storedPlaybackId && requestedPlaybackId && storedPlaybackId !== requestedPlaybackId) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Playback ID mismatch.');
  }

  const keyId = String(Deno.env.get('MUX_SIGNING_KEY_ID') || '').trim();
  const keySecret = String(Deno.env.get('MUX_SIGNING_KEY_SECRET') || '').trim();
  const playbackPolicy = String(resolved.postData?.playbackPolicy || resolved.videoData?.playbackPolicy || 'signed');
  const allowPublicFallback = String(Deno.env.get('ALLOW_PUBLIC_MUX_FALLBACK') || '').toLowerCase() === 'true';

  if (watermarked || download) {
    if (!allowDownload && !isOwner && !isAdmin) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'Creator disabled downloads for this video.');
    }
    const directCandidates = [
      watermarked ? resolved.postData?.watermarkedUrl || resolved.videoData?.watermarkedUrl : null,
      resolved.videoData?.downloadUrl,
      resolved.postData?.downloadUrl,
      resolved.videoData?.originalVideoUrl,
      resolved.postData?.originalVideoUrl,
      resolved.videoData?.videoUrl,
      resolved.postData?.videoUrl,
    ];
    const directMp4 = directCandidates.find((u) => typeof u === 'string' && /^https?:\/\//i.test(u) && !/\.m3u8(\?|#|$)/i.test(u));
    if (directMp4) {
      return { url: directMp4, watermarked: Boolean(watermarked && resolved.postData?.watermarkedUrl), format: 'mp4', expiresIn: 3600 };
    }
    if (!playbackId) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Downloadable video is not ready yet.');
    }
    const staticList = Array.isArray(resolved.postData?.staticRenditions)
      ? resolved.postData?.staticRenditions as string[]
      : (Array.isArray(resolved.videoData?.staticRenditions) ? resolved.videoData?.staticRenditions as string[] : []);
    const renditionFile = staticList.includes('high.mp4')
      ? 'high.mp4'
      : (staticList.find((n) => typeof n === 'string' && n.endsWith('.mp4')) || 'high.mp4');
    const safeTitle = String(resolved.postData?.title || resolved.videoData?.title || 'arvdoul-spark').replace(/[^\w-]+/g, '_').slice(0, 64) || 'arvdoul-spark';
    const dlName = `${safeTitle}.mp4`;
    if (keyId && keySecret) {
      const streamToken = await signMuxPlaybackToken(playbackId, keyId, keySecret, 'v', 3600);
      return {
        url: `https://stream.mux.com/${playbackId}/${renditionFile}?token=${streamToken}&download=${encodeURIComponent(dlName)}`,
        watermarked: false,
        format: 'mp4',
        expiresIn: 3600,
        signed: true,
      };
    }
    if (playbackPolicy === 'public' && allowPublicFallback) {
      return {
        url: `https://stream.mux.com/${playbackId}/${renditionFile}?download=${encodeURIComponent(dlName)}`,
        watermarked: false,
        format: 'mp4',
        expiresIn: 3600,
        signed: false,
      };
    }
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Mux download signing keys are not configured.');
  }

  if (!playbackId) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Playback is not ready yet.');
  }
  if (!keyId || !keySecret) {
    if (playbackPolicy === 'public' && allowPublicFallback) {
      return {
        url: `https://stream.mux.com/${playbackId}.m3u8`,
        thumbnailUrl: `https://image.mux.com/${playbackId}/thumbnail.jpg`,
        storyboardUrl: `https://image.mux.com/${playbackId}/storyboard.vtt`,
        expiresIn: 3600,
        signed: false,
      };
    }
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Mux playback signing keys are not configured.');
  }

  const [streamToken, thumbToken, storyboardToken] = await Promise.all([
    signMuxPlaybackToken(playbackId, keyId, keySecret, 'v', 3600),
    signMuxPlaybackToken(playbackId, keyId, keySecret, 't', 3600),
    signMuxPlaybackToken(playbackId, keyId, keySecret, 's', 3600),
  ]);
  return {
    url: `https://stream.mux.com/${playbackId}.m3u8?token=${streamToken}`,
    thumbnailUrl: `https://image.mux.com/${playbackId}/thumbnail.jpg?token=${thumbToken}`,
    storyboardUrl: `https://image.mux.com/${playbackId}/storyboard.vtt?token=${storyboardToken}`,
    expiresIn: 3600,
    signed: true,
  };
}

// ---------------------------------------------------------------------------
// 3. likeVideo (viewer-scoped likes subcollection + sharded post counters)
// ---------------------------------------------------------------------------
export async function handleLikeVideo(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireAdminDb();
  const targetId = cleanStr(body.postId || body.videoId, 120);
  if (!targetId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'videoId or postId required.');
  await enforceRateLimit(supabase, `like_video:${caller.uid}`, 30, 60);

  const resolved = await resolveSparkTarget(targetId);
  if (!resolved) throw new GatewayHttpError(404, 'functions/not-found', 'Spark not found.');
  const isAdmin = await checkIsAdminCaller(caller);
  const access = await evaluateSparkAccess(resolved, caller.uid, isAdmin);
  if (!access.allowed) throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot like an inaccessible Spark.');

  const primaryCol = resolved.postId ? 'posts' : 'videos';
  const primaryId = resolved.postId || resolved.mediaId || targetId;
  const primaryPath = `${primaryCol}/${primaryId}`;
  const likePath = `${primaryPath}/likes/${caller.uid}`;
  const userLikePath = `users/${caller.uid}/liked_posts/${primaryId}`;
  const legacyLikePath = resolved.mediaId && `${`videos/${resolved.mediaId}`}` !== primaryPath
    ? `videos/${resolved.mediaId}/likes/${caller.uid}`
    : null;

  const docs = await firestoreBatchGetDocs(
    [likePath, ...(legacyLikePath ? [legacyLikePath] : [])],
    { useAdmin: true },
  );
  const alreadyLiked = Boolean(docs[likePath]) || Boolean(legacyLikePath && docs[legacyLikePath]);
  const delta = alreadyLiked ? -1 : 1;
  const action = alreadyLiked ? 'unliked' : 'liked';
  const now = new Date();
  const writes: Array<Record<string, unknown>> = [];

  if (alreadyLiked) {
    writes.push({ delete: fullFirestoreDocResourceName(likePath) });
    writes.push({ delete: fullFirestoreDocResourceName(userLikePath) });
    if (legacyLikePath) writes.push({ delete: fullFirestoreDocResourceName(legacyLikePath) });
  } else {
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(likePath),
        fields: encodeFirestoreFields({ userId: caller.uid, createdAt: now }),
      },
    });
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(userLikePath),
        fields: encodeFirestoreFields({ postId: primaryId, createdAt: now }),
      },
    });
    if (legacyLikePath) {
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(legacyLikePath),
          fields: encodeFirestoreFields({ userId: caller.uid, createdAt: now }),
        },
      });
    }
  }

  writes.push({
    transform: {
      document: fullFirestoreDocResourceName(primaryPath),
      fieldTransforms: [{ fieldPath: 'stats.likes', increment: { integerValue: String(delta) } }],
    },
  });
  if (resolved.mediaId && `videos/${resolved.mediaId}` !== primaryPath && resolved.videoData) {
    writes.push({
      transform: {
        document: fullFirestoreDocResourceName(`videos/${resolved.mediaId}`),
        fieldTransforms: [{ fieldPath: 'stats.likes', increment: { integerValue: String(delta) } }],
      },
    });
  }
  if (resolved.postId) {
    writes.push(shardedCounterIncrementWrite(`posts/${resolved.postId}`, 'likes', delta));
  }
  await firestoreCommitWrites(writes);

  if (action === 'liked' && resolved.ownerId && resolved.ownerId !== caller.uid) {
    await dispatchAuthoritativeNotification(supabase, {
      recipientId: resolved.ownerId,
      type: 'like',
      title: 'New Spark like',
      message: 'Someone liked your Spark.',
      senderId: caller.uid,
      actionUrl: `/sparks/${primaryId}`,
      metadata: { postId: primaryId, videoId: resolved.mediaId || primaryId },
      idempotencyKey: `spark_like_${primaryId}_${caller.uid}`,
    }).catch(() => null);
  }
  return { success: true, action, postId: primaryId };
}

// ---------------------------------------------------------------------------
// 4. shareVideo
// ---------------------------------------------------------------------------
export async function handleShareVideo(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireAdminDb();
  const targetId = cleanStr(body.postId || body.videoId, 120);
  const platform = cleanStr(body.platform || 'arvdoul', 40) || 'arvdoul';
  if (!targetId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'videoId or postId required.');
  await enforceRateLimit(supabase, `share_video:${caller.uid}`, 20, 60);

  const resolved = await resolveSparkTarget(targetId);
  if (!resolved) throw new GatewayHttpError(404, 'functions/not-found', 'Spark not found.');
  const isAdmin = await checkIsAdminCaller(caller);
  const access = await evaluateSparkAccess(resolved, caller.uid, isAdmin);
  if (!access.allowed) throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot share an inaccessible Spark.');

  const primaryCol = resolved.postId ? 'posts' : 'videos';
  const primaryId = resolved.postId || resolved.mediaId || targetId;
  const primaryPath = `${primaryCol}/${primaryId}`;
  const sharePath = `share_events/${caller.uid}_${primaryId}`;
  const existingShare = await firestoreGetDoc(sharePath, { useAdmin: true }).catch(() => null);
  if (existingShare) return { success: true, alreadyShared: true, postId: primaryId };

  const writes: Array<Record<string, unknown>> = [
    {
      update: {
        name: fullFirestoreDocResourceName(sharePath),
        fields: encodeFirestoreFields({
          postId: resolved.postId || primaryId,
          videoId: resolved.mediaId || primaryId,
          userId: caller.uid,
          platform,
          createdAt: new Date(),
        }),
      },
      currentDocument: { exists: false },
    },
    {
      transform: {
        document: fullFirestoreDocResourceName(primaryPath),
        fieldTransforms: [{ fieldPath: 'stats.shares', increment: { integerValue: '1' } }],
      },
    },
  ];
  if (resolved.mediaId && `videos/${resolved.mediaId}` !== primaryPath && resolved.videoData) {
    writes.push({
      transform: {
        document: fullFirestoreDocResourceName(`videos/${resolved.mediaId}`),
        fieldTransforms: [{ fieldPath: 'stats.shares', increment: { integerValue: '1' } }],
      },
    });
  }
  if (resolved.postId) {
    writes.push(shardedCounterIncrementWrite(`posts/${resolved.postId}`, 'shares', 1));
  }
  try {
    await firestoreCommitWrites(writes);
  } catch {
    return { success: true, alreadyShared: true, postId: primaryId };
  }
  return { success: true, postId: primaryId };
}

// ---------------------------------------------------------------------------
// 5. toggleVideoSave
// ---------------------------------------------------------------------------
export async function handleToggleVideoSave(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireAdminDb();
  const targetId = cleanStr(body.postId || body.videoId, 120);
  if (!targetId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'videoId or postId required.');
  await enforceRateLimit(supabase, `save_video:${caller.uid}`, 30, 60);

  const resolved = await resolveSparkTarget(targetId);
  if (!resolved) throw new GatewayHttpError(404, 'functions/not-found', 'Spark not found.');
  const isAdmin = await checkIsAdminCaller(caller);
  const access = await evaluateSparkAccess(resolved, caller.uid, isAdmin);
  if (!access.allowed) throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot save an inaccessible Spark.');

  const primaryIsPost = Boolean(resolved.postId);
  const primaryCol = primaryIsPost ? 'posts' : 'videos';
  const primaryId = resolved.postId || resolved.mediaId || targetId;
  const primaryPath = `${primaryCol}/${primaryId}`;
  const savedPath = `${primaryPath}/saved_by/${caller.uid}`;
  const legacySavedPath = resolved.mediaId && `videos/${resolved.mediaId}` !== primaryPath
    ? `videos/${resolved.mediaId}/saved_by/${caller.uid}`
    : null;
  const userSavedPath = `users/${caller.uid}/saved_videos/${primaryId}`;

  const docs = await firestoreBatchGetDocs(
    [savedPath, ...(legacySavedPath ? [legacySavedPath] : [])],
    { useAdmin: true },
  );
  const currentlySaved = Boolean(docs[savedPath]) || Boolean(legacySavedPath && docs[legacySavedPath]);
  const shouldSave = typeof body.save === 'boolean' ? body.save : !currentlySaved;
  if (shouldSave === currentlySaved) {
    return { success: true, postId: primaryId, saved: currentlySaved, action: 'noop' };
  }

  const now = new Date();
  const delta = shouldSave ? 1 : -1;
  const writes: Array<Record<string, unknown>> = [];
  if (shouldSave) {
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(savedPath),
        fields: encodeFirestoreFields({ userId: caller.uid, createdAt: now }),
      },
    });
    if (legacySavedPath) {
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(legacySavedPath),
          fields: encodeFirestoreFields({ userId: caller.uid, createdAt: now }),
        },
      });
    }
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(userSavedPath),
        fields: encodeFirestoreFields({ videoId: primaryId, postId: resolved.postId || primaryId, savedAt: now }),
      },
    });
  } else {
    writes.push({ delete: fullFirestoreDocResourceName(savedPath) });
    if (legacySavedPath) writes.push({ delete: fullFirestoreDocResourceName(legacySavedPath) });
    writes.push({ delete: fullFirestoreDocResourceName(userSavedPath) });
  }
  if (!primaryIsPost) {
    writes.push({
      transform: {
        document: fullFirestoreDocResourceName(primaryPath),
        fieldTransforms: [{ fieldPath: 'stats.saves', increment: { integerValue: String(delta) } }],
      },
    });
  }
  if (resolved.mediaId && `videos/${resolved.mediaId}` !== primaryPath && resolved.videoData) {
    writes.push({
      transform: {
        document: fullFirestoreDocResourceName(`videos/${resolved.mediaId}`),
        fieldTransforms: [{ fieldPath: 'stats.saves', increment: { integerValue: String(delta) } }],
      },
    });
  }
  if (resolved.postId) {
    writes.push(shardedCounterIncrementWrite(`posts/${resolved.postId}`, 'saves', delta));
  }
  await firestoreCommitWrites(writes);
  return { success: true, postId: primaryId, saved: shouldSave, action: shouldSave ? 'saved' : 'unsaved' };
}

// ---------------------------------------------------------------------------
// 6. recordVideoView
// ---------------------------------------------------------------------------
export async function handleRecordVideoView(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireAdminDb();
  const targetId = cleanStr(body.postId || body.videoId, 120);
  if (!targetId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'videoId or postId required.');
  await enforceRateLimit(supabase, `view_video:${caller.uid}`, 10, 1);

  const resolved = await resolveSparkTarget(targetId);
  if (!resolved) return { success: true, newView: false };
  if (resolved.ownerId && resolved.ownerId === caller.uid) return { success: true, newView: false, skipped: 'self' };
  const isAdmin = await checkIsAdminCaller(caller);
  const access = await evaluateSparkAccess(resolved, caller.uid, isAdmin);
  if (!access.allowed) return { success: true, newView: false, skipped: access.reason };

  const rawWatch = Number(body.watchDuration || 0);
  const maxWatchCap = Math.max(MAX_DURATION_SEC, Number(resolved.postData?.duration || resolved.videoData?.duration || 0) * 3);
  const clampedWatch = Number.isFinite(rawWatch) ? Math.max(0, Math.min(maxWatchCap, rawWatch)) : 0;

  const primaryCol = resolved.postId ? 'posts' : 'videos';
  const primaryId = resolved.postId || resolved.mediaId || targetId;
  const primaryPath = `${primaryCol}/${primaryId}`;
  const viewerPath = `${primaryPath}/viewers/${caller.uid}`;
  const today = new Date().toISOString().slice(0, 10);
  const dailyPath = `${primaryPath}/daily_stats/${today}`;

  const existingViewer = await firestoreGetDoc(viewerPath, { useAdmin: true }).catch(() => null);
  const previousDuration = Number(existingViewer?.watchDuration) || 0;
  const watchDelta = Math.max(0, clampedWatch - previousDuration);
  const countedToday = Boolean(existingViewer && existingViewer.lastViewedDate === today);
  const isFirstEverView = !existingViewer;
  const now = new Date();
  const writes: Array<Record<string, unknown>> = [];

  if (countedToday) {
    if (watchDelta > 0) {
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(viewerPath),
          fields: encodeFirestoreFields({ lastViewedAt: now, watchDuration: clampedWatch }),
        },
        updateMask: { fieldPaths: ['lastViewedAt', 'watchDuration'] },
      });
      writes.push({
        transform: {
          document: fullFirestoreDocResourceName(primaryPath),
          fieldTransforms: [{ fieldPath: 'stats.totalWatchTime', increment: { doubleValue: watchDelta } }],
        },
      });
      if (resolved.mediaId && `videos/${resolved.mediaId}` !== primaryPath && resolved.videoData) {
        writes.push({
          transform: {
            document: fullFirestoreDocResourceName(`videos/${resolved.mediaId}`),
            fieldTransforms: [{ fieldPath: 'stats.totalWatchTime', increment: { doubleValue: watchDelta } }],
          },
        });
      }
      await firestoreCommitWrites(writes);
    }
    return { success: true, newView: false };
  }

  writes.push({
    update: {
      name: fullFirestoreDocResourceName(viewerPath),
      fields: encodeFirestoreFields({
        userId: caller.uid,
        firstViewedAt: existingViewer?.firstViewedAt || now,
        lastViewedAt: now,
        lastViewedDate: today,
        viewedAt: now,
        watchDuration: Math.max(previousDuration, clampedWatch),
      }),
    },
  });
  writes.push({
    transform: {
      document: fullFirestoreDocResourceName(dailyPath),
      fieldTransforms: [{ fieldPath: 'views', increment: { integerValue: '1' } }],
    },
  });
  const primaryTransforms: Array<Record<string, unknown>> = [
    { fieldPath: 'stats.views', increment: { integerValue: '1' } },
    ...(watchDelta > 0 ? [{ fieldPath: 'stats.totalWatchTime', increment: { doubleValue: watchDelta } }] : []),
    ...(isFirstEverView ? [{ fieldPath: 'stats.viewerCount', increment: { integerValue: '1' } }] : []),
  ];
  writes.push({
    transform: {
      document: fullFirestoreDocResourceName(primaryPath),
      fieldTransforms: primaryTransforms,
    },
  });
  if (resolved.mediaId && `videos/${resolved.mediaId}` !== primaryPath && resolved.videoData) {
    writes.push({
      transform: {
        document: fullFirestoreDocResourceName(`videos/${resolved.mediaId}`),
        fieldTransforms: primaryTransforms,
      },
    });
  }
  if (resolved.postId) {
    writes.push(shardedCounterIncrementWrite(`posts/${resolved.postId}`, 'views', 1));
  }
  await firestoreCommitWrites(writes);
  return { success: true, newView: true };
}

// ---------------------------------------------------------------------------
// 7. setVideoChapters
// ---------------------------------------------------------------------------
export async function handleSetVideoChapters(
  _supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireAdminDb();
  const targetId = cleanStr(body.postId || body.videoId, 120);
  if (!targetId || !Array.isArray(body.chapters)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'videoId/postId and chapters array required.');
  }
  const resolved = await resolveSparkTarget(targetId);
  if (!resolved) throw new GatewayHttpError(404, 'functions/not-found', 'Spark not found.');
  if (resolved.ownerId !== caller.uid && !(await checkIsAdminCaller(caller))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only owner can set chapters.');
  }
  const cleanChapters = body.chapters
    .slice(0, 40)
    .map((c) => {
      const rec = (c && typeof c === 'object') ? (c as Record<string, unknown>) : {};
      return {
        title: cleanStr(rec.title, 100),
        startSec: Math.max(0, Number(rec.startSec) || 0),
      };
    })
    .filter((c) => c.title);

  const now = new Date();
  const writes: Array<Record<string, unknown>> = [];
  if (resolved.postId) {
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`posts/${resolved.postId}`),
        fields: encodeFirestoreFields({ chapters: cleanChapters, updatedAt: now }),
      },
      updateMask: { fieldPaths: ['chapters', 'updatedAt'] },
    });
  }
  if (resolved.mediaId && resolved.videoData) {
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`videos/${resolved.mediaId}`),
        fields: encodeFirestoreFields({ chapters: cleanChapters, updatedAt: now }),
      },
      updateMask: { fieldPaths: ['chapters', 'updatedAt'] },
    });
  }
  await firestoreCommitWrites(writes);
  return { success: true, chapters: cleanChapters };
}

// ---------------------------------------------------------------------------
// 8 & 9. createDuet / createStitch
// ---------------------------------------------------------------------------
async function createRemix(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
  remixType: 'duet' | 'stitch',
) {
  requireAdminDb();
  const originalVideoId = cleanStr(body.originalVideoId, 120);
  if (!originalVideoId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'originalVideoId required.');
  await enforceRateLimit(supabase, `remix:${caller.uid}`, 5, 60);

  const original = await resolveSparkTarget(originalVideoId);
  if (!original) throw new GatewayHttpError(404, 'functions/not-found', 'Original Spark not found.');
  const isAdmin = await checkIsAdminCaller(caller);
  const access = await evaluateSparkAccess(original, caller.uid, isAdmin);
  if (!access.allowed) throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot remix an inaccessible Spark.');

  const origData = original.postData || original.videoData || {};
  if (remixType === 'duet' && origData.duetEnabled === false) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Duet not allowed for this Spark.');
  }
  if (remixType === 'stitch' && origData.stitchEnabled === false) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Stitch not allowed for this Spark.');
  }

  const postId = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  const metadata = (body.metadata && typeof body.metadata === 'object') ? (body.metadata as Record<string, unknown>) : {};
  const title = `${remixType === 'duet' ? 'Duet' : 'Stitch'} with ${String(origData.authorName || origData.title || 'Spark').slice(0, 80)}`;
  const baseStats = { views: 0, likes: 0, comments: 0, shares: 0, saves: 0, totalWatchTime: 0, viewerCount: 0, gifts: 0, giftValue: 0 };
  const now = new Date();
  await firestoreCommitWrites([
    {
      update: {
        name: fullFirestoreDocResourceName(`posts/${postId}`),
        fields: encodeFirestoreFields({
          authorId: caller.uid,
          userId: caller.uid,
          type: 'video',
          subType: 'spark',
          title,
          content: cleanStr(metadata.caption, 2000) || title,
          tags: Array.isArray(origData.tags) ? origData.tags : [],
          hashtags: Array.isArray(origData.tags) ? origData.tags : [],
          visibility: 'public',
          status: 'processing',
          processingState: 'UPLOAD_RESERVED',
          mediaAssetId: postId,
          canonicalPostId: postId,
          originalPostId: original.postId || original.mediaId,
          remixType,
          muxAssetId: null,
          muxPlaybackId: null,
          playbackPolicy: 'signed',
          stats: baseStats,
          duetEnabled: false,
          stitchEnabled: false,
          monetization: { type: 'none' },
          isDeleted: false,
          createdAt: now,
          updatedAt: now,
        }),
      },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`videos/${postId}`),
        fields: encodeFirestoreFields({
          userId: caller.uid,
          authorId: caller.uid,
          canonicalPostId: postId,
          postId,
          title,
          description: '',
          tags: Array.isArray(origData.tags) ? origData.tags : [],
          visibility: 'public',
          status: 'uploading',
          processingState: 'UPLOAD_RESERVED',
          muxAssetId: null,
          muxPlaybackId: null,
          originalVideoId: original.mediaId || original.postId,
          remixType,
          stats: baseStats,
          type: 'video',
          duetEnabled: false,
          stitchEnabled: false,
          monetization: { type: 'none' },
          isDeleted: false,
          createdAt: now,
          updatedAt: now,
        }),
      },
    },
  ]);

  return { success: true, videoId: postId, postId };
}

export function handleCreateDuet(supabase: SupabaseClient, caller: VerifiedCaller, body: Record<string, unknown>) {
  return createRemix(supabase, caller, body, 'duet');
}

export function handleCreateStitch(supabase: SupabaseClient, caller: VerifiedCaller, body: Record<string, unknown>) {
  return createRemix(supabase, caller, body, 'stitch');
}

// ---------------------------------------------------------------------------
// 10. getVideoRecommendations (mutual blocks + mutes filter, fail-closed)
// ---------------------------------------------------------------------------
async function readHiddenAuthorsFailClosed(uid: string): Promise<Set<string>> {
  const [outBlocks, inBlocks, mutes] = await Promise.all([
    firestoreRunQuery('', {
      from: [{ collectionId: 'blocks' }],
      where: { fieldFilter: { field: { fieldPath: 'blockerId' }, op: 'EQUAL', value: { stringValue: uid } } },
      limit: 500,
    }, { useAdmin: true }),
    firestoreRunQuery('', {
      from: [{ collectionId: 'blocks' }],
      where: { fieldFilter: { field: { fieldPath: 'blockedId' }, op: 'EQUAL', value: { stringValue: uid } } },
      limit: 500,
    }, { useAdmin: true }),
    firestoreRunQuery('', {
      from: [{ collectionId: 'mutes' }],
      where: { fieldFilter: { field: { fieldPath: 'muterId' }, op: 'EQUAL', value: { stringValue: uid } } },
      limit: 500,
    }, { useAdmin: true }),
  ]);
  const hidden = new Set<string>();
  for (const row of outBlocks) if (row.blockedId) hidden.add(String(row.blockedId));
  for (const row of inBlocks) if (row.blockerId) hidden.add(String(row.blockerId));
  for (const row of mutes) if (row.mutedId) hidden.add(String(row.mutedId));
  return hidden;
}

export async function handleGetVideoRecommendations(
  _supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireAdminDb();
  const targetId = cleanStr(body.postId || body.videoId, 120);
  if (!targetId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'videoId required.');

  const resolved = await resolveSparkTarget(targetId);
  if (!resolved) throw new GatewayHttpError(404, 'functions/not-found', 'Video not found.');
  const isAdmin = await checkIsAdminCaller(caller);
  const access = await evaluateSparkAccess(resolved, caller.uid, isAdmin);
  if (!access.allowed) throw new GatewayHttpError(403, 'functions/permission-denied', 'This Spark is not available to you.');

  let hiddenAuthors: Set<string>;
  try {
    hiddenAuthors = await readHiddenAuthorsFailClosed(caller.uid);
  } catch {
    throw new GatewayHttpError(503, 'functions/unavailable', 'Recommendations are temporarily unavailable.');
  }

  const video = resolved.postData || resolved.videoData || {};
  const ownerId = resolved.ownerId || (video.userId as string | undefined) || (video.authorId as string | undefined) || null;
  const seenIds = new Set<string>([resolved.postId || targetId, targetId]);
  const recommendations: Array<Record<string, unknown>> = [];

  if (ownerId && !hiddenAuthors.has(ownerId)) {
    const ownerDocs = await firestoreRunQuery('', {
      from: [{ collectionId: 'posts' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'authorId' }, op: 'EQUAL', value: { stringValue: ownerId } } },
            { fieldFilter: { field: { fieldPath: 'type' }, op: 'EQUAL', value: { stringValue: 'video' } } },
            { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'published' } } },
            { fieldFilter: { field: { fieldPath: 'visibility' }, op: 'EQUAL', value: { stringValue: 'public' } } },
            { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
          ],
        },
      },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 6,
    }, { useAdmin: true }).catch(() => []);
    for (const d of ownerDocs) {
      const id = String(d.__id || '');
      if (id && !seenIds.has(id)) {
        seenIds.add(id);
        recommendations.push({ id, postId: id, ...d });
      }
    }
  }

  const tags = Array.isArray(video.tags) ? video.tags.map(String).slice(0, 2) : [];
  for (const tag of tags) {
    if (recommendations.length >= 10) break;
    const tagDocs = await firestoreRunQuery('', {
      from: [{ collectionId: 'posts' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'type' }, op: 'EQUAL', value: { stringValue: 'video' } } },
            { fieldFilter: { field: { fieldPath: 'tags' }, op: 'ARRAY_CONTAINS', value: { stringValue: tag } } },
            { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'published' } } },
            { fieldFilter: { field: { fieldPath: 'visibility' }, op: 'EQUAL', value: { stringValue: 'public' } } },
            { fieldFilter: { field: { fieldPath: 'authorIsPrivate' }, op: 'EQUAL', value: { booleanValue: false } } },
            { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
          ],
        },
      },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 6,
    }, { useAdmin: true }).catch(() => []);
    for (const d of tagDocs) {
      const id = String(d.__id || '');
      const author = String(d.authorId || d.userId || '');
      if (id && !seenIds.has(id) && (!author || !hiddenAuthors.has(author))) {
        seenIds.add(id);
        recommendations.push({ id, postId: id, ...d });
      }
    }
  }

  if (recommendations.length < 4 && video.userId && !hiddenAuthors.has(String(video.userId))) {
    const legacyDocs = await firestoreRunQuery('', {
      from: [{ collectionId: 'videos' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'userId' }, op: 'EQUAL', value: { stringValue: String(video.userId) } } },
            { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
          ],
        },
      },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 5,
    }, { useAdmin: true }).catch(() => []);
    for (const d of legacyDocs) {
      const id = String(d.__id || '');
      const author = String(d.userId || d.authorId || '');
      if (id && !seenIds.has(id) && d.status === 'ready' && (!author || !hiddenAuthors.has(author))) {
        seenIds.add(id);
        recommendations.push({ id, ...d });
      }
    }
  }

  recommendations.sort((a, b) => readTimestampMs(b.createdAt) - readTimestampMs(a.createdAt));
  return { recommendations: recommendations.slice(0, 10) };
}

// ---------------------------------------------------------------------------
// 11. processVideoEvent
// ---------------------------------------------------------------------------
export async function handleProcessVideoEvent(
  _supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireAdminDb();
  const eventType = cleanStr(body.eventType, 60);
  const videoId = cleanStr(body.videoId, 120);
  const payload = (body.payload && typeof body.payload === 'object') ? (body.payload as Record<string, unknown>) : {};
  if (!eventType || !videoId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'eventType and videoId are required.');
  }
  const resolved = await resolveSparkTarget(videoId);
  if (!resolved) throw new GatewayHttpError(404, 'functions/not-found', 'Video not found.');
  const isAdmin = await checkIsAdminCaller(caller);
  if (!isAdmin && resolved.ownerId !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the video owner or an admin can process events.');
  }

  const videoUpdates: Record<string, unknown> = {};
  const postUpdates: Record<string, unknown> = {};
  switch (eventType) {
    case 'video.created':
      videoUpdates.status = 'processing';
      videoUpdates.processingState = 'PROCESSING';
      postUpdates.status = 'processing';
      postUpdates.processingState = 'PROCESSING';
      break;
    case 'video.processed':
      if (!isAdmin) throw new GatewayHttpError(403, 'functions/permission-denied', 'Only admins can finalize video processing.');
      videoUpdates.status = 'ready';
      videoUpdates.processingState = 'PUBLISHED';
      postUpdates.status = 'published';
      postUpdates.processingState = 'PUBLISHED';
      if (payload.playbackId) {
        videoUpdates.muxPlaybackId = String(payload.playbackId);
        postUpdates.muxPlaybackId = String(payload.playbackId);
      }
      break;
    case 'video.moderated':
      if (!isAdmin) throw new GatewayHttpError(403, 'functions/permission-denied', 'Only admins can update video moderation decisions.');
      videoUpdates.moderationStatus = payload.approved ? 'approved' : 'rejected';
      postUpdates.moderationStatus = videoUpdates.moderationStatus;
      if (!payload.approved) {
        videoUpdates.status = 'failed';
        videoUpdates.isDeleted = true;
        videoUpdates.processingState = 'MODERATION_REJECTED';
        postUpdates.status = 'failed';
        postUpdates.isDeleted = true;
        postUpdates.processingState = 'MODERATION_REJECTED';
      }
      break;
    case 'video.watermarked':
      videoUpdates.watermarkStatus = 'done';
      postUpdates.watermarkStatus = 'done';
      break;
    default:
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'Unknown eventType.');
  }

  const now = new Date();
  videoUpdates.updatedAt = now;
  postUpdates.updatedAt = now;
  const writes: Array<Record<string, unknown>> = [];
  if (resolved.mediaId && resolved.videoData) {
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`videos/${resolved.mediaId}`),
        fields: encodeFirestoreFields(videoUpdates),
      },
      updateMask: { fieldPaths: Object.keys(videoUpdates) },
    });
  }
  if (resolved.postId) {
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`posts/${resolved.postId}`),
        fields: encodeFirestoreFields(postUpdates),
      },
      updateMask: { fieldPaths: Object.keys(postUpdates) },
    });
  }
  await firestoreCommitWrites(writes);
  return { success: true, videoId, eventType };
}

// ---------------------------------------------------------------------------
// 12. watermarkVideo
// ---------------------------------------------------------------------------
export async function handleWatermarkVideo(
  _supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireAdminDb();
  const targetId = cleanStr(body.postId || body.videoId, 120);
  if (!targetId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'videoId required.');
  const resolved = await resolveSparkTarget(targetId);
  if (!resolved) throw new GatewayHttpError(404, 'functions/not-found', 'Video not found.');
  const isAdmin = await checkIsAdminCaller(caller);
  if (!isAdmin && resolved.ownerId !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the video owner can watermark this video.');
  }
  const video = resolved.postData || resolved.videoData || {};
  if (video.watermarkDisabled && resolved.ownerId !== 'system') {
    return { status: 'skipped' };
  }
  const playbackId = String(video.muxPlaybackId || '');
  if (!playbackId) throw new GatewayHttpError(409, 'functions/failed-precondition', 'Video playback is not ready yet.');

  const workerUrl = String(Deno.env.get('WATERMARK_WORKER_URL') || '').trim();
  if (workerUrl) {
    const workerRes = await fetch(workerUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(Deno.env.get('WATERMARK_WORKER_SECRET')
          ? { Authorization: `Bearer ${Deno.env.get('WATERMARK_WORKER_SECRET')}` }
          : {}),
      },
      body: JSON.stringify({
        videoId: resolved.mediaId || targetId,
        postId: resolved.postId,
        playbackId,
        ownerId: resolved.ownerId,
      }),
    });
    if (workerRes.ok) {
      const payload = (await workerRes.json().catch(() => ({}))) as { watermarkedUrl?: string };
      if (payload.watermarkedUrl) {
        const now = new Date();
        const patch = { watermarkedUrl: payload.watermarkedUrl, watermarkedAt: now, updatedAt: now };
        const writes: Array<Record<string, unknown>> = [];
        if (resolved.postId) {
          writes.push({
            update: { name: fullFirestoreDocResourceName(`posts/${resolved.postId}`), fields: encodeFirestoreFields(patch) },
            updateMask: { fieldPaths: Object.keys(patch) },
          });
        }
        if (resolved.mediaId && resolved.videoData) {
          writes.push({
            update: { name: fullFirestoreDocResourceName(`videos/${resolved.mediaId}`), fields: encodeFirestoreFields(patch) },
            updateMask: { fieldPaths: Object.keys(patch) },
          });
        }
        await firestoreCommitWrites(writes);
        return { success: true, watermarkedUrl: payload.watermarkedUrl };
      }
    }
  }

  // Fallback honest response using signed Mux downloadable MP4 if available, without pretending server FFmpeg ran.
  const keyId = String(Deno.env.get('MUX_SIGNING_KEY_ID') || '').trim();
  const keySecret = String(Deno.env.get('MUX_SIGNING_KEY_SECRET') || '').trim();
  if (keyId && keySecret) {
    const token = await signMuxPlaybackToken(playbackId, keyId, keySecret, 'v', 3600);
    return {
      success: true,
      watermarkedUrl: `https://stream.mux.com/${playbackId}/high.mp4?token=${token}`,
      watermarkStatus: 'rendition_fallback',
    };
  }
  throw new GatewayHttpError(503, 'functions/unavailable', 'Video watermarking worker is not configured yet.');
}

// ---------------------------------------------------------------------------
// 13. moderateVideo
// ---------------------------------------------------------------------------
export async function handleModerateVideo(
  _supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireAdminDb();
  const targetId = cleanStr(body.postId || body.videoId, 120);
  if (!targetId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'videoId required.');
  const resolved = await resolveSparkTarget(targetId);
  if (!resolved) throw new GatewayHttpError(404, 'functions/not-found', 'Video not found.');
  const isAdmin = await checkIsAdminCaller(caller);
  if (!isAdmin && resolved.ownerId !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the video owner or an admin can moderate this video.');
  }
  const video = resolved.postData || resolved.videoData || {};
  const playbackId = String(video.muxPlaybackId || '');
  if (!playbackId && !video.title && !video.description) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Video metadata is not ready yet.');
  }

  const moderationText = `${String(video.title || '')} ${String(video.description || '')}`.trim();
  let moderationStatus: 'approved' | 'rejected' | 'pending_review' = 'approved';
  let moderationNotes = '';

  const perspectiveKey = String(Deno.env.get('PERSPECTIVE_API_KEY') || '').trim();
  if (perspectiveKey && moderationText) {
    const pRes = await fetch(`https://commentanalyzer.googleapis.com/v1alpha1/comments:analyze?key=${encodeURIComponent(perspectiveKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        comment: { text: moderationText.slice(0, 3000) },
        languages: ['en', 'auto'],
        requestedAttributes: { TOXICITY: {}, THREAT: {}, SEXUALLY_EXPLICIT: {} },
      }),
    }).catch(() => null);
    if (pRes?.ok) {
      const pJson = (await pRes.json().catch(() => ({}))) as { attributeScores?: Record<string, { summaryScore?: { value?: number } }> };
      const scores = pJson.attributeScores || {};
      const explicit = Number(scores.SEXUALLY_EXPLICIT?.summaryScore?.value || 0);
      const threat = Number(scores.THREAT?.summaryScore?.value || 0);
      if (explicit >= 0.7 || threat >= 0.75) {
        moderationStatus = 'rejected';
        moderationNotes = 'Automated policy filter flagged unsafe content.';
      }
    }
  }

  const now = new Date();
  const patch: Record<string, unknown> = {
    moderationStatus,
    moderationNotes,
    moderatedAt: now,
    updatedAt: now,
    ...(moderationStatus === 'rejected'
      ? { isDeleted: true, status: 'failed', processingState: 'MODERATION_REJECTED' }
      : {}),
  };
  const writes: Array<Record<string, unknown>> = [];
  if (resolved.postId) {
    writes.push({
      update: { name: fullFirestoreDocResourceName(`posts/${resolved.postId}`), fields: encodeFirestoreFields(patch) },
      updateMask: { fieldPaths: Object.keys(patch) },
    });
  }
  if (resolved.mediaId && resolved.videoData) {
    writes.push({
      update: { name: fullFirestoreDocResourceName(`videos/${resolved.mediaId}`), fields: encodeFirestoreFields(patch) },
      updateMask: { fieldPaths: Object.keys(patch) },
    });
  }
  await firestoreCommitWrites(writes);
  return { success: true, moderationStatus };
}

// ---------------------------------------------------------------------------
// 14. deleteVideo
// ---------------------------------------------------------------------------
export async function handleDeleteVideo(
  _supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireAdminDb();
  const targetId = cleanStr(body.postId || body.videoId, 120);
  if (!targetId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'videoId or postId required.');
  const resolved = await resolveSparkTarget(targetId);
  if (!resolved) throw new GatewayHttpError(404, 'functions/not-found', 'Spark not found.');

  const isAdmin = await checkIsAdminCaller(caller);
  if (!isAdmin && resolved.ownerId !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the video owner or an admin can delete this video.');
  }

  const now = new Date();
  const deletePatch = {
    isDeleted: true,
    status: 'deleted',
    deletedAt: now,
    deletedBy: caller.uid,
    updatedAt: now,
  };
  const writes: Array<Record<string, unknown>> = [];
  if (resolved.postId) {
    writes.push({
      update: { name: fullFirestoreDocResourceName(`posts/${resolved.postId}`), fields: encodeFirestoreFields(deletePatch) },
      updateMask: { fieldPaths: Object.keys(deletePatch) },
    });
  }
  if (resolved.mediaId && resolved.videoData) {
    writes.push({
      update: { name: fullFirestoreDocResourceName(`videos/${resolved.mediaId}`), fields: encodeFirestoreFields(deletePatch) },
      updateMask: { fieldPaths: Object.keys(deletePatch) },
    });
  }
  await firestoreCommitWrites(writes);

  const muxAssetId = (resolved.postData?.muxAssetId || resolved.videoData?.muxAssetId) as string | undefined;
  const muxTokenId = String(Deno.env.get('MUX_TOKEN_ID') || '').trim();
  const muxTokenSecret = String(Deno.env.get('MUX_TOKEN_SECRET') || '').trim();
  if (muxAssetId && muxTokenId && muxTokenSecret) {
    await fetch(`https://api.mux.com/video/v1/assets/${encodeURIComponent(muxAssetId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Basic ${btoa(`${muxTokenId}:${muxTokenSecret}`)}` },
    }).catch(() => null);
  }

  const storagePath = (resolved.postData?.storagePath || resolved.videoData?.storagePath) as string | undefined;
  if (storagePath) {
    const projectId = getFirebaseProjectId();
    const bucket = String(Deno.env.get('FIREBASE_STORAGE_BUCKET') || `${projectId}.firebasestorage.app`);
    const gToken = await getGoogleAccessToken(['https://www.googleapis.com/auth/devstorage.read_write']).catch(() => null);
    if (gToken) {
      await fetch(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(storagePath)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${gToken}` },
      }).catch(() => null);
    }
  }

  if (resolved.ownerId !== caller.uid) {
    await firestorePatchDoc(`moderation_logs/${crypto.randomUUID()}`, {
      actorId: caller.uid,
      actorUid: caller.uid,
      action: 'delete_spark',
      targetId: resolved.postId || resolved.mediaId,
      targetType: 'video',
      details: { ownerId: resolved.ownerId },
      createdAt: now,
    }, { useAdmin: true }).catch(() => null);
  }

  return { success: true, postId: resolved.postId || resolved.mediaId };
}
