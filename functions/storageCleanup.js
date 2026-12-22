// functions/storageCleanup.js — durable media purge for account deletion.
//
// Firestore deletion alone leaves Storage objects behind. Firebase Storage is
// owned by this runtime, so it is purged immediately. Supabase Storage is
// reached through its Storage REST API with a service-role key; when the key is
// not configured the work stays in `media_deletion_queue` (never reported as
// complete) and the scheduled sweep retries it.

const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { logger } = require('./logger');

const db = admin.firestore();

// Every namespace whose object key starts with the owner uid. Message media is
// conversation-scoped rather than owner-scoped and is queued from the deleted
// message documents instead.
const OWNER_NAMESPACES = Object.freeze([
  'avatars', 'posts', 'videos', 'thumbnails', 'sounds', 'comments', 'events',
  'stories', 'communities', 'group-photos', 'audio_exports', 'temp', 'users',
  'post-images', 'post-videos', 'vibes-media', 'sparks-media', 'audio-media',
  'verification-documents', 'moderation-evidence',
]);

async function purgeFirebaseStorageForUser(uid) {
  if (!uid) return { deleted: 0, failures: [] };
  const bucket = admin.storage().bucket();
  let deleted = 0;
  const failures = [];
  for (const namespace of OWNER_NAMESPACES) {
    const prefix = `${namespace}/${uid}/`;
    try {
      let pageToken;
      for (;;) {
        const [files, nextQuery] = await bucket.getFiles({
          prefix,
          maxResults: 500,
          autoPaginate: false,
          ...(pageToken ? { pageToken } : {}),
        });
        if (!files.length) break;
        await Promise.all(files.map((file) => file.delete().catch((err) => {
          if (err?.code !== 404) throw err;
        })));
        deleted += files.length;
        pageToken = nextQuery?.pageToken;
        if (!pageToken) break;
      }
    } catch (err) {
      failures.push(namespace);
      logger.warn('Firebase Storage purge failed', { namespace, uid, error: err?.message });
    }
  }
  return { deleted, failures };
}

async function enqueueSupabaseMediaPurge(uid, metadata = {}) {
  if (!uid) return false;
  try {
    await db.collection('media_deletion_queue').doc(`user_${uid}`).set({
      userId: uid,
      provider: 'supabase',
      namespaces: [...OWNER_NAMESPACES],
      status: 'pending',
      attempts: 0,
      metadata,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    return true;
  } catch (err) {
    logger.error('Could not enqueue Supabase media purge', { uid, error: err?.message });
    return false;
  }
}

function parseSupabaseMediaReference(value) {
  if (typeof value !== 'string' || !value) return null;
  const raw = value.trim();
  if (raw.startsWith('supabase://')) {
    const rest = raw.slice('supabase://'.length).replace(/^\/+/, '');
    const slash = rest.indexOf('/');
    return slash > 0 ? { bucket: rest.slice(0, slash), key: rest.slice(slash + 1) } : null;
  }
  const match = raw.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+)$/i);
  if (!match) return null;
  try {
    return { bucket: decodeURIComponent(match[1]), key: decodeURIComponent(match[2].split('?')[0]) };
  } catch {
    return null;
  }
}

function collectSupabaseMediaRefs(value, out = []) {
  if (!value) return out;
  if (typeof value === 'string') {
    const ref = parseSupabaseMediaReference(value);
    if (ref) out.push(ref);
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((entry) => collectSupabaseMediaRefs(entry, out));
    return out;
  }
  if (typeof value === 'object') {
    Object.values(value).forEach((entry) => collectSupabaseMediaRefs(entry, out));
  }
  return out;
}

