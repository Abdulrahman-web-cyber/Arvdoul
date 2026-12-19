// server/supabaseStorage.mjs
//
// Zero-dependency Supabase Storage REST v1 client for Arvdoul's Node server.
// Uses SUPABASE_URL and SUPABASE_SECRET_KEY strictly on the server side so the
// secret key is never exposed to browsers or mobile bundles.

export const PUBLIC_BUCKETS = new Set([
  'avatars',
  'posts',
  'videos',
  'thumbnails',
  'sounds',
  'comments',
  'events',
]);

export const PRIVATE_BUCKETS = new Set([
  'stories',
  'messages',
  'communities',
  'group-photos',
  'audio_exports',
  'temp',
  'users',
  'post-images',
  'post-videos',
  'vibes-media',
  'sparks-media',
  'audio-media',
  'chat-attachments',
  'verification-documents',
  'moderation-evidence',
]);

export const ALL_BUCKETS = new Set([...PUBLIC_BUCKETS, ...PRIVATE_BUCKETS]);

export function getSupabaseConfig() {
  const url = String(
    process.env.SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    ''
  ).trim().replace(/\/+$/, '');
  const secretKey = String(
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ''
  ).trim();
  return { url, secretKey, configured: Boolean(url && secretKey) };
}

function encodeObjectPath(bucket, objectKey) {
  const cleanKey = String(objectKey || '')
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${encodeURIComponent(bucket)}/${cleanKey}`;
}

export function buildPublicObjectUrl(supabaseUrl, bucket, objectKey) {
  const base = String(supabaseUrl || '').replace(/\/+$/, '');
  return `${base}/storage/v1/object/public/${encodeObjectPath(bucket, objectKey)}`;
}

function normalizeSignedPathUrl(supabaseUrl, relativePath) {
  const base = String(supabaseUrl || '').replace(/\/+$/, '');
  const rel = String(relativePath || '');
  if (!rel) return '';
  if (rel.startsWith('http://') || rel.startsWith('https://')) return rel;
  if (rel.startsWith('/storage/v1/')) return `${base}${rel}`;
  if (rel.startsWith('/')) return `${base}/storage/v1${rel}`;
  return `${base}/storage/v1/${rel}`;
}

async function parseJsonSafe(res) {
  const text = await res.text();
  try {
    return { data: text ? JSON.parse(text) : {}, text };
  } catch {
    return { data: { message: text }, text };
  }
}

export function createSupabaseStorageClient(configOverride = null) {
  const getConfig = () => configOverride || getSupabaseConfig();
  const loggedPostgrestIssues = new Set();
  let mediaAssetsDeniedUntil = 0;

  function warnPostgrestIssueOnce(operation, status, code, detail = {}) {
    if (status === 403 && code === '42501') {
      mediaAssetsDeniedUntil = Date.now() + 60_000;
    }
    const key = `${operation}:${status}:${code || 'unknown'}`;
    if (loggedPostgrestIssues.has(key)) return;
    loggedPostgrestIssues.add(key);
    console.warn(`[supabaseStorage] ${operation} rejected`, {
      status,
      code: code || null,
      ...detail,
      ...(status === 403 && code === '42501'
        ? { hint: 'Apply supabase/migrations/20261218000001_grant_service_role_table_privileges.sql in Supabase SQL Editor' }
        : {}),
    });
  }

  function assertConfigured() {
    const cfg = getConfig();
    if (!cfg.url || !cfg.secretKey) {
      const missing = [];
      if (!cfg.url) missing.push('SUPABASE_URL');
      if (!cfg.secretKey) missing.push('SUPABASE_SECRET_KEY');
      const err = new Error(
        `Supabase Storage server credentials are not configured (missing: ${missing.join(', ')}). ` +
        `Set them in server env / .env.local, or deploy Supabase Edge Function media-gateway with VITE_SUPABASE_URL.`
      );
      err.status = 503;
      err.code = 'supabase_unconfigured';
      throw err;
    }
    return cfg;
  }

  function authHeaders(cfg, extra = {}) {
    return {
      Authorization: `Bearer ${cfg.secretKey}`,
      apikey: cfg.secretKey,
      ...extra,
    };
  }

  return {
    isConfigured() {
      return getConfig().configured;
    },

    getPublicUrl(bucket, objectKey) {
      const { url } = getConfig();
      return url ? buildPublicObjectUrl(url, bucket, objectKey) : '';
    },

    isPublicBucket(bucket) {
      return PUBLIC_BUCKETS.has(bucket);
    },

    async objectExists(bucket, objectKey) {
      const cfg = assertConfigured();
      const encoded = encodeObjectPath(bucket, objectKey);
      const res = await fetch(`${cfg.url}/storage/v1/object/${encoded}`, {
        method: 'HEAD',
        headers: authHeaders(cfg),
      });
      if (res.status === 200) return true;
      if (res.status === 404 || res.status === 400) return false;
      const err = new Error(`Storage existence check failed (${res.status})`);
      err.status = 502;
      err.code = 'storage/unavailable';
      throw err;
    },

    async getObjectMetadata(bucket, objectKey) {
      const cfg = assertConfigured();
      const encoded = encodeObjectPath(bucket, objectKey);
      const res = await fetch(`${cfg.url}/storage/v1/object/info/${encoded}`, {
        method: 'GET',
        headers: authHeaders(cfg),
      });
      const { data } = await parseJsonSafe(res);
      if (!res.ok) {
        const notFound = res.status === 404 || String(data?.statusCode) === '404' || data?.code === 'NoSuchKey';
        const err = new Error(data?.message || (notFound ? 'Object not found' : 'Failed to read object metadata'));
        err.status = notFound ? 404 : res.status;
        err.code = notFound ? 'storage/object-not-found' : 'storage/unknown';
        throw err;
      }
      return data;
    },

    async createSignedUploadUrl({ bucket, objectKey, upsert = false }) {
      const cfg = assertConfigured();
      const encoded = encodeObjectPath(bucket, objectKey);
      const res = await fetch(`${cfg.url}/storage/v1/object/upload/sign/${encoded}`, {
        method: 'POST',
        headers: authHeaders(cfg, {
          'Content-Type': 'application/json',
          'x-upsert': upsert ? 'true' : 'false',
        }),
        body: JSON.stringify({}),
      });
      const { data } = await parseJsonSafe(res);
      if (!res.ok) {
        const alreadyExists = res.status === 409 || String(data?.statusCode) === '409' || /already exists/i.test(String(data?.message || ''));
        const err = new Error(data?.message || 'Failed to create signed upload URL');
        err.status = alreadyExists ? 409 : res.status;
        err.code = alreadyExists ? 'storage/object-already-exists' : 'storage/upload-sign-failed';
        throw err;
      }
      const signedUploadUrl = normalizeSignedPathUrl(cfg.url, data.url);
      return {
        signedUploadUrl,
        token: data.token || '',
        bucket,
        objectKey,
        path: `${bucket}/${objectKey}`,
        isPublic: PUBLIC_BUCKETS.has(bucket),
        publicUrl: PUBLIC_BUCKETS.has(bucket) ? buildPublicObjectUrl(cfg.url, bucket, objectKey) : null,
      };
    },

    async createSignedUrl({ bucket, objectKey, expiresIn = 900, download = false }) {
      const cfg = assertConfigured();
      const ttl = Math.max(60, Math.min(3600, Math.floor(Number(expiresIn) || 900)));
      const encoded = encodeObjectPath(bucket, objectKey);
      const body = download ? { expiresIn: ttl, download: true } : { expiresIn: ttl };
      const res = await fetch(`${cfg.url}/storage/v1/object/sign/${encoded}`, {
        method: 'POST',
        headers: authHeaders(cfg, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
      });
      const { data } = await parseJsonSafe(res);
      if (!res.ok) {
        const notFound = res.status === 404 || String(data?.statusCode) === '404' || data?.code === 'NoSuchKey';
        const err = new Error(data?.message || (notFound ? 'Object not found' : 'Failed to sign download URL'));
        err.status = notFound ? 404 : res.status;
        err.code = notFound ? 'storage/object-not-found' : 'storage/sign-failed';
        throw err;
      }
      const signedUrl = normalizeSignedPathUrl(cfg.url, data.signedURL || data.signedUrl);
      return {
        signedUrl,
        expiresIn: ttl,
        expiresAt: Date.now() + ttl * 1000,
        bucket,
        objectKey,
        path: `${bucket}/${objectKey}`,
      };
    },

    async deleteObject(bucket, objectKey) {
      const cfg = assertConfigured();
      const encoded = encodeObjectPath(bucket, objectKey);
      const res = await fetch(`${cfg.url}/storage/v1/object/${encoded}`, {
        method: 'DELETE',
        headers: authHeaders(cfg),
      });
      const { data } = await parseJsonSafe(res);
      if (!res.ok) {
        const notFound = res.status === 404 || String(data?.statusCode) === '404' || data?.code === 'NoSuchKey';
        if (notFound) {
          return { deleted: true, notFound: true, path: `${bucket}/${objectKey}` };
        }
        const err = new Error(data?.message || 'Failed to delete object');
        err.status = res.status;
        err.code = 'storage/delete-failed';
        throw err;
      }
      return { deleted: true, notFound: false, path: `${bucket}/${objectKey}` };
    },

    async listObjects(bucket, prefix = '', { limit = 100, offset = 0 } = {}) {
      const cfg = assertConfigured();
      const res = await fetch(`${cfg.url}/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
        method: 'POST',
        headers: authHeaders(cfg, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          prefix: String(prefix || '').replace(/^\/+/, ''),
          limit: Math.max(1, Math.min(200, Number(limit) || 100)),
          offset: Math.max(0, Number(offset) || 0),
          sortBy: { column: 'created_at', order: 'desc' },
        }),
      });
      const { data } = await parseJsonSafe(res);
      if (!res.ok) {
        const err = new Error(data?.message || 'Failed to list objects');
        err.status = res.status;
        err.code = 'storage/list-failed';
        throw err;
      }
      return Array.isArray(data) ? data : [];
    },

    async upsertMediaAsset({
      firebaseUid,
      bucketId,
      objectKey,
      entityId = null,
      visibility = 'public',
      mimeType = null,
      byteSize = null,
      status = 'pending_upload',
    }) {
      const cfg = getConfig();
      if (!cfg.configured || !firebaseUid || !bucketId || !objectKey) return null;
      if (Date.now() < mediaAssetsDeniedUntil) return null;
      const entityType = BUCKET_TO_ENTITY_TYPE[bucketId] || 'user_doc';
      const expiresAt = bucketId === 'temp' ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() : null;
      try {
        const res = await fetch(`${cfg.url}/rest/v1/media_assets?on_conflict=bucket_id,object_key`, {
          method: 'POST',
          headers: authHeaders(cfg, {
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates,return=representation',
          }),
          body: JSON.stringify({
            firebase_uid: String(firebaseUid),
            bucket_id: String(bucketId),
            object_key: String(objectKey),
            entity_type: entityType,
            entity_id: entityId ? String(entityId).slice(0, 128) : null,
            visibility: String(visibility || 'public').toLowerCase(),
            mime_type: mimeType ? String(mimeType).slice(0, 128) : null,
            byte_size: Number.isFinite(Number(byteSize)) ? Number(byteSize) : null,
            status: String(status || 'pending_upload'),
            expires_at: expiresAt,
          }),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => null);
          warnPostgrestIssueOnce('upsertMediaAsset', res.status, errBody?.code, { bucketId });
          return null;
        }
        const rows = await res.json().catch(() => null);
        return Array.isArray(rows) ? rows[0] || null : rows;
      } catch {
        return null;
      }
    },

    async getMediaAsset(bucketId, objectKey) {
      const cfg = getConfig();
      if (!cfg.configured || !bucketId || !objectKey) return null;
      if (Date.now() < mediaAssetsDeniedUntil) return null;
      try {
        const qs = new URLSearchParams({
          bucket_id: `eq.${bucketId}`,
          object_key: `eq.${objectKey}`,
          select: 'id,firebase_uid,bucket_id,object_key,entity_type,entity_id,visibility,status,mime_type,byte_size,deleted_at',
          limit: '1',
        });
        const res = await fetch(`${cfg.url}/rest/v1/media_assets?${qs.toString()}`, {
          method: 'GET',
          headers: authHeaders(cfg),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => null);
          warnPostgrestIssueOnce('getMediaAsset', res.status, errBody?.code, { bucketId });
          return null;
        }
        const rows = await res.json().catch(() => null);
        return Array.isArray(rows) ? rows[0] || null : null;
      } catch {
        return null;
      }
    },

    async confirmMediaAsset({
      firebaseUid,
      bucketId,
      objectKey,
      mimeType = null,
      byteSize = null,
      visibility = 'public',
      entityId = null,
    }) {
      return this.upsertMediaAsset({
        firebaseUid,
        bucketId,
        objectKey,
        mimeType,
        byteSize,
        visibility,
        entityId,
        status: 'active',
      });
    },

    async markMediaAssetDeleted(bucketId, objectKey, nextStatus = 'deleted') {
      const cfg = getConfig();
      if (!cfg.configured || !bucketId || !objectKey) return false;
      try {
        const qs = new URLSearchParams({
          bucket_id: `eq.${bucketId}`,
          object_key: `eq.${objectKey}`,
        });
        const res = await fetch(`${cfg.url}/rest/v1/media_assets?${qs.toString()}`, {
          method: 'PATCH',
          headers: authHeaders(cfg, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            status: String(nextStatus || 'deleted'),
            deleted_at: new Date().toISOString(),
          }),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => null);
          warnPostgrestIssueOnce('markMediaAssetDeleted', res.status, errBody?.code, { bucketId });
        }
        return res.ok;
      } catch {
        return false;
      }
    },

    async enqueueOutboxEvent({ eventId, aggregateType, aggregateId, eventType, payload = {} }) {
      const cfg = getConfig();
      if (!cfg.configured || !eventId || !eventType) return false;
      try {
        const res = await fetch(`${cfg.url}/rest/v1/cross_backend_outbox?on_conflict=event_id`, {
          method: 'POST',
          headers: authHeaders(cfg, {
            'Content-Type': 'application/json',
            Prefer: 'resolution=ignore-duplicates',
          }),
          body: JSON.stringify({
            event_id: String(eventId),
            aggregate_type: String(aggregateType || 'media_asset'),
            aggregate_id: String(aggregateId || ''),
            event_type: String(eventType),
            payload: payload && typeof payload === 'object' ? payload : {},
            status: 'pending',
          }),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => null);
          warnPostgrestIssueOnce('enqueueOutboxEvent', res.status, errBody?.code, { eventType });
        }
        return res.ok;
      } catch {
        return false;
      }
    },
  };
}

export const BUCKET_TO_ENTITY_TYPE = {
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

