// src/services/supabaseMediaClient.js
//
// Unified browser/runtime client for Arvdoul's Supabase Storage hybrid layer.
// Handles Firebase ID token attachment, signed upload authorization, XHR
// progress + AbortController cancellation, bounded retry, batch signed URL
// resolution with JWT expiry detection, owner-scoped offline retry queue, and
// transparent passthrough for legacy Firebase Storage URLs.

import { logger } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
import { inspectUploadMagicBytes } from '../utils/imageUploadUtils.js';

const SIGNED_URL_CACHE_MAX = 600;
const SIGNED_URL_REFRESH_BUFFER_MS = 120 * 1000;
export const SUPABASE_MAX_OBJECT_BYTES = 50 * 1024 * 1024; // 50 MiB Supabase Free object ceiling
const OFFLINE_QUEUE_DB = 'arvdoul_media_upload_queue_v1';
const OFFLINE_QUEUE_STORE = 'pending_uploads';

const CANONICAL_BUCKETS = new Set([
  'avatars', 'posts', 'videos', 'thumbnails', 'sounds', 'comments', 'events',
  'stories', 'messages', 'communities', 'group-photos', 'audio_exports', 'temp', 'users',
  'post-images', 'post-videos', 'vibes-media', 'sparks-media', 'audio-media',
  'chat-attachments', 'verification-documents', 'moderation-evidence',
]);

const PRIVATE_BUCKETS = new Set([
  'stories', 'messages', 'communities', 'group-photos', 'audio_exports', 'temp', 'users',
  'post-images', 'post-videos', 'vibes-media', 'sparks-media', 'audio-media',
  'chat-attachments', 'verification-documents', 'moderation-evidence',
]);

const resolvedUrlCache = new Map(); // storagePath -> { url, expiresAt, isPublic }
const inflightUrlRequests = new Map(); // storagePath -> Promise<string|null>

export function getConfiguredSupabaseUrl() {
  try {
    return String(import.meta.env?.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function createStorageError(code, message, original = null) {
  const err = new Error(message || 'Storage operation failed');
  err.code = code || 'storage/unknown';
  if (err.code === 'storage/canceled') err.name = 'AbortError';
  if (original) err.originalError = original;
  return err;
}

export function isLegacyFirebaseStorageUrl(value) {
  if (typeof value !== 'string') return false;
  return /firebasestorage\.googleapis\.com|firebasestorage\.app|^gs:\/\//i.test(value.trim());
}

export function extractSupabaseStoragePath(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('supabase://')) {
    const clean = trimmed.slice('supabase://'.length).replace(/^\/+/, '');
    const first = clean.split('/')[0];
    return CANONICAL_BUCKETS.has(first) ? clean : null;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const match = parsed.pathname.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+)$/);
      if (!match) return null;
      const bucket = decodeURIComponent(match[1]);
      if (!CANONICAL_BUCKETS.has(bucket)) return null;
      const key = match[2]
        .split('/')
        .map((s) => decodeURIComponent(s))
        .join('/');
      return `${bucket}/${key}`;
    } catch {
      return null;
    }
  }

  if (/^(blob:|data:|\/)/i.test(trimmed)) return null;
  const firstSeg = trimmed.split('/')[0];
  return CANONICAL_BUCKETS.has(firstSeg) && trimmed.split('/').length >= 3 ? trimmed : null;
}

export function isSupabaseStorageUrl(input) {
  return typeof input === 'string' && /\/storage\/v1\/object\/(?:public|sign|authenticated)\//i.test(input);
}

export function isSignedUrlExpiringSoon(url, bufferMs = SIGNED_URL_REFRESH_BUFFER_MS) {
  if (typeof url !== 'string' || !url.includes('/storage/v1/object/sign/')) return false;
  try {
    const parsed = new URL(url, 'https://placeholder.local');
    const token = parsed.searchParams.get('token');
    if (!token) return true;
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const norm = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm + '='.repeat((4 - (norm.length % 4)) % 4);
    const decoded = typeof atob === 'function'
      ? JSON.parse(atob(pad))
      : JSON.parse(Buffer.from(pad, 'base64').toString('utf8'));
    const expMs = Number(decoded?.exp || 0) * 1000;
    if (!Number.isFinite(expMs) || expMs <= 0) return true;
    return expMs - bufferMs <= Date.now();
  } catch {
    return true;
  }
}

