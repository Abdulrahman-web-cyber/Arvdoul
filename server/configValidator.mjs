// server/configValidator.mjs
//
// Server-side startup & runtime configuration validator.
// Reports readiness status and non-blocking warnings without leaking secret values.

import fs from 'node:fs';
import path from 'node:path';

function readProjectIdFromConfigFile(cwd = process.cwd()) {
  try {
    const cfgPath = path.resolve(cwd, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (typeof parsed?.projectId === 'string' && parsed.projectId.trim()) {
        return parsed.projectId.trim();
      }
    }
  } catch {
    // Ignore parse error
  }
  return '';
}

export function validateServerConfig({ env = process.env, cwd = process.cwd() } = {}) {
  const supabaseUrl = String(env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').trim();
  const supabaseSecret = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const firebaseProjectId = String(
    env.FIREBASE_PROJECT_ID ||
    env.GOOGLE_CLOUD_PROJECT ||
    env.GCLOUD_PROJECT ||
    readProjectIdFromConfigFile(cwd) ||
    ''
  ).trim();
  const outboxCronSecret = String(env.OUTBOX_CRON_SECRET || '').trim();
  const allowedOriginsRaw = String(env.ALLOWED_ORIGINS || '').trim();
  const geminiKey = String(env.GEMINI_API_KEY || '').trim();

  const missingRequired = [];
  const missingRecommended = [];
  const warnings = [];

  if (!firebaseProjectId) missingRequired.push('FIREBASE_PROJECT_ID');
  if (!supabaseUrl) missingRequired.push('SUPABASE_URL');
  if (!supabaseSecret) missingRequired.push('SUPABASE_SECRET_KEY');

  if (!outboxCronSecret) {
    missingRecommended.push('OUTBOX_CRON_SECRET');
    warnings.push('OUTBOX_CRON_SECRET is unset; Edge outbox-worker falls back to SUPABASE_SERVICE_ROLE_KEY.');
  }
  if (!allowedOriginsRaw) {
    missingRecommended.push('ALLOWED_ORIGINS');
  }
  if (env.ALLOW_INSECURE_MEDIA_FALLBACK === 'true' && env.NODE_ENV === 'production') {
    warnings.push('ALLOW_INSECURE_MEDIA_FALLBACK=true is unsafe in production.');
  }

  let supabaseStatus = 'unconfigured';
  if (supabaseUrl && supabaseSecret) supabaseStatus = 'configured';
  else if (supabaseUrl || supabaseSecret) supabaseStatus = 'partial';

  return {
    ready: missingRequired.length === 0,
    environment: String(env.NODE_ENV || 'development'),
    firebaseProjectId: firebaseProjectId || null,
    supabase: {
      status: supabaseStatus,
      urlConfigured: Boolean(supabaseUrl),
      secretConfigured: Boolean(supabaseSecret),
      projectRef: supabaseUrl ? supabaseUrl.replace(/^https?:\/\//i, '').split('.')[0] : null,
    },
    aiConfigured: Boolean(geminiKey),
    outboxWorkerSecretConfigured: Boolean(outboxCronSecret),
    allowedOriginsConfigured: Boolean(allowedOriginsRaw),
    missingRequired,
    missingRecommended,
    warnings,
  };
}
