// server/mediaRoutes.mjs
//
// Express routes bridging Firebase Authentication + Firestore authorization
// with Supabase Storage signed uploads, short-lived private media URLs,
// safe link previews (Spark fallback), and media deletion/cleanup.

import dns from 'node:dns/promises';
import net from 'node:net';
import express from 'express';
import {
  assertActiveAccountStatus,
  authorizeDeleteRequest,
  authorizeReadRequest,
  authorizeUploadRequest,
  BUCKET_RULES,
  checkBidirectionalBlock,
  checkIsAdmin,
  createFirestoreReader,
  extractStorageTargetFromInput,
  isVerifiedSessionClaims,
  isFirebaseAppCheckEnforced,
  makeHttpError,
  verifyFirebaseAppCheckTokenViaGoogleJwks,
} from './mediaAuth.mjs';
import { createSupabaseStorageClient, ALL_BUCKETS, PUBLIC_BUCKETS } from './supabaseStorage.mjs';

const MEDIA_RATE_WINDOW_MS = 60_000;
const MEDIA_RATE_MAX = 180;

function isPrivateIpAddress(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true; // CGNAT (RFC 6598)
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 0 && (parts[2] === 0 || parts[2] === 2)) return true; // IETF / TEST-NET-1
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19)) return true; // Benchmarking
    if (parts[0] === 198 && parts[1] === 51 && parts[2] === 100) return true; // TEST-NET-2
    if (parts[0] === 203 && parts[1] === 0 && parts[2] === 113) return true; // TEST-NET-3
    if (parts[0] >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
      return true;
    }
    if (lower.startsWith('::ffff:')) {
      return isPrivateIpAddress(lower.slice(7));
    }
    return false;
  }
  return true;
}

export function safePreviewImage(rawImage, baseOrigin) {
  const candidate = String(rawImage || '').trim();
  if (!candidate) return '';
  try {
    const resolved = new URL(candidate, baseOrigin);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return '';
    if (resolved.username || resolved.password) return '';
    const host = resolved.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return '';
    if (net.isIP(host) && isPrivateIpAddress(host)) return '';
    return resolved.toString();
  } catch {
    return '';
  }
}

async function assertSafeExternalUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw makeHttpError(400, 'invalid-argument', 'Invalid URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw makeHttpError(400, 'invalid-argument', 'Only HTTP and HTTPS URLs are allowed.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw makeHttpError(403, 'forbidden', 'Local or internal hostnames are blocked.');
  }
  if (net.isIP(host)) {
    if (isPrivateIpAddress(host)) {
      throw makeHttpError(403, 'forbidden', 'Private IP addresses are blocked.');
    }
    return parsed;
  }
  const records = await dns.lookup(host, { all: true }).catch(() => []);
  if (!records.length || records.some((r) => isPrivateIpAddress(r.address))) {
    throw makeHttpError(403, 'forbidden', 'Resolved IP address is private or unreachable.');
  }
  return parsed;
}

