// server/mediaAuth.mjs
//
// Server-side Firebase ID token verification, hybrid Firestore rule-aligned
// authorization (Admin SDK with automatic caller-token Firestore REST fallback
// for Firebase Spark plans), and strict Supabase Storage access policies.

import crypto from 'node:crypto';
import {
  ALL_BUCKETS,
  PUBLIC_BUCKETS,
  PRIVATE_BUCKETS,
} from './supabaseStorage.mjs';

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts = null;
let cachedCertsFetchedAt = 0;
let cachedCertsExpiresAt = 0;
let inflightCertsPromise = null;

async function fetchGoogleX509Certs(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedCerts && now < cachedCertsExpiresAt) {
    return cachedCerts;
  }
  if (inflightCertsPromise) {
    return inflightCertsPromise;
  }
  inflightCertsPromise = (async () => {
    const res = await fetch(GOOGLE_CERTS_URL);
    if (!res.ok) {
      throw new Error(`Failed to fetch Google X.509 certificates (${res.status})`);
    }
    const cacheControl = String(res.headers.get('cache-control') || '');
    const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
    const maxAgeSec = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600;
    cachedCerts = await res.json();
    cachedCertsFetchedAt = Date.now();
    cachedCertsExpiresAt = cachedCertsFetchedAt + maxAgeSec * 1000;
    return cachedCerts;
  })().finally(() => {
    inflightCertsPromise = null;
  });
  return inflightCertsPromise;
}

export const BUCKET_RULES = {
  avatars: { maxSize: 10 * 1024 * 1024, kind: 'image', public: true, scope: 'owner' },
  posts: { maxSize: 50 * 1024 * 1024, kind: 'media', public: true, scope: 'owner' },
  videos: { maxSize: 50 * 1024 * 1024, kind: 'video', public: true, scope: 'owner' },
  thumbnails: { maxSize: 10 * 1024 * 1024, kind: 'image', public: true, scope: 'owner' },
  sounds: { maxSize: 25 * 1024 * 1024, kind: 'audio', public: true, scope: 'owner' },
  comments: { maxSize: 25 * 1024 * 1024, kind: 'audio', public: true, scope: 'owner' },
  events: { maxSize: 25 * 1024 * 1024, kind: 'image', public: true, scope: 'owner' },

  stories: { maxSize: 50 * 1024 * 1024, kind: 'media', public: false, scope: 'owner' },
  messages: { maxSize: 25 * 1024 * 1024, kind: 'message', public: false, scope: 'conversation' },
  communities: { maxSize: 25 * 1024 * 1024, kind: 'image', public: false, scope: 'owner' },
  'group-photos': { maxSize: 10 * 1024 * 1024, kind: 'image', public: false, scope: 'owner' },
  audio_exports: { maxSize: 50 * 1024 * 1024, kind: 'audio', public: false, scope: 'owner' },
  temp: { maxSize: 50 * 1024 * 1024, kind: 'temp', public: false, scope: 'owner' },
  users: { maxSize: 50 * 1024 * 1024, kind: 'user_doc', public: false, scope: 'owner' },

  'post-images': { maxSize: 25 * 1024 * 1024, kind: 'image', public: false, scope: 'owner' },
  'post-videos': { maxSize: 50 * 1024 * 1024, kind: 'video', public: false, scope: 'owner' },
  'vibes-media': { maxSize: 50 * 1024 * 1024, kind: 'media', public: false, scope: 'owner' },
  'sparks-media': { maxSize: 50 * 1024 * 1024, kind: 'video', public: false, scope: 'owner' },
  'audio-media': { maxSize: 20 * 1024 * 1024, kind: 'audio', public: false, scope: 'owner' },
  'chat-attachments': { maxSize: 25 * 1024 * 1024, kind: 'message', public: false, scope: 'conversation' },
  'verification-documents': { maxSize: 10 * 1024 * 1024, kind: 'verification', public: false, scope: 'owner' },
  'moderation-evidence': { maxSize: 20 * 1024 * 1024, kind: 'moderation', public: false, scope: 'owner' },
};

const DANGEROUS_MIMES = new Set([
  'image/svg+xml',
  'image/svg',
  'text/html',
  'application/xhtml+xml',
  'application/javascript',
  'text/javascript',
  'application/x-javascript',
  'application/x-msdownload',
  'application/x-executable',
  'application/x-sh',
  'application/x-csh',
  'application/x-httpd-php',
  'text/x-php',
  'application/xml',
  'text/xml',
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
  'application/pdf',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/rtf',
  'application/zip',
  'application/x-rar-compressed',
  'application/x-7z-compressed',
  'application/x-tar',
  'application/gzip',
]);

const TRUSTED_UNVERIFIED_EMAIL_PROVIDERS = new Set([
  'google.com',
  'apple.com',
  'phone',
  'custom',
]);

export function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

const FIREBASE_APPCHECK_JWK_URL = 'https://firebaseappcheck.googleapis.com/v1/jwks';
const DEFAULT_FIREBASE_PROJECT_NUMBER = '892956185588';
let cachedAppCheckJwks = null;
let cachedAppCheckJwksFetchedAt = 0;
let cachedAppCheckJwksExpiresAt = 0;
let inflightAppCheckJwksPromise = null;

function isFirebaseAppCheckEnforced() {
  const raw = process.env.ENFORCE_APP_CHECK;
  if (raw == null || String(raw).trim() === '') {
    return String(process.env.NODE_ENV || '').toLowerCase() === 'production';
  }
  return !['0', 'false', 'no', 'off'].includes(String(raw).trim().toLowerCase());
}