function cacheSignedUrl(storagePath, url, expiresAt, isPublic) {
  if (!storagePath || !url) return;
  if (resolvedUrlCache.has(storagePath)) {
    resolvedUrlCache.delete(storagePath);
  }
  resolvedUrlCache.set(storagePath, {
    url,
    expiresAt: isPublic ? null : (expiresAt || Date.now() + 15 * 60 * 1000),
    isPublic: Boolean(isPublic),
  });
  while (resolvedUrlCache.size > SIGNED_URL_CACHE_MAX) {
    const oldest = resolvedUrlCache.keys().next().value;
    if (!oldest) break;
    resolvedUrlCache.delete(oldest);
  }
}

function getCachedSignedUrl(storagePath) {
  const entry = resolvedUrlCache.get(storagePath);
  if (!entry) return null;
  if (entry.isPublic) return entry.url;
  if (entry.expiresAt && entry.expiresAt - SIGNED_URL_REFRESH_BUFFER_MS > Date.now()) {
    return entry.url;
  }
  resolvedUrlCache.delete(storagePath);
  return null;
}

export function invalidateCachedMediaUrl(pathOrUrl) {
  const storagePath = extractSupabaseStoragePath(pathOrUrl) || pathOrUrl;
  if (storagePath) {
    resolvedUrlCache.delete(storagePath);
    inflightUrlRequests.delete(storagePath);
  }
}

export function clearMediaUrlCache() {
  resolvedUrlCache.clear();
  inflightUrlRequests.clear();
}

async function getFirebaseIdToken({ optional = false } = {}) {
  try {
    let auth = typeof window !== 'undefined' ? window._arvdoul_auth : null;
    if (!auth) {
      const { getAuthInstance } = await import('../firebase/firebase.js');
      auth = await getAuthInstance().catch(() => null);
    }
    const user = auth?.currentUser;
    if (!user || typeof user.getIdToken !== 'function') {
      if (optional) return '';
      throw createStorageError('storage/unauthenticated', 'You must be signed in to perform this storage operation.');
    }
    const token = await user.getIdToken();
    if (!token && !optional) {
      throw createStorageError('storage/unauthenticated', 'Could not obtain Firebase authentication token.');
    }
    return token || '';
  } catch (err) {
    if (optional) return '';
    if (err?.code?.startsWith?.('storage/')) throw err;
    throw createStorageError('storage/unauthenticated', err?.message || 'Authentication required.', err);
  }
}

async function getCurrentUid() {
  try {
    let auth = typeof window !== 'undefined' ? window._arvdoul_auth : null;
    if (!auth) {
      const { getAuthInstance } = await import('../firebase/firebase.js');
      auth = await getAuthInstance().catch(() => null);
    }
    return auth?.currentUser?.uid || null;
  } catch {
    return null;
  }
}

async function apiJsonRequest(endpoint, { method = 'POST', body = undefined, optionalAuth = false, signal = undefined } = {}) {
  const token = await getFirebaseIdToken({ optional: optionalAuth });
  const headers = { 'Content-Type': 'application/json' };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(endpoint, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    const code = data?.code || (res.status === 401 ? 'storage/unauthenticated' : res.status === 403 ? 'storage/unauthorized' : res.status === 404 ? 'storage/object-not-found' : 'storage/unknown');
    throw createStorageError(code, data?.error || data?.message || `Media API request failed (${res.status})`);
  }
  return data;
}