export function createMediaRouter({
  verifyTokenClaims,
  getAdminFirestore = async () => null,
  onAdminFirestoreUnavailable = null,
  projectId = '',
  databaseId = '(default)',
  storageClient = createSupabaseStorageClient(),
}) {
  const router = express.Router();
  const rateWindows = new Map();

  function checkRateLimit(uid) {
    const key = uid || '__anon__';
    const now = Date.now();
    if (rateWindows.size >= 5000) {
      for (const [k, v] of rateWindows.entries()) {
        if (now > v.resetAt) rateWindows.delete(k);
      }
      while (rateWindows.size >= 5000) {
        const oldestKey = rateWindows.keys().next().value;
        if (oldestKey === undefined) break;
        rateWindows.delete(oldestKey);
      }
    }
    const entry = rateWindows.get(key);
    if (!entry || now > entry.resetAt) {
      rateWindows.set(key, { count: 1, resetAt: now + MEDIA_RATE_WINDOW_MS });
      return true;
    }
    if (entry.count >= MEDIA_RATE_MAX) return false;
    entry.count += 1;
    return true;
  }

  async function resolveCaller(req) {
    if (isFirebaseAppCheckEnforced()) {
      const appCheckToken = String(req.headers['x-firebase-appcheck'] || '').trim();
      const appId = await verifyFirebaseAppCheckTokenViaGoogleJwks(appCheckToken);
      if (!appId) {
        throw makeHttpError(401, 'storage/unauthenticated', 'Valid Firebase App Check attestation required.');
      }
    }
    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return null;
    const claims = await verifyTokenClaims(token);
    if (!claims?.uid) {
      throw makeHttpError(401, 'storage/unauthenticated', 'Invalid or expired Firebase ID token.');
    }
    return { uid: claims.uid, claims, token };
  }

  function handleError(res, err, fallbackMsg = 'Media operation failed') {
    const status = Number(err?.status) >= 400 && Number(err?.status) < 600 ? Number(err.status) : 500;
    const code = err?.code || (status === 401 ? 'storage/unauthenticated' : status === 403 ? 'storage/unauthorized' : 'storage/unknown');
    res.status(status).json({
      success: false,
      error: err?.message || fallbackMsg,
      code,
    });
  }

  // GET /api/media/health
  router.get('/health', (_req, res) => {
    const configured = Boolean(storageClient?.isConfigured?.());
    return res.json({
      success: true,
      status: configured ? 'ok' : 'unconfigured',
      configured,
      buckets: {
        total: ALL_BUCKETS.size,
        public: PUBLIC_BUCKETS.size,
        private: ALL_BUCKETS.size - PUBLIC_BUCKETS.size,
      },
      timestamp: new Date().toISOString(),
    });
  });

  // POST /api/media/upload-url
  router.post('/upload-url', async (req, res) => {
    try {
      const caller = await resolveCaller(req);
      if (!caller) {
        return res.status(401).json({ success: false, error: 'Authentication required.', code: 'storage/unauthenticated' });
      }
      if (!checkRateLimit(caller.uid)) {
        return res.status(429).json({ success: false, error: 'Too many media requests.', code: 'resource-exhausted' });
      }
      if (storageClient?.isConfigured && !storageClient.isConfigured()) {
        return res.status(503).json({
          success: false,
          error: 'Supabase Storage server credentials are not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY on the server, or deploy media-gateway with VITE_SUPABASE_URL.',
          code: 'supabase_unconfigured',
        });
      }

      const { path: rawPath, bucket: bucketHint, mimeType, fileSize, fileName, visibility, replace, entityId } = req.body || {};
      const adminFirestore = await getAdminFirestore().catch(() => null);
      const fsReader = createFirestoreReader({
        adminFirestore,
        callerIdToken: caller.token,
        projectId,
        databaseId,
        onAdminUnavailable: onAdminFirestoreUnavailable,
      });

      const authz = await authorizeUploadRequest({
        caller,
        fsReader,
        storageClient,
        rawPath,
        bucketHint,
        mimeType,
        fileSize,
        fileName,
        visibility,
        replace,
      });

      const [signed] = await Promise.all([
        storageClient.createSignedUploadUrl({
          bucket: authz.targetBucket,
          objectKey: authz.objectKey,
          upsert: authz.upsert,
        }),
        storageClient.upsertMediaAsset?.({
          firebaseUid: caller.uid,
          bucketId: authz.targetBucket,
          objectKey: authz.objectKey,
          entityId: entityId ? String(entityId).slice(0, 128) : null,
          visibility: visibility || 'public',
          mimeType: authz.cleanMime,
          byteSize: Number(fileSize || 0),
          status: 'pending_upload',
        }).catch(() => null) || Promise.resolve(null),
      ]);

      let readSignedUrl = signed.publicUrl;
      const expiresAt = null;
      if (!signed.isPublic) {
        // Note: initial signed preview URL is returned after client completes PUT via POST /confirm or POST /signed-url
        readSignedUrl = null;
      }

      return res.json({
        success: true,
        signedUploadUrl: signed.signedUploadUrl,
        token: signed.token,
        bucket: signed.bucket,
        objectKey: signed.objectKey,
        path: signed.path,
        isPublic: signed.isPublic,
        publicUrl: signed.publicUrl,
        signedUrl: readSignedUrl,
        expiresAt,
      });
    } catch (err) {
      return handleError(res, err, 'Failed to authorize media upload');
    }
  });

  // POST /api/media/confirm
  router.post('/confirm', async (req, res) => {
    try {
      const caller = await resolveCaller(req);
      if (!caller) {
        return res.status(401).json({ success: false, error: 'Authentication required.', code: 'storage/unauthenticated' });
      }
      if (!isVerifiedSessionClaims(caller.claims)) {
        return res.status(403).json({ success: false, error: 'Verify your account before confirming media.', code: 'storage/unauthorized' });
      }
      if (!checkRateLimit(caller.uid)) {
        return res.status(429).json({ success: false, error: 'Too many media requests.', code: 'resource-exhausted' });
      }

      const {
        path: rawPath,
        bucket: bucketHint,
        mimeType,
        fileSize,
        visibility,
        entityId,
        returnSignedUrl = false,
        expiresIn = 1800,
      } = req.body || {};
      const parsed = extractStorageTargetFromInput(rawPath, bucketHint);
      const rule = BUCKET_RULES[parsed.bucket];

      const fsPromise = (async () => {
        const adminFirestore = await getAdminFirestore().catch(() => null);
        const fsReader = createFirestoreReader({
          adminFirestore,
          callerIdToken: caller.token,
          projectId,
          databaseId,
          onAdminUnavailable: onAdminFirestoreUnavailable,
        });
        await assertActiveAccountStatus(fsReader, caller.uid);
        if (rule?.scope === 'conversation') {
          const conv = await fsReader.getDoc(`conversations/${parsed.segments[0]}`);
          const participants = Array.isArray(conv?.participants) ? conv.participants : [];
          if (!conv || (!participants.includes(caller.uid) && !(await checkIsAdmin(fsReader, caller)))) {
            return false;
          }
          if (conv.type === 'direct') {
            const otherUid = participants.find((p) => p && p !== caller.uid);
            if (otherUid && (await checkBidirectionalBlock(fsReader, caller.uid, otherUid))) {
              return false;
            }
          }
          return true;
        }
        if (parsed.segments[0] !== caller.uid) {
          return Boolean(await checkIsAdmin(fsReader, caller));
        }
        return true;
      })();

      const existsPromise = storageClient.objectExists
        ? storageClient.objectExists(parsed.bucket, parsed.objectKey)
        : Promise.resolve(true);

      const [fsAllowed, exists] = await Promise.all([fsPromise, existsPromise]);
      if (!fsAllowed) {
        return res.status(403).json({ success: false, error: 'Forbidden', code: 'storage/unauthorized' });
      }
      if (!exists) {
        return res.status(404).json({ success: false, error: 'Uploaded object not found in storage.', code: 'storage/object-not-found' });
      }

      const isPublic = PUBLIC_BUCKETS.has(parsed.bucket);
      const wantsSigned = Boolean(returnSignedUrl) && !isPublic && typeof storageClient.createSignedUrl === 'function';

      const [asset, signed] = await Promise.all([
        storageClient.confirmMediaAsset?.({
          firebaseUid: caller.uid,
          bucketId: parsed.bucket,
          objectKey: parsed.objectKey,
          mimeType,
          byteSize: fileSize !== undefined ? Number(fileSize) : null,
          visibility: visibility || 'public',
          entityId: entityId || null,
        }).catch(() => null) || Promise.resolve(null),
        wantsSigned
          ? storageClient.createSignedUrl({
              bucket: parsed.bucket,
              objectKey: parsed.objectKey,
              expiresIn,
            }).catch(() => null)
          : Promise.resolve(null),
      ]);

      const resolvedUrl = isPublic
        ? storageClient.getPublicUrl?.(parsed.bucket, parsed.objectKey) || null
        : signed?.signedUrl || null;

      return res.json({
        success: true,
        path: parsed.fullPath,
        bucket: parsed.bucket,
        objectKey: parsed.objectKey,
        isPublic,
        url: resolvedUrl,
        signedUrl: signed?.signedUrl || null,
        expiresAt: signed?.expiresAt || null,
        asset: asset || null,
      });
    } catch (err) {
      return handleError(res, err, 'Failed to confirm media upload');
    }
  });

  // POST /api/media/signed-url
  router.post('/signed-url', async (req, res) => {
    try {
      const caller = await resolveCaller(req);
      const rateKey = caller?.uid || req.ip || 'anon';
      if (!checkRateLimit(rateKey)) {
        return res.status(429).json({ success: false, error: 'Too many media requests.', code: 'resource-exhausted' });
      }

      const {
        path: rawPath,
        bucket: bucketHint,
        postId,
        communityId,
        expiresIn = 1800,
        download = false,
      } = req.body || {};

      const adminFirestore = await getAdminFirestore().catch(() => null);
      const fsReader = createFirestoreReader({
        adminFirestore,
        callerIdToken: caller?.token || '',
        projectId,
        databaseId,
        onAdminUnavailable: onAdminFirestoreUnavailable,
      });

      const parsedTarget = extractStorageTargetFromInput(rawPath, bucketHint);
      const assetRecord = await storageClient.getMediaAsset?.(parsedTarget.bucket, parsedTarget.objectKey).catch(() => null);

      const authz = await authorizeReadRequest({
        caller,
        fsReader,
        rawPath,
        bucketHint,
        postId,
        communityId,
        assetRecord,
      });

      if (authz.isPublic && !download) {
        const publicUrl = storageClient.getPublicUrl(authz.bucket, authz.objectKey);
        return res.json({
          success: true,
          url: publicUrl,
          isPublic: true,
          bucket: authz.bucket,
          objectKey: authz.objectKey,
          path: authz.storagePath,
          expiresAt: null,
        });
      }

      const signed = await storageClient.createSignedUrl({
        bucket: authz.bucket,
        objectKey: authz.objectKey,
        expiresIn,
        download: Boolean(download),
      });

      return res.json({
        success: true,
        url: signed.signedUrl,
        isPublic: authz.isPublic,
        bucket: signed.bucket,
        objectKey: signed.objectKey,
        path: signed.path,
        expiresIn: signed.expiresIn,
        expiresAt: signed.expiresAt,
      });
    } catch (err) {
      return handleError(res, err, 'Failed to resolve media URL');
    }
  });

  // POST /api/media/signed-urls (batch resolve up to 50 paths)
  router.post('/signed-urls', async (req, res) => {
    try {
      const caller = await resolveCaller(req);
      const rateKey = caller?.uid || req.ip || 'anon';
      if (!checkRateLimit(rateKey)) {
        return res.status(429).json({ success: false, error: 'Too many media requests.', code: 'resource-exhausted' });
      }

      const items = Array.isArray(req.body?.items) ? req.body.items : [];
      if (items.length === 0) {
        return res.status(400).json({ success: false, error: 'items array is required.', code: 'storage/invalid-argument' });
      }
      if (items.length > 50) {
        return res.status(400).json({ success: false, error: 'Maximum batch size is 50 items.', code: 'storage/invalid-argument' });
      }

      const defaultExpiresIn = req.body?.expiresIn || 1800;
      const adminFirestore = await getAdminFirestore().catch(() => null);
      const fsReader = createFirestoreReader({
        adminFirestore,
        callerIdToken: caller?.token || '',
        projectId,
        databaseId,
        onAdminUnavailable: onAdminFirestoreUnavailable,
      });

      const results = await Promise.all(
        items.map(async (item) => {
          const rawPath = typeof item === 'string' ? item : item?.path || item?.url;
          const bucketHint = typeof item === 'object' ? item?.bucket || '' : '';
          const postId = typeof item === 'object' ? item?.postId || '' : '';
          const communityId = typeof item === 'object' ? item?.communityId || '' : '';
          const expiresIn = typeof item === 'object' && item?.expiresIn ? item.expiresIn : defaultExpiresIn;
          try {
            const parsedItem = extractStorageTargetFromInput(rawPath, bucketHint);
            const assetRecord = await storageClient.getMediaAsset?.(parsedItem.bucket, parsedItem.objectKey).catch(() => null);
            const authz = await authorizeReadRequest({
              caller,
              fsReader,
              rawPath,
              bucketHint,
              postId,
              communityId,
              assetRecord,
            });
            if (authz.isPublic) {
              return {
                path: authz.storagePath,
                input: rawPath,
                url: storageClient.getPublicUrl(authz.bucket, authz.objectKey),
                isPublic: true,
                expiresAt: null,
              };
            }
            const signed = await storageClient.createSignedUrl({
              bucket: authz.bucket,
              objectKey: authz.objectKey,
              expiresIn,
            });
            return {
              path: signed.path,
              input: rawPath,
              url: signed.signedUrl,
              isPublic: false,
              expiresAt: signed.expiresAt,
            };
          } catch (itemErr) {
            return {
              path: typeof rawPath === 'string' ? rawPath : '',
              input: rawPath,
              url: null,
              error: itemErr?.message || 'Access denied',
              code: itemErr?.code || 'storage/unauthorized',
            };
          }
        })
      );

      return res.json({ success: true, results });
    } catch (err) {
      return handleError(res, err, 'Failed to resolve media batch URLs');
    }
  });

  // GET /api/media/metadata?path=...
  router.get('/metadata', async (req, res) => {
    try {
      const caller = await resolveCaller(req);
      const rawPath = String(req.query.path || '');
      const adminFirestore = await getAdminFirestore().catch(() => null);
      const fsReader = createFirestoreReader({
        adminFirestore,
        callerIdToken: caller?.token || '',
        projectId,
        databaseId,
        onAdminUnavailable: onAdminFirestoreUnavailable,
      });

      const parsedMeta = extractStorageTargetFromInput(rawPath);
      const assetRecord = await storageClient.getMediaAsset?.(parsedMeta.bucket, parsedMeta.objectKey).catch(() => null);

      const authz = await authorizeReadRequest({
        caller,
        fsReader,
        rawPath,
        postId: String(req.query.postId || ''),
        communityId: String(req.query.communityId || ''),
        assetRecord,
      });

      const info = await storageClient.getObjectMetadata(authz.bucket, authz.objectKey);
      return res.json({
        success: true,
        path: authz.storagePath,
        metadata: {
          name: authz.objectKey.split('/').pop() || authz.objectKey,
          fullPath: authz.storagePath,
          size: Number(info?.metadata?.size ?? info?.size ?? 0),
          contentType: info?.metadata?.mimetype || info?.contentType || 'application/octet-stream',
          timeCreated: info?.created_at || null,
          updated: info?.updated_at || null,
          assetStatus: assetRecord?.status || null,
        },
      });
    } catch (err) {
      return handleError(res, err, 'Failed to fetch object metadata');
    }
  });

  // POST /api/media/list (lists objects under caller's own prefix or admin)
  router.post('/list', async (req, res) => {
    try {
      const caller = await resolveCaller(req);
      if (!caller) {
        return res.status(401).json({ success: false, error: 'Authentication required.', code: 'storage/unauthenticated' });
      }
      if (!checkRateLimit(caller.uid)) {
        return res.status(429).json({ success: false, error: 'Too many media requests.', code: 'resource-exhausted' });
      }

      const rawPrefix = String(req.body?.path || '').trim().replace(/^\/+|\/+$/g, '');
      const segments = rawPrefix.split('/').filter(Boolean);
      if (segments.length < 2) {
        return res.status(400).json({ success: false, error: 'Prefix path must include bucket and owner segment.', code: 'storage/invalid-argument' });
      }
      const [bucket, ownerSeg, ...rest] = segments;
      if (!ALL_BUCKETS.has(bucket)) {
        return res.status(400).json({ success: false, error: 'Unsupported storage bucket.', code: 'storage/bucket-not-found' });
      }

      if (ownerSeg !== caller.uid) {
        const adminFirestore = await getAdminFirestore().catch(() => null);
        const fsReader = createFirestoreReader({
          adminFirestore,
          callerIdToken: caller.token,
          projectId,
          databaseId,
          onAdminUnavailable: onAdminFirestoreUnavailable,
        });
        const isAdmin = await fsReader.exists(`admins/${caller.uid}`);
        if (!isAdmin) {
          return res.status(403).json({ success: false, error: 'Listing is restricted to your own namespace.', code: 'storage/unauthorized' });
        }
      }

      const prefix = [ownerSeg, ...rest].join('/');
      const items = await storageClient.listObjects(bucket, prefix, {
        limit: Number(req.body?.limit || 100),
        offset: Number(req.body?.offset || 0),
      });
      return res.json({ success: true, bucket, prefix, items });
    } catch (err) {
      return handleError(res, err, 'Failed to list media objects');
    }
  });

  // DELETE /api/media/object
  router.delete('/object', async (req, res) => {
    try {
      const caller = await resolveCaller(req);
      if (!caller) {
        return res.status(401).json({ success: false, error: 'Authentication required.', code: 'storage/unauthenticated' });
      }
      if (!checkRateLimit(caller.uid)) {
        return res.status(429).json({ success: false, error: 'Too many media requests.', code: 'resource-exhausted' });
      }

      const rawPath = req.body?.path || req.query?.path;
      const bucketHint = req.body?.bucket || req.query?.bucket || '';
      const adminFirestore = await getAdminFirestore().catch(() => null);
      const fsReader = createFirestoreReader({
        adminFirestore,
        callerIdToken: caller.token,
        projectId,
        databaseId,
        onAdminUnavailable: onAdminFirestoreUnavailable,
      });

      const authz = await authorizeDeleteRequest({ caller, fsReader, rawPath, bucketHint });
      try {
        const result = await storageClient.deleteObject(authz.bucket, authz.objectKey);
        await storageClient.markMediaAssetDeleted?.(authz.bucket, authz.objectKey, 'deleted').catch(() => null);
        return res.json({ success: true, ...result });
      } catch (delErr) {
        await storageClient.markMediaAssetDeleted?.(authz.bucket, authz.objectKey, 'pending_delete').catch(() => null);
        const outboxQueued = Boolean(
          await storageClient.enqueueOutboxEvent?.({
            eventId: `media_delete:${authz.bucket}:${authz.objectKey}`,
            aggregateType: 'media_asset',
            aggregateId: authz.storagePath,
            eventType: 'media.object.delete',
            payload: { bucketId: authz.bucket, objectKey: authz.objectKey, firebaseUid: caller.uid },
          }).catch(() => false)
        );
        const status = Number(delErr?.status) >= 400 && Number(delErr?.status) < 600 ? Number(delErr.status) : 500;
        return res.status(status).json({
          success: false,
          error: delErr?.message || 'Failed to delete object',
          code: delErr?.code || 'storage/delete-failed',
          pendingRetry: outboxQueued,
          outboxQueued,
        });
      }
    } catch (err) {
      return handleError(res, err, 'Failed to delete object');
    }
  });

  // POST /api/media/batch-delete
  router.post('/batch-delete', async (req, res) => {
    try {
      const caller = await resolveCaller(req);
      if (!caller) {
        return res.status(401).json({ success: false, error: 'Authentication required.', code: 'storage/unauthenticated' });
      }
      if (!checkRateLimit(caller.uid)) {
        return res.status(429).json({ success: false, error: 'Too many media requests.', code: 'resource-exhausted' });
      }

      const paths = Array.isArray(req.body?.paths) ? req.body.paths : [];
      if (paths.length === 0) {
        return res.status(400).json({ success: false, error: 'paths array is required.', code: 'storage/invalid-argument' });
      }
      if (paths.length > 100) {
        return res.status(400).json({ success: false, error: 'Maximum batch delete size is 100.', code: 'storage/invalid-argument' });
      }

      const adminFirestore = await getAdminFirestore().catch(() => null);
      const fsReader = createFirestoreReader({
        adminFirestore,
        callerIdToken: caller.token,
        projectId,
        databaseId,
        onAdminUnavailable: onAdminFirestoreUnavailable,
      });

      const results = [];
      const errors = [];
      for (const rawPath of paths) {
        try {
          const authz = await authorizeDeleteRequest({ caller, fsReader, rawPath });
          try {
            await storageClient.deleteObject(authz.bucket, authz.objectKey);
            await storageClient.markMediaAssetDeleted?.(authz.bucket, authz.objectKey, 'deleted').catch(() => null);
            results.push({ path: authz.storagePath, success: true });
          } catch (delErr) {
            await storageClient.markMediaAssetDeleted?.(authz.bucket, authz.objectKey, 'pending_delete').catch(() => null);
            const outboxQueued = Boolean(
              await storageClient.enqueueOutboxEvent?.({
                eventId: `media_delete:${authz.bucket}:${authz.objectKey}`,
                aggregateType: 'media_asset',
                aggregateId: authz.storagePath,
                eventType: 'media.object.delete',
                payload: { bucketId: authz.bucket, objectKey: authz.objectKey, firebaseUid: caller.uid },
              }).catch(() => false)
            );
            errors.push({
              path: authz.storagePath,
              error: delErr?.message || 'Delete failed',
              code: delErr?.code || 'storage/delete-failed',
              pendingRetry: outboxQueued,
              outboxQueued,
            });
          }
        } catch (err) {
          errors.push({ path: String(rawPath || ''), error: err?.message || 'Delete failed', code: err?.code });
        }
      }

      return res.json({
        success: errors.length === 0,
        results,
        errors,
        successful: results.length,
        failed: errors.length,
      });
    } catch (err) {
      return handleError(res, err, 'Failed to batch delete objects');
    }
  });

  // POST /api/media/cleanup-temp (removes caller's own abandoned/expired temp uploads)
  router.post('/cleanup-temp', async (req, res) => {
    try {
      const caller = await resolveCaller(req);
      if (!caller) {
        return res.status(401).json({ success: false, error: 'Authentication required.', code: 'storage/unauthenticated' });
      }

      const maxAgeMs = Math.max(60_000, Number(req.body?.maxAgeMs) || 24 * 60 * 60 * 1000);
      const cutoff = Date.now() - maxAgeMs;
      const items = await storageClient.listObjects('temp', caller.uid, { limit: 100 });
      const deleted = [];
      for (const obj of items) {
        if (!obj?.name) continue;
        const createdMs = Date.parse(obj.created_at || '');
        if (!Number.isFinite(createdMs) || createdMs < cutoff) {
          await storageClient.deleteObject('temp', `${caller.uid}/${obj.name}`).catch(() => null);
          deleted.push(`temp/${caller.uid}/${obj.name}`);
        }
      }
      return res.json({ success: true, deletedCount: deleted.length, deleted });
    } catch (err) {
      return handleError(res, err, 'Failed to clean temporary media');
    }
  });

  return router;
}

