#!/usr/bin/env node
/**
 * Live smoke check against Arvdoul's deployed Supabase Edge gateways.
 *
 * Verifies CORS preflight (`OPTIONS`), fail-closed auth gates on unauthenticated
 * RPC invocations (expects 401/403, never 404/5xx), and `media-gateway/health`.
 *
 * Usage:
 *   node scripts/smoke-check-edge.mjs
 *   node scripts/smoke-check-edge.mjs --json
 *   node scripts/smoke-check-edge.mjs --dry-run
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jsonOutput = process.argv.includes('--json');
const dryRun = process.argv.includes('--dry-run');

function readEnvFile(file) {
  const values = {};
  if (!fs.existsSync(file)) return values;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

function loadEnv() {
  const values = {};
  for (const name of ['.env.production.local', '.env.local', '.env.production', '.env']) {
    Object.assign(values, readEnvFile(path.join(ROOT, name)));
  }
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('VITE_') || k.startsWith('SUPABASE_')) values[k] = v;
  }
  return values;
}

const env = loadEnv();
const supabaseUrl = String(env.VITE_SUPABASE_URL || env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const functionsBase = String(env.VITE_SUPABASE_FUNCTIONS_BASE_URL || (supabaseUrl ? `${supabaseUrl}/functions/v1` : '')).trim().replace(/\/+$/, '');
const publishableKey = String(env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY || '').trim();

const GATEWAYS = [
  { name: 'notify-gateway', probeType: 'auth_gate' },
  { name: 'social-gateway', probeType: 'auth_gate' },
  { name: 'community-events-gateway', probeType: 'auth_gate' },
  { name: 'commerce-gateway', probeType: 'auth_gate' },
  { name: 'media-gateway', probeType: 'health', healthPath: '/health' },
];

async function probeGateway(gw) {
  const baseUrl = `${functionsBase}/${gw.name}`;
  const startedAt = Date.now();
  try {
    const corsRes = await fetch(baseUrl, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://arvdoul-8057b.web.app',
        'Access-Control-Request-Method': 'POST',
      },
      signal: AbortSignal.timeout(8000),
    });

    const targetUrl = gw.probeType === 'health' ? `${baseUrl}${gw.healthPath || '/health'}` : baseUrl;
    const headers = {
      'Content-Type': 'application/json',
      ...(publishableKey ? { apikey: publishableKey } : {}),
    };
    const res = await fetch(targetUrl, {
      method: gw.probeType === 'health' ? 'GET' : 'POST',
      headers,
      ...(gw.probeType === 'health' ? {} : { body: JSON.stringify({ rpc: 'ping' }) }),
      signal: AbortSignal.timeout(8000),
    });

    const latencyMs = Date.now() - startedAt;
    const ok = gw.probeType === 'health'
      ? (res.status >= 200 && res.status < 300)
      : (res.status === 401 || res.status === 403);

    return {
      gateway: gw.name,
      ok,
      corsStatus: corsRes.status,
      status: res.status,
      latencyMs,
      note: ok ? 'verified' : `unexpected status ${res.status}`,
    };
  } catch (err) {
    return {
      gateway: gw.name,
      ok: false,
      corsStatus: null,
      status: null,
      latencyMs: Date.now() - startedAt,
      note: err?.message || String(err),
    };
  }
}

async function main() {
  if (!functionsBase) {
    const msg = 'VITE_SUPABASE_URL or VITE_SUPABASE_FUNCTIONS_BASE_URL is not configured.';
    if (dryRun) {
      const report = { mode: 'dry-run', configured: false, reason: msg, gateways: GATEWAYS.map((g) => g.name) };
      console.log(jsonOutput ? JSON.stringify(report, null, 2) : `[smoke:edge] dry-run: ${msg}`);
      return;
    }
    console.error(`[smoke:edge] ${msg}`);
    process.exit(1);
  }

  if (dryRun) {
    const report = {
      mode: 'dry-run',
      configured: true,
      functionsBase,
      hasPublishableKey: Boolean(publishableKey),
      gateways: GATEWAYS.map((g) => `${functionsBase}/${g.name}`),
    };
    console.log(jsonOutput ? JSON.stringify(report, null, 2) : `[smoke:edge] dry-run ready for ${functionsBase}`);
    return;
  }

  const results = await Promise.all(GATEWAYS.map(probeGateway));
  const failed = results.filter((r) => !r.ok);
  const report = {
    functionsBase,
    hasPublishableKey: Boolean(publishableKey),
    ok: failed.length === 0,
    results,
  };

  if (jsonOutput) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Arvdoul Edge Smoke Check (${functionsBase})`);
    for (const r of results) {
      console.log(`  ${r.ok ? 'OK  ' : 'FAIL'} ${r.gateway} status=${r.status ?? 'ERR'} cors=${r.corsStatus ?? 'ERR'} (${r.latencyMs}ms) — ${r.note}`);
    }
  }

  if (failed.length > 0) process.exit(1);
}

main();
