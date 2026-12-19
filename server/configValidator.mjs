// server/configValidator.mjs
//
// Validates Express gateway configuration cleanly across local development,
// AI Studio preview, and production deployments without exposing secrets.

import fs from 'node:fs';
import path from 'node:path';

export function validateServerConfig({ cwd = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];
  const isProd = process.env.NODE_ENV === 'production';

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
    appletProjectId ||
      process.env.GOOGLE_CLOUD_PROJECT ||
      process.env.GCLOUD_PROJECT ||
      process.env.FIREBASE_PROJECT_ID ||
      ''
  ).trim();

  if (!firebaseProjectId) {
    errors.push('Firebase project ID is unset (missing firebase-applet-config.json or FIREBASE_PROJECT_ID).');
  }

  // 2. Supabase storage gateway configuration
  const supabaseUrl = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const supabaseSecret = String(
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || ''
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

  if (String(process.env.ALLOW_INSECURE_MEDIA_FALLBACK || '').toLowerCase() === 'true' && isProd) {
    errors.push('ALLOW_INSECURE_MEDIA_FALLBACK=true is forbidden in production.');
  }

  // 3. Optional AI / background worker advisories
  if (!process.env.GEMINI_API_KEY) {
    warnings.push('GEMINI_API_KEY is unset; /api/ai/* endpoints will return 503 ai_unconfigured.');
  }
  if (!String(process.env.OUTBOX_CRON_SECRET || '').trim()) {
    warnings.push('OUTBOX_CRON_SECRET is unset; Supabase outbox-worker requires a dedicated cron secret.');
  }

  return {
    ok: errors.length === 0,
    environment: isProd ? 'production' : 'development',
    firebaseProjectId: firebaseProjectId || null,
    supabaseConfigured: Boolean(supabaseUrl && supabaseSecret),
    aiConfigured: Boolean(process.env.GEMINI_API_KEY),
    errors,
    warnings,
  };
}

export default validateServerConfig;
