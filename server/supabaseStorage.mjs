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

  function assertConfigured() {
    const cfg = getConfig();
    if (!cfg.url || !cfg.secretKey) {
      const err = new Error('Supabase Storage server credentials are not configured.');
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
      // Use signed-url probe or authenticated HEAD to verify existence accurately
      const res = await fetch(`${cfg.url}/storage/v1/object/${encoded}`, {
        method: 'HEAD',
        headers: authHeaders(cfg),
      });
      if (res.status === 200) return true;
      if (res.status === 404 || res.status === 400) return false;
      return false;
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
  };
}