const linkPreviewRateWindows = new Map();
const LINK_PREVIEW_RATE_WINDOW_MS = 60_000;
const LINK_PREVIEW_RATE_MAX = 60;
const LINK_PREVIEW_MAX_BYTES = 128 * 1024;

function checkLinkPreviewRateLimit(uid) {
  const now = Date.now();
  if (linkPreviewRateWindows.size >= 5000) {
    for (const [k, v] of linkPreviewRateWindows.entries()) {
      if (now > v.resetAt) linkPreviewRateWindows.delete(k);
    }
    while (linkPreviewRateWindows.size >= 5000) {
      const oldestKey = linkPreviewRateWindows.keys().next().value;
      if (oldestKey === undefined) break;
      linkPreviewRateWindows.delete(oldestKey);
    }
  }
  const entry = linkPreviewRateWindows.get(uid);
  if (!entry || now > entry.resetAt) {
    linkPreviewRateWindows.set(uid, { count: 1, resetAt: now + LINK_PREVIEW_RATE_WINDOW_MS });
    return true;
  }
  if (entry.count >= LINK_PREVIEW_RATE_MAX) return false;
  entry.count += 1;
  return true;
}

async function readBoundedResponseText(response, maxBytes = LINK_PREVIEW_MAX_BYTES) {
  if (!response?.body || typeof response.body.getReader !== 'function') {
    return (await response.text()).slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (totalBytes < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - totalBytes;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        totalBytes += remaining;
        await reader.cancel().catch(() => null);
        break;
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    reader.releaseLock?.();
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

// Express handler for /api/link-preview (Spark-plan fallback for scrapeLink callable)
export async function handleLinkPreviewRequest(req, res, verifyTokenClaims) {
  try {
    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const claims = await verifyTokenClaims(token);
    if (!claims?.uid) {
      return res.status(401).json({ error: 'Invalid Firebase ID token.' });
    }
    if (!checkLinkPreviewRateLimit(claims.uid)) {
      return res.status(429).json({ error: 'Too many link preview requests.' });
    }

    const parsed = await assertSafeExternalUrl(req.body?.url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const response = await fetch(parsed.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'User-Agent': 'ArvdoulLinkPreview/1.0',
        Accept: 'text/html,application/xhtml+xml',
      },
    }).finally(() => clearTimeout(timer));

    if (!response.ok || response.status >= 300) {
      await response.body?.cancel?.().catch(() => null);
      return res.json({
        url: parsed.toString(),
        title: parsed.hostname,
        description: '',
        image: '',
        siteName: parsed.hostname,
      });
    }

    const rawHtml = await readBoundedResponseText(response, LINK_PREVIEW_MAX_BYTES);
    const pickMeta = (prop) => {
      const re = new RegExp(
        `<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']{1,500})["']` +
          `|<meta[^>]+content=["']([^"']{1,500})["'][^>]+(?:property|name)=["']${prop}["']`,
        'i'
      );
      const m = rawHtml.match(re);
      return (m?.[1] || m?.[2] || '').trim();
    };
    const titleMatch = rawHtml.match(/<title[^>]*>([^<]{1,200})<\/title>/i);

    return res.json({
      url: parsed.toString(),
      title: pickMeta('og:title') || pickMeta('twitter:title') || titleMatch?.[1]?.trim() || parsed.hostname,
      description: pickMeta('og:description') || pickMeta('description') || '',
      image: safePreviewImage(pickMeta('og:image') || pickMeta('twitter:image') || '', parsed.origin),
      siteName: pickMeta('og:site_name') || parsed.hostname,
    });
  } catch (err) {
    const status = Number(err?.status) >= 400 && Number(err?.status) < 600 ? Number(err.status) : 400;
    return res.status(status).json({ error: err?.message || 'Link preview failed' });
  }
}