async function fetchFirebaseAppCheckJwks(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedAppCheckJwks && now < cachedAppCheckJwksExpiresAt) return cachedAppCheckJwks;
  if (inflightAppCheckJwksPromise) return inflightAppCheckJwksPromise;
  inflightAppCheckJwksPromise = (async () => {
    const response = await fetch(FIREBASE_APPCHECK_JWK_URL, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Firebase App Check JWK fetch failed (${response.status})`);
    const cacheControl = String(response.headers.get('cache-control') || '');
    const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
    const maxAgeSeconds = Math.min(6 * 60 * 60, maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600);
    const body = await response.json();
    const keys = new Map();
    for (const key of body?.keys || []) {
      if (key?.kid) keys.set(key.kid, key);
    }
    if (!keys.size) throw new Error('Firebase App Check JWK set is empty');
    cachedAppCheckJwks = keys;
    cachedAppCheckJwksFetchedAt = Date.now();
    cachedAppCheckJwksExpiresAt = cachedAppCheckJwksFetchedAt + maxAgeSeconds * 1000;
    return keys;
  })().finally(() => {
    inflightAppCheckJwksPromise = null;
  });
  return inflightAppCheckJwksPromise;
}

export async function verifyFirebaseAppCheckTokenViaGoogleJwks(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, signatureB64] = parts;
  let header;
  let payload;
  try {
    header = decodeBase64UrlJson(headerB64);
    payload = decodeBase64UrlJson(payloadB64);
  } catch {
    return null;
  }
  if (header?.alg !== 'RS256' || header?.typ !== 'JWT' || !header?.kid) return null;

  const projectNumber = String(process.env.FIREBASE_PROJECT_NUMBER || DEFAULT_FIREBASE_PROJECT_NUMBER);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (payload?.iss !== `https://firebaseappcheck.googleapis.com/${projectNumber}`) return null;
  const audience = Array.isArray(payload?.aud) ? payload.aud : [payload?.aud];
  if (!audience.includes(`projects/${projectNumber}`)) return null;
  if (typeof payload?.exp !== 'number' || payload.exp <= nowSeconds) return null;
  if (typeof payload?.iat !== 'number' || payload.iat > nowSeconds + 300 || payload.iat < nowSeconds - 6 * 60 * 60) return null;
  if (typeof payload?.sub !== 'string' || !payload.sub) return null;

  const allowedAppIds = String(process.env.FIREBASE_APP_CHECK_APP_IDS || '')
    .split(',').map((value) => value.trim()).filter(Boolean);
  if (allowedAppIds.length && !allowedAppIds.includes(payload.sub)) return null;

  try {
    let keys = await fetchFirebaseAppCheckJwks(false);
    let jwk = keys.get(header.kid);
    if (!jwk && Date.now() - cachedAppCheckJwksFetchedAt > 30_000) {
      keys = await fetchFirebaseAppCheckJwks(true);
      jwk = keys.get(header.kid);
    }
    if (!jwk) return null;
    const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const signature = Buffer.from(signatureB64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (signatureB64.length % 4)) % 4), 'base64');
    const valid = crypto.verify('RSA-SHA256', Buffer.from(`${headerB64}.${payloadB64}`), publicKey, signature);
    return valid ? payload.sub : null;
  } catch {
    return null;
  }
}

export { isFirebaseAppCheckEnforced };

export function isVerifiedSessionClaims(claims) {
  if (!claims || typeof claims !== 'object') return false;
  if (claims.email_verified === true || claims.email_verified === 'true') return true;
  if (claims.phone_number) return true;
  const provider = String(claims?.firebase?.sign_in_provider || '').toLowerCase();
  return TRUSTED_UNVERIFIED_EMAIL_PROVIDERS.has(provider);
}

function decodeBase64UrlJson(segment) {
  const normalized = String(segment || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
}

export async function verifyFirebaseIdTokenViaGoogleCerts(token, projectId) {
  if (!token || typeof token !== 'string' || !projectId) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;

  let header;
  let payload;
  try {
    header = decodeBase64UrlJson(headerB64);
    payload = decodeBase64UrlJson(payloadB64);
  } catch {
    return null;
  }

  if (header?.alg !== 'RS256' || !header?.kid) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (payload?.aud !== projectId) return null;
  if (payload?.iss !== `https://securetoken.google.com/${projectId}`) return null;
  if (typeof payload?.sub !== 'string' || !payload.sub || payload.sub.length > 128) return null;
  if (typeof payload?.exp !== 'number' || payload.exp <= nowSec) return null;
  if (typeof payload?.iat !== 'number' || payload.iat > nowSec + 300) return null;
  if (typeof payload?.auth_time === 'number' && payload.auth_time > nowSec + 300) return null;

  let certs = await fetchGoogleX509Certs(false).catch(() => null);
  let certPem = certs?.[header.kid];
  if (!certPem && Date.now() - cachedCertsFetchedAt > 30_000) {
    certs = await fetchGoogleX509Certs(true).catch(() => null);
    certPem = certs?.[header.kid];
  }
  if (!certPem) return null;

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const sigNormalized = sigB64.replace(/-/g, '+').replace(/_/g, '/');
  const sigBuf = Buffer.from(sigNormalized + '='.repeat((4 - (sigNormalized.length % 4)) % 4), 'base64');
  if (!verifier.verify(certPem, sigBuf)) return null;

  return {
    ...payload,
    uid: payload.sub,
  };
}

export function decodeFirestoreRestValue(val) {
  if (!val || typeof val !== 'object') return null;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('stringValue' in val) return String(val.stringValue);
  if ('arrayValue' in val) {
    const arr = val.arrayValue?.values;
    return Array.isArray(arr) ? arr.map(decodeFirestoreRestValue) : [];
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields || {};
    const out = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreRestValue(v);
    }
    return out;
  }
  return null;
}