function uploadViaXhrOrFetch({ signedUploadUrl, file, contentType, onProgress, signal, timeoutMs = 120000 }) {
  if (signal?.aborted) {
    return Promise.reject(createStorageError('storage/canceled', 'Upload cancelled'));
  }

  // Prefer XMLHttpRequest in browsers for real upload progress events + instant abort
  if (typeof XMLHttpRequest !== 'undefined') {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      let settled = false;

      const cleanup = () => {
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
        }
      };

      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onAbort = () => {
        try { xhr.abort(); } catch { /* noop */ }
        finishReject(createStorageError('storage/canceled', 'Upload cancelled'));
      };

      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      xhr.open('PUT', signedUploadUrl, true);
      xhr.timeout = timeoutMs;
      if (contentType) {
        xhr.setRequestHeader('Content-Type', contentType);
      }

      if (xhr.upload) {
        xhr.upload.onprogress = (evt) => {
          const total = Number(evt.total || file?.size || 0);
          const loaded = Number(evt.loaded || 0);
          const pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
          onProgress?.({
            progress: pct,
            bytesTransferred: loaded,
            totalBytes: total,
            state: 'running',
          });
        };
      }

      xhr.onload = () => {
        if (settled) return;
        settled = true;
        cleanup();
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress?.({
            progress: 100,
            bytesTransferred: file?.size || 0,
            totalBytes: file?.size || 0,
            state: 'success',
          });
          resolve({ status: xhr.status });
        } else {
          const code = xhr.status === 409 ? 'storage/object-already-exists' : xhr.status === 403 ? 'storage/unauthorized' : xhr.status === 413 ? 'storage/quota-exceeded' : 'storage/unknown';
          reject(createStorageError(code, `Upload failed with status ${xhr.status}: ${xhr.responseText || xhr.statusText}`));
        }
      };

      xhr.onerror = () => {
        finishReject(createStorageError('storage/unknown', 'Network error while uploading media.'));
      };
      xhr.ontimeout = () => {
        finishReject(createStorageError('storage/retry-limit-exceeded', 'Media upload timed out.'));
      };
      xhr.onabort = () => {
        finishReject(createStorageError('storage/canceled', 'Upload cancelled'));
      };

      try {
        xhr.send(file);
      } catch (sendErr) {
        finishReject(createStorageError('storage/unknown', sendErr?.message || 'Failed to send file.', sendErr));
      }
    });
  }

  // Fallback to fetch for headless Node/Jest environments
  return fetch(signedUploadUrl, {
    method: 'PUT',
    headers: contentType ? { 'Content-Type': contentType } : undefined,
    body: file,
    signal,
  }).then(async (res) => {
    if (!res.ok) {
      const txt = await res.text().catch(() => res.statusText);
      const code = res.status === 409 ? 'storage/object-already-exists' : res.status === 403 ? 'storage/unauthorized' : 'storage/unknown';
      throw createStorageError(code, `Upload failed (${res.status}): ${txt}`);
    }
    onProgress?.({
      progress: 100,
      bytesTransferred: file?.size || 0,
      totalBytes: file?.size || 0,
      state: 'success',
    });
    return { status: res.status };
  }).catch((err) => {
    if (err?.name === 'AbortError') {
      throw createStorageError('storage/canceled', 'Upload cancelled', err);
    }
    throw err;
  });
}

