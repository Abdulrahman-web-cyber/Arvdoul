// server/configValidator.mjs
//
// Validates Express gateway configuration cleanly across local development,
// AI Studio preview, and production deployments without exposing secrets.

import fs from 'node:fs';
import path from 'node:path';

export function validateServerConfig({ cwd = process.cwd(), env = process.env } = {}) {
  const errors = [];
  const warnings = [];
  const isProd = env.NODE_ENV === 'production';

  // 1. Firebase project configuration
  let appletProjectId = '';
  try {
    const cfgPath = path.resolve(cwd, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      appletProjectId = String(parsed?.projectId || '').trim();
    }
  } catch (err) {
    warnings.push(`Could not parse firebase-applet-config.json: ${err?.message || 'unknown error'}`);
  }

  const firebaseProjectId = String(
    env.FIREBASE_PROJECT_ID ||
      appletProjectId ||
      env.GOOGLE_CLOUD_PROJECT ||
      env.GCLOUD_PROJECT ||
      ''
  ).trim();

  if (!firebaseProjectId) {
    errors.push('Firebase project ID is unset (missing firebase-applet-config.json or FIREBASE_PROJECT_ID).');
  }

  // 2. Supabase storage gateway configuration
  const supabaseUrl = String(env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').trim();
  const supabaseSecret = String(
    env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || ''
  ).trim();

  if (!supabaseUrl || !supabaseSecret) {
    warnings.push(
      'Supabase media storage backend is not fully configured (SUPABASE_URL and SUPABASE_SECRET_KEY).'
    );
  } else {
    try {
      const parsed = new URL(supabaseUrl);
      if (parsed.protocol !== 'https:') {
        errors.push('SUPABASE_URL must use https:// protocol.');
      }
    } catch {
      errors.push('SUPABASE_URL is not a valid URL.');
    }
  }

  if (String(env.ALLOW_INSECURE_MEDIA_FALLBACK || '').toLowerCase() === 'true' && isProd) {
    errors.push('ALLOW_INSECURE_MEDIA_FALLBACK=true is forbidden in production.');
  }

  const outboxSecret = String(env.OUTBOX_CRON_SECRET || '').trim();
  const allowedOrigins = String(env.ALLOWED_ORIGINS || env.APP_URL || '').trim();

  // 3. Optional AI / background worker advisories
  if (!env.GEMINI_API_KEY) {
    warnings.push('GEMINI_API_KEY is unset; /api/ai/* endpoints will return 503 ai_unconfigured.');
  }
  if (!outboxSecret) {
    warnings.push('OUTBOX_CRON_SECRET is unset; Supabase outbox-worker requires a dedicated cron secret.');
  }

  const supabaseConfigured = Boolean(supabaseUrl && supabaseSecret);
  const ok = errors.length === 0;

  return {
    ok,
    ready: ok && Boolean(firebaseProjectId) && supabaseConfigured,
    environment: isProd ? 'production' : 'development',
    firebaseProjectId: firebaseProjectId || null,
    supabaseConfigured,
    supabase: {
      status: supabaseConfigured ? 'configured' : supabaseUrl || supabaseSecret ? 'partial' : 'unconfigured',
      urlConfigured: Boolean(supabaseUrl),
      secretConfigured: Boolean(supabaseSecret),
    },
    allowedOriginsConfigured: Boolean(allowedOrigins),
    outboxWorkerSecretConfigured: Boolean(outboxSecret),
    aiConfigured: Boolean(env.GEMINI_API_KEY),
    errors,
    warnings,
  };
}

export default validateServerConfig;