export function decodeFirestoreRestDocument(docJson) {
  if (!docJson || typeof docJson !== 'object' || !docJson.fields) return null;
  const out = {};
  for (const [k, v] of Object.entries(docJson.fields)) {
    out[k] = decodeFirestoreRestValue(v);
  }
  return out;
}

export function createFirestoreReader({
  adminFirestore = null,
  callerIdToken = '',
  projectId = '',
  databaseId = '(default)',
  onAdminUnavailable = null,
} = {}) {
  const docCache = new Map();
  let skipAdminFirestore = !adminFirestore;

  async function readViaRest(docPath) {
    if (!projectId || !callerIdToken) return null;
    const clean = docPath.replace(/^\/+|\/+$/g, '');
    const url =
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
      `/databases/${encodeURIComponent(databaseId)}/documents/${clean
        .split('/')
        .map((s) => encodeURIComponent(s))
        .join('/')}`;
    let res;
    try {
      res = await fetch(url, {
        headers: { Authorization: `Bearer ${callerIdToken}` },
      });
    } catch {
      throw makeHttpError(503, 'storage/unavailable', 'Firestore service unreachable.');
    }
    if (res.status === 404 || res.status === 403) {
      return null;
    }
    if (!res.ok) {
      throw makeHttpError(503, 'storage/unavailable', `Firestore upstream unavailable (${res.status}).`);
    }
    const json = await res.json().catch(() => null);
    return decodeFirestoreRestDocument(json);
  }

  return {
    async getDoc(docPath) {
      const clean = String(docPath || '').replace(/^\/+|\/+$/g, '');
      if (!clean) return null;
      if (docCache.has(clean)) {
        return docCache.get(clean);
      }

      let data = null;
      if (!skipAdminFirestore && adminFirestore) {
        try {
          const snap = await adminFirestore.doc(clean).get();
          data = snap?.exists ? snap.data() : null;
          docCache.set(clean, data);
          return data;
        } catch (err) {
          const msg = String(err?.message || '').toLowerCase();
          if (
            msg.includes('permission') ||
            msg.includes('credential') ||
            msg.includes('unauthenticated') ||
            msg.includes('could not load') ||
            err?.code === 7 ||
            err?.code === 16
          ) {
            skipAdminFirestore = true;
            try {
              onAdminUnavailable?.(err);
            } catch {
              // ignore callback errors
            }
          } else {
            docCache.set(clean, null);
            return null;
          }
        }
      }

      data = await readViaRest(clean);
      docCache.set(clean, data);
      return data;
    },

    async exists(docPath) {
      const data = await this.getDoc(docPath);
      return data !== null;
    },

    async query(collectionId, filters = [], limit = 1) {
      if (skipAdminFirestore || !adminFirestore) return null;
      let query = adminFirestore.collection(collectionId);
      for (const filter of filters) {
        query = query.where(filter.field, '==', filter.value);
      }
      const snap = await query.limit(limit).get();
      return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    },
  };
}

export function extractStorageTargetFromInput(rawInput, bucketHint = '') {
  const input = String(rawInput || '').trim();
  if (!input) {
    throw makeHttpError(400, 'storage/invalid-argument', 'Media path is required.');
  }

  let workingPath = input;

  // Accept canonical supabase://bucket/key URIs
  if (workingPath.startsWith('supabase://')) {
    workingPath = workingPath.slice('supabase://'.length);
  } else if (/^https?:\/\//i.test(workingPath)) {
    let parsedUrl;
    try {
      parsedUrl = new URL(workingPath);
    } catch {
      throw makeHttpError(400, 'storage/invalid-argument', 'Malformed media URL.');
    }
    const signMatch = parsedUrl.pathname.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+)$/);
    if (!signMatch) {
      throw makeHttpError(400, 'storage/invalid-argument', 'Unsupported media URL format.');
    }
    const decodedBucket = decodeURIComponent(signMatch[1]);
    const decodedKey = signMatch[2]
      .split('/')
      .map((s) => decodeURIComponent(s))
      .join('/');
    workingPath = `${decodedBucket}/${decodedKey}`;
  } else if (bucketHint && !workingPath.startsWith(`${bucketHint}/`)) {
    workingPath = `${bucketHint}/${workingPath.replace(/^\/+/, '')}`;
  }

  return parseAndValidateMediaPath(workingPath);
}

export function parseAndValidateMediaPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw makeHttpError(400, 'storage/invalid-argument', 'Media path is required.');
  }
  const trimmed = rawPath.trim();
  if (trimmed.length > 512) {
    throw makeHttpError(400, 'storage/invalid-argument', 'Media path exceeds maximum length.');
  }
  if (trimmed.startsWith('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
    throw makeHttpError(400, 'storage/invalid-argument', 'Invalid characters in media path.');
  }
  if (/%(?:2e|2f|5c|00)/i.test(trimmed)) {
    throw makeHttpError(400, 'storage/invalid-argument', 'Encoded path traversal characters are forbidden.');
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw makeHttpError(400, 'storage/invalid-argument', 'Control characters are forbidden in media path.');
  }
  if (trimmed.includes('//')) {
    throw makeHttpError(400, 'storage/invalid-argument', 'Empty path segments are forbidden.');
  }

  const rawSegments = trimmed.split('/');
  if (rawSegments.length < 3) {
    throw makeHttpError(
      400,
      'storage/invalid-argument',
      'Media path must include bucket, owner/scope segment, and object key.'
    );
  }

  const [bucket, ...objectSegments] = rawSegments;
  if (!ALL_BUCKETS.has(bucket)) {
    throw makeHttpError(400, 'storage/bucket-not-found', `Unsupported storage namespace: ${bucket}`);
  }

  for (const seg of objectSegments) {
    if (!seg || seg === '.' || seg === '..') {
      throw makeHttpError(400, 'storage/invalid-argument', 'Path traversal segments are forbidden.');
    }
    if (!/^[A-Za-z0-9._:@-]{1,180}$/.test(seg)) {
      throw makeHttpError(400, 'storage/invalid-argument', `Invalid path segment: ${seg}`);
    }
  }

  return {
    bucket,
    objectKey: objectSegments.join('/'),
    segments: objectSegments,
    fullPath: `${bucket}/${objectSegments.join('/')}`,
  };
}

