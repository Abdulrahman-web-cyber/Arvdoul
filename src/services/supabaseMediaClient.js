// src/services/supabaseMediaClient.js
//
// Unified browser/runtime client for Arvdoul's Supabase Storage hybrid layer.
// Handles Firebase ID token attachment, signed upload authorization, XHR
// progress + AbortController cancellation, bounded retry, batch signed URL
// resolution with JWT expiry detection, owner-scoped offline retry queue, and
// transparent passthrough for legacy Firebase Storage URLs.

import { logger } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
import {
  inspectUploadMagicBytesWithMime,
  SAFE_RASTER_IMAGE_MIMES,
} from '../utils/imageUploadUtils.js';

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

export const UPLOAD_STATES = Object.freeze({
  SELECTED: 'selected',
  VALIDATING: 'validating',
  READY: 'ready',
  UPLOADING: 'uploading',
  PROCESSING: 'processing',
  COMPLETED: 'completed',
  VALIDATION_FAILED: 'validation_failed',
  UPLOAD_TIMEOUT: 'upload_timeout',
  NETWORK_LOST: 'network_lost',
  PERMISSION_DENIED: 'permission_denied',
  STORAGE_QUOTA_EXCEEDED: 'storage_quota_exceeded',
  PARTIAL_UPLOAD_INCOMPLETE: 'partial_upload_incomplete',
  CONFLICT_ERROR: 'conflict_error',
  CANCELLED: 'cancelled',
});

