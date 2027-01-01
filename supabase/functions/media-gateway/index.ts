// supabase/functions/media-gateway/index.ts
//
// Serverless Supabase Edge Function implementing full parity with Express
// `/api/media/*` (`server/mediaRoutes.mjs` + `server/mediaAuth.mjs`) so media
// upload, confirmation, signed URL resolution, metadata, listing, deletion,
// and temp cleanup work reliably on Firebase Hosting (`arvdoul-8057b.web.app`),
// custom domains (`arvdoul.com`), mobile WebViews, and localhost without
// requiring a permanently running Node/Express gateway.
//
// Deploy with `--no-verify-jwt` because Arvdoul authenticates callers with
// Firebase Auth RS256 ID tokens verified inside this function via Google JWKs.

import {
  buildCorsHeaders,
  extractBearerToken,
  isVerifiedSessionClaims,
  isFirebaseAppCheckEnforced,
  jsonResponse,
  verifyFirebaseAppCheckToken,
  verifyFirebaseIdToken,
  type VerifiedFirebaseCaller,
} from '../_shared/firebaseAuth.ts';
import {
  firestoreGetDoc as adminFirestoreGetDoc,
  firestoreRunQuery as adminFirestoreRunQuery,
  getFirebaseAdminAvailability,
} from '../_shared/firebaseAdminRest.ts';
import { releaseUploadQuota, reserveUploadQuota } from '../_shared/uploadQuota.ts';

const PUBLIC_BUCKETS = new Set([
  'avatars', 'posts', 'videos', 'thumbnails', 'sounds', 'comments', 'events',
]);

const PRIVATE_BUCKETS = new Set([
  'stories', 'messages', 'communities', 'group-photos', 'audio_exports', 'temp', 'users',
  'post-images', 'post-videos', 'vibes-media', 'sparks-media', 'audio-media',
  'chat-attachments', 'verification-documents', 'moderation-evidence',
]);

const ALL_BUCKETS = new Set([...PUBLIC_BUCKETS, ...PRIVATE_BUCKETS]);

const BUCKET_RULES: Record<string, { maxSize: number; kind: string; isPublic: boolean; scope: string }> = {
  avatars: { maxSize: 10 * 1024 * 1024, kind: 'image', isPublic: true, scope: 'owner' },
  posts: { maxSize: 50 * 1024 * 1024, kind: 'media', isPublic: true, scope: 'owner' },
  videos: { maxSize: 50 * 1024 * 1024, kind: 'video', isPublic: true, scope: 'owner' },
  thumbnails: { maxSize: 10 * 1024 * 1024, kind: 'image', isPublic: true, scope: 'owner' },
  sounds: { maxSize: 25 * 1024 * 1024, kind: 'audio', isPublic: true, scope: 'owner' },
  comments: { maxSize: 25 * 1024 * 1024, kind: 'audio', isPublic: true, scope: 'owner' },
  events: { maxSize: 25 * 1024 * 1024, kind: 'image', isPublic: true, scope: 'owner' },

  stories: { maxSize: 50 * 1024 * 1024, kind: 'media', isPublic: false, scope: 'owner' },
  messages: { maxSize: 25 * 1024 * 1024, kind: 'message', isPublic: false, scope: 'conversation' },
  communities: { maxSize: 25 * 1024 * 1024, kind: 'image', isPublic: false, scope: 'owner' },
  'group-photos': { maxSize: 10 * 1024 * 1024, kind: 'image', isPublic: false, scope: 'owner' },
  audio_exports: { maxSize: 50 * 1024 * 1024, kind: 'audio', isPublic: false, scope: 'owner' },
  temp: { maxSize: 50 * 1024 * 1024, kind: 'temp', isPublic: false, scope: 'owner' },
  users: { maxSize: 50 * 1024 * 1024, kind: 'user_doc', isPublic: false, scope: 'owner' },

  'post-images': { maxSize: 25 * 1024 * 1024, kind: 'image', isPublic: false, scope: 'owner' },
  'post-videos': { maxSize: 50 * 1024 * 1024, kind: 'video', isPublic: false, scope: 'owner' },
  'vibes-media': { maxSize: 50 * 1024 * 1024, kind: 'media', isPublic: false, scope: 'owner' },
  'sparks-media': { maxSize: 50 * 1024 * 1024, kind: 'video', isPublic: false, scope: 'owner' },
  'audio-media': { maxSize: 20 * 1024 * 1024, kind: 'audio', isPublic: false, scope: 'owner' },
  'chat-attachments': { maxSize: 25 * 1024 * 1024, kind: 'message', isPublic: false, scope: 'conversation' },
  'verification-documents': { maxSize: 10 * 1024 * 1024, kind: 'verification', isPublic: false, scope: 'owner' },
  'moderation-evidence': { maxSize: 20 * 1024 * 1024, kind: 'moderation', isPublic: false, scope: 'owner' },
};

const BUCKET_TO_ENTITY_TYPE: Record<string, string> = {
  avatars: 'avatar',
  posts: 'post',
  'post-images': 'post',
  videos: 'video',
  'post-videos': 'video',
  'sparks-media': 'video',
  thumbnails: 'video',
  stories: 'story',
  'vibes-media': 'story',
  messages: 'message',
  'chat-attachments': 'message',
  comments: 'comment',
  communities: 'community',
  'group-photos': 'community',
  events: 'event',
  sounds: 'sound',
  'audio-media': 'sound',
  audio_exports: 'audio_export',
  'verification-documents': 'verification',
  'moderation-evidence': 'moderation',
  temp: 'temp',
  users: 'user_doc',
};

const DANGEROUS_MIMES = new Set([
  'image/svg+xml', 'image/svg', 'text/html', 'application/xhtml+xml',
  'application/javascript', 'text/javascript', 'application/x-javascript',
  'application/x-msdownload', 'application/x-executable', 'application/x-sh',
  'application/x-csh', 'application/x-httpd-php', 'text/x-php',
  'application/xml', 'text/xml',
]);

const DANGEROUS_EXTENSIONS = new Set([
  'svg', 'svgz', 'html', 'htm', 'xhtml', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx',
  'php', 'phtml', 'sh', 'bash', 'zsh', 'bat', 'cmd', 'exe', 'dll', 'msi', 'vbs',
  'ps1', 'psm1', 'scr', 'com', 'jar', 'apk', 'dmg', 'iso', 'swf', 'xml',
]);

const SAFE_IMAGE_MIMES = new Set([
  'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif',
  'image/avif', 'image/bmp', 'image/heic', 'image/heif',
]);

const SAFE_VIDEO_MIMES = new Set([
  'video/mp4', 'video/webm', 'video/ogg', 'video/quicktime', 'video/x-msvideo',
]);

const SAFE_AUDIO_MIMES = new Set([
  'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/aac', 'audio/ogg',
  'audio/wav', 'audio/webm', 'audio/x-m4a', 'audio/m4a', 'audio/flac', 'audio/opus',
]);

