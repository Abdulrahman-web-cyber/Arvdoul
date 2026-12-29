// supabase/functions/_shared/firebaseAdminRest.ts
//
// Pure Deno / WebCrypto Google Service Account OAuth2 + Firebase Admin REST client.
// Supports:
//   - Firestore REST v1 (get/set/patch/delete/runQuery/commit)
//   - Firebase Cloud Messaging HTTP v1 (messages:send — NEVER legacy server keys)
//   - Firebase Auth Identity Toolkit REST (lookup user & tokensValidAfterTime revocation check)
//
// Credentials come EXCLUSIVELY from server-side Supabase Edge secrets:
//   - FIREBASE_SERVICE_ACCOUNT_JSON (full service account JSON string)
//   OR the discrete pair:
//   - FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY (+ optional FIREBASE_PROJECT_ID)
//
// Never logs private keys, OAuth tokens, or raw service-account JSON.

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DEFAULT_PROJECT_ID = 'arvdoul-8057b';
const DEFAULT_DATABASE_ID = '(default)';

export const FIREBASE_SCOPES = {
  FIRESTORE: 'https://www.googleapis.com/auth/datastore',
  FCM: 'https://www.googleapis.com/auth/firebase.messaging',
  IDENTITY: 'https://www.googleapis.com/auth/identitytoolkit',
} as const;

interface ServiceAccountCreds {
  projectId: string;
  clientEmail: string;
  privateKeyPem: string;
  privateKeyId?: string;
}

interface TokenCacheEntry {
  accessToken: string;
  expiresAtMs: number;
}

const tokenCache = new Map<string, TokenCacheEntry>();
let cachedPrivateKey: { pem: string; key: CryptoKey } | null = null;

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlEncodeJson(obj: unknown): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

function pemToDerBytes(pem: string): Uint8Array {
  const cleaned = pem
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN [A-Z ]+-----/g, '')
    .replace(/-----END [A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  const bin = atob(cleaned);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function getFirebaseProjectId(): string {
  return String(Deno.env.get('FIREBASE_PROJECT_ID') || DEFAULT_PROJECT_ID).trim() || DEFAULT_PROJECT_ID;
}

export function getFirebaseDatabaseId(): string {
  return String(Deno.env.get('FIREBASE_DATABASE_ID') || DEFAULT_DATABASE_ID).trim() || DEFAULT_DATABASE_ID;
}

export function loadServiceAccountCreds(): ServiceAccountCreds | null {
  const rawJson = String(Deno.env.get('FIREBASE_SERVICE_ACCOUNT_JSON') || '').trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      const clientEmail = String(parsed.client_email || '').trim();
      const privateKeyPem = String(parsed.private_key || '').trim();
      const projectId = String(parsed.project_id || getFirebaseProjectId()).trim();
      if (clientEmail && privateKeyPem && projectId) {
        return {
          projectId,
          clientEmail,
          privateKeyPem,
          privateKeyId: typeof parsed.private_key_id === 'string' ? parsed.private_key_id : undefined,
        };
      }
    } catch {
      return null;
    }
  }

  const clientEmail = String(Deno.env.get('FIREBASE_CLIENT_EMAIL') || '').trim();
  const privateKeyPem = String(Deno.env.get('FIREBASE_PRIVATE_KEY') || '').trim();
  if (clientEmail && privateKeyPem) {
    return {
      projectId: getFirebaseProjectId(),
      clientEmail,
      privateKeyPem,
    };
  }
  return null;
}

export function getFirebaseAdminAvailability(): {
  configured: boolean;
  mode: 'service_account_json' | 'discrete_env' | 'unconfigured';
  projectId: string;
  databaseId: string;
} {
  const hasJson = Boolean(String(Deno.env.get('FIREBASE_SERVICE_ACCOUNT_JSON') || '').trim());
  const hasDiscrete = Boolean(
    String(Deno.env.get('FIREBASE_CLIENT_EMAIL') || '').trim() &&
      String(Deno.env.get('FIREBASE_PRIVATE_KEY') || '').trim(),
  );
  const creds = loadServiceAccountCreds();
  return {
    configured: Boolean(creds),
    mode: creds ? (hasJson ? 'service_account_json' : hasDiscrete ? 'discrete_env' : 'unconfigured') : 'unconfigured',
    projectId: creds?.projectId || getFirebaseProjectId(),
    databaseId: getFirebaseDatabaseId(),
  };
}