export async function uploadMediaToSupabase(file, storagePath, options = {}) {
  if (!file) throw createStorageError('storage/invalid-argument', 'File is required.');
  if (!storagePath || typeof storagePath !== 'string') {
    throw createStorageError('storage/invalid-argument', 'Valid storage path is required.');
  }
  if (Number(file.size || 0) > SUPABASE_MAX_OBJECT_BYTES) {
    throw createStorageError('storage/quota-exceeded', 'File exceeds the 50 MiB storage object limit.');
  }

  const contentType = options.contentType || file.type || 'application/octet-stream';
  if (options.skipMagicCheck !== true && typeof file.slice === 'function') {
    const magic = await inspectUploadMagicBytes(file, contentType);
    if (!magic.valid) {
      throw createStorageError('storage/invalid-argument', magic.reason || 'Suspicious or disallowed file signature.');
    }
  }

  // Normalize optional `import.meta.env.VITE_SUPABASE_URL` usage cleanly
  void getConfiguredSupabaseUrl();

  const nonRetryable = new Set([
    'storage/unauthorized',
    'storage/unauthenticated',
    'storage/canceled',
    'storage/quota-exceeded',
    'storage/invalid-argument',
    'storage/object-already-exists',
    'storage/bucket-not-found',
  ]);

  const maxAttempts = Math.max(1, Number(options.maxRetries ?? 3));
  let authzPayload = null;
  let lastErr = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (options.signal?.aborted) {
      throw createStorageError('storage/canceled', 'Upload cancelled');
    }
    try {
      authzPayload = await apiJsonRequest('/api/media/upload-url', {
        method: 'POST',
        body: {
          path: storagePath,
          mimeType: contentType,
          fileSize: Number(file.size || 0),
          fileName: file.name || storagePath.split('/').pop() || 'upload',
          visibility: options.visibility || 'public',
          replace: Boolean(options.replace),
        },
        signal: options.signal,
      });

      await uploadViaXhrOrFetch({
        signedUploadUrl: authzPayload.signedUploadUrl,
        file,
        contentType,
        onProgress: options.onProgress,
        signal: options.signal,
        timeoutMs: options.timeoutMs || 120000,
      });

      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (err?.name === 'AbortError' || options.signal?.aborted) {
        throw createStorageError('storage/canceled', 'Upload cancelled', err);
      }
      if (attempt >= maxAttempts || nonRetryable.has(err?.code)) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }

  if (lastErr) throw lastErr;

  const actualPath = authzPayload.path;
  let downloadURL = authzPayload.publicUrl;
  let expiresAt = null;

  if (!downloadURL) {
    const resolved = await resolveMediaUrlWithMeta(actualPath, {
      forceRefresh: true,
      postId: options.postId || '',
      communityId: options.communityId || '',
      expiresIn: options.expiresIn || 1800,
    });
    downloadURL = resolved?.url || '';
    expiresAt = resolved?.expiresAt || null;
  } else {
    cacheSignedUrl(actualPath, downloadURL, null, true);
  }

  return {
    success: true,
    path: actualPath,
    bucket: authzPayload.bucket,
    objectKey: authzPayload.objectKey,
    isPublic: Boolean(authzPayload.isPublic),
    downloadURL,
    url: downloadURL,
    expiresAt,
    size: Number(file.size || 0),
    type: contentType,
    name: file.name || actualPath.split('/').pop(),
    metadata: {
      fullPath: actualPath,
      name: actualPath.split('/').pop(),
      size: Number(file.size || 0),
      contentType,
      customMetadata: {
        ...(options.metadata || {}),
        storageProvider: 'supabase',
        bucket: authzPayload.bucket,
      },
    },
  };
}

export async function resolveMediaUrlWithMeta(input, options = {}) {
  if (!input || typeof input !== 'string') return { url: null, isPublic: false, expiresAt: null };
  const trimmed = input.trim();
  if (!trimmed) return { url: null, isPublic: false, expiresAt: null };

  // Keep blob:, data:, legacy Firebase URLs, or third-party CDN URLs intact
  if (/^(blob:|data:|\/)/i.test(trimmed) || isLegacyFirebaseStorageUrl(trimmed)) {
    return { url: trimmed, isPublic: false, expiresAt: null };
  }

  const storagePath = extractSupabaseStoragePath(trimmed);
  if (!storagePath) {
    return { url: trimmed, isPublic: true, expiresAt: null };
  }

  // If caller already has a valid public Supabase URL and isn't forcing download signing
  if (trimmed.includes('/storage/v1/object/public/') && !options.download && !options.forceRefresh) {
    cacheSignedUrl(storagePath, trimmed, null, true);
    return { url: trimmed, isPublic: true, expiresAt: null, path: storagePath };
  }

  // If caller passed an unexpired Supabase signed URL and isn't forcing refresh, avoid redundant network call
  if (isSupabaseStorageUrl(trimmed) && !isSignedUrlExpiringSoon(trimmed) && !options.forceRefresh) {
    return { url: trimmed, isPublic: false, expiresAt: null, path: storagePath };
  }

  if (!options.forceRefresh) {
    const cached = getCachedSignedUrl(storagePath);
    if (cached) {
      return { url: cached, isPublic: !PRIVATE_BUCKETS.has(storagePath.split('/')[0]), expiresAt: null, path: storagePath };
    }
  }

  const inflightKey = `${storagePath}::${options.postId || ''}::${options.download ? '1' : '0'}`;
  if (!options.forceRefresh && inflightUrlRequests.has(inflightKey)) {
    const url = await inflightUrlRequests.get(inflightKey);
    return { url, isPublic: false, expiresAt: null, path: storagePath };
  }

  const requestPromise = apiJsonRequest('/api/media/signed-url', {
    method: 'POST',
    optionalAuth: true,
    body: {
      path: storagePath,
      postId: options.postId || '',
      communityId: options.communityId || '',
      expiresIn: options.expiresIn || 1800,
      download: Boolean(options.download),
    },
  }).then((res) => {
    if (res?.url) {
      cacheSignedUrl(res.path || storagePath, res.url, res.expiresAt, res.isPublic);
      return res;
    }
    return { url: null, isPublic: false, expiresAt: null, path: storagePath };
  }).finally(() => {
    inflightUrlRequests.delete(inflightKey);
  });

  inflightUrlRequests.set(inflightKey, requestPromise.then((r) => r?.url || null));
  return requestPromise;
}

