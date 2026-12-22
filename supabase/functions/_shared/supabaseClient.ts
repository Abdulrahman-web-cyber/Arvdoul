// supabase/functions/_shared/supabaseClient.ts
//
// Shared runtime helpers for all Arvdoul Supabase Edge Functions:
//   - Service-role Supabase client factory (never exposed to browser)
//   - Dedicated cron-secret authorization guard
//   - Account status, admin, and mutual-block verification
//   - Atomic PostgreSQL rate limiting via `arvdoul_check_rate_limit`
//   - Structured request/event logging (redacts tokens & secrets)
//   - SSRF-safe public URL fetch helper (used by `scrapeLink`)

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  constantTimeEqual,
  extractBearerToken,
  isVerifiedSessionClaims,
  jsonResponse,
  verifyFirebaseIdToken,
  type VerifiedFirebaseCaller,
} from './firebaseAuth.ts';
import {
  firestoreDocExists,
  firestoreGetDoc,
  firestoreRunQuery,
  getFirebaseAdminAvailability,
  getFirebaseProjectId,
  lookupFirebaseAuthUser,
} from './firebaseAdminRest.ts';

export type VerifiedCaller = VerifiedFirebaseCaller & { token: string };

export class GatewayHttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function getSupabaseEnv(): { url: string; serviceKey: string; cronSecret: string } {
  const url = String(Deno.env.get('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  const serviceKey = String(
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || '',
  ).trim();
  const cronSecret = String(Deno.env.get('OUTBOX_CRON_SECRET') || '').trim();
  return { url, serviceKey, cronSecret };
}

export function createServiceSupabaseClient(): {
  supabase: SupabaseClient;
  url: string;
  serviceKey: string;
} {
  const { url, serviceKey } = getSupabaseEnv();
  if (!url || !serviceKey) {
    throw new GatewayHttpError(503, 'functions/unavailable', 'Supabase service environment is not configured.');
  }
  const supabase = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return { supabase, url, serviceKey };
}

export function extractFunctionSubpath(reqUrl: string, functionName: string): string {
  const pathname = new URL(reqUrl).pathname.replace(/\/+$/, '');
  const marker = `/${functionName}`;
  const idx = pathname.indexOf(marker);
  const sub = idx >= 0 ? pathname.slice(idx + marker.length) : pathname;
  return sub || '/';
}

export function logStructured(
  level: 'INFO' | 'WARN' | 'ERROR',
  service: string,
  event: string,
  fields: Record<string, unknown> = {},
): void {
  const safe: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    service,
    event,
  };
  for (const [k, v] of Object.entries(fields)) {
    const lk = k.toLowerCase();
    if (
      lk.includes('secret') ||
      lk.includes('token') ||
      lk.includes('password') ||
      lk.includes('privatekey') ||
      lk.includes('authorization') ||
      lk.includes('apikey')
    ) {
      safe[k] = '[REDACTED]';
    } else {
      safe[k] = v;
    }
  }
  const line = JSON.stringify(safe);
  if (level === 'ERROR') console.error(line);
  else if (level === 'WARN') console.warn(line);
  else console.log(line);
}

export function requireDedicatedCronSecret(req: Request): Response | null {
  const { serviceKey, cronSecret } = getSupabaseEnv();
  if (!cronSecret || (serviceKey && cronSecret === serviceKey)) {
    return jsonResponse(
      { success: false, error: 'OUTBOX_CRON_SECRET must be configured as a dedicated secret.' },
      503,
      req,
    );
  }
  const bearer = extractBearerToken(req);
  const supplied = (req.headers.get('x-outbox-secret') || bearer).trim();
  if (!supplied || !constantTimeEqual(supplied, cronSecret)) {
    return jsonResponse({ success: false, error: 'Unauthorized worker invocation.' }, 401, req);
  }
  return null;
}