async function importSigningKey(pem: string): Promise<CryptoKey> {
  if (cachedPrivateKey && cachedPrivateKey.pem === pem) {
    return cachedPrivateKey.key;
  }
  const der = pemToDerBytes(pem);
  const key = await crypto.subtle.importKey(
    'pkcs8',
    der as unknown as BufferSource,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  cachedPrivateKey = { pem, key };
  return key;
}

export async function getGoogleAccessToken(scopes: string[]): Promise<string> {
  const creds = loadServiceAccountCreds();
  if (!creds) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_UNCONFIGURED');
  }
  const scopeKey = [...new Set(scopes)].sort().join(' ');
  const cached = tokenCache.get(scopeKey);
  const nowMs = Date.now();
  if (cached && nowMs < cached.expiresAtMs - 60_000) {
    return cached.accessToken;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const header: Record<string, string> = { alg: 'RS256', typ: 'JWT' };
  if (creds.privateKeyId) header.kid = creds.privateKeyId;
  const payload = {
    iss: creds.clientEmail,
    sub: creds.clientEmail,
    aud: GOOGLE_TOKEN_URL,
    scope: scopeKey,
    iat: nowSec,
    exp: nowSec + 3600,
  };

  const signingInput = `${base64UrlEncodeJson(header)}.${base64UrlEncodeJson(payload)}`;
  const key = await importSigningKey(creds.privateKeyPem);
  const sig = new Uint8Array(
    await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(signingInput)),
  );
  const assertion = `${signingInput}.${base64UrlEncodeBytes(sig)}`;

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Google OAuth token exchange failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error('Google OAuth token response missing access_token');
  }
  const ttlMs = Math.max(60, Number(data.expires_in || 3600)) * 1000;
  tokenCache.set(scopeKey, { accessToken: data.access_token, expiresAtMs: nowMs + ttlMs });
  return data.access_token;
}

export function clearGoogleAccessTokenCache(): void {
  tokenCache.clear();
  cachedPrivateKey = null;
}

// ---------------------------------------------------------------------------
// Firestore REST v1 value codec
// ---------------------------------------------------------------------------
export type FirestoreValue = Record<string, unknown>;

export function decodeFirestoreValue(val: FirestoreValue | undefined | null): unknown {
  if (!val || typeof val !== 'object') return null;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return String(val.timestampValue);
  if ('stringValue' in val) return String(val.stringValue);
  if ('referenceValue' in val) return String(val.referenceValue);
  if ('arrayValue' in val) {
    const arr = (val.arrayValue as { values?: FirestoreValue[] } | undefined)?.values;
    return Array.isArray(arr) ? arr.map((item) => decodeFirestoreValue(item)) : [];
  }
  if ('mapValue' in val) {
    const fields = (val.mapValue as { fields?: Record<string, FirestoreValue> } | undefined)?.fields || {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return null;
}

export function encodeFirestoreValue(val: unknown): FirestoreValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val) && Number.isSafeInteger(val)) {
      return { integerValue: String(val) };
    }
    return { doubleValue: Number.isFinite(val) ? val : 0 };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => encodeFirestoreValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v === undefined) continue;
      fields[k] = encodeFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function parseTimestampMs(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') return Date.parse(value);
  if (value && typeof value === 'object') {
    const rec = value as { toMillis?: () => number; seconds?: unknown; _seconds?: unknown };
    if (typeof rec.toMillis === 'function') {
      const ms = rec.toMillis();
      return Number.isFinite(ms) ? ms : NaN;
    }
    const rawSec = rec.seconds ?? rec._seconds;
    if (rawSec != null) {
      const s = Number(rawSec);
      return Number.isFinite(s) ? s * 1000 : NaN;
    }
  }
  return NaN;
}