function getFileExtension(nameOrKey = '') {
  const clean = String(nameOrKey || '').split('?')[0].toLowerCase();
  const idx = clean.lastIndexOf('.');
  return idx >= 0 ? clean.slice(idx + 1) : '';
}

export function validateUploadConstraints({
  bucket,
  objectKey,
  mimeType = '',
  fileSize = 0,
  fileName = '',
}) {
  const rule = BUCKET_RULES[bucket];
  if (!rule) {
    throw makeHttpError(400, 'storage/bucket-not-found', `Unknown storage namespace: ${bucket}`);
  }

  const cleanMime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  const ext = getFileExtension(fileName || objectKey);

  if (DANGEROUS_MIMES.has(cleanMime) || cleanMime.includes('svg')) {
    throw makeHttpError(400, 'storage/invalid-argument', 'Executable, script, HTML, and SVG MIME types are forbidden.');
  }
  if (ext && DANGEROUS_EXTENSIONS.has(ext)) {
    throw makeHttpError(400, 'storage/invalid-argument', `File extension .${ext} is forbidden.`);
  }

  const sizeNum = Number(fileSize);
  if (!Number.isFinite(sizeNum) || sizeNum <= 0) {
    throw makeHttpError(400, 'storage/invalid-argument', 'Valid positive file size is required.');
  }
  if (sizeNum > rule.maxSize) {
    const maxMb = Math.round((rule.maxSize / (1024 * 1024)) * 10) / 10;
    throw makeHttpError(413, 'storage/quota-exceeded', `File exceeds ${maxMb} MB limit for ${bucket}.`);
  }

  const isImg = SAFE_IMAGE_MIMES.has(cleanMime);
  const isVid = SAFE_VIDEO_MIMES.has(cleanMime);
  const isAud = SAFE_AUDIO_MIMES.has(cleanMime);
  const isDoc = SAFE_DOC_MIMES.has(cleanMime);

  let typeAllowed = false;
  switch (rule.kind) {
    case 'image':
      typeAllowed = isImg;
      break;
    case 'video':
      typeAllowed = isVid;
      break;
    case 'audio':
      typeAllowed = isAud;
      break;
    case 'media':
      typeAllowed = isImg || isVid || isAud;
      break;
    case 'message':
      typeAllowed = isImg || isVid || isAud || isDoc;
      break;
    case 'temp':
      typeAllowed = isImg || isVid || isAud || cleanMime === 'application/pdf' || cleanMime === 'text/plain';
      break;
    case 'user_doc':
      typeAllowed = isImg || isVid || isAud || cleanMime === 'application/pdf';
      break;
    case 'verification':
      typeAllowed = isImg || cleanMime === 'application/pdf';
      break;
    case 'moderation':
      typeAllowed = isImg || isVid || cleanMime === 'application/pdf';
      break;
    default:
      typeAllowed = false;
  }

  if (!typeAllowed) {
    throw makeHttpError(
      400,
      'storage/invalid-argument',
      `MIME type "${cleanMime || 'unknown'}" is not permitted in namespace "${bucket}".`
    );
  }

  return { cleanMime, fileSize: sizeNum };
}

function toMs(val) {
  if (!val) return null;
  if (typeof val === 'number') return val;
  if (typeof val === 'string') {
    const t = Date.parse(val);
    return Number.isFinite(t) ? t : null;
  }
  if (typeof val.toMillis === 'function') return val.toMillis();
  if (typeof val.seconds === 'number') return val.seconds * 1000;
  if (typeof val._seconds === 'number') return val._seconds * 1000;
  return null;
}

export async function checkIsAdmin(fsReader, caller) {
  if (!caller?.uid) return false;
  // `admins/{uid}` is not client-readable and a stale custom claim is not
  // authority. The grant document is the only source, read with Admin access.
  if (!fsReader) return false;
  return fsReader.exists(`admins/${caller.uid}`);
}

export async function assertActiveAccountStatus(fsReader, uid) {
  if (!fsReader || !uid) return null;
  const userDoc = await fsReader.getDoc(`users/${uid}`);
  const status = String(userDoc?.accountStatus || '').toLowerCase();
  if (status === 'banned' || status === 'suspended' || status === 'deleted') {
    throw makeHttpError(403, 'storage/unauthorized', 'Account is suspended, banned, or deleted.');
  }
  return userDoc;
}

export async function checkBidirectionalBlock(fsReader, uidA, uidB) {
  if (!fsReader || !uidA || !uidB || uidA === uidB) return false;
  if (typeof fsReader.query === 'function') {
    try {
      const [ab, ba] = await Promise.all([
        fsReader.query('blocks', [
          { field: 'blockerId', value: uidA },
          { field: 'blockedId', value: uidB },
        ]),
        fsReader.query('blocks', [
          { field: 'blockerId', value: uidB },
          { field: 'blockedId', value: uidA },
        ]),
      ]);
      if (ab === null || ba === null) {
        // The query helper exists but Admin Firestore is unavailable; the
        // canonical-id fallback misses legacy arbitrary-id edges.
        return true;
      }
      return ab.length > 0 || ba.length > 0;
    } catch {
      // A safety lookup that cannot be proven must not open media.
      return true;
    }
  }
  const [ab, ba] = await Promise.all([
    fsReader.exists(`blocks/${uidA}_${uidB}`),
    fsReader.exists(`blocks/${uidB}_${uidA}`),
  ]);
  return ab || ba;
}