async function enqueueSupabaseMediaPaths(uid, refs) {
  if (!uid || !Array.isArray(refs) || refs.length === 0) return false;
  const unique = new Map();
  refs.forEach((ref) => {
    if (!ref?.bucket || !ref?.key) return;
    unique.set(`${ref.bucket}/${ref.key}`, { bucket: ref.bucket, key: ref.key });
  });
  if (unique.size === 0) return true;
  try {
    await db.collection('media_deletion_queue').doc(`user_${uid}`).set({
      userId: uid,
      provider: 'supabase',
      paths: admin.firestore.FieldValue.arrayUnion(...[...unique.values()].slice(0, 400)),
      status: 'pending',
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    return true;
  } catch (err) {
    logger.error('Could not queue Supabase media paths', { uid, error: err?.message });
    return false;
  }
}

function supabaseStorageConfig() {
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return url && key ? { url, key } : null;
}

async function supabaseRequest(config, path, init) {
  const res = await fetch(`${config.url}/storage/v1${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${config.key}`,
      apikey: config.key,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Supabase Storage ${path} failed (${res.status}): ${text.slice(0, 180)}`);
  }
  return res;
}

async function listSupabaseObjects(config, bucket, prefix) {
  const res = await supabaseRequest(config, `/object/list/${encodeURIComponent(bucket)}`, {
    method: 'POST',
    body: JSON.stringify({
      prefix,
      limit: 1000,
      offset: 0,
      sortBy: { column: 'name', order: 'asc' },
    }),
  });
  const rows = await res.json().catch(() => []);
  return Array.isArray(rows) ? rows : [];
}

async function purgeSupabaseNamespace(config, bucket, uid) {
  const root = `${uid}/`;
  const pending = [root];
  const objects = [];
  // Bound the walk: a deleted account with thousands of folders must not keep
  // one function invocation alive forever.
  for (let page = 0; page < 200 && pending.length > 0; page += 1) {
    const prefix = pending.shift();
    const rows = await listSupabaseObjects(config, bucket, prefix);
    for (const row of rows) {
      const name = String(row?.name || '').replace(/^\/+/, '');
      if (!name) continue;
      const path = name.includes('/') ? name : `${prefix}${name}`;
      if (row?.id == null) pending.push(path.endsWith('/') ? path : `${path}/`);
      else objects.push(path);
    }
    if (rows.length < 1000) continue;
    pending.push(prefix);
  }
  let deleted = 0;
  for (let i = 0; i < objects.length; i += 100) {
    const prefixes = objects.slice(i, i + 100);
    await supabaseRequest(config, `/object/${encodeURIComponent(bucket)}`, {
      method: 'DELETE',
      body: JSON.stringify({ prefixes }),
    });
    deleted += prefixes.length;
  }
  return deleted;
}

exports.purgeFirebaseStorageForUser = purgeFirebaseStorageForUser;
exports.enqueueSupabaseMediaPurge = enqueueSupabaseMediaPurge;
exports.collectSupabaseMediaRefs = collectSupabaseMediaRefs;
exports.enqueueSupabaseMediaPaths = enqueueSupabaseMediaPaths;

exports.processMediaDeletionQueue = functions.pubsub
  .schedule('every 1 hours')
  .timeZone('UTC')
  .onRun(async () => {
    const config = supabaseStorageConfig();
    const snap = await db.collection('media_deletion_queue')
      .where('status', '==', 'pending')
      .limit(5)
      .get();
    if (snap.empty) return null;
    for (const doc of snap.docs) {
      const task = doc.data() || {};
      const uid = String(task.userId || '');
      if (!uid) {
        await doc.ref.update({ status: 'failed', failureReason: 'missing uid', updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        continue;
      }
      if (!config) {
        // Remain pending: the purge is not complete just because a secret is
        // absent. The operator sees the queue depth instead of a false success.
        await doc.ref.update({
          lastError: 'SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY not configured',
          attempts: admin.firestore.FieldValue.increment(1),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        break;
      }
      const namespaces = Array.isArray(task.namespaces) && task.namespaces.length
        ? task.namespaces
        : [...OWNER_NAMESPACES];
      let deleted = 0;
      const failures = [];
      const explicitPaths = Array.isArray(task.paths) ? task.paths : [];
      const byBucket = new Map();
      explicitPaths.forEach((ref) => {
        if (!ref?.bucket || !ref?.key) return;
        if (!byBucket.has(ref.bucket)) byBucket.set(ref.bucket, []);
        byBucket.get(ref.bucket).push(ref.key);
      });
      for (const [bucket, keys] of byBucket.entries()) {
        try {
          for (let i = 0; i < keys.length; i += 100) {
            await supabaseRequest(config, `/object/${encodeURIComponent(bucket)}`, {
              method: 'DELETE',
              body: JSON.stringify({ prefixes: keys.slice(i, i + 100) }),
            });
            deleted += Math.min(100, keys.length - i);
          }
        } catch (err) {
          failures.push(bucket);
          logger.warn('Supabase explicit media purge failed', { uid, bucket, error: err?.message });
        }
      }
      for (const bucket of namespaces) {
        try {
          deleted += await purgeSupabaseNamespace(config, bucket, uid);
        } catch (err) {
          failures.push(bucket);
          logger.warn('Supabase media purge failed', { uid, bucket, error: err?.message });
        }
      }
      await doc.ref.update({
        status: failures.length ? 'pending' : 'completed',
        deletedObjects: admin.firestore.FieldValue.increment(deleted),
        failedNamespaces: failures,
        attempts: admin.firestore.FieldValue.increment(1),
        lastError: failures.length ? `failed: ${failures.join(',')}` : null,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        ...(failures.length ? {} : { completedAt: admin.firestore.FieldValue.serverTimestamp() }),
      });
    }
    return null;
  });

const TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;

async function purgeExpiredFirebaseTemp() {
  const bucket = admin.storage().bucket();
  const cutoff = Date.now() - TEMP_MAX_AGE_MS;
  let deleted = 0;
  let pageToken;
  for (;;) {
    const [files, nextQuery] = await bucket.getFiles({
      prefix: 'temp/',
      maxResults: 500,
      autoPaginate: false,
      ...(pageToken ? { pageToken } : {}),
    });
    if (!files.length) break;
    const expired = files.filter((file) => {
      const created = Date.parse(file.metadata?.timeCreated || '');
      return Number.isFinite(created) && created < cutoff;
    });
    await Promise.all(expired.map((file) => file.delete().catch((err) => {
      if (err?.code !== 404) throw err;
    })));
    deleted += expired.length;
    pageToken = nextQuery?.pageToken;
    if (!pageToken) break;
  }
  return deleted;
}

async function purgeExpiredSupabaseTemp(config) {
  const cutoff = Date.now() - TEMP_MAX_AGE_MS;
  const pending = [''];
  let deleted = 0;
  for (let page = 0; page < 200 && pending.length > 0; page += 1) {
    const prefix = pending.shift();
    const rows = await listSupabaseObjects(config, 'temp', prefix);
    const expired = [];
    for (const row of rows) {
      const name = String(row?.name || '').replace(/^\/+/, '');
      if (!name) continue;
      const path = name.includes('/') ? name : `${prefix}${name}`;
      if (row?.id == null) {
        pending.push(path.endsWith('/') ? path : `${path}/`);
        continue;
      }
      const stamp = Date.parse(String(row.updated_at || row.created_at || ''));
      if (Number.isFinite(stamp) && stamp < cutoff) expired.push(path);
    }
    for (let i = 0; i < expired.length; i += 100) {
      const prefixes = expired.slice(i, i + 100);
      await supabaseRequest(config, `/object/${encodeURIComponent('temp')}`, {
        method: 'DELETE',
        body: JSON.stringify({ prefixes }),
      });
      deleted += prefixes.length;
    }
  }
  return deleted;
}

exports.purgeTempStorage = functions.pubsub
  .schedule('every 6 hours')
  .timeZone('UTC')
  .onRun(async () => {
    let firebaseDeleted = 0;
    try {
      firebaseDeleted = await purgeExpiredFirebaseTemp();
    } catch (err) {
      logger.warn('Firebase temp purge failed', { error: err?.message });
    }
    let supabaseDeleted = 0;
    const config = supabaseStorageConfig();
    if (config) {
      try {
        supabaseDeleted = await purgeExpiredSupabaseTemp(config);
      } catch (err) {
        logger.warn('Supabase temp purge failed', { error: err?.message });
      }
    }
    logger.info('Temp storage sweep finished', { firebaseDeleted, supabaseDeleted });
    return null;
  });