export function decodeFirestoreDoc(docJson: { name?: string; updateTime?: string; fields?: Record<string, FirestoreValue> } | null): Record<string, unknown> | null {
  if (!docJson || !docJson.fields) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(docJson.fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  if (docJson.name) {
    const parts = docJson.name.split('/');
    out.__id = parts[parts.length - 1];
    out.__path = parts.slice(parts.indexOf('documents') + 1).join('/');
  }
  if (docJson.updateTime) {
    out.__updateTime = docJson.updateTime;
  }
  return out;
}

export function encodeFirestoreFields(obj: Record<string, unknown>): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    fields[k] = encodeFirestoreValue(v);
  }
  return fields;
}

export function firestoreDocBaseUrl(projectId = getFirebaseProjectId(), databaseId = getFirebaseDatabaseId()): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`;
}

export function fullFirestoreDocResourceName(docPath: string, projectId = getFirebaseProjectId(), databaseId = getFirebaseDatabaseId()): string {
  const clean = docPath.replace(/^\/+|\/+$/g, '');
  return `projects/${projectId}/databases/${databaseId}/documents/${clean}`;
}

async function resolveFirestoreAuthHeader(callerToken?: string): Promise<string | null> {
  if (getFirebaseAdminAvailability().configured) {
    const token = await getGoogleAccessToken([FIREBASE_SCOPES.FIRESTORE]);
    return `Bearer ${token}`;
  }
  if (callerToken) return `Bearer ${callerToken}`;
  return null;
}

export async function firestoreGetDoc(
  docPath: string,
  options: { callerToken?: string; useAdmin?: boolean; requireAuth?: boolean } = {},
): Promise<Record<string, unknown> | null> {
  const clean = docPath.replace(/^\/+|\/+$/g, '');
  if (!clean) return null;
  const authHeader = options.useAdmin === false
    ? (options.callerToken ? `Bearer ${options.callerToken}` : null)
    : await resolveFirestoreAuthHeader(options.callerToken);
  if (!authHeader) {
    if (options.requireAuth) throw new Error('FIRESTORE_AUTH_UNAVAILABLE');
    return null;
  }
  const url = `${firestoreDocBaseUrl()}/${clean.split('/').map((s) => encodeURIComponent(s)).join('/')}`;
  const res = await fetch(url, { headers: { Authorization: authHeader } });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Firestore GET ${clean} failed (${res.status})`);
  }
  const json = (await res.json()) as { name?: string; fields?: Record<string, FirestoreValue>; updateTime?: string };
  const decoded = decodeFirestoreDoc(json);
  if (decoded && json.updateTime) decoded.__updateTime = json.updateTime;
  return decoded;
}

export async function firestoreDocExists(
  docPath: string,
  options: { callerToken?: string; useAdmin?: boolean } = {},
): Promise<boolean> {
  const doc = await firestoreGetDoc(docPath, options);
  return doc !== null;
}

