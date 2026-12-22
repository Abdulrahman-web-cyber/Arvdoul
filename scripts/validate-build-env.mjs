#!/usr/bin/env node
// Validates the client build environment before a production build.
//
// Vite silently replaces a missing `import.meta.env.VITE_*` with undefined.
// That is how a production bundle can ship without Supabase, Stripe, VAPID or
// App Check and still "build successfully". This script makes the required
// configuration explicit; run it in the deploy workflow with `--strict`.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const strict = process.argv.includes('--strict');
const json = process.argv.includes('--json');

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
  // Vite precedence is .env.<mode>.local, .env.local, .env.<mode>, .env.
  // Process env wins over every file.
  for (const name of ['.env.production.local', '.env.local', '.env.production', '.env']) {
    Object.assign(values, readEnvFile(path.join(ROOT, name)));
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('VITE_') || key.startsWith('ARVDOUL_')) values[key] = value;
  }
  return values;
}

function has(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

const env = loadEnv();
const applet = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase-applet-config.json'), 'utf8'));
  } catch {
    return {};
  }
})();

const firebaseConfigured = Boolean(
  (has(env.VITE_FIREBASE_API_KEY) || has(applet.apiKey)) &&
  (has(env.VITE_FIREBASE_AUTH_DOMAIN) || has(applet.authDomain)) &&
  (has(env.VITE_FIREBASE_PROJECT_ID) || has(applet.projectId)) &&
  (has(env.VITE_FIREBASE_APP_ID) || has(applet.appId)),
);

const required = [
  {
    key: 'VITE_SUPABASE_URL',
    ok: has(env.VITE_SUPABASE_URL),
    reason: 'Supabase Edge routing and the primary media gateway',
  },
  {
    key: 'VITE_SUPABASE_PUBLISHABLE_KEY',
    ok: has(env.VITE_SUPABASE_PUBLISHABLE_KEY),
    reason: 'browser client key for Supabase Edge calls (Firebase ID tokens authorize the caller)',
  },
  {
    key: 'VITE_FIREBASE_VAPID_KEY',
    ok: has(env.VITE_FIREBASE_VAPID_KEY),
    reason: 'FCM web push subscription',
  },
];

if (!firebaseConfigured) {
  required.push({
    key: 'VITE_FIREBASE_* or firebase-applet-config.json',
    ok: false,
    reason: 'Firebase Auth/Firestore/Hosting client configuration',
  });
}

if (String(env.ARVDOUL_REQUIRE_PAYMENTS || '').toLowerCase() === 'true') {
  required.push({
    key: 'VITE_STRIPE_PUBLISHABLE_KEY',
    ok: has(env.VITE_STRIPE_PUBLISHABLE_KEY),
    reason: 'payment checkout (ARVDOUL_REQUIRE_PAYMENTS=true)',
  });
}
if (String(env.ARVDOUL_REQUIRE_APP_CHECK || '').toLowerCase() === 'true') {
  required.push({
    key: 'VITE_FIREBASE_APPCHECK_SITE_KEY',
    ok: has(env.VITE_FIREBASE_APPCHECK_SITE_KEY),
    reason: 'App Check attestation (ARVDOUL_REQUIRE_APP_CHECK=true)',
  });
}

const optional = [
  ['VITE_MEDIA_API_BASE_URL', 'external media gateway (optional; Supabase Edge gateway is used when empty)'],
  ['VITE_STRIPE_PUBLISHABLE_KEY', 'payment checkout'],
  ['VITE_FIREBASE_APPCHECK_SITE_KEY', 'App Check attestation'],
  ['VITE_ALGOLIA_APP_ID', 'Algolia search (Firestore fallback exists)'],
  ['VITE_ALGOLIA_SEARCH_KEY', 'Algolia search (Firestore fallback exists)'],
  ['VITE_GIPHY_API_KEY', 'GIF search'],
  ['VITE_AI_GATEWAY_URL', 'self-hosted AI gateway (callable path exists)'],
  ['VITE_SFU_ENDPOINT', 'SFU media server (WebRTC P2P still works)'],
  ['VITE_ADSENSE_CLIENT_ID', 'AdSense'],
  ['VITE_ADMOB_APP_ID', 'AdMob'],
  ['VITE_REALTIME_WS_URL', 'self-hosted realtime signaling (Firestore transport is default)'],
];

const failures = required.filter((item) => !item.ok);
const report = {
  mode: strict ? 'strict' : 'advisory',
  firebaseConfigured,
  required: required.map(({ key, ok, reason }) => ({ key, ok, reason })),
  optional: optional.map(([key, reason]) => ({ key, configured: has(env[key]), reason })),
  failures: failures.map(({ key, reason }) => ({ key, reason })),
};

if (json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Arvdoul build environment (${report.mode})`);
  console.log(`Firebase client config: ${firebaseConfigured ? 'ok' : 'MISSING'}`);
  for (const item of report.required) {
    console.log(`  ${item.ok ? 'OK  ' : 'FAIL'} ${item.key} — ${item.reason}`);
  }
  for (const item of report.optional) {
    if (!item.configured) console.log(`  WARN ${item.key} not set — ${item.reason}`);
  }
  if (failures.length) {
    console.error('\nMissing mandatory production configuration:');
    for (const item of failures) console.error(`  - ${item.key}: ${item.reason}`);
    console.error('\nSet the values in the deploy environment. Do not commit secrets.');
  }
}

if (strict && failures.length) process.exit(1);