async function isRestrictedByOwner(fsReader, ownerUid, viewerUid) {
  if (!fsReader || !ownerUid || !viewerUid || ownerUid === viewerUid) return false;
  if (typeof fsReader.query === 'function') {
    try {
      const rows = await fsReader.query('restricts', [
        { field: 'restricterId', value: ownerUid },
        { field: 'restrictedId', value: viewerUid },
      ]);
      if (rows === null) return true;
      return rows.length > 0;
    } catch {
      return true;
    }
  }
  return fsReader.exists(`restricts/${ownerUid}_${viewerUid}`);
}

async function checkMutualFriendsOrPair(fsReader, uidA, uidB) {
  if (!fsReader || !uidA || !uidB) return false;
  const pairId = uidA < uidB ? `${uidA}_${uidB}` : `${uidB}_${uidA}`;
  if (await fsReader.exists(`friend_pairs/${pairId}`)) return true;
  const [ab, ba] = await Promise.all([
    fsReader.exists(`follows/${uidA}_${uidB}`),
    fsReader.exists(`follows/${uidB}_${uidA}`),
  ]);
  return ab && ba;
}

export function resolvePrivateBucketRoute({ bucket, visibility = 'public', userDoc = null, cleanMime = '' }) {
  const normVis = String(visibility || 'public').toLowerCase();
  const isPrivateProfile = Boolean(userDoc?.isPrivate === true);
  const restrictedVis = normVis !== 'public';

  if ((bucket === 'posts' || bucket === 'videos') && (isPrivateProfile || restrictedVis)) {
    if (bucket === 'videos' || cleanMime.startsWith('video/')) {
      return 'post-videos';
    }
    return 'post-images';
  }
  return bucket;
}

export async function authorizeUploadRequest({
  caller,
  fsReader,
  storageClient = null,
  rawPath,
  bucketHint = '',
  mimeType = '',
  fileSize = 0,
  fileName = '',
  visibility = 'public',
  replace = false,
}) {
  if (!caller?.uid) {
    throw makeHttpError(401, 'storage/unauthenticated', 'Authentication required.');
  }
  if (!isVerifiedSessionClaims(caller.claims)) {
    throw makeHttpError(403, 'storage/unauthorized', 'Verify your account email or sign-in method before uploading media.');
  }

  const parsed = extractStorageTargetFromInput(rawPath, bucketHint);
  const { cleanMime } = validateUploadConstraints({
    bucket: parsed.bucket,
    objectKey: parsed.objectKey,
    mimeType,
    fileSize,
    fileName,
  });

  const rule = BUCKET_RULES[parsed.bucket];
  const firstSegment = parsed.segments[0];
  const allowOverwrite = Boolean(replace === true);
  const normVis = String(visibility || 'public').toLowerCase();
  const bucketDependsOnUserDoc =
    (parsed.bucket === 'posts' || parsed.bucket === 'videos') && normVis === 'public';

  const statusPromise = assertActiveAccountStatus(fsReader, caller.uid);
  const adminPromise =
    rule.scope !== 'conversation' && firstSegment === caller.uid
      ? Promise.resolve(false)
      : checkIsAdmin(fsReader, caller);
  const convPromise =
    rule.scope === 'conversation' && fsReader
      ? fsReader.getDoc(`conversations/${firstSegment}`)
      : Promise.resolve(null);
  const staticBucket = !bucketDependsOnUserDoc
    ? resolvePrivateBucketRoute({ bucket: parsed.bucket, visibility, userDoc: null, cleanMime })
    : null;
  const staticExistsPromise =
    !allowOverwrite &&
    storageClient &&
    typeof storageClient.objectExists === 'function' &&
    staticBucket
      ? storageClient.objectExists(staticBucket, parsed.objectKey).catch(() => false)
      : Promise.resolve(false);

  const [callerUserDoc, isAdmin, conv, staticExists] = await Promise.all([
    statusPromise,
    adminPromise,
    convPromise,
    staticExistsPromise,
  ]);

  // A still-valid token whose profile document is gone is not an active
  // account. Uploads must fail closed instead of writing into a namespace
  // nobody owns.
  if (!callerUserDoc) {
    throw makeHttpError(403, 'storage/unauthorized', 'Account profile not found. Complete onboarding before uploading.');
  }

  if (rule.scope === 'conversation') {
    const participants = Array.isArray(conv?.participants) ? conv.participants : [];
    if (!conv || (!participants.includes(caller.uid) && !isAdmin)) {
      throw makeHttpError(403, 'storage/unauthorized', 'You are not a participant of this conversation.');
    }
    if (conv.type === 'direct') {
      const otherUid = participants.find((p) => p && p !== caller.uid);
      if (otherUid && (await checkBidirectionalBlock(fsReader, caller.uid, otherUid))) {
        throw makeHttpError(403, 'storage/unauthorized', 'Media upload is blocked between these users.');
      }
    }
  } else {
    if (firstSegment !== caller.uid && !isAdmin) {
      throw makeHttpError(403, 'storage/unauthorized', 'Uploads are restricted to your own user namespace.');
    }
  }

  // Isolate private/restricted post uploads into non-public Supabase buckets
  const userDoc =
    parsed.bucket === 'posts' || parsed.bucket === 'videos'
      ? callerUserDoc
      : null;

  const targetBucket =
    staticBucket ||
    resolvePrivateBucketRoute({
      bucket: parsed.bucket,
      visibility,
      userDoc,
      cleanMime,
    });

  const targetObjectKey = parsed.objectKey;

  // Prevent silent object replacement unless explicitly authorized & requested
  if (!allowOverwrite && storageClient && typeof storageClient.objectExists === 'function') {
    const exists = staticBucket
      ? staticExists
      : await storageClient.objectExists(targetBucket, targetObjectKey).catch(() => false);
    if (exists) {
      throw makeHttpError(
        409,
        'storage/object-already-exists',
        'An object already exists at this storage path; overwrite is disabled.'
      );
    }
  }

  return {
    allowed: true,
    targetBucket,
    objectKey: targetObjectKey,
    storagePath: `${targetBucket}/${targetObjectKey}`,
    isPublic: PUBLIC_BUCKETS.has(targetBucket),
    upsert: allowOverwrite,
    cleanMime,
  };
}