export async function firestorePatchDoc(
  docPath: string,
  data: Record<string, unknown>,
  options: { callerToken?: string; useAdmin?: boolean; fieldPaths?: string[]; exists?: boolean; updateTime?: string } = {},
): Promise<Record<string, unknown> | null> {
  const clean = docPath.replace(/^\/+|\/+$/g, '');
  const authHeader = options.useAdmin === false
    ? (options.callerToken ? `Bearer ${options.callerToken}` : null)
    : await resolveFirestoreAuthHeader(options.callerToken);
  if (!authHeader) {
    throw new Error('FIRESTORE_AUTH_UNAVAILABLE');
  }
  const fieldPaths = options.fieldPaths || Object.keys(data).filter((k) => data[k] !== undefined);
  const qs = new URLSearchParams();
  for (const fp of fieldPaths) qs.append('updateMask.fieldPaths', fp);
  if (options.exists === true) qs.set('currentDocument.exists', 'true');
  if (options.exists === false) qs.set('currentDocument.exists', 'false');
  if (options.updateTime) qs.set('currentDocument.updateTime', options.updateTime);
  const url = `${firestoreDocBaseUrl()}/${clean.split('/').map((s) => encodeURIComponent(s)).join('/')}?${qs.toString()}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields: encodeFirestoreFields(data) }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore PATCH ${clean} failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  const json = (await res.json()) as { name?: string; fields?: Record<string, FirestoreValue> };
  return decodeFirestoreDoc(json);
}

export class FirestoreRestError extends Error {
  status: number;
  rawBody: string;
  constructor(message: string, status: number, rawBody = '') {
    super(message);
    this.name = 'FirestoreRestError';
    this.status = status;
    this.rawBody = rawBody;
  }
}

export function isFirestoreConflictError(err: unknown): boolean {
  const status = Number((err as { status?: unknown } | null)?.status);
  if (status === 409) return true;
  if (status === 400) {
    const body = String(
      (err as { rawBody?: unknown } | null)?.rawBody
        ?? (err instanceof Error ? err.message : '')
        ?? '',
    );
    if (/FAILED_PRECONDITION|ABORTED|update_time|ALREADY_EXISTS/i.test(body)) return true;
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  return /\(409\)|FAILED_PRECONDITION|ABORTED|ALREADY_EXISTS/i.test(msg);
}

export async function firestoreCommitWrites(
  writes: Array<Record<string, unknown>>,
): Promise<void> {
  if (writes.length === 0) return;
  const token = await getGoogleAccessToken([FIREBASE_SCOPES.FIRESTORE]);
  const url = `${firestoreDocBaseUrl()}:commit`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ writes }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new FirestoreRestError(
      `Firestore commit failed (${res.status}): ${errText.slice(0, 240)}`,
      res.status,
      errText,
    );
  }
}

export async function firestoreBatchGetDocs(
  docPaths: string[],
  options: { callerToken?: string; useAdmin?: boolean } = {},
): Promise<Record<string, Record<string, unknown> | null>> {
  const cleanPaths = Array.from(new Set(docPaths.map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean)));
  const out: Record<string, Record<string, unknown> | null> = {};
  for (const p of cleanPaths) out[p] = null;
  if (cleanPaths.length === 0) return out;
  const authHeader = options.useAdmin === false
    ? (options.callerToken ? `Bearer ${options.callerToken}` : null)
    : await resolveFirestoreAuthHeader(options.callerToken);
  if (!authHeader) return out;
  const url = `${firestoreDocBaseUrl()}:batchGet`;
  const BATCH_GET_LIMIT = 100;
  for (let i = 0; i < cleanPaths.length; i += BATCH_GET_LIMIT) {
    const chunk = cleanPaths.slice(i, i + BATCH_GET_LIMIT);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        documents: chunk.map((p) => fullFirestoreDocResourceName(p)),
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new FirestoreRestError(`Firestore batchGet failed (${res.status}): ${errText.slice(0, 200)}`, res.status, errText);
    }
    const rows = (await res.json()) as Array<{
      found?: { name?: string; updateTime?: string; fields?: Record<string, FirestoreValue> };
      missing?: string;
    }>;
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row?.found) {
        const decoded = decodeFirestoreDoc(row.found);
        if (decoded?.__path) {
          out[String(decoded.__path)] = decoded;
        }
      }
    }
  }
  return out;
}

export async function firestoreDeleteDoc(docPath: string, callerToken?: string): Promise<void> {
  const clean = docPath.replace(/^\/+|\/+$/g, '');
  const authHeader = await resolveFirestoreAuthHeader(callerToken);
  if (!authHeader) throw new Error('FIRESTORE_AUTH_UNAVAILABLE');
  const url = `${firestoreDocBaseUrl()}/${clean.split('/').map((s) => encodeURIComponent(s)).join('/')}`;
  const res = await fetch(url, { method: 'DELETE', headers: { Authorization: authHeader } });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Firestore DELETE ${clean} failed (${res.status})`);
  }
}