export function getConfiguredSupabaseUrl() {
  try {
    return String(import.meta.env?.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function getEdgeMediaGatewayUrl() {
  const supabaseUrl = getConfiguredSupabaseUrl();
  return supabaseUrl ? `${supabaseUrl}/functions/v1/media-gateway` : '';
}

function isStaticHostingOrigin() {
  if (typeof window === 'undefined' || !window.location?.hostname) return false;
  const host = String(window.location.hostname).toLowerCase();
  return (
    host === 'arvdoul-8057b.web.app' ||
    host === 'arvdoul-8057b.firebaseapp.com' ||
    host === 'arvdoul.com' ||
    host === 'www.arvdoul.com' ||
    host.endsWith('.web.app') ||
    host.endsWith('.firebaseapp.com')
  );
}

export function getMediaApiBaseUrl() {
  try {
    const explicit =
      import.meta.env?.VITE_MEDIA_API_BASE_URL ||
      import.meta.env?.VITE_API_BASE_URL ||
      '';
    const trimmed = String(explicit).trim().replace(/\/+$/, '');
    if (trimmed) return trimmed;
    if (isStaticHostingOrigin()) {
      return getEdgeMediaGatewayUrl();
    }
    return '';
  } catch {
    return '';
  }
}

export function buildMediaEndpoint(routePath, baseOverride = undefined) {
  const cleanRoute = routePath.startsWith('/') ? routePath : `/${routePath}`;
  const base = baseOverride !== undefined ? String(baseOverride || '').trim().replace(/\/+$/, '') : getMediaApiBaseUrl();
  if (!base) return cleanRoute;
  // Supabase Edge Function `media-gateway` expects `/media-gateway/<subpath>` without `/api/media` duplication
  if (base.includes('/functions/v1/media-gateway')) {
    const sub = cleanRoute.replace(/^\/api\/media/, '') || '/';
    return `${base}${sub.startsWith('/') ? sub : `/${sub}`}`;
  }
  return `${base}${cleanRoute}`;
}

export function getEdgeLifecycleEndpoint() {
  const supabaseUrl = getConfiguredSupabaseUrl();
  return supabaseUrl ? `${supabaseUrl}/functions/v1/media-lifecycle` : '';
}

export function isHtmlGatewayResponse(contentType, bodyText) {
  const ct = String(contentType || '').toLowerCase();
  const sample = String(bodyText || '').trimStart().slice(0, 160).toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml')) return true;
  return sample.startsWith('<!doctype html') || sample.startsWith('<html');
}

export function classifyUploadFailureState(err) {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  if (code === 'storage/canceled' || err?.name === 'AbortError') return UPLOAD_STATES.CANCELLED;
  if (code === 'storage/retry-limit-exceeded' || msg.includes('timed out')) return UPLOAD_STATES.UPLOAD_TIMEOUT;
  if (code === 'storage/quota-exceeded') return UPLOAD_STATES.STORAGE_QUOTA_EXCEEDED;
  if (code === 'storage/object-already-exists') return UPLOAD_STATES.CONFLICT_ERROR;
  if (code === 'storage/unauthorized' || code === 'storage/unauthenticated') return UPLOAD_STATES.PERMISSION_DENIED;
  if (code === 'storage/invalid-argument' || code === 'storage/bucket-not-found' || code === 'storage/backend-unconfigured' || code === 'supabase_unconfigured') return UPLOAD_STATES.VALIDATION_FAILED;
  if (code === 'storage/partial-upload') return UPLOAD_STATES.PARTIAL_UPLOAD_INCOMPLETE;
  if (msg.includes('network') || msg.includes('failed to fetch') || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return UPLOAD_STATES.NETWORK_LOST;
  }
  return UPLOAD_STATES.PARTIAL_UPLOAD_INCOMPLETE;
}

export function createStorageError(code, message, original = null, status = null) {
  const err = new Error(message || 'Storage operation failed');
  err.code = code || 'storage/unknown';
  if (Number.isFinite(Number(status)) && Number(status) > 0) err.status = Number(status);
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

async function getFirebaseAppCheckToken() {
  try {
    const { appCheckEnabled, getAppCheckInstance } = await import('../firebase/firebase.js');
    if (!appCheckEnabled) return '';
    const appCheck = await getAppCheckInstance();
    if (!appCheck) return '';
    const { getToken } = await import('firebase/app-check');
    const result = await getToken(appCheck, false);
    return result?.token || '';
  } catch (error) {
    logger.debug('[supabaseMediaClient] App Check token unavailable', { error: error?.message });
    return '';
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

async function apiJsonRequest(endpoint, { method = 'POST', body = undefined, optionalAuth = false, idToken = '', signal = undefined } = {}) {
  const primaryBase = getMediaApiBaseUrl();
  const edgeFallbackBase = getEdgeMediaGatewayUrl();
  const canTryEdgeFallback =
    Boolean(edgeFallbackBase) &&
    !primaryBase.includes('/functions/v1/media-gateway') &&
    endpoint.startsWith('/api/media/');
  const token = idToken || (await getFirebaseIdToken({ optional: optionalAuth }));
  const appCheckToken = await getFirebaseAppCheckToken();
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (appCheckToken) headers['X-Firebase-AppCheck'] = appCheckToken;

  const execute = async (targetBase) => {
    const resolvedUrl = buildMediaEndpoint(endpoint, targetBase);
    const res = await fetch(resolvedUrl, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
    const contentType = typeof res.headers?.get === 'function' ? res.headers.get('content-type') : '';
    const text = await res.text();
    if (isHtmlGatewayResponse(contentType, text)) {
      return { htmlFallback: true, res, data: {} };
    }
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text };
    }
    return { htmlFallback: false, res, data };
  };

  let result;
  try {
    result = await execute(primaryBase);
  } catch (networkErr) {
    if (!canTryEdgeFallback) throw networkErr;
    result = await execute(edgeFallbackBase);
  }
  const shouldFallbackToEdge =
    canTryEdgeFallback &&
    (result.htmlFallback || result.res.status === 404 || result.res.status >= 500);

  if (shouldFallbackToEdge) {
    result = await execute(edgeFallbackBase);
  }

  if (result.htmlFallback) {
    throw createStorageError(
      'storage/backend-unconfigured',
      'Media API gateway returned HTML (static SPA fallback). Set VITE_MEDIA_API_BASE_URL or deploy Supabase Edge Function media-gateway with VITE_SUPABASE_URL.'
    );
  }

  const { res, data } = result;
  if (!res.ok) {
    const code = data?.code || (res.status === 401 ? 'storage/unauthenticated' : res.status === 403 ? 'storage/unauthorized' : res.status === 404 ? 'storage/object-not-found' : 'storage/unknown');
    throw createStorageError(code, data?.error || data?.message || `Media API request failed (${res.status})`, null, res.status);
  }
  return data;
}

function uploadViaXhrOrFetch({
  signedUploadUrl,
  file,
  contentType,
  onProgress,
  signal,
  timeoutMs = 120000,
  progressRange = [4, 90],
  confirmProgress = 93,
}) {
  if (signal?.aborted) {
    return Promise.reject(createStorageError('storage/canceled', 'Upload cancelled'));
  }

  const [minPct, maxPct] = progressRange;
  const spanPct = Math.max(1, maxPct - minPct);
  const fileTotalBytes = Number(file?.size || 0);

  // Prefer XMLHttpRequest in browsers for real upload progress events + instant abort
  if (typeof XMLHttpRequest !== 'undefined') {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      let settled = false;
      let highestBytes = 0;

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
        try { xhr.abort(); } catch (error) { logIgnored('src/services/supabaseMediaClient.js:386')(error); /* noop */ }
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
          const total = Number(evt.total || fileTotalBytes || 0);
          const loadedRaw = Number(evt.loaded || 0);
          const loaded = Math.max(highestBytes, total > 0 ? Math.min(total, loadedRaw) : loadedRaw);
          highestBytes = loaded;
          const pct = total > 0 ? Math.min(maxPct, minPct + Math.round((loaded / total) * spanPct)) : minPct;
          onProgress?.({
            progress: pct,
            bytesTransferred: loaded,
            totalBytes: total,
            phase: 'uploading',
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
            progress: confirmProgress,
            bytesTransferred: fileTotalBytes,
            totalBytes: fileTotalBytes,
            phase: 'confirming',
            state: 'running',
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
      progress: confirmProgress,
      bytesTransferred: fileTotalBytes,
      totalBytes: fileTotalBytes,
      phase: 'confirming',
      state: 'running',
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
  const emitState = (state, extra = {}) => {
    try {
      options.onStateChange?.({ state, path: storagePath, ...extra });
    } catch (error) { logIgnored('src/services/supabaseMediaClient.js:486')(error);
      // Never abort upload due to UI listener callback errors
    }
  };

  emitState(UPLOAD_STATES.SELECTED);
  emitState(UPLOAD_STATES.VALIDATING);

  if (!file) {
    const err = createStorageError('storage/invalid-argument', 'File is required.');
    emitState(UPLOAD_STATES.VALIDATION_FAILED, { error: err });
    throw err;
  }
  if (!storagePath || typeof storagePath !== 'string') {
    const err = createStorageError('storage/invalid-argument', 'Valid storage path is required.');
    emitState(UPLOAD_STATES.VALIDATION_FAILED, { error: err });
    throw err;
  }
  const fileSize = Number(file.size || 0);
  if (fileSize > SUPABASE_MAX_OBJECT_BYTES) {
    const err = createStorageError('storage/quota-exceeded', 'File exceeds the 50 MiB storage object limit.');
    emitState(UPLOAD_STATES.STORAGE_QUOTA_EXCEEDED, { error: err });
    throw err;
  }

  let contentType = options.contentType || file.type || 'application/octet-stream';
  if (options.skipMagicCheck !== true && typeof file.slice === 'function') {
    const magic = await inspectUploadMagicBytesWithMime(file, contentType);
    if (!magic.valid) {
      const err = createStorageError('storage/invalid-argument', magic.reason || 'Suspicious or disallowed file signature.');
      emitState(UPLOAD_STATES.VALIDATION_FAILED, { error: err });
      throw err;
    }
    if (
      ((!contentType || contentType === 'application/octet-stream') || contentType.startsWith('image/')) &&
      magic.detectedMime &&
      SAFE_RASTER_IMAGE_MIMES.includes(magic.detectedMime)
    ) {
      contentType = magic.detectedMime;
    }
  }

  // Normalize optional `import.meta.env.VITE_SUPABASE_URL` usage cleanly
  const supabaseBaseUrl = getConfiguredSupabaseUrl();
  emitState(UPLOAD_STATES.READY, { supabaseConfigured: Boolean(supabaseBaseUrl) });

  const resolvedToken = options.idToken || (await getFirebaseIdToken({ optional: false }));

  options.onProgress?.({
    progress: 4,
    bytesTransferred: 0,
    totalBytes: fileSize,
    phase: 'authorizing',
    state: 'running',
  });

  const nonRetryable = new Set([
    'storage/unauthorized',
    'storage/unauthenticated',
    'storage/canceled',
    'storage/quota-exceeded',
    'storage/invalid-argument',
    'storage/object-already-exists',
    'storage/bucket-not-found',
    'storage/backend-unconfigured',
    'supabase_unconfigured',
  ]);

  const maxAttempts = Math.max(1, Number(options.maxRetries ?? 3));
  let authzPayload = null;
  let lastErr = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (options.signal?.aborted) {
      const abortErr = createStorageError('storage/canceled', 'Upload cancelled');
      emitState(UPLOAD_STATES.CANCELLED, { error: abortErr });
      throw abortErr;
    }
    try {
      authzPayload = await apiJsonRequest('/api/media/upload-url', {
        method: 'POST',
        idToken: resolvedToken,
        body: {
          path: storagePath,
          mimeType: contentType,
          fileSize,
          fileName: file.name || storagePath.split('/').pop() || 'upload',
          visibility: options.visibility || 'public',
          replace: Boolean(options.replace),
          entityId: options.entityId || options.postId || options.communityId || '',
        },
        signal: options.signal,
      });

      emitState(UPLOAD_STATES.UPLOADING, { bucket: authzPayload.bucket, objectKey: authzPayload.objectKey });

      await uploadViaXhrOrFetch({
        signedUploadUrl: authzPayload.signedUploadUrl,
        file,
        contentType,
        onProgress: options.onProgress,
        signal: options.signal,
        timeoutMs: options.timeoutMs || 120000,
        progressRange: [4, 90],
        confirmProgress: 93,
      });

      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (err?.name === 'AbortError' || options.signal?.aborted) {
        const abortErr = createStorageError('storage/canceled', 'Upload cancelled', err);
        emitState(UPLOAD_STATES.CANCELLED, { error: abortErr });
        throw abortErr;
      }
      if (attempt >= maxAttempts || nonRetryable.has(err?.code)) {
        emitState(classifyUploadFailureState(err), { error: err });
        throw err;
      }
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }

  if (lastErr) {
    emitState(classifyUploadFailureState(lastErr), { error: lastErr });
    throw lastErr;
  }

  emitState(UPLOAD_STATES.PROCESSING, { bucket: authzPayload.bucket, objectKey: authzPayload.objectKey });
  const actualPath = authzPayload.path;

  let confirmPayload = null;
  if (options.skipConfirm !== true) {
    const confirmBody = {
      path: actualPath,
      mimeType: contentType,
      fileSize,
      visibility: options.visibility || 'public',
      entityId: options.entityId || options.postId || options.communityId || '',
      returnSignedUrl: !authzPayload.publicUrl,
      expiresIn: options.expiresIn || 1800,
    };
    const fatalConfirmCodes = new Set([
      'storage/object-not-found',
      'storage/unauthorized',
      'storage/unauthenticated',
      'storage/invalid-argument',
      'storage/backend-unconfigured',
      'storage/bucket-not-found',
    ]);
    for (let confirmAttempt = 1; confirmAttempt <= 2; confirmAttempt += 1) {
      try {
        confirmPayload = await apiJsonRequest('/api/media/confirm', {
          method: 'POST',
          idToken: resolvedToken,
          body: confirmBody,
          signal: options.signal,
        });
        break;
      } catch (confirmErr) {
        if (confirmErr?.name === 'AbortError' || options.signal?.aborted) {
          throw createStorageError('storage/canceled', 'Upload cancelled', confirmErr);
        }
        const status = Number(confirmErr?.status || 0);
        const isFatal =
          fatalConfirmCodes.has(confirmErr?.code) ||
          (status >= 400 && status < 500 && status !== 429 && status !== 408);
        if (isFatal || confirmAttempt >= 2) {
          emitState(classifyUploadFailureState(confirmErr), { error: confirmErr });
          throw confirmErr;
        }
        await new Promise((r) => setTimeout(r, 350));
      }
    }
  }

  let downloadURL = authzPayload.publicUrl || confirmPayload?.signedUrl || confirmPayload?.url || null;
  let expiresAt = confirmPayload?.expiresAt || null;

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
    cacheSignedUrl(actualPath, downloadURL, expiresAt, Boolean(authzPayload.publicUrl));
  }

  options.onProgress?.({
    progress: 100,
    bytesTransferred: fileSize,
    totalBytes: fileSize,
    phase: 'completed',
    state: 'success',
  });
  emitState(UPLOAD_STATES.COMPLETED, { actualPath, downloadURL });

  return {
    success: true,
    uploadState: UPLOAD_STATES.COMPLETED,
    path: actualPath,
    bucket: authzPayload.bucket,
    objectKey: authzPayload.objectKey,
    isPublic: Boolean(authzPayload.isPublic),
    downloadURL,
    url: downloadURL,
    expiresAt,
    size: fileSize,
    type: contentType,
    name: file.name || actualPath.split('/').pop(),
    metadata: {
      fullPath: actualPath,
      name: actualPath.split('/').pop(),
      size: fileSize,
      contentType,
      customMetadata: {
        ...(options.metadata || {}),
        storageProvider: 'supabase',
        bucket: authzPayload.bucket,
      },
    },
  };
}

export async function rollbackUploadedMedia(pathOrUrl) {
  if (!pathOrUrl) return { success: false, skipped: true };
  try {
    return await deleteMediaFromSupabase(pathOrUrl);
  } catch (err) {
    logger.warn('[SupabaseMedia] Rollback cleanup skipped/failed:', err?.message);
    return { success: false, error: err?.message || 'Rollback failed' };
  }
}

export async function checkMediaGatewayHealth() {
  const primaryBase = getMediaApiBaseUrl();
  const edgeBase = getEdgeMediaGatewayUrl();
  const candidates = Array.from(new Set([primaryBase, edgeBase].filter((v) => v !== undefined && (v === '' || Boolean(v)))));
  let lastError = 'Media gateway unreachable';

  for (const base of candidates) {
    const endpoint = buildMediaEndpoint('/api/media/health', base);
    try {
      const res = await fetch(endpoint, { method: 'GET' });
      const ct = typeof res.headers?.get === 'function' ? res.headers.get('content-type') : '';
      const text = await res.text();
      if (isHtmlGatewayResponse(ct, text)) {
        lastError = 'Static SPA HTML fallback intercepted /api/media/health. Configure VITE_MEDIA_API_BASE_URL or deploy media-gateway.';
        continue;
      }
      const json = text ? JSON.parse(text) : {};
      if (res.status === 503 && json?.code === 'supabase_unconfigured' && base !== edgeBase && edgeBase) {
        lastError = json?.error || 'Local Express Supabase credentials not set';
        continue;
      }
      return {
        healthy: Boolean(res.ok && json?.status !== 'error' && json?.configured !== false),
        status: res.ok ? (json?.status || 'ok') : 'degraded',
        gateway: base.includes('/functions/v1/media-gateway') ? 'supabase-edge' : (base ? 'external-express' : 'same-origin-express'),
        ...json,
      };
    } catch (err) {
      lastError = err?.message || 'Media gateway unreachable';
    }
  }

  return {
    healthy: false,
    status: 'unconfigured',
    code: 'storage/backend-unconfigured',
    error: lastError,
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

  const urlPromise = requestPromise.then((r) => r?.url || null);
  urlPromise.catch(logIgnored('supabaseMediaClient:inflight-signed-url'));
  inflightUrlRequests.set(inflightKey, urlPromise);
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
  const primaryBase = getMediaApiBaseUrl();
  const edgeBase = getEdgeMediaGatewayUrl();
  const token = await getFirebaseIdToken({ optional: true });
  const appCheckToken = await getFirebaseAppCheckToken();
  const headers = {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(appCheckToken ? { 'X-Firebase-AppCheck': appCheckToken } : {}),
  };
  const qs = `/api/media/metadata?path=${encodeURIComponent(storagePath)}`;
  const execute = async (base) => {
    const res = await fetch(buildMediaEndpoint(qs, base), { headers });
    const ct = typeof res.headers?.get === 'function' ? res.headers.get('content-type') : '';
    const text = await res.text();
    if (isHtmlGatewayResponse(ct, text)) return { htmlFallback: true, res, data: {} };
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = {};
    }
    return { htmlFallback: false, res, data };
  };
  const canEdgeMetaFallback = Boolean(edgeBase && !primaryBase.includes('/functions/v1/media-gateway'));
  let result;
  try {
    result = await execute(primaryBase);
  } catch (networkErr) {
    if (!canEdgeMetaFallback) throw networkErr;
    result = await execute(edgeBase);
  }
  if (canEdgeMetaFallback && (result.htmlFallback || result.res.status === 404 || result.res.status >= 500)) {
    result = await execute(edgeBase);
  }
  if (result.htmlFallback) {
    throw createStorageError(
      'storage/backend-unconfigured',
      'Media metadata endpoint returned HTML (SPA fallback). Configure VITE_MEDIA_API_BASE_URL or deploy media-gateway.'
    );
  }
  if (!result.res.ok) {
    throw createStorageError(result.data?.code || 'storage/unknown', result.data?.error || 'Failed to read metadata', null, result.res.status);
  }
  return result.data?.metadata || null;
}

export async function listMediaFromSupabase(prefixPath, options = {}) {
  if (!prefixPath || typeof prefixPath !== 'string') return [];
  const data = await apiJsonRequest('/api/media/list', {
    method: 'POST',
    optionalAuth: false,
    body: {
      path: prefixPath,
      limit: Math.min(200, Math.max(1, Number(options.maxResults || options.limit || 100))),
      offset: Math.max(0, Number(options.offset || 0)),
    },
  });
  return Array.isArray(data?.items) ? data.items : [];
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
