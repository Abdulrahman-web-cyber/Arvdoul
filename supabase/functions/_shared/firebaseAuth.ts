// supabase/functions/_shared/firebaseAuth.ts
//
// Verifies Firebase Auth RS256 ID tokens inside Deno Edge Functions against
// Google's official JWK public key set for project `arvdoul-8057b`.

const GOOGLE_JWK_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const DEFAULT_FIREBASE_PROJECT_ID = 'arvdoul-8057b';
const TRUSTED_UNVERIFIED_PROVIDERS = new Set(['google.com', 'apple.com', 'phone', 'custom']);

interface CachedJwks {
  keys: Record<string, JsonWebKey>;
  expiresAt: number;
}

let cachedJwks: CachedJwks | null = null;

export interface VerifiedFirebaseCaller {
  uid: string;
  claims: Record<string, unknown>;
}

const DEFAULT_ALLOWED_ORIGINS = [
  'https://arvdoul-8057b.web.app',
  'https://arvdoul-8057b.firebaseapp.com',
  'https://arvdoul.com',
  'https://www.arvdoul.com',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'capacitor://localhost',
  'ionic://localhost',
];

function getAllowedOrigins(): string[] {
  const configured = String(Deno.env.get('ALLOWED_ORIGINS') || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return Array.from(new Set([...DEFAULT_ALLOWED_ORIGINS, ...configured]));
}

function isAllowedOrigin(origin: string, allowed: string[]): boolean {
  const normalized = String(origin || '').trim().replace(/\/+$/, '');
  if (!normalized) return false;
  if (allowed.includes(normalized)) return true;
  try {
    const parsed = new URL(normalized);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'https:') {
      if (
        host === 'arvdoul.com' ||
        host.endsWith('.arvdoul.com') ||
        host === 'arvdoul-8057b.web.app' ||
        /^arvdoul-8057b--[a-z0-9-]+\.web\.app$/.test(host) ||
        /^ais-(?:dev|pre)-[a-z0-9-]+-\d+\.europe-west2\.run\.app$/.test(host)
      ) {
        return true;
      }
    }
    if (parsed.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1')) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function buildCorsHeaders(req?: Request): Record<string, string> {
  const origin = req?.headers.get('origin') || '';
  const allowed = getAllowedOrigins();
  const matchedOrigin = origin && isAllowedOrigin(origin, allowed) ? origin : allowed[0];
  return {
    'Access-Control-Allow-Origin': matchedOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-outbox-secret, x-requested-with',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

export const corsHeaders: Record<string, string> = buildCorsHeaders();

export function jsonResponse(body: unknown, status = 200, req?: Request): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...buildCorsHeaders(req),
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function decodeBase64UrlToBytes(segment: string): Uint8Array {
  const norm = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64UrlJson<T = Record<string, unknown>>(segment: string): T {
  const bytes = decodeBase64UrlToBytes(segment);
  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text) as T;
}

async function getGoogleJwks(): Promise<Record<string, JsonWebKey>> {
  const now = Date.now();
  if (cachedJwks && now < cachedJwks.expiresAt) {
    return cachedJwks.keys;
  }
  const res = await fetch(GOOGLE_JWK_URL);
  if (!res.ok) {
    throw new Error(`Unable to fetch Google JWK keys (${res.status})`);
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600;
  const body = (await res.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
  const map: Record<string, JsonWebKey> = {};
  for (const key of body?.keys || []) {
    if (key.kid) map[key.kid] = key;
  }
  cachedJwks = { keys: map, expiresAt: now + maxAgeSec * 1000 };
  return map;
}

export function isVerifiedSessionClaims(claims: Record<string, unknown> | null | undefined): boolean {
  if (!claims || typeof claims !== 'object') return false;
  if (claims.email_verified === true || claims.email_verified === 'true') return true;
  if (claims.phone_number) return true;
  const firebase = claims.firebase as { sign_in_provider?: string } | undefined;
  const provider = String(firebase?.sign_in_provider || '').toLowerCase();
  return TRUSTED_UNVERIFIED_PROVIDERS.has(provider);
}

export async function verifyFirebaseIdToken(
  token: string,
  expectedProjectId = Deno.env.get('FIREBASE_PROJECT_ID') || DEFAULT_FIREBASE_PROJECT_ID,
): Promise<VerifiedFirebaseCaller | null> {
  if (!token || !expectedProjectId) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;

  let header: { alg?: string; kid?: string };
  let payload: Record<string, unknown>;
  try {
    header = decodeBase64UrlJson(headerB64);
    payload = decodeBase64UrlJson(payloadB64);
  } catch {
    return null;
  }

  if (header?.alg !== 'RS256' || !header?.kid) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== expectedProjectId) return null;
  if (payload.iss !== `https://securetoken.google.com/${expectedProjectId}`) return null;
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) return null;
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) return null;
  if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 300) return null;

  const jwks = await getGoogleJwks().catch(() => null);
  const jwk = jwks?.[header.kid];
  if (!jwk) return null;

  try {
    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const dataBytes = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const sigBytes = decodeBase64UrlToBytes(sigB64);
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      sigBytes as unknown as BufferSource,
      dataBytes as unknown as BufferSource,
    );
    if (!valid) return null;
    return {
      uid: payload.sub,
      claims: payload,
    };
  } catch {
    return null;
  }
}

export function extractBearerToken(req: Request): string {
  const authHeader = req.headers.get('authorization') || '';
  return authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