export async function firestoreRunQuery(
  parentPath: string,
  structuredQuery: Record<string, unknown>,
  options: { callerToken?: string; useAdmin?: boolean; requireAuth?: boolean } = {},
): Promise<Array<Record<string, unknown>>> {
  const authHeader = options.useAdmin === false
    ? (options.callerToken ? `Bearer ${options.callerToken}` : null)
    : await resolveFirestoreAuthHeader(options.callerToken);
  if (!authHeader) {
    if (options.requireAuth) throw new Error('FIRESTORE_AUTH_UNAVAILABLE');
    return [];
  }
  const cleanParent = parentPath.replace(/^\/+|\/+$/g, '');
  const base = firestoreDocBaseUrl();
  const url = cleanParent
    ? `${base}/${cleanParent.split('/').map((s) => encodeURIComponent(s)).join('/')}:runQuery`
    : `${base}:runQuery`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ structuredQuery }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore runQuery failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  const rows = (await res.json()) as Array<{ document?: { name?: string; fields?: Record<string, FirestoreValue>; updateTime?: string } }>;
  const docs: Array<Record<string, unknown>> = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.document) {
      const decoded = decodeFirestoreDoc(row.document);
      if (decoded) {
        const name = String(row.document.name || '');
        if (name) decoded.__id = name.split('/').pop();
        if (row.document.updateTime) decoded.__updateTime = row.document.updateTime;
        docs.push(decoded);
      }
    }
  }
  return docs;
}

export async function firestoreRunAggregationQuery(
  parentPath: string,
  structuredAggregationQuery: Record<string, unknown>,
  options: { callerToken?: string; useAdmin?: boolean } = {},
): Promise<Record<string, number>> {
  const authHeader = options.useAdmin === false
    ? (options.callerToken ? `Bearer ${options.callerToken}` : null)
    : await resolveFirestoreAuthHeader(options.callerToken);
  if (!authHeader) throw new Error('FIRESTORE_AUTH_UNAVAILABLE');

  const cleanParent = parentPath.replace(/^\/+|\/+$/g, '');
  const base = firestoreDocBaseUrl();
  const url = cleanParent
    ? `${base}/${cleanParent.split('/').map((s) => encodeURIComponent(s)).join('/')}:runAggregationQuery`
    : `${base}:runAggregationQuery`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ structuredAggregationQuery }),
  });
  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(`Firestore runAggregationQuery failed (${response.status}): ${errorText.slice(0, 240)}`);
  }

  const rows = await response.json() as Array<{
    result?: { aggregateFields?: Record<string, FirestoreValue> };
  }>;
  const fields = rows.find((row) => row?.result?.aggregateFields)?.result?.aggregateFields || {};
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(fields)) {
    const decoded = decodeFirestoreValue(value);
    result[key] = Number.isFinite(Number(decoded)) ? Number(decoded) : 0;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Firebase Auth Identity Toolkit REST (revocation check & lookup)
// ---------------------------------------------------------------------------
export async function lookupFirebaseAuthUser(uid: string): Promise<{
  disabled?: boolean;
  validSince?: number;
  email?: string;
  emailVerified?: boolean;
} | null> {
  if (!getFirebaseAdminAvailability().configured) return null;
  const token = await getGoogleAccessToken([FIREBASE_SCOPES.IDENTITY]);
  const projectId = getFirebaseProjectId();
  const url = `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:lookup`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ localId: [uid] }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    users?: Array<{ disabled?: boolean; validSince?: string; email?: string; emailVerified?: boolean }>;
  };
  const user = data?.users?.[0];
  if (!user) return null;
  return {
    disabled: Boolean(user.disabled),
    validSince: user.validSince ? Number(user.validSince) : undefined,
    email: user.email,
    emailVerified: Boolean(user.emailVerified),
  };
}

export async function revokeFirebaseRefreshTokens(uid: string): Promise<{ validSinceSec: number }> {
  if (!getFirebaseAdminAvailability().configured) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_UNCONFIGURED');
  }
  const token = await getGoogleAccessToken([FIREBASE_SCOPES.IDENTITY]);
  const projectId = getFirebaseProjectId();
  const validSinceSec = Math.floor(Date.now() / 1000);
  const url = `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:update`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      localId: uid,
      validSince: String(validSinceSec),
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Identity Toolkit accounts:update failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  return { validSinceSec };
}

// ---------------------------------------------------------------------------
// Firebase Cloud Messaging HTTP v1 (never legacy server keys)
// ---------------------------------------------------------------------------
export interface FcmV1SendResult {
  ok: boolean;
  status: number;
  messageName?: string;
  errorCode?: string;
  invalidToken?: boolean;
  errorMessage?: string;
}