const SAFE_DOC_MIMES = new Set([
  'application/pdf', 'text/plain', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/rtf', 'application/zip', 'application/x-rar-compressed',
  'application/x-7z-compressed', 'application/x-tar', 'application/gzip',
]);

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function encodeObjectPath(bucket: string, objectKey: string): string {
  const cleanKey = objectKey
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${encodeURIComponent(bucket)}/${cleanKey}`;
}

function buildPublicUrl(supabaseUrl: string, bucket: string, objectKey: string): string {
  return `${supabaseUrl}/storage/v1/object/public/${encodeObjectPath(bucket, objectKey)}`;
}

function normalizeSignedUrl(supabaseUrl: string, relativePath: string): string {
  const rel = String(relativePath || '');
  if (!rel) return '';
  if (rel.startsWith('http://') || rel.startsWith('https://')) return rel;
  if (rel.startsWith('/storage/v1/')) return `${supabaseUrl}${rel}`;
  if (rel.startsWith('/')) return `${supabaseUrl}/storage/v1${rel}`;
  return `${supabaseUrl}/storage/v1/${rel}`;
}

function decodeFirestoreValue(val: Record<string, unknown> | undefined): unknown {
  if (!val || typeof val !== 'object') return null;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('stringValue' in val) return String(val.stringValue);
  if ('arrayValue' in val) {
    const arr = (val.arrayValue as { values?: Array<Record<string, unknown>> } | undefined)?.values;
    return Array.isArray(arr) ? arr.map((v) => decodeFirestoreValue(v)) : [];
  }
  if ('mapValue' in val) {
    const fields = (val.mapValue as { fields?: Record<string, Record<string, unknown>> } | undefined)?.fields || {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function createFirestoreRestReader(callerToken: string, projectId: string, databaseId: string) {
  const cache = new Map<string, Record<string, unknown> | null>();
  return {
    async getDoc(docPath: string): Promise<Record<string, unknown> | null> {
      const clean = docPath.replace(/^\/+|\/+$/g, '');
      if (!clean) return null;
      if (cache.has(clean)) return cache.get(clean) ?? null;
      if (!callerToken || !projectId) {
        cache.set(clean, null);
        return null;
      }
      const url =
        `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
        `/databases/${encodeURIComponent(databaseId)}/documents/` +
        clean.split('/').map((s) => encodeURIComponent(s)).join('/');
      try {
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${callerToken}` },
        });
        if (!res.ok) {
          cache.set(clean, null);
          return null;
        }
        const json = (await res.json()) as { fields?: Record<string, Record<string, unknown>> };
        if (!json?.fields) {
          cache.set(clean, null);
          return null;
        }
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(json.fields)) {
          out[k] = decodeFirestoreValue(v);
        }
        cache.set(clean, out);
        return out;
      } catch {
        cache.set(clean, null);
        return null;
      }
    },
    async exists(docPath: string): Promise<boolean> {
      return (await this.getDoc(docPath)) !== null;
    },
  };
}

function parseMediaPath(rawInput: unknown, bucketHint = ''): { bucket: string; objectKey: string; segments: string[]; fullPath: string } {
  let working = String(rawInput || '').trim();
  if (!working) throw new HttpError(400, 'storage/invalid-argument', 'Media path is required.');

  if (working.startsWith('supabase://')) {
    working = working.slice('supabase://'.length);
  } else if (/^https?:\/\//i.test(working)) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(working);
    } catch {
      throw new HttpError(400, 'storage/invalid-argument', 'Malformed media URL.');
    }
    const match = parsedUrl.pathname.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+)$/);
    if (!match) throw new HttpError(400, 'storage/invalid-argument', 'Unsupported media URL format.');
    const decodedBucket = decodeURIComponent(match[1]);
    const decodedKey = match[2].split('/').map((s) => decodeURIComponent(s)).join('/');
    working = `${decodedBucket}/${decodedKey}`;
  } else if (bucketHint && !working.startsWith(`${bucketHint}/`)) {
    working = `${bucketHint}/${working.replace(/^\/+/, '')}`;
  }

  if (working.length > 512) throw new HttpError(400, 'storage/invalid-argument', 'Media path exceeds maximum length.');
  if (working.startsWith('/') || working.includes('\\') || working.includes('\0')) {
    throw new HttpError(400, 'storage/invalid-argument', 'Invalid characters in media path.');
  }
  if (/%(?:2e|2f|5c|00)/i.test(working)) {
    throw new HttpError(400, 'storage/invalid-argument', 'Encoded path traversal characters are forbidden.');
  }
  // deno-lint-ignore no-control-regex -- reject control bytes in a storage path
  if (/[\x00-\x1f\x7f]/.test(working) || working.includes('//')) {
    throw new HttpError(400, 'storage/invalid-argument', 'Invalid or empty path segments are forbidden.');
  }

  const rawSegments = working.split('/');
  if (rawSegments.length < 3) {
    throw new HttpError(400, 'storage/invalid-argument', 'Media path must include bucket, scope segment, and object key.');
  }

  const [bucket, ...objectSegments] = rawSegments;
  if (!ALL_BUCKETS.has(bucket)) {
    throw new HttpError(400, 'storage/bucket-not-found', `Unsupported storage namespace: ${bucket}`);
  }
  for (const seg of objectSegments) {
    if (!seg || seg === '.' || seg === '..' || !/^[A-Za-z0-9._:@-]{1,180}$/.test(seg)) {
      throw new HttpError(400, 'storage/invalid-argument', `Invalid path segment: ${seg}`);
    }
  }
  return {
    bucket,
    objectKey: objectSegments.join('/'),
    segments: objectSegments,
    fullPath: `${bucket}/${objectSegments.join('/')}`,
  };
}

function validateUploadConstraints(bucket: string, objectKey: string, mimeType: string, fileSize: number, fileName: string): string {
  const rule = BUCKET_RULES[bucket];
  if (!rule) throw new HttpError(400, 'storage/bucket-not-found', `Unknown storage namespace: ${bucket}`);

  const cleanMime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  const targetName = String(fileName || objectKey).split('?')[0].toLowerCase();
  const dotIdx = targetName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? targetName.slice(dotIdx + 1) : '';

  if (DANGEROUS_MIMES.has(cleanMime) || cleanMime.includes('svg')) {
    throw new HttpError(400, 'storage/invalid-argument', 'Executable, script, HTML, and SVG MIME types are forbidden.');
  }
  if (ext && DANGEROUS_EXTENSIONS.has(ext)) {
    throw new HttpError(400, 'storage/invalid-argument', `File extension .${ext} is forbidden.`);
  }
  const sizeNum = Number(fileSize);
  if (!Number.isFinite(sizeNum) || sizeNum <= 0) {
    throw new HttpError(400, 'storage/invalid-argument', 'Valid positive file size is required.');
  }
  if (sizeNum > rule.maxSize) {
    const maxMb = Math.round((rule.maxSize / (1024 * 1024)) * 10) / 10;
    throw new HttpError(413, 'storage/quota-exceeded', `File exceeds ${maxMb} MB limit for ${bucket}.`);
  }

  const isImg = SAFE_IMAGE_MIMES.has(cleanMime);
  const isVid = SAFE_VIDEO_MIMES.has(cleanMime);
  const isAud = SAFE_AUDIO_MIMES.has(cleanMime);
  const isDoc = SAFE_DOC_MIMES.has(cleanMime);
  let allowed = false;
  switch (rule.kind) {
    case 'image': allowed = isImg; break;
    case 'video': allowed = isVid; break;
    case 'audio': allowed = isAud; break;
    case 'media': allowed = isImg || isVid || isAud; break;
    case 'message': allowed = isImg || isVid || isAud || isDoc; break;
    case 'temp': allowed = isImg || isVid || isAud || cleanMime === 'application/pdf' || cleanMime === 'text/plain'; break;
    case 'user_doc': allowed = isImg || isVid || isAud || cleanMime === 'application/pdf'; break;
    case 'verification': allowed = isImg || cleanMime === 'application/pdf'; break;
    case 'moderation': allowed = isImg || isVid || cleanMime === 'application/pdf'; break;
    default: allowed = false;
  }
  if (!allowed) {
    throw new HttpError(400, 'storage/invalid-argument', `MIME type "${cleanMime || 'unknown'}" is not permitted in "${bucket}".`);
  }
  return cleanMime;
}

function toMs(val: unknown): number | null {
  if (val == null) return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (val instanceof Date) {
    const t = val.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof val === 'string') {
    const t = Date.parse(val);
    return Number.isFinite(t) ? t : null;
  }
  if (typeof val === 'object') {
    const rec = val as { toMillis?: () => number; seconds?: unknown; _seconds?: unknown };
    if (typeof rec.toMillis === 'function') {
      const t = rec.toMillis();
      return Number.isFinite(t) ? t : null;
    }
    const sec = typeof rec.seconds === 'number' ? rec.seconds : (typeof rec._seconds === 'number' ? rec._seconds : null);
    if (sec != null && Number.isFinite(sec)) return sec * 1000;
  }
  return null;
}

function resolvePrivateBucketRoute(bucket: string, visibility: string, userDoc: Record<string, unknown> | null, cleanMime: string): string {
  const normVis = String(visibility || 'public').toLowerCase();
  const isPrivateProfile = userDoc?.isPrivate === true;
  if ((bucket === 'posts' || bucket === 'videos') && (isPrivateProfile || normVis !== 'public')) {
    return bucket === 'videos' || cleanMime.startsWith('video/') ? 'post-videos' : 'post-images';
  }
  return bucket;
}

function extractRouteSubpath(reqUrl: string): string {
  const pathname = new URL(reqUrl).pathname.replace(/\/+$/, '');
  const marker = '/media-gateway';
  const idx = pathname.indexOf(marker);
  let sub = idx >= 0 ? pathname.slice(idx + marker.length) : pathname;
  sub = sub.replace(/^\/api\/media/, '');
  return sub || '/';
}

function resolveStorageHeaders(serviceKey: string, extra: Record<string, string> = {}) {
  return {
    Authorization: `Bearer ${serviceKey}`,
    apikey: serviceKey,
    ...extra,
  };
}

async function objectExists(supabaseUrl: string, serviceKey: string, bucket: string, key: string): Promise<boolean> {
  const res = await fetch(`${supabaseUrl}/storage/v1/object/${encodeObjectPath(bucket, key)}`, {
    method: 'HEAD',
    headers: await resolveStorageHeaders(serviceKey),
  });
  if (res.status === 200) return true;
  if (res.status === 404 || res.status === 400) return false;
  throw new HttpError(502, 'storage/unavailable', `Storage existence check failed (${res.status}).`);
}

async function deleteObject(supabaseUrl: string, serviceKey: string, bucket: string, key: string) {
  const res = await fetch(`${supabaseUrl}/storage/v1/object/${encodeObjectPath(bucket, key)}`, {
    method: 'DELETE',
    headers: await resolveStorageHeaders(serviceKey),
  });
  if (res.ok || res.status === 404) {
    return { deleted: true, notFound: res.status === 404, path: `${bucket}/${key}` };
  }
  const errBody = await res.json().catch(() => null);
  throw new HttpError(res.status, 'storage/delete-failed', errBody?.message || 'Failed to delete object.');
}

async function upsertMediaAsset(
  supabaseUrl: string,
  serviceKey: string,
  payload: {
    firebaseUid: string;
    bucketId: string;
    objectKey: string;
    entityId?: string | null;
    visibility?: string;
    mimeType?: string | null;
    byteSize?: number | null;
    status: string;
  },
) {
  const entityType = BUCKET_TO_ENTITY_TYPE[payload.bucketId] || 'user_doc';
  const expiresAt = payload.bucketId === 'temp' ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() : null;
  const res = await fetch(`${supabaseUrl}/rest/v1/media_assets?on_conflict=bucket_id,object_key`, {
    method: 'POST',
    headers: await resolveStorageHeaders(serviceKey, {
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=representation',
    }),
    body: JSON.stringify({
      firebase_uid: payload.firebaseUid,
      bucket_id: payload.bucketId,
      object_key: payload.objectKey,
      entity_type: entityType,
      entity_id: payload.entityId ? String(payload.entityId).slice(0, 128) : null,
      visibility: String(payload.visibility || 'public').toLowerCase(),
      mime_type: payload.mimeType ? String(payload.mimeType).slice(0, 128) : null,
      byte_size: payload.byteSize !== null && payload.byteSize !== undefined && Number.isFinite(Number(payload.byteSize)) ? Number(payload.byteSize) : null,
      status: payload.status,
      expires_at: expiresAt,
    }),
  });
  if (!res.ok) return null;
  const rows = await res.json().catch(() => null);
  return Array.isArray(rows) ? rows[0] || null : rows;
}

async function getMediaAsset(supabaseUrl: string, serviceKey: string, bucketId: string, objectKey: string) {
  const qs = new URLSearchParams({
    bucket_id: `eq.${bucketId}`,
    object_key: `eq.${objectKey}`,
    select: 'id,firebase_uid,bucket_id,object_key,entity_type,entity_id,visibility,status,mime_type,byte_size,deleted_at',
    limit: '1',
  });
  const res = await fetch(`${supabaseUrl}/rest/v1/media_assets?${qs.toString()}`, {
    method: 'GET',
    headers: await resolveStorageHeaders(serviceKey),
  });
  if (!res.ok) return null;
  const rows = await res.json().catch(() => null);
  return Array.isArray(rows) ? rows[0] || null : null;
}

async function markMediaAssetStatus(supabaseUrl: string, serviceKey: string, bucketId: string, objectKey: string, status: string) {
  const qs = new URLSearchParams({
    bucket_id: `eq.${bucketId}`,
    object_key: `eq.${objectKey}`,
  });
  await fetch(`${supabaseUrl}/rest/v1/media_assets?${qs.toString()}`, {
    method: 'PATCH',
    headers: await resolveStorageHeaders(serviceKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ status, deleted_at: new Date().toISOString() }),
  }).catch(() => null);
}

async function enqueueDeleteOutbox(
  supabaseUrl: string,
  serviceKey: string,
  bucket: string,
  objectKey: string,
  uid: string,
): Promise<boolean> {
  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/cross_backend_outbox?on_conflict=event_id`, {
      method: 'POST',
      headers: await resolveStorageHeaders(serviceKey, {
        'Content-Type': 'application/json',
        Prefer: 'resolution=ignore-duplicates',
      }),
      body: JSON.stringify({
        event_id: `media_delete:${bucket}:${objectKey}`,
        aggregate_type: 'media_asset',
        aggregate_id: `${bucket}/${objectKey}`,
        event_type: 'media.object.delete',
        payload: { bucketId: bucket, objectKey, firebaseUid: uid },
        status: 'pending',
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function createSignedDownloadUrl(supabaseUrl: string, serviceKey: string, bucket: string, key: string, expiresIn = 1800, download = false) {
  const ttl = Math.max(60, Math.min(3600, Math.floor(Number(expiresIn) || 1800)));
  const res = await fetch(`${supabaseUrl}/storage/v1/object/sign/${encodeObjectPath(bucket, key)}`, {
    method: 'POST',
    headers: await resolveStorageHeaders(serviceKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(download ? { expiresIn: ttl, download: true } : { expiresIn: ttl }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const notFound = res.status === 404 || String(data?.statusCode) === '404' || data?.code === 'NoSuchKey';
    throw new HttpError(notFound ? 404 : res.status, notFound ? 'storage/object-not-found' : 'storage/sign-failed', data?.message || 'Failed to sign URL.');
  }
  return {
    signedUrl: normalizeSignedUrl(supabaseUrl, data.signedURL || data.signedUrl),
    expiresIn: ttl,
    expiresAt: Date.now() + ttl * 1000,
    bucket,
    objectKey: key,
    path: `${bucket}/${key}`,
  };
}

async function checkIsAdmin(_reader: ReturnType<typeof createFirestoreRestReader>, caller: VerifiedFirebaseCaller): Promise<boolean> {
  // `admins/{uid}` is not client-readable, so a caller-token point read always
  // denies. A stale custom claim is not authority either: the grant document is.
  if (!getFirebaseAdminAvailability().configured) return false;
  try {
    return Boolean(await adminFirestoreGetDoc(`admins/${caller.uid}`, { useAdmin: true }));
  } catch {
    return false;
  }
}

function blockPairFilters(a: string, b: string): Record<string, unknown> {
  return {
    compositeFilter: {
      op: 'AND',
      filters: [
        { fieldFilter: { field: { fieldPath: 'blockerId' }, op: 'EQUAL', value: { stringValue: a } } },
        { fieldFilter: { field: { fieldPath: 'blockedId' }, op: 'EQUAL', value: { stringValue: b } } },
      ],
    },
  };
}

async function checkBlockedPair(reader: ReturnType<typeof createFirestoreRestReader>, a: string, b: string): Promise<boolean> {
  if (!a || !b || a === b) return false;
  if (getFirebaseAdminAvailability().configured) {
    try {
      const [ab, ba] = await Promise.all([
        adminFirestoreRunQuery('', {
          from: [{ collectionId: 'blocks' }],
          where: blockPairFilters(a, b),
          limit: 1,
        }, { useAdmin: true }),
        adminFirestoreRunQuery('', {
          from: [{ collectionId: 'blocks' }],
          where: blockPairFilters(b, a),
          limit: 1,
        }, { useAdmin: true }),
      ]);
      return ab.length > 0 || ba.length > 0;
    } catch {
      return true;
    }
  }
  // Without Admin credentials only the canonical id is readable. That misses
  // legacy arbitrary-id edges, so this fallback is availability-only.
  const [ab, ba] = await Promise.all([reader.exists(`blocks/${a}_${b}`), reader.exists(`blocks/${b}_${a}`)]);
  return ab || ba;
}

async function isRestricted(reader: ReturnType<typeof createFirestoreRestReader>, ownerUid: string, viewerUid: string): Promise<boolean> {
  if (!ownerUid || !viewerUid || ownerUid === viewerUid) return false;
  if (getFirebaseAdminAvailability().configured) {
    try {
      const rows = await adminFirestoreRunQuery('', {
        from: [{ collectionId: 'restricts' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              { fieldFilter: { field: { fieldPath: 'restricterId' }, op: 'EQUAL', value: { stringValue: ownerUid } } },
              { fieldFilter: { field: { fieldPath: 'restrictedId' }, op: 'EQUAL', value: { stringValue: viewerUid } } },
            ],
          },
        },
        limit: 1,
      }, { useAdmin: true });
      return rows.length > 0;
    } catch {
      return true;
    }
  }
  // A restrict edge is readable only by its restricter, so a caller-token
  // point read cannot prove it. Keep the legacy best-effort check when Admin
  // credentials are unset; the health probe reports the gap rather than
  // blocking every private story for every viewer.
  return reader.exists(`restricts/${ownerUid}_${viewerUid}`);
}

async function checkMutualFriends(reader: ReturnType<typeof createFirestoreRestReader>, a: string, b: string): Promise<boolean> {
  const pairId = a < b ? `${a}_${b}` : `${b}_${a}`;
  if (await reader.exists(`friend_pairs/${pairId}`)) return true;
  const [ab, ba] = await Promise.all([reader.exists(`follows/${a}_${b}`), reader.exists(`follows/${b}_${a}`)]);
  return ab && ba;
}

async function assertActiveUser(reader: ReturnType<typeof createFirestoreRestReader>, uid: string) {
  const userDoc = await reader.getDoc(`users/${uid}`);
  const status = String(userDoc?.accountStatus || '').toLowerCase();
  if (status === 'banned' || status === 'suspended' || status === 'deleted') {
    throw new HttpError(403, 'storage/unauthorized', 'Account is suspended, banned, or deleted.');
  }
  return userDoc;
}

async function authorizeRead(
  caller: (VerifiedFirebaseCaller & { token: string }) | null,
  reader: ReturnType<typeof createFirestoreRestReader>,
  rawPath: unknown,
  bucketHint: string,
  postId: string,
  communityId: string,
  assetRecord: Record<string, unknown> | null,
) {
  const parsed = parseMediaPath(rawPath, bucketHint);
  const { bucket, objectKey, segments, fullPath } = parsed;

  if (PUBLIC_BUCKETS.has(bucket)) {
    return { isPublic: true, bucket, objectKey, storagePath: fullPath };
  }
  if (!caller?.uid) throw new HttpError(401, 'storage/unauthenticated', 'Authentication required to access private media.');
  if (!isVerifiedSessionClaims(caller.claims)) throw new HttpError(403, 'storage/unauthorized', 'Verified session required.');

  const uid = caller.uid;
  const [isAdmin, callerDoc] = await Promise.all([checkIsAdmin(reader, caller), reader.getDoc(`users/${uid}`)]);
  if (isAdmin) return { isPublic: false, bucket, objectKey, storagePath: fullPath };

  const status = String(callerDoc?.accountStatus || '').toLowerCase();
  if (status === 'banned' || status === 'suspended' || status === 'deleted') {
    throw new HttpError(403, 'storage/unauthorized', 'Account is suspended, banned, or deleted.');
  }

  if (['audio_exports', 'temp', 'users', 'verification-documents', 'moderation-evidence'].includes(bucket)) {
    if (segments[0] !== uid) throw new HttpError(403, 'storage/unauthorized', 'Access to another user\'s private files is denied.');
    return { isPublic: false, bucket, objectKey, storagePath: fullPath };
  }

  if (bucket === 'messages' || bucket === 'chat-attachments') {
    const conv = await reader.getDoc(`conversations/${segments[0]}`);
    const participants = Array.isArray(conv?.participants) ? conv.participants : [];
    if (!conv || !participants.includes(uid)) throw new HttpError(403, 'storage/unauthorized', 'Conversation membership required.');
    if (conv.type === 'direct') {
      const other = participants.find((p) => p && p !== uid);
      if (typeof other === 'string' && await checkBlockedPair(reader, uid, other)) {
        throw new HttpError(403, 'storage/unauthorized', 'Blocked conversation media.');
      }
    }
    return { isPublic: false, bucket, objectKey, storagePath: fullPath };
  }

  if (bucket === 'stories' || bucket === 'vibes-media') {
    const ownerUid = segments[0];
    if (ownerUid === uid) return { isPublic: false, bucket, objectKey, storagePath: fullPath };
    if (segments[1] === 'private') throw new HttpError(403, 'storage/unauthorized', 'Private Vibe media.');
    if (await checkBlockedPair(reader, uid, ownerUid)) throw new HttpError(403, 'storage/unauthorized', 'Blocked media.');
    if (segments[1] === 'audience' && segments.length >= 4) {
      const storyDoc = await reader.getDoc(`stories/${segments[2]}`);
      if (!storyDoc || storyDoc.isDeleted === true || storyDoc.status === 'expired' || storyDoc.status === 'removed') {
        throw new HttpError(403, 'storage/unauthorized', 'Story unavailable.');
      }
      if (storyDoc.userId && storyDoc.userId !== ownerUid) throw new HttpError(403, 'storage/unauthorized', 'Story ownership mismatch.');
      const expMs = toMs(storyDoc.expiresAt);
      if (expMs !== null && expMs <= Date.now()) throw new HttpError(403, 'storage/unauthorized', 'Story has expired.');
      if (await isRestricted(reader, ownerUid, uid)) throw new HttpError(403, 'storage/unauthorized', 'Access restricted.');
      const vis = String(storyDoc.visibility || 'public').toLowerCase();
      if (vis === 'private' || vis === 'only_me') throw new HttpError(403, 'storage/unauthorized', 'Private story.');
      if (vis === 'followers' && !(await reader.exists(`follows/${uid}_${ownerUid}`))) throw new HttpError(403, 'storage/unauthorized', 'Followers only.');
      if ((vis === 'connections' || vis === 'friends') && !(await checkMutualFriends(reader, uid, ownerUid))) {
        throw new HttpError(403, 'storage/unauthorized', 'Connections only.');
      }
      if (vis === 'close_circle' && !(await reader.exists(`users/${ownerUid}/close_circle/${uid}`))) {
        throw new HttpError(403, 'storage/unauthorized', 'Close circle only.');
      }
      if (vis === 'selected') {
        const selectedIds = Array.isArray(storyDoc.selectedUserIds) ? storyDoc.selectedUserIds : [];
        if (!selectedIds.includes(uid)) throw new HttpError(403, 'storage/unauthorized', 'Selected audience only.');
      }
      return { isPublic: false, bucket, objectKey, storagePath: fullPath };
    }
    const linkedStoryId = String(assetRecord?.entity_id || '').trim();
    if (linkedStoryId) {
      const storyDoc = await reader.getDoc(`stories/${linkedStoryId}`);
      if (!storyDoc || storyDoc.isDeleted === true || storyDoc.status === 'expired' || storyDoc.status === 'removed' || storyDoc.moderationStatus === 'rejected') {
        throw new HttpError(403, 'storage/unauthorized', 'Story unavailable.');
      }
      if (storyDoc.userId && storyDoc.userId !== ownerUid) throw new HttpError(403, 'storage/unauthorized', 'Story ownership mismatch.');
      const expMs = toMs(storyDoc.expiresAt);
      if (expMs !== null && expMs <= Date.now()) throw new HttpError(403, 'storage/unauthorized', 'Story has expired.');
      if (await isRestricted(reader, ownerUid, uid)) throw new HttpError(403, 'storage/unauthorized', 'Access restricted.');
      const vis = String(storyDoc.visibility || 'public').toLowerCase();
      if (vis === 'private' || vis === 'only_me') throw new HttpError(403, 'storage/unauthorized', 'Private story.');
      if (vis === 'followers' && !(await reader.exists(`follows/${uid}_${ownerUid}`))) throw new HttpError(403, 'storage/unauthorized', 'Followers only.');
      if ((vis === 'connections' || vis === 'friends') && !(await checkMutualFriends(reader, uid, ownerUid))) {
        throw new HttpError(403, 'storage/unauthorized', 'Connections only.');
      }
      if (vis === 'close_circle' && !(await reader.exists(`users/${ownerUid}/close_circle/${uid}`))) {
        throw new HttpError(403, 'storage/unauthorized', 'Close circle only.');
      }
      if (vis === 'selected') {
        const selectedIds = Array.isArray(storyDoc.selectedUserIds) ? storyDoc.selectedUserIds : [];
        if (!selectedIds.includes(uid)) throw new HttpError(403, 'storage/unauthorized', 'Selected audience only.');
      }
      return { isPublic: false, bucket, objectKey, storagePath: fullPath };
    }
    const ownerDoc = await reader.getDoc(`users/${ownerUid}`);
    if (ownerDoc?.isPrivate === true && !(await reader.exists(`follows/${uid}_${ownerUid}`))) {
      throw new HttpError(403, 'storage/unauthorized', 'Approved follow required.');
    }
    return { isPublic: false, bucket, objectKey, storagePath: fullPath };
  }

  if (bucket === 'post-images' || bucket === 'post-videos' || bucket === 'sparks-media') {
    const ownerUid = segments[0];
    if (ownerUid === uid) return { isPublic: false, bucket, objectKey, storagePath: fullPath };
    if (await checkBlockedPair(reader, uid, ownerUid)) throw new HttpError(403, 'storage/unauthorized', 'Blocked media.');
    const effectivePostId = String(postId || assetRecord?.entity_id || '').trim() || (segments.length >= 3 ? segments[1] : '');
    const postDoc = effectivePostId ? await reader.getDoc(`posts/${effectivePostId}`) : null;
    if (!postDoc || postDoc.isDeleted === true || postDoc.status === 'removed') {
      throw new HttpError(403, 'storage/unauthorized', 'Post media unavailable.');
    }
    if (postDoc.authorId && postDoc.authorId !== ownerUid) throw new HttpError(403, 'storage/unauthorized', 'Post ownership mismatch.');
    const pVis = String(postDoc.visibility || assetRecord?.visibility || 'public').toLowerCase();
    if (pVis === 'only_me' || pVis === 'private') throw new HttpError(403, 'storage/unauthorized', 'Private post media.');
    if ((pVis === 'friends' || pVis === 'connections') && !(await checkMutualFriends(reader, uid, ownerUid))) {
      throw new HttpError(403, 'storage/unauthorized', 'Friends only.');
    }
    if ((pVis === 'followers' || postDoc.authorIsPrivate === true) && !(await reader.exists(`follows/${uid}_${ownerUid}`))) {
      throw new HttpError(403, 'storage/unauthorized', 'Approved followers only.');
    }
    return { isPublic: false, bucket, objectKey, storagePath: fullPath };
  }

  if (bucket === 'communities') {
    const ownerUid = segments[0];
    if (ownerUid === uid) return { isPublic: false, bucket, objectKey, storagePath: fullPath };
    if (await checkBlockedPair(reader, uid, ownerUid)) throw new HttpError(403, 'storage/unauthorized', 'Blocked media.');
    const commId = String(communityId || assetRecord?.entity_id || '').trim() || (segments.length >= 3 ? segments[1] : '');
    if (!commId) throw new HttpError(403, 'storage/unauthorized', 'Community reference required.');
    const comm = await reader.getDoc(`communities/${commId}`);
    if (!comm || comm.isDeleted === true) throw new HttpError(403, 'storage/unauthorized', 'Community unavailable.');
    if (comm.privacy === 'secret' || comm.privacy === 'private') {
      const members = comm.members;
      const isMember = Array.isArray(members)
        ? members.includes(uid)
        : Boolean(members && typeof members === 'object' && (members as Record<string, unknown>)[uid]);
      if (!isMember) throw new HttpError(403, 'storage/unauthorized', 'Community membership required.');
    }
    return { isPublic: false, bucket, objectKey, storagePath: fullPath };
  }

  if (bucket === 'group-photos' || bucket === 'audio-media') {
    const ownerUid = segments[0];
    if (ownerUid !== uid && await checkBlockedPair(reader, uid, ownerUid)) {
      throw new HttpError(403, 'storage/unauthorized', 'Blocked media.');
    }
    return { isPublic: false, bucket, objectKey, storagePath: fullPath };
  }

  throw new HttpError(403, 'storage/unauthorized', 'Access denied.');
}

async function authorizeDelete(
  caller: VerifiedFirebaseCaller,
  reader: ReturnType<typeof createFirestoreRestReader>,
  rawPath: unknown,
  bucketHint = '',
) {
  if (!isVerifiedSessionClaims(caller.claims)) throw new HttpError(403, 'storage/unauthorized', 'Verified session required.');
  const parsed = parseMediaPath(rawPath, bucketHint);
  const { bucket, objectKey, segments, fullPath } = parsed;
  const selfNonMsg = bucket !== 'messages' && bucket !== 'chat-attachments' && segments[0] === caller.uid;
  const [isAdmin, callerDoc] = await Promise.all([
    selfNonMsg ? Promise.resolve(false) : checkIsAdmin(reader, caller),
    reader.getDoc(`users/${caller.uid}`),
  ]);
  if (isAdmin) return { bucket, objectKey, storagePath: fullPath };

  const status = String(callerDoc?.accountStatus || '').toLowerCase();
  if (status === 'banned' || status === 'suspended' || status === 'deleted') {
    throw new HttpError(403, 'storage/unauthorized', 'Account is suspended, banned, or deleted.');
  }

  if (bucket === 'messages' || bucket === 'chat-attachments') {
    const conv = await reader.getDoc(`conversations/${segments[0]}`);
    const participants = Array.isArray(conv?.participants) ? conv.participants : [];
    if (!conv || !participants.includes(caller.uid)) {
      throw new HttpError(403, 'storage/unauthorized', 'Conversation membership required.');
    }
    const lastSeg = segments[segments.length - 1] || '';
    const dotIdx = lastSeg.lastIndexOf('.');
    const possibleMsgId = dotIdx > 0 ? lastSeg.slice(0, dotIdx) : lastSeg;
    if (possibleMsgId) {
      const msgDoc = await reader.getDoc(`conversations/${segments[0]}/messages/${possibleMsgId}`);
      if (msgDoc && msgDoc.senderId && msgDoc.senderId !== caller.uid) {
        const admins = Array.isArray(conv.admins) ? conv.admins : [];
        if (!admins.includes(caller.uid) && conv.ownerId !== caller.uid) {
          throw new HttpError(403, 'storage/unauthorized', 'Only the message sender or conversation admin can delete this attachment.');
        }
      }
    }
    return { bucket, objectKey, storagePath: fullPath };
  }

  if (segments[0] !== caller.uid) {
    throw new HttpError(403, 'storage/unauthorized', 'You can only delete media in your own user namespace.');
  }
  return { bucket, objectKey, storagePath: fullPath };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(req) });
  }

  const supabaseUrl = String(Deno.env.get('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  const serviceKey = String(Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || '').trim();
  const projectId = String(Deno.env.get('FIREBASE_PROJECT_ID') || 'arvdoul-8057b').trim();
  const databaseId = String(Deno.env.get('FIREBASE_DATABASE_ID') || '(default)').trim();

  if (!supabaseUrl || !serviceKey) {
    return jsonResponse({ success: false, error: 'Supabase media gateway is unconfigured.', code: 'supabase_unconfigured' }, 503, req);
  }

  const route = extractRouteSubpath(req.url);

  try {
    if (route === '/health' && req.method === 'GET') {
      return jsonResponse({
        success: true,
        status: 'ok',
        configured: true,
        runtime: 'supabase-edge',
        buckets: { total: ALL_BUCKETS.size, public: PUBLIC_BUCKETS.size, private: PRIVATE_BUCKETS.size },
        timestamp: new Date().toISOString(),
      }, 200, req);
    }

    if (isFirebaseAppCheckEnforced()) {
      const appCheckToken = String(req.headers.get('x-firebase-appcheck') || '').trim();
      const appId = await verifyFirebaseAppCheckToken(appCheckToken);
      if (!appId) {
        return jsonResponse({ success: false, error: 'Valid Firebase App Check attestation required.', code: 'storage/unauthenticated' }, 401, req);
      }
    }

    const token = extractBearerToken(req);
    let caller: (VerifiedFirebaseCaller & { token: string }) | null = null;
    if (token) {
      const verified = await verifyFirebaseIdToken(token, projectId);
      if (!verified?.uid) {
        return jsonResponse({ success: false, error: 'Invalid or expired Firebase ID token.', code: 'storage/unauthenticated' }, 401, req);
      }
      caller = { ...verified, token };
    }
    const reader = createFirestoreRestReader(caller?.token || '', projectId, databaseId);

    if (route === '/upload-url' && req.method === 'POST') {
      if (!caller) return jsonResponse({ success: false, error: 'Authentication required.', code: 'storage/unauthenticated' }, 401, req);
      if (!isVerifiedSessionClaims(caller.claims)) throw new HttpError(403, 'storage/unauthorized', 'Verify your account before uploading media.');
      const body = await req.json().catch(() => ({}));
      const parsed = parseMediaPath(body.path, String(body.bucket || ''));
      const cleanMime = validateUploadConstraints(parsed.bucket, parsed.objectKey, String(body.mimeType || ''), Number(body.fileSize || 0), String(body.fileName || ''));
      const rule = BUCKET_RULES[parsed.bucket];
      const userDoc = await assertActiveUser(reader, caller.uid);

      if (rule.scope === 'conversation') {
        const conv = await reader.getDoc(`conversations/${parsed.segments[0]}`);
        const participants = Array.isArray(conv?.participants) ? conv.participants : [];
        if (!conv || (!participants.includes(caller.uid) && !(await checkIsAdmin(reader, caller)))) {
          throw new HttpError(403, 'storage/unauthorized', 'You are not a participant of this conversation.');
        }
        if (conv.type === 'direct') {
          const other = participants.find((p) => p && p !== caller.uid);
          if (typeof other === 'string' && await checkBlockedPair(reader, caller.uid, other)) {
            throw new HttpError(403, 'storage/unauthorized', 'Media upload blocked between these users.');
          }
        }
      } else if (parsed.segments[0] !== caller.uid && !(await checkIsAdmin(reader, caller))) {
        throw new HttpError(403, 'storage/unauthorized', 'Uploads are restricted to your own namespace.');
      }

      const targetBucket = resolvePrivateBucketRoute(parsed.bucket, String(body.visibility || 'public'), userDoc, cleanMime);
      const allowOverwrite = body.replace === true;
      if (!allowOverwrite && await objectExists(supabaseUrl, serviceKey, targetBucket, parsed.objectKey)) {
        throw new HttpError(409, 'storage/object-already-exists', 'An object already exists at this storage path.');
      }

      const signRes = await fetch(`${supabaseUrl}/storage/v1/object/upload/sign/${encodeObjectPath(targetBucket, parsed.objectKey)}`, {
        method: 'POST',
        headers: await resolveStorageHeaders(serviceKey, {
          'Content-Type': 'application/json',
          'x-upsert': allowOverwrite ? 'true' : 'false',
        }),
        body: JSON.stringify({}),
      });
      const signJson = await signRes.json().catch(() => ({}));
      if (!signRes.ok) {
        const alreadyExists = signRes.status === 409 || String(signJson?.statusCode) === '409';
        throw new HttpError(alreadyExists ? 409 : signRes.status, alreadyExists ? 'storage/object-already-exists' : 'storage/upload-sign-failed', signJson?.message || 'Failed to create signed upload URL.');
      }

      await upsertMediaAsset(supabaseUrl, serviceKey, {
        firebaseUid: caller.uid,
        bucketId: targetBucket,
        objectKey: parsed.objectKey,
        entityId: body.entityId ? String(body.entityId) : null,
        visibility: String(body.visibility || 'public'),
        mimeType: cleanMime,
        byteSize: Number(body.fileSize || 0),
        status: 'pending_upload',
      }).catch(() => null);

      const isPublic = PUBLIC_BUCKETS.has(targetBucket);
      return jsonResponse({
        success: true,
        signedUploadUrl: normalizeSignedUrl(supabaseUrl, signJson.url),
        token: signJson.token || '',
        bucket: targetBucket,
        objectKey: parsed.objectKey,
        path: `${targetBucket}/${parsed.objectKey}`,
        isPublic,
        publicUrl: isPublic ? buildPublicUrl(supabaseUrl, targetBucket, parsed.objectKey) : null,
        signedUrl: null,
        expiresAt: null,
      }, 200, req);
    }

    if (route === '/confirm' && req.method === 'POST') {
      if (!caller) return jsonResponse({ success: false, error: 'Authentication required.', code: 'storage/unauthenticated' }, 401, req);
      if (!isVerifiedSessionClaims(caller.claims)) throw new HttpError(403, 'storage/unauthorized', 'Verify your account before confirming media.');
      const body = await req.json().catch(() => ({}));
      const parsed = parseMediaPath(body.path, String(body.bucket || ''));
      const rule = BUCKET_RULES[parsed.bucket];
      const userDoc = (await assertActiveUser(reader, caller.uid)) || {};
      if (rule?.scope === 'conversation') {
        const conv = await reader.getDoc(`conversations/${parsed.segments[0]}`);
        const participants = Array.isArray(conv?.participants) ? conv.participants : [];
        if (!conv || !participants.includes(caller.uid)) throw new HttpError(403, 'storage/unauthorized', 'Forbidden.');
        if (conv.type === 'direct') {
          const other = participants.find((p) => p && p !== caller.uid);
          if (typeof other === 'string' && await checkBlockedPair(reader, caller.uid, other)) {
            throw new HttpError(403, 'storage/unauthorized', 'Media confirm blocked between these users.');
          }
        }
      } else if (parsed.segments[0] !== caller.uid && !(await checkIsAdmin(reader, caller))) {
        throw new HttpError(403, 'storage/unauthorized', 'Forbidden.');
      }
      if (!(await objectExists(supabaseUrl, serviceKey, parsed.bucket, parsed.objectKey))) {
        throw new HttpError(404, 'storage/object-not-found', 'Uploaded object not found in storage.');
      }
      // Every media namespace consumes its own server-owned daily quota at
      // confirm time. A retry of an already-active asset is idempotent, and the
      // claim key makes concurrent confirms of the same object count once.
      let quotaReservation: { date: string; bucket: string; claimId: string | null } | null = null;
      const existingAsset = await getMediaAsset(supabaseUrl, serviceKey, parsed.bucket, parsed.objectKey).catch(() => null);
      if (String(existingAsset?.status || '') !== 'active') {
        quotaReservation = await reserveUploadQuota(caller.uid, userDoc, {
          bucket: parsed.bucket,
          claimKey: `${parsed.bucket}/${parsed.objectKey}`,
        });
      }
      const isPublic = PUBLIC_BUCKETS.has(parsed.bucket);
      const [asset, signed] = await Promise.all([
        upsertMediaAsset(supabaseUrl, serviceKey, {
          firebaseUid: caller.uid,
          bucketId: parsed.bucket,
          objectKey: parsed.objectKey,
          entityId: body.entityId ? String(body.entityId) : null,
          visibility: String(body.visibility || 'public'),
          mimeType: body.mimeType ? String(body.mimeType) : null,
          byteSize: body.fileSize !== undefined ? Number(body.fileSize) : null,
          status: 'active',
        }).catch(() => null),
        !isPublic && body.returnSignedUrl
          ? createSignedDownloadUrl(supabaseUrl, serviceKey, parsed.bucket, parsed.objectKey, Number(body.expiresIn || 1800)).catch(() => null)
          : Promise.resolve(null),
      ]).catch(async (err) => {
        if (quotaReservation) {
          await releaseUploadQuota(caller.uid, quotaReservation.date, {
            bucket: quotaReservation.bucket,
            claimId: quotaReservation.claimId,
          }).catch(() => null);
        }
        throw err;
      });
      return jsonResponse({
        success: true,
        path: parsed.fullPath,
        bucket: parsed.bucket,
        objectKey: parsed.objectKey,
        isPublic,
        url: isPublic ? buildPublicUrl(supabaseUrl, parsed.bucket, parsed.objectKey) : (signed?.signedUrl || null),
        signedUrl: signed?.signedUrl || null,
        expiresAt: signed?.expiresAt || null,
        asset: asset || null,
      }, 200, req);
    }

    if (route === '/signed-url' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const parsed = parseMediaPath(body.path, String(body.bucket || ''));
      const asset = await getMediaAsset(supabaseUrl, serviceKey, parsed.bucket, parsed.objectKey).catch(() => null);
      const authz = await authorizeRead(caller, reader, body.path, String(body.bucket || ''), String(body.postId || ''), String(body.communityId || ''), asset);
      if (authz.isPublic && !body.download) {
        return jsonResponse({
          success: true,
          url: buildPublicUrl(supabaseUrl, authz.bucket, authz.objectKey),
          isPublic: true,
          bucket: authz.bucket,
          objectKey: authz.objectKey,
          path: authz.storagePath,
          expiresAt: null,
        }, 200, req);
      }
      const signed = await createSignedDownloadUrl(supabaseUrl, serviceKey, authz.bucket, authz.objectKey, Number(body.expiresIn || 1800), Boolean(body.download));
      return jsonResponse({ success: true, url: signed.signedUrl, isPublic: authz.isPublic, ...signed }, 200, req);
    }

    if (route === '/signed-urls' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const items = Array.isArray(body.items) ? body.items : [];
      if (items.length === 0 || items.length > 50) {
        throw new HttpError(400, 'storage/invalid-argument', 'items array must contain 1 to 50 entries.');
      }
      const results = await Promise.all(
        items.map(async (item: unknown) => {
          const obj = typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : {};
          const rawPath = typeof item === 'string' ? item : (obj.path || obj.url);
          try {
            const parsedItem = parseMediaPath(rawPath, String(obj.bucket || ''));
            const asset = await getMediaAsset(supabaseUrl, serviceKey, parsedItem.bucket, parsedItem.objectKey).catch(() => null);
            const authz = await authorizeRead(caller, reader, rawPath, String(obj.bucket || ''), String(obj.postId || ''), String(obj.communityId || ''), asset);
            if (authz.isPublic) {
              return { path: authz.storagePath, input: rawPath, url: buildPublicUrl(supabaseUrl, authz.bucket, authz.objectKey), isPublic: true, expiresAt: null };
            }
            const signed = await createSignedDownloadUrl(supabaseUrl, serviceKey, authz.bucket, authz.objectKey, Number(obj.expiresIn || body.expiresIn || 1800));
            return { path: signed.path, input: rawPath, url: signed.signedUrl, isPublic: false, expiresAt: signed.expiresAt };
          } catch (err) {
            return { path: typeof rawPath === 'string' ? rawPath : '', input: rawPath, url: null, error: (err as Error).message, code: (err as HttpError).code || 'storage/unauthorized' };
          }
        }),
      );
      return jsonResponse({ success: true, results }, 200, req);
    }

    if (route === '/metadata' && req.method === 'GET') {
      const reqUrl = new URL(req.url);
      const rawPath = reqUrl.searchParams.get('path') || '';
      const parsed = parseMediaPath(rawPath);
      const asset = await getMediaAsset(supabaseUrl, serviceKey, parsed.bucket, parsed.objectKey).catch(() => null);
      const authz = await authorizeRead(caller, reader, rawPath, '', reqUrl.searchParams.get('postId') || '', reqUrl.searchParams.get('communityId') || '', asset);
      const infoRes = await fetch(`${supabaseUrl}/storage/v1/object/info/${encodeObjectPath(authz.bucket, authz.objectKey)}`, {
        headers: await resolveStorageHeaders(serviceKey),
      });
      const info = await infoRes.json().catch(() => ({}));
      if (!infoRes.ok) throw new HttpError(infoRes.status, 'storage/object-not-found', info?.message || 'Object not found.');
      return jsonResponse({
        success: true,
        path: authz.storagePath,
        metadata: {
          name: authz.objectKey.split('/').pop() || authz.objectKey,
          fullPath: authz.storagePath,
          size: Number(info?.metadata?.size ?? info?.size ?? 0),
          contentType: info?.metadata?.mimetype || info?.contentType || 'application/octet-stream',
          timeCreated: info?.created_at || null,
          updated: info?.updated_at || null,
          assetStatus: asset?.status || null,
        },
      }, 200, req);
    }

    if (route === '/list' && req.method === 'POST') {
      if (!caller) return jsonResponse({ success: false, error: 'Authentication required.', code: 'storage/unauthenticated' }, 401, req);
      const body = await req.json().catch(() => ({}));
      const rawPrefix = String(body.path || '').trim().replace(/^\/+|\/+$/g, '');
      const segments = rawPrefix.split('/').filter(Boolean);
      if (segments.length < 2 || !ALL_BUCKETS.has(segments[0])) {
        throw new HttpError(400, 'storage/invalid-argument', 'Valid bucket and owner prefix required.');
      }
      if (segments[1] !== caller.uid && !(await checkIsAdmin(reader, caller))) {
        throw new HttpError(403, 'storage/unauthorized', 'Listing is restricted to your own namespace.');
      }
      const prefix = segments.slice(1).join('/');
      const listRes = await fetch(`${supabaseUrl}/storage/v1/object/list/${encodeURIComponent(segments[0])}`, {
        method: 'POST',
        headers: await resolveStorageHeaders(serviceKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          prefix,
          limit: Math.max(1, Math.min(200, Number(body.limit || 100))),
          offset: Math.max(0, Number(body.offset || 0)),
          sortBy: { column: 'created_at', order: 'desc' },
        }),
      });
      const items = await listRes.json().catch(() => []);
      if (!listRes.ok) throw new HttpError(listRes.status, 'storage/list-failed', 'Failed to list objects.');
      return jsonResponse({ success: true, bucket: segments[0], prefix, items: Array.isArray(items) ? items : [] }, 200, req);
    }

    if (route === '/object' && req.method === 'DELETE') {
      if (!caller) return jsonResponse({ success: false, error: 'Authentication required.', code: 'storage/unauthenticated' }, 401, req);
      const reqUrl = new URL(req.url);
      const body = await req.json().catch(() => ({}));
      const authz = await authorizeDelete(caller, reader, body.path || reqUrl.searchParams.get('path'), String(body.bucket || reqUrl.searchParams.get('bucket') || ''));
      try {
        const result = await deleteObject(supabaseUrl, serviceKey, authz.bucket, authz.objectKey);
        await markMediaAssetStatus(supabaseUrl, serviceKey, authz.bucket, authz.objectKey, 'deleted');
        return jsonResponse({ success: true, ...result }, 200, req);
      } catch (err) {
        await markMediaAssetStatus(supabaseUrl, serviceKey, authz.bucket, authz.objectKey, 'pending_delete');
        const outboxQueued = await enqueueDeleteOutbox(supabaseUrl, serviceKey, authz.bucket, authz.objectKey, caller.uid);
        return jsonResponse({
          success: false,
          error: (err as Error)?.message || 'Failed to delete object.',
          code: (err as HttpError)?.code || 'storage/delete-failed',
          pendingRetry: outboxQueued,
          outboxQueued,
        }, (err as HttpError)?.status >= 400 && (err as HttpError)?.status < 600 ? (err as HttpError).status : 500, req);
      }
    }

    if (route === '/batch-delete' && req.method === 'POST') {
      if (!caller) return jsonResponse({ success: false, error: 'Authentication required.', code: 'storage/unauthenticated' }, 401, req);
      const body = await req.json().catch(() => ({}));
      const paths = Array.isArray(body.paths) ? body.paths : [];
      if (paths.length === 0 || paths.length > 100) {
        throw new HttpError(400, 'storage/invalid-argument', 'paths array must contain 1 to 100 items.');
      }
      const results: Array<{ path: string; success: boolean }> = [];
      const errors: Array<{ path: string; error: string; code?: string; pendingRetry?: boolean; outboxQueued?: boolean }> = [];
      for (const rawPath of paths) {
        try {
          const authz = await authorizeDelete(caller, reader, rawPath);
          try {
            await deleteObject(supabaseUrl, serviceKey, authz.bucket, authz.objectKey);
            await markMediaAssetStatus(supabaseUrl, serviceKey, authz.bucket, authz.objectKey, 'deleted');
            results.push({ path: authz.storagePath, success: true });
          } catch (delErr) {
            await markMediaAssetStatus(supabaseUrl, serviceKey, authz.bucket, authz.objectKey, 'pending_delete');
            const outboxQueued = await enqueueDeleteOutbox(supabaseUrl, serviceKey, authz.bucket, authz.objectKey, caller.uid);
            errors.push({
              path: authz.storagePath,
              error: (delErr as Error).message,
              code: (delErr as HttpError).code,
              pendingRetry: outboxQueued,
              outboxQueued,
            });
          }
        } catch (err) {
          errors.push({ path: String(rawPath || ''), error: (err as Error).message, code: (err as HttpError).code });
        }
      }
      return jsonResponse({ success: errors.length === 0, results, errors, successful: results.length, failed: errors.length }, 200, req);
    }

    if (route === '/cleanup-temp' && req.method === 'POST') {
      if (!caller) return jsonResponse({ success: false, error: 'Authentication required.', code: 'storage/unauthenticated' }, 401, req);
      const body = await req.json().catch(() => ({}));
      const cutoff = Date.now() - Math.max(60_000, Number(body.maxAgeMs) || 24 * 60 * 60 * 1000);
      const listRes = await fetch(`${supabaseUrl}/storage/v1/object/list/temp`, {
        method: 'POST',
        headers: await resolveStorageHeaders(serviceKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ prefix: caller.uid, limit: 100, offset: 0, sortBy: { column: 'created_at', order: 'desc' } }),
      });
      const items = listRes.ok ? await listRes.json().catch(() => []) : [];
      const deleted: string[] = [];
      for (const obj of Array.isArray(items) ? items : []) {
        if (!obj?.name) continue;
        const createdMs = Date.parse(obj.created_at || '');
        if (!Number.isFinite(createdMs) || createdMs < cutoff) {
          await deleteObject(supabaseUrl, serviceKey, 'temp', `${caller.uid}/${obj.name}`).catch(() => null);
          deleted.push(`temp/${caller.uid}/${obj.name}`);
        }
      }
      return jsonResponse({ success: true, deletedCount: deleted.length, deleted }, 200, req);
    }

    return jsonResponse({ success: false, error: `Unsupported media-gateway route: ${req.method} ${route}` }, 404, req);
  } catch (err) {
    const httpErr = err as HttpError;
    const status = httpErr?.status >= 400 && httpErr?.status < 600 ? httpErr.status : 500;
    return jsonResponse({
      success: false,
      error: httpErr?.message || 'Media gateway error',
      code: httpErr?.code || (status === 401 ? 'storage/unauthenticated' : status === 403 ? 'storage/unauthorized' : 'storage/unknown'),
    }, status, req);
  }
});