export async function authenticateFirebaseRequest(
  req: Request,
  options: { requireVerified?: boolean; checkRevocation?: boolean; allowMissing?: boolean } = {},
): Promise<(VerifiedFirebaseCaller & { token: string }) | null> {
  const token = extractBearerToken(req);
  if (!token) {
    if (options.allowMissing) return null;
    throw new GatewayHttpError(401, 'functions/unauthenticated', 'Authentication required.');
  }
  const verified = await verifyFirebaseIdToken(token, getFirebaseProjectId());
  if (!verified?.uid) {
    throw new GatewayHttpError(401, 'functions/unauthenticated', 'Invalid or expired Firebase ID token.');
  }
  if (options.requireVerified !== false && !isVerifiedSessionClaims(verified.claims)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Verified account required.');
  }
  if (options.checkRevocation && getFirebaseAdminAvailability().configured) {
    const authUser = await lookupFirebaseAuthUser(verified.uid).catch(() => null);
    if (authUser?.disabled) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'Account is disabled.');
    }
    const authTimeSec = Number(verified.claims?.auth_time || verified.claims?.iat || 0);
    if (authUser?.validSince && authTimeSec > 0 && authTimeSec < authUser.validSince) {
      throw new GatewayHttpError(401, 'functions/unauthenticated', 'Session has been revoked.');
    }
  }
  return { ...verified, token };
}

export async function assertActiveFirestoreAccount(
  uid: string,
  callerToken?: string,
): Promise<Record<string, unknown> | null> {
  let userDoc: Record<string, unknown> | null;
  try {
    userDoc = await firestoreGetDoc(`users/${uid}`, { callerToken });
  } catch {
    throw new GatewayHttpError(503, 'functions/unavailable', 'Unable to verify account status.');
  }
  const status = String(userDoc?.accountStatus || '').toLowerCase();
  if (status === 'banned' || status === 'suspended' || status === 'deleted') {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Account is suspended, banned, or deleted.');
  }
  return userDoc;
}

export async function checkIsAdminCaller(
  caller: VerifiedFirebaseCaller & { token: string },
): Promise<boolean> {
  // `admins/{uid}` is the canonical grant (the same document `firestore.rules`
  // and `functions/auth.js` check). A stale custom claim must not outlive a
  // revoked grant, so the claim is not an authority here.
  if (!getFirebaseAdminAvailability().configured) return false;
  try {
    return await firestoreDocExists(`admins/${caller.uid}`, { useAdmin: true });
  } catch {
    return false;
  }
}

async function hasBlockEdge(
  blockerId: string,
  blockedId: string,
  callerToken?: string,
): Promise<boolean> {
  // `blocks` documents can carry a legacy arbitrary id, so a deterministic
  // `blocks/{a}_{b}` point read misses an older edge. Query the actor fields
  // instead (the same shape functions/calls.js uses) and bound it to one row.
  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'blocks' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          {
            fieldFilter: {
              field: { fieldPath: 'blockerId' },
              op: 'EQUAL',
              value: { stringValue: blockerId },
            },
          },
          {
            fieldFilter: {
              field: { fieldPath: 'blockedId' },
              op: 'EQUAL',
              value: { stringValue: blockedId },
            },
          },
        ],
      },
    },
    limit: 1,
  }, getFirebaseAdminAvailability().configured ? { useAdmin: true } : { callerToken });
  return rows.length > 0;
}

export async function checkBlockedPairServer(
  uidA: string,
  uidB: string,
  callerToken?: string,
): Promise<boolean> {
  if (!uidA || !uidB || uidA === uidB) return false;
  try {
    const [ab, ba] = await Promise.all([
      hasBlockEdge(uidA, uidB, callerToken),
      hasBlockEdge(uidB, uidA, callerToken),
    ]);
    return ab || ba;
  } catch {
    // Fail closed for safety-critical checks when block lookup errors.
    return true;
  }
}