export async function resolveMediaUrl(input, options = {}) {
  const res = await resolveMediaUrlWithMeta(input, options);
  return res?.url || null;
}

export async function resolveMediaUrls(inputs, options = {}) {
  if (!Array.isArray(inputs) || inputs.length === 0) return [];
  const results = new Array(inputs.length);
  const toResolve = [];

  inputs.forEach((raw, idx) => {
    const val = typeof raw === 'string' ? raw : raw?.path || raw?.url;
    if (!val || typeof val !== 'string') {
      results[idx] = null;
      return;
    }
    if (/^(blob:|data:|\/)/i.test(val) || isLegacyFirebaseStorageUrl(val)) {
      results[idx] = val;
      return;
    }
    const storagePath = extractSupabaseStoragePath(val);
    if (!storagePath) {
      results[idx] = val;
      return;
    }
    if (val.includes('/storage/v1/object/public/') && !options.forceRefresh) {
      cacheSignedUrl(storagePath, val, null, true);
      results[idx] = val;
      return;
    }
    if (isSupabaseStorageUrl(val) && !isSignedUrlExpiringSoon(val) && !options.forceRefresh) {
      results[idx] = val;
      return;
    }
    const cached = !options.forceRefresh ? getCachedSignedUrl(storagePath) : null;
    if (cached) {
      results[idx] = cached;
      return;
    }
    toResolve.push({
      idx,
      path: storagePath,
      postId: typeof raw === 'object' ? raw?.postId || '' : options.postId || '',
      communityId: typeof raw === 'object' ? raw?.communityId || '' : options.communityId || '',
    });
  });

  for (let i = 0; i < toResolve.length; i += 50) {
    const batch = toResolve.slice(i, i + 50);
    try {
      const payload = await apiJsonRequest('/api/media/signed-urls', {
        method: 'POST',
        optionalAuth: true,
        body: {
          items: batch.map((b) => ({
            path: b.path,
            postId: b.postId,
            communityId: b.communityId,
          })),
          expiresIn: options.expiresIn || 1800,
        },
      });
      const resolvedList = Array.isArray(payload?.results) ? payload.results : [];
      batch.forEach((b, batchIdx) => {
        const itemRes = resolvedList[batchIdx];
        if (itemRes?.url) {
          cacheSignedUrl(itemRes.path || b.path, itemRes.url, itemRes.expiresAt, itemRes.isPublic);
          results[b.idx] = itemRes.url;
        } else {
          results[b.idx] = null;
        }
      });
    } catch (err) {
      logger.warn('[SupabaseMedia] Batch signed URL resolution failed:', err?.message);
      batch.forEach((b) => {
        results[b.idx] = null;
      });
    }
  }

  return results;
}

export async function deleteMediaFromSupabase(pathOrUrl) {
  const storagePath = extractSupabaseStoragePath(pathOrUrl);
  if (!storagePath) {
    return { success: false, notSupabase: true };
  }
  const res = await apiJsonRequest('/api/media/object', {
    method: 'DELETE',
    body: { path: storagePath },
  });
  invalidateCachedMediaUrl(storagePath);
  return res;
}

export async function batchDeleteMediaFromSupabase(paths) {
  const cleanPaths = (Array.isArray(paths) ? paths : [])
    .map((p) => extractSupabaseStoragePath(p))
    .filter(Boolean);
  if (cleanPaths.length === 0) return { success: true, results: [], errors: [], successful: 0, failed: 0 };
  const res = await apiJsonRequest('/api/media/batch-delete', {
    method: 'POST',
    body: { paths: cleanPaths },
  });
  cleanPaths.forEach((p) => invalidateCachedMediaUrl(p));
  return res;
}