export async function sendFcmV1Message(message: {
  token: string;
  title: string;
  body: string;
  data?: Record<string, string>;
  collapseKey?: string;
  link?: string;
  priority?: 'high' | 'normal';
}): Promise<FcmV1SendResult> {
  if (!getFirebaseAdminAvailability().configured) {
    return {
      ok: false,
      status: 503,
      errorCode: 'FCM_UNCONFIGURED',
      errorMessage: 'FIREBASE_SERVICE_ACCOUNT_JSON is not configured in Supabase secrets.',
    };
  }
  const projectId = getFirebaseProjectId();
  const accessToken = await getGoogleAccessToken([FIREBASE_SCOPES.FCM]);
  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`;

  const stringData: Record<string, string> = {};
  for (const [k, v] of Object.entries(message.data || {})) {
    stringData[k] = String(v ?? '');
  }
  if (message.link && !stringData.clickAction) {
    stringData.clickAction = message.link;
  }

  const fcmPayload: Record<string, unknown> = {
    message: {
      token: message.token,
      notification: {
        title: message.title.slice(0, 120),
        body: message.body.slice(0, 300),
      },
      data: stringData,
      android: {
        priority: message.priority === 'high' ? 'HIGH' : 'NORMAL',
        ...(message.collapseKey ? { collapse_key: message.collapseKey.slice(0, 64) } : {}),
        notification: {
          channel_id: message.priority === 'high' ? 'arvdoul_high' : 'arvdoul_default',
          sound: 'default',
          default_sound: true,
          default_vibrate_timings: true,
        },
      },
      apns: {
        headers: {
          'apns-priority': message.priority === 'high' ? '10' : '5',
          ...(message.collapseKey ? { 'apns-collapse-id': message.collapseKey.slice(0, 64) } : {}),
        },
        payload: {
          aps: {
            sound: 'default',
          },
        },
      },
      webpush: {
        headers: {
          Urgency: message.priority === 'high' ? 'high' : 'normal',
          ...(message.collapseKey ? { Topic: message.collapseKey.slice(0, 32) } : {}),
        },
        notification: {
          title: message.title.slice(0, 120),
          body: message.body.slice(0, 300),
          icon: '/icons/icon.png',
          badge: '/icons/icon.png',
          silent: false,
          requireInteraction: message.priority === 'high',
        },
        ...( (() => {
          if (!message.link) return {};
          try {
            const rawOrigin = String(
              Deno.env.get('APP_PUBLIC_URL') ||
                Deno.env.get('PUBLIC_APP_URL') ||
                Deno.env.get('SITE_URL') ||
                'https://arvdoul.com',
            ).trim().replace(/\/+$/, '');
            const resolved = message.link.startsWith('/') && !message.link.startsWith('//')
              ? new URL(message.link, rawOrigin).href
              : new URL(message.link).href;
            return resolved.startsWith('https://') ? { fcm_options: { link: resolved } } : {};
          } catch {
            return {};
          }
        })() ),
      },
    },
  };

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(fcmPayload),
    });
    const body = (await res.json().catch(() => ({}))) as {
      name?: string;
      error?: {
        status?: string;
        message?: string;
        details?: Array<{ errorCode?: string }>;
      };
    };
    if (res.ok) {
      return { ok: true, status: res.status, messageName: body.name };
    }
    const fcmErrCode =
      body?.error?.details?.find((d) => d?.errorCode)?.errorCode ||
      body?.error?.status ||
      'FCM_ERROR';
    const invalidToken =
      fcmErrCode === 'UNREGISTERED' ||
      fcmErrCode === 'SENDER_ID_MISMATCH' ||
      (res.status === 400 && String(body?.error?.message || '').toLowerCase().includes('registration token'));
    return {
      ok: false,
      status: res.status,
      errorCode: fcmErrCode,
      invalidToken,
      errorMessage: String(body?.error?.message || `FCM HTTP ${res.status}`).slice(0, 240),
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      errorCode: 'FCM_NETWORK_ERROR',
      errorMessage: err instanceof Error ? err.message.slice(0, 240) : String(err).slice(0, 240),
    };
  }
}