export async function authorizeReadRequest({
  caller,
  fsReader,
  rawPath,
  bucketHint = '',
  postId = '',
  communityId = '',
  assetRecord = null,
}) {
  const parsed = extractStorageTargetFromInput(rawPath, bucketHint);
  const { bucket, objectKey, segments, fullPath } = parsed;

  if (PUBLIC_BUCKETS.has(bucket)) {
    return {
      allowed: true,
      isPublic: true,
      bucket,
      objectKey,
      storagePath: fullPath,
    };
  }

  if (!PRIVATE_BUCKETS.has(bucket)) {
    throw makeHttpError(400, 'storage/bucket-not-found', `Unsupported namespace: ${bucket}`);
  }

  if (!caller?.uid) {
    throw makeHttpError(401, 'storage/unauthenticated', 'Authentication required to access private media.');
  }
  if (!isVerifiedSessionClaims(caller.claims)) {
    throw makeHttpError(403, 'storage/unauthorized', 'Verified session required to access private media.');
  }

  const uid = caller.uid;
  const [isAdmin, callerUserDoc] = await Promise.all([
    checkIsAdmin(fsReader, caller),
    fsReader ? fsReader.getDoc(`users/${uid}`) : Promise.resolve(null),
  ]);

  if (isAdmin) {
    return { allowed: true, isPublic: false, bucket, objectKey, storagePath: fullPath };
  }

  const callerStatus = String(callerUserDoc?.accountStatus || '').toLowerCase();
  if (callerStatus === 'banned' || callerStatus === 'suspended' || callerStatus === 'deleted') {
    throw makeHttpError(403, 'storage/unauthorized', 'Account is suspended, banned, or deleted.');
  }

  // Owner-only private namespaces
  if (
    bucket === 'audio_exports' ||
    bucket === 'temp' ||
    bucket === 'users' ||
    bucket === 'verification-documents' ||
    bucket === 'moderation-evidence'
  ) {
    if (segments[0] !== uid) {
      throw makeHttpError(403, 'storage/unauthorized', 'Access to another user\'s private files is denied.');
    }
    return { allowed: true, isPublic: false, bucket, objectKey, storagePath: fullPath };
  }

  // Conversation attachments
  if (bucket === 'messages' || bucket === 'chat-attachments') {
    const conversationId = segments[0];
    const conv = await fsReader?.getDoc(`conversations/${conversationId}`);
    const participants = Array.isArray(conv?.participants) ? conv.participants : [];
    if (!conv || !participants.includes(uid)) {
      throw makeHttpError(403, 'storage/unauthorized', 'Conversation membership required for attachment access.');
    }
    if (conv.type === 'direct') {
      const otherUid = participants.find((p) => p && p !== uid);
      if (otherUid && (await checkBidirectionalBlock(fsReader, uid, otherUid))) {
        throw makeHttpError(403, 'storage/unauthorized', 'Conversation access denied due to block relationship.');
      }
    }
    return { allowed: true, isPublic: false, bucket, objectKey, storagePath: fullPath };
  }

  // Stories / Vibes visibility, expiry, block, and audience enforcement
  if (bucket === 'stories' || bucket === 'vibes-media') {
    const ownerUid = segments[0];
    if (ownerUid === uid) {
      return { allowed: true, isPublic: false, bucket, objectKey, storagePath: fullPath };
    }

    const scopeSeg = segments[1];
    if (scopeSeg === 'private') {
      throw makeHttpError(403, 'storage/unauthorized', 'Private Vibe media is only visible to its creator.');
    }

    if (await checkBidirectionalBlock(fsReader, uid, ownerUid)) {
      throw makeHttpError(403, 'storage/unauthorized', 'Media unavailable due to block relationship.');
    }

    if (scopeSeg === 'audience' && segments.length >= 4) {
      const storyId = segments[2];
      const storyDoc = await fsReader?.getDoc(`stories/${storyId}`);
      if (!storyDoc) {
        throw makeHttpError(403, 'storage/unauthorized', 'Story record not found or unavailable.');
      }
      if (storyDoc.userId && storyDoc.userId !== ownerUid) {
        throw makeHttpError(403, 'storage/unauthorized', 'Story ownership mismatch.');
      }
      if (
        storyDoc.isDeleted === true ||
        storyDoc.status === 'expired' ||
        storyDoc.status === 'removed' ||
        storyDoc.moderationStatus === 'rejected' ||
        storyDoc.moderationStatus === 'removed'
      ) {
        throw makeHttpError(403, 'storage/unauthorized', 'Story is no longer active.');
      }
      const expMs = toMs(storyDoc.expiresAt);
      if (expMs !== null && expMs <= Date.now()) {
        throw makeHttpError(403, 'storage/unauthorized', 'Story has expired.');
      }

      if (await isRestrictedByOwner(fsReader, ownerUid, uid)) {
        throw makeHttpError(403, 'storage/unauthorized', 'Access restricted by author.');
      }

      const vis = String(storyDoc.visibility || 'public').toLowerCase();
      if (vis === 'private' || vis === 'only_me') {
        throw makeHttpError(403, 'storage/unauthorized', 'Private story media denied.');
      } else if (vis === 'followers') {
        const follows = await fsReader?.exists(`follows/${uid}_${ownerUid}`);
        if (!follows) throw makeHttpError(403, 'storage/unauthorized', 'Followers-only story.');
      } else if (vis === 'connections' || vis === 'friends') {
        const connected = await checkMutualFriendsOrPair(fsReader, uid, ownerUid);
        if (!connected) throw makeHttpError(403, 'storage/unauthorized', 'Connections-only story.');
      } else if (vis === 'close_circle') {
        const inCircle = await fsReader?.exists(`users/${ownerUid}/close_circle/${uid}`);
        if (!inCircle) throw makeHttpError(403, 'storage/unauthorized', 'Close-circle-only story.');
      } else if (vis === 'selected') {
        const selectedIds = Array.isArray(storyDoc.selectedUserIds) ? storyDoc.selectedUserIds : [];
        if (!selectedIds.includes(uid)) {
          throw makeHttpError(403, 'storage/unauthorized', 'Selected-audience-only story.');
        }
      }
      return { allowed: true, isPublic: false, bucket, objectKey, storagePath: fullPath };
    }

    // Legacy `stories/{ownerUid}/{fileName}`: when linked to a story record via entity_id,
    // enforce full per-story expiry, restriction, and audience checks; otherwise require
    // verified session, no block, and approved follow if owner is private.
    const linkedStoryId = String(assetRecord?.entity_id || '').trim();
    if (linkedStoryId) {
      const storyDoc = await fsReader?.getDoc(`stories/${linkedStoryId}`);
      if (!storyDoc || storyDoc.isDeleted === true || storyDoc.status === 'expired' || storyDoc.status === 'removed' || storyDoc.moderationStatus === 'rejected') {
        throw makeHttpError(403, 'storage/unauthorized', 'Story media is unavailable.');
      }
      if (storyDoc.userId && storyDoc.userId !== ownerUid) {
        throw makeHttpError(403, 'storage/unauthorized', 'Story ownership mismatch.');
      }
      const expMs = toMs(storyDoc.expiresAt);
      if (expMs !== null && expMs <= Date.now()) {
        throw makeHttpError(403, 'storage/unauthorized', 'Story has expired.');
      }
      if (await isRestrictedByOwner(fsReader, ownerUid, uid)) {
        throw makeHttpError(403, 'storage/unauthorized', 'Access restricted by owner.');
      }
      const vis = String(storyDoc.visibility || 'public').toLowerCase();
      if (vis === 'private' || vis === 'only_me') {
        throw makeHttpError(403, 'storage/unauthorized', 'Private story media denied.');
      } else if (vis === 'followers') {
        const follows = await fsReader?.exists(`follows/${uid}_${ownerUid}`);
        if (!follows) throw makeHttpError(403, 'storage/unauthorized', 'Followers-only story.');
      } else if (vis === 'connections' || vis === 'friends') {
        const connected = await checkMutualFriendsOrPair(fsReader, uid, ownerUid);
        if (!connected) throw makeHttpError(403, 'storage/unauthorized', 'Connections-only story.');
      } else if (vis === 'close_circle') {
        const inCircle = await fsReader?.exists(`users/${ownerUid}/close_circle/${uid}`);
        if (!inCircle) throw makeHttpError(403, 'storage/unauthorized', 'Close-circle-only story.');
      } else if (vis === 'selected') {
        const selectedIds = Array.isArray(storyDoc.selectedUserIds) ? storyDoc.selectedUserIds : [];
        if (!selectedIds.includes(uid)) {
          throw makeHttpError(403, 'storage/unauthorized', 'Selected-audience-only story.');
        }
      }
      return { allowed: true, isPublic: false, bucket, objectKey, storagePath: fullPath };
    }
    const ownerDoc = await fsReader?.getDoc(`users/${ownerUid}`);
    if (ownerDoc?.isPrivate === true) {
      const follows = await fsReader?.exists(`follows/${uid}_${ownerUid}`);
      const isAdmin = await checkIsAdmin(fsReader, { uid });
      if (!follows && !isAdmin) {
        throw makeHttpError(403, 'storage/unauthorized', 'Private account story media requires approved follow.');
      }
    }
    return { allowed: true, isPublic: false, bucket, objectKey, storagePath: fullPath };
  }

  // Private post/video buckets (`post-images`, `post-videos`, `sparks-media`)
  if (bucket === 'post-images' || bucket === 'post-videos' || bucket === 'sparks-media') {
    const ownerUid = segments[0];
    if (ownerUid === uid) {
      return { allowed: true, isPublic: false, bucket, objectKey, storagePath: fullPath };
    }
    if (await checkBidirectionalBlock(fsReader, uid, ownerUid)) {
      throw makeHttpError(403, 'storage/unauthorized', 'Content unavailable due to block relationship.');
    }

    const effectivePostId =
      String(postId || assetRecord?.entity_id || '').trim() ||
      (segments.length >= 3 ? segments[1] : '');
    const postDoc = effectivePostId ? await fsReader?.getDoc(`posts/${effectivePostId}`) : null;
    if (!postDoc) {
      throw makeHttpError(
        403,
        'storage/unauthorized',
        'Verified post reference is required to access private post media.'
      );
    }

    if (postDoc.authorId && postDoc.authorId !== ownerUid) {
      throw makeHttpError(403, 'storage/unauthorized', 'Post ownership mismatch.');
    }
    if (postDoc.isDeleted === true || postDoc.status === 'removed' || postDoc.moderationStatus === 'rejected') {
      throw makeHttpError(403, 'storage/unauthorized', 'Post is unavailable.');
    }
    const pVis = String(postDoc.visibility || assetRecord?.visibility || 'public').toLowerCase();
    if (pVis === 'only_me' || pVis === 'private') {
      throw makeHttpError(403, 'storage/unauthorized', 'Private post media.');
    }
    if (pVis === 'friends' || pVis === 'connections') {
      if (!(await checkMutualFriendsOrPair(fsReader, uid, ownerUid))) {
        throw makeHttpError(403, 'storage/unauthorized', 'Friends-only post media.');
      }
      return { allowed: true, isPublic: false, bucket, objectKey, storagePath: fullPath };
    }
    if (pVis === 'followers' || postDoc.authorIsPrivate === true) {
      const follows = await fsReader?.exists(`follows/${uid}_${ownerUid}`);
      if (!follows) {
        throw makeHttpError(403, 'storage/unauthorized', 'Approved followers only.');
      }
      return { allowed: true, isPublic: false, bucket, objectKey, storagePath: fullPath };
    }
    return { allowed: true, isPublic: false, bucket, objectKey, storagePath: fullPath };
  }

  // Communities: fail-closed unless owner or verified accessible community member
  if (bucket === 'communities') {
    const ownerUid = segments[0];
    if (ownerUid === uid) {
      return { allowed: true, isPublic: false, bucket, objectKey, storagePath: fullPath };
    }
    if (await checkBidirectionalBlock(fsReader, uid, ownerUid)) {
      throw makeHttpError(403, 'storage/unauthorized', 'Community media blocked.');
    }
    const effectiveCommunityId =
      String(communityId || assetRecord?.entity_id || '').trim() ||
      (segments.length >= 3 ? segments[1] : '');
    if (!effectiveCommunityId) {
      throw makeHttpError(403, 'storage/unauthorized', 'Community reference is required to access community media.');
    }
    const comm = await fsReader?.getDoc(`communities/${effectiveCommunityId}`);
    if (!comm || comm.isDeleted === true) {
      throw makeHttpError(403, 'storage/unauthorized', 'Community not found or unavailable.');
    }
    if (comm.privacy === 'secret' || comm.privacy === 'private') {
      const members = comm.members && typeof comm.members === 'object' ? comm.members : {};
      const isMember = Array.isArray(members) ? members.includes(uid) : Boolean(members[uid]);
      if (!isMember) {
        throw makeHttpError(403, 'storage/unauthorized', 'Community membership required.');
      }
    }
    return { allowed: true, isPublic: false, bucket, objectKey, storagePath: fullPath };
  }

  // Group photos & audio-media: verified signed-in users (not blocked)
  if (bucket === 'group-photos' || bucket === 'audio-media') {
    const ownerUid = segments[0];
    if (ownerUid !== uid && (await checkBidirectionalBlock(fsReader, uid, ownerUid))) {
      throw makeHttpError(403, 'storage/unauthorized', 'Media unavailable due to block relationship.');
    }
    return { allowed: true, isPublic: false, bucket, objectKey, storagePath: fullPath };
  }

  throw makeHttpError(403, 'storage/unauthorized', 'Access denied.');
}