export async function enforceRateLimit(
  supabase: SupabaseClient,
  key: string,
  maxRequests: number,
  windowSeconds: number,
  failClosed = true,
): Promise<void> {
  const { data, error } = await supabase.rpc('arvdoul_check_rate_limit', {
    p_key: key.slice(0, 180),
    p_max: Math.max(1, Math.floor(maxRequests)),
    p_window_seconds: Math.max(1, Math.floor(windowSeconds)),
  });
  if (error) {
    // A money path must never continue because the limiter is missing. Read
    // surfaces may degrade, but an unbounded spend/credit path is worse.
    logStructured(failClosed ? 'ERROR' : 'WARN', 'rate-limit', 'rpc_unavailable', { key, error: error.message });
    if (failClosed) {
      throw new GatewayHttpError(503, 'functions/unavailable', 'Rate limiting is unavailable. Please retry shortly.');
    }
    return;
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (row && row.allowed === false) {
    throw new GatewayHttpError(429, 'functions/resource-exhausted', 'Too many requests. Please wait a moment and try again.');
  }
}

export function normalizeSafeActionUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith('/')) return null;
  if (trimmed.startsWith('//')) return null;
  if (/[\s\\<>]/.test(trimmed)) return null;
  return trimmed.slice(0, 300);
}

export function handleGatewayError(err: unknown, req: Request, service: string): Response {
  if (err instanceof GatewayHttpError) {
    return jsonResponse(
      { success: false, error: { code: err.code, message: err.message } },
      err.status,
      req,
    );
  }
  const message = err instanceof Error ? err.message : 'Internal server error';
  logStructured('ERROR', service, 'unhandled_error', { message: message.slice(0, 300) });
  return jsonResponse(
    {
      success: false,
      error: {
        code: 'functions/internal',
        message: 'This service is temporarily unavailable. Please try again in a moment.',
      },
    },
    500,
    req,
  );
}

// ---------------------------------------------------------------------------
// SSRF-safe public URL fetcher (for `scrapeLink`)
// ---------------------------------------------------------------------------
const BLOCKED_HOST_RE = /^(localhost|.*\.localhost|\.local|.*\.local|.*\.internal|metadata\.google\.internal)$/i;

export function isPrivateOrReservedIp(ip: string): boolean {
  if (!ip) return true;
  const clean = ip.replace(/^\[|\]$/g, '');
  const v4 = clean.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    const c = Number(v4[3]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && (b === 0 || b === 168)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a >= 224) return true;
    return false;
  }
  const low = clean.toLowerCase();
  if (low === '::1' || low === '::') return true;
  if (low.startsWith('fe80') || low.startsWith('fc') || low.startsWith('fd')) return true;
  if (low.startsWith('64:ff9b:') || low.startsWith('2001:db8') || low.startsWith('2002:')) return true;
  if (low.startsWith('::ffff:')) return isPrivateOrReservedIp(low.slice(7));
  return false;
}

export async function safeFetchPublicUrl(startUrl: string): Promise<{ res: Response; finalUrl: URL }> {
  let current = startUrl;
  for (let hop = 0; hop <= 3; hop += 1) {
    let parsed: URL;
    try {
      parsed = new URL(current);
    } catch {
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'Invalid URL.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'Unsupported URL protocol.');
    }
    if (parsed.username || parsed.password) {
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'Embedded credentials are not allowed.');
    }
    const host = parsed.hostname.toLowerCase();
    if (BLOCKED_HOST_RE.test(host) || isPrivateOrReservedIp(host)) {
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'Blocked destination host.');
    }
    // Resolve A/AAAA records where supported in Deno runtime before connecting.
    try {
      if (typeof Deno.resolveDns === 'function') {
        const [v4, v6] = await Promise.all([
          Deno.resolveDns(host, 'A').catch(() => [] as string[]),
          Deno.resolveDns(host, 'AAAA').catch(() => [] as string[]),
        ]);
        const all = [...v4, ...v6];
        if (all.length === 0 || all.some((ip) => isPrivateOrReservedIp(ip))) {
          throw new GatewayHttpError(400, 'functions/invalid-argument', 'Blocked destination IP.');
        }
      }
    } catch (dnsErr) {
      if (dnsErr instanceof GatewayHttpError) throw dnsErr;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let res: Response;
    try {
      res = await fetch(parsed.href, {
        signal: controller.signal,
        redirect: 'manual',
        headers: { 'user-agent': 'ArvdoulBot/1.0 (+https://arvdoul.com)' },
      });
    } finally {
      clearTimeout(timer);
    }
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, parsed.href).href;
      continue;
    }
    return { res, finalUrl: parsed };
  }
  throw new GatewayHttpError(502, 'functions/unavailable', 'Too many redirects.');
}