export async function getMediaMetadataFromSupabase(pathOrUrl) {
  const storagePath = extractSupabaseStoragePath(pathOrUrl);
  if (!storagePath) return null;
  const token = await getFirebaseIdToken({ optional: true });
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(`/api/media/metadata?path=${encodeURIComponent(storagePath)}`, { headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw createStorageError(data?.code || 'storage/unknown', data?.error || 'Failed to read metadata');
  }
  return data?.metadata || null;
}

// ---------------------------------------------------------------------------
// Owner-scoped offline upload queue (IndexedDB with memory fallback)
// ---------------------------------------------------------------------------
const memoryOfflineQueue = new Map();

function openQueueDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(OFFLINE_QUEUE_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(OFFLINE_QUEUE_STORE)) {
          const store = db.createObjectStore(OFFLINE_QUEUE_STORE, { keyPath: 'id' });
          store.createIndex('ownerUid', 'ownerUid', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function enqueueOfflineMediaUpload({ file, path, options = {}, ownerUid = null }) {
  const uid = ownerUid || (await getCurrentUid());
  if (!uid) throw createStorageError('storage/unauthenticated', 'Sign in required to queue offline upload.');
  const id = `media_q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const entry = {
    id,
    ownerUid: uid,
    path,
    file,
    fileName: file?.name || 'upload',
    contentType: file?.type || 'application/octet-stream',
    visibility: options.visibility || 'public',
    createdAt: Date.now(),
    attempts: 0,
  };
  const db = await openQueueDb();
  if (!db) {
    memoryOfflineQueue.set(id, entry);
    return entry;
  }
  await new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_QUEUE_STORE, 'readwrite');
    tx.objectStore(OFFLINE_QUEUE_STORE).put(entry);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  return entry;
}

export async function flushOfflineMediaQueue(uid = null) {
  const activeUid = uid || (await getCurrentUid());
  if (!activeUid) return { processed: 0, failed: 0 };

  let entries = [];
  const db = await openQueueDb();
  if (!db) {
    entries = Array.from(memoryOfflineQueue.values()).filter((e) => e.ownerUid === activeUid);
  } else {
    entries = await new Promise((resolve) => {
      const tx = db.transaction(OFFLINE_QUEUE_STORE, 'readonly');
      const req = tx.objectStore(OFFLINE_QUEUE_STORE).index('ownerUid').getAll(activeUid);
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    });
  }

  let processed = 0;
  let failed = 0;
  for (const entry of entries) {
    if (entry.ownerUid !== activeUid) continue;
    try {
      await uploadMediaToSupabase(entry.file, entry.path, {
        visibility: entry.visibility,
        contentType: entry.contentType,
      });
      if (!db) {
        memoryOfflineQueue.delete(entry.id);
      } else {
        await new Promise((resolve) => {
          const tx = db.transaction(OFFLINE_QUEUE_STORE, 'readwrite');
          tx.objectStore(OFFLINE_QUEUE_STORE).delete(entry.id);
          tx.oncomplete = resolve;
          tx.onerror = resolve;
        });
      }
      processed += 1;
    } catch (err) {
      failed += 1;
      logger.warn('[SupabaseMedia] Offline queue item failed:', err?.message);
    }
  }
  return { processed, failed };
}

export async function purgeOfflineMediaQueueForOwner(uid) {
  if (!uid) return;
  for (const [id, entry] of memoryOfflineQueue.entries()) {
    if (entry.ownerUid === uid) memoryOfflineQueue.delete(id);
  }
  const db = await openQueueDb();
  if (!db) return;
  await new Promise((resolve) => {
    const tx = db.transaction(OFFLINE_QUEUE_STORE, 'readwrite');
    const store = tx.objectStore(OFFLINE_QUEUE_STORE);
    const req = store.index('ownerUid').getAllKeys(uid);
    req.onsuccess = () => {
      for (const k of req.result || []) store.delete(k);
    };
    tx.oncomplete = resolve;
    tx.onerror = resolve;
  });
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !globalThis.__arvdoulSupabaseMediaOnlineHooked) {
  globalThis.__arvdoulSupabaseMediaOnlineHooked = true;
  window.addEventListener('online', () => {
    flushOfflineMediaQueue().catch(logIgnored('supabaseMediaClient:online-flush'));
  });
}