export async function authorizeDeleteRequest({ caller, fsReader, rawPath, bucketHint = '' }) {
  if (!caller?.uid) {
    throw makeHttpError(401, 'storage/unauthenticated', 'Authentication required.');
  }
  if (!isVerifiedSessionClaims(caller.claims)) {
    throw makeHttpError(403, 'storage/unauthorized', 'Verified session required to delete media.');
  }

  const parsed = extractStorageTargetFromInput(rawPath, bucketHint);
  const { bucket, objectKey, segments, fullPath } = parsed;
  const isSelfScopedNonMsg = bucket !== 'messages' && bucket !== 'chat-attachments' && segments[0] === caller.uid;
  const [isAdmin, callerUserDoc] = await Promise.all([
    isSelfScopedNonMsg ? Promise.resolve(false) : checkIsAdmin(fsReader, caller),
    fsReader ? fsReader.getDoc(`users/${caller.uid}`) : Promise.resolve(null),
  ]);

  if (isAdmin) {
    return { allowed: true, bucket, objectKey, storagePath: fullPath };
  }

  const callerStatus = String(callerUserDoc?.accountStatus || '').toLowerCase();
  if (callerStatus === 'banned' || callerStatus === 'suspended' || callerStatus === 'deleted') {
    throw makeHttpError(403, 'storage/unauthorized', 'Account is suspended, banned, or deleted.');
  }

  if (bucket === 'messages' || bucket === 'chat-attachments') {
    const conversationId = segments[0];
    const conv = await fsReader?.getDoc(`conversations/${conversationId}`);
    const participants = Array.isArray(conv?.participants) ? conv.participants : [];
    if (!conv || !participants.includes(caller.uid)) {
      throw makeHttpError(403, 'storage/unauthorized', 'Conversation membership required to delete message media.');
    }
    // If file name starts with messageId (`{messageId}.{ext}`), verify message sender or admin when doc exists
    const lastSeg = segments[segments.length - 1] || '';
    const dotIdx = lastSeg.lastIndexOf('.');
    const possibleMsgId = dotIdx > 0 ? lastSeg.slice(0, dotIdx) : lastSeg;
    if (possibleMsgId) {
      const msgDoc = await fsReader?.getDoc(`conversations/${conversationId}/messages/${possibleMsgId}`);
      if (msgDoc && msgDoc.senderId && msgDoc.senderId !== caller.uid) {
        const groupAdmins = Array.isArray(conv.admins) ? conv.admins : [];
        if (!groupAdmins.includes(caller.uid) && conv.ownerId !== caller.uid) {
          throw makeHttpError(403, 'storage/unauthorized', 'Only the message sender or conversation admin can delete this attachment.');
        }
      }
    }
    return { allowed: true, bucket, objectKey, storagePath: fullPath };
  }

  if (segments[0] !== caller.uid) {
    throw makeHttpError(403, 'storage/unauthorized', 'You can only delete media in your own user namespace.');
  }

  return { allowed: true, bucket, objectKey, storagePath: fullPath };
}
