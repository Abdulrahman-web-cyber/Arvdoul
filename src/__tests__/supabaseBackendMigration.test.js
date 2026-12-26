/**
 * src/__tests__/supabaseBackendMigration.test.js
 *
 * Regression & security-invariant suite covering Arvdoul's Supabase backend
 * migration (shared Firebase Admin REST + FCM HTTP v1, Edge Functions suite,
 * additive migration, cron config, and transparent callableService routing).
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SUPABASE_EDGE_ROUTES,
  resolveEdgeRoute,
  getSupabaseFunctionsBaseUrl,
} from '../services/supabaseEdgeClient.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Supabase backend migration: Edge Functions & shared security modules', () => {
  test('all 7 Edge Functions exist and configure verify_jwt = false for Firebase RS256 / secret auth', () => {
    const configToml = read('supabase/config.toml');
    for (const fn of [
      'media-gateway',
      'media-lifecycle',
      'outbox-worker',
      'notify-gateway',
      'social-gateway',
      'commerce-gateway',
      'community-events-gateway',
    ]) {
      expect(fs.existsSync(path.join(root, `supabase/functions/${fn}/index.ts`))).toBe(true);
      expect(configToml).toMatch(new RegExp(`\\[functions\\.${fn}\\]\\s+verify_jwt\\s*=\\s*false`));
    }
  });

  test('firebaseAdminRest uses WebCrypto RS256 OAuth2 + FCM HTTP v1 (never legacy FCM server keys)', () => {
    const src = read('supabase/functions/_shared/firebaseAdminRest.ts');
    expect(src).toContain('https://oauth2.googleapis.com/token');
    expect(src).toContain('https://fcm.googleapis.com/v1/projects/');
    expect(src).toContain('crypto.subtle.importKey');
    expect(src).toContain('RSASSA-PKCS1-v1_5');
    expect(src).not.toContain('fcm.googleapis.com/fcm/send');
    expect(src).not.toMatch(/FIREBASE_SERVER_KEY|FCM_LEGACY_KEY/);
  });

  test('notify-gateway enforces verified Firebase auth, social source-event checks, and multi-device token table', () => {
    const src = read('supabase/functions/notify-gateway/index.ts');
    expect(src).toContain('authenticateFirebaseRequest');
    expect(src).toContain('verifySocialSourceEvent');
    expect(src).toContain('CLIENT_ALLOWED_SOCIAL_TYPES');
    expect(src).toContain('push_device_tokens');
    expect(src).toContain('if (!adminAvailable && !callerToken) return false');
    expect(src).toContain('{ callerToken, useAdmin: false }');
    expect(src).not.toContain('return Boolean(recipientId)');
    expect(src).toContain('devices/register');
    expect(src).toContain('devices/unregister');
  });

  test('social-gateway enforces SSRF defenses, call transitions, mutual blocks, and Vibes ownership', () => {
    const src = read('supabase/functions/social-gateway/index.ts');
    expect(src).toContain('safeFetchPublicUrl');
    expect(src).toContain('VALID_CALL_TRANSITIONS');
    expect(src).toContain('checkBlockedPairServer');
    expect(src).toContain('call.expire');
    expect(src).toContain('replyToVibe');
    expect(src).toContain('reactToVibe');
    expect(src).toContain('getVibeInsights');
    expect(src).toContain('createGroupConversation');
    expect(src).toContain('typingChannelId');
  });

  test('commerce-gateway enforces Stripe HMAC verification, fail-closed payments, atomic ledger RPC, and AdSense separation', () => {
    const src = read('supabase/functions/commerce-gateway/index.ts');
    const monetization = read('supabase/functions/_shared/stripeAndMonetization.ts');
    expect(src).toContain('verifyStripeSignature');
    expect(src).toContain('STRIPE_WEBHOOK_SECRET');
    expect(src).toContain('arvdoul_apply_ledger_entry');
    expect(src).toContain('strictly_separate_client_only');
    expect(monetization).toContain('INSUFFICIENT_BALANCE');
    expect(src).toContain('adsenseBoundary');
    // Must never chain two PostgREST .or() calls on ad_campaigns
    expect(src).not.toMatch(/\.or\([^)]*starts_at[^)]*\)\s*\.or\(/);
  });

  test('outbox-worker drains FCM queue, expires calls, prunes rate limits, and logs worker_runs', () => {
    const src = read('supabase/functions/outbox-worker/index.ts');
    expect(src).toContain('drainNotificationPushQueue');
    expect(src).toContain('call.expire');
    expect(src).toContain('api_rate_limits');
    expect(src).toContain('worker_runs');
    expect(src).toContain("'arvdoul_verify_outbox_cron_secret'");
  });
});

describe('Supabase migration 20261219000001 security & integrity invariants', () => {
  const sql = read('supabase/migrations/20261219000001_arvdoul_supabase_backend_complete.sql');

  test('enables RLS and revokes PUBLIC/anon/authenticated access on every new table and RPC', () => {
    for (const tbl of [
      'api_rate_limits',
      'worker_runs',
      'scheduled_jobs',
      'wallet_balances',
      'financial_ledger',
      'payment_events',
      'ad_accounts',
      'ad_campaigns',
      'ad_delivery_events',
      'ad_billing_ledger',
    ]) {
      expect(sql).toContain(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY`);
    }
    expect(sql).toContain('FROM PUBLIC, anon, authenticated');
    expect(sql).toContain('TO service_role');
  });

  test('uses SKIP LOCKED atomic claims and immutable double-entry ledger trigger', () => {
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('arvdoul_claim_outbox_batch');
    expect(sql).toContain('arvdoul_claim_notification_batch');
    expect(sql).toContain('arvdoul_apply_ledger_entry');
    expect(sql).toContain('arvdoul_protect_financial_ledger');
    expect(sql).toContain('INSUFFICIENT_BALANCE');
  });

  test('preserves previous migrations untouched and ships cron/deploy/verify artifacts', () => {
    expect(fs.existsSync(path.join(root, 'supabase/migrations/20261217000001_arvdoul_dual_backend_core.sql'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'supabase/migrations/20261218000001_grant_service_role_table_privileges.sql'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'supabase/cron/schedule_workers.sql'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'scripts/deploy-supabase.sh'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'scripts/verify-supabase-backend.mjs'))).toBe(true);
    expect(fs.existsSync(path.join(root, '.github/workflows/supabase-deploy.yml'))).toBe(true);
  });

  test('cron script uses Vault secret and never embeds service_role key or literal secret', () => {
    const cron = read('supabase/cron/schedule_workers.sql');
    expect(cron).toContain('vault.decrypted_secrets');
    expect(cron).toContain('outbox_cron_secret');
    expect(cron).not.toMatch(/sb_secret_[A-Za-z0-9_]+/);
  });
});

describe('Frontend supabaseEdgeClient routing contracts', () => {
  test('maps critical migrated callables to their authoritative Edge gateways', () => {
    expect(resolveEdgeRoute('sendNotification')).toEqual({ fn: 'notify-gateway', path: '/rpc/sendNotification' });
    expect(resolveEdgeRoute('getUserNotifications')).toEqual({ fn: 'notify-gateway', path: '/rpc/getUserNotifications' });
    expect(resolveEdgeRoute('initiateCall')).toEqual({ fn: 'social-gateway', path: '/rpc/initiateCall' });
    expect(resolveEdgeRoute('replyToVibe')).toEqual({ fn: 'social-gateway', path: '/rpc/replyToVibe' });
    expect(resolveEdgeRoute('getAdminStatus')).toEqual({ fn: 'social-gateway', path: '/rpc/getAdminStatus' });
    expect(resolveEdgeRoute('scrapeLink')).toEqual({ fn: 'social-gateway', path: '/rpc/scrapeLink' });
    expect(resolveEdgeRoute('transferCoins')).toEqual({ fn: 'commerce-gateway', path: '/rpc/transferCoins' });
    expect(resolveEdgeRoute('getEligibleFeedAds')).toEqual({ fn: 'commerce-gateway', path: '/rpc/getEligibleFeedAds' });
    expect(Object.keys(SUPABASE_EDGE_ROUTES).length).toBeGreaterThanOrEqual(237);
    expect(getSupabaseFunctionsBaseUrl()).not.toContain('localhost');
  });

  test('callableService routes migrated functions through the single Supabase Edge authority', () => {
    const src = read('src/services/callableService.js');
    expect(src).toContain('invokeSupabaseEdgeRpc');
    expect(src).toContain('isSupabaseEdgeRoutingEnabled');
    expect(src).toContain('resolveEdgeRoute');
    expect(src).toContain('Firebase Functions fallback is disabled');
    expect(src).not.toContain('firebase/functions');
  });

  test('notificationsService syncs FCM device token registration to notify-gateway non-blockingly', () => {
    const src = read('src/services/notificationsService.js');
    expect(src).toContain('syncPushDeviceToSupabase');
  });

  test('no secret values appear in .env.example or supabase backend source files', () => {
    const files = [
      '.env.example',
      'supabase/config.toml',
      'supabase/cron/schedule_workers.sql',
      'supabase/functions/_shared/firebaseAdminRest.ts',
      'supabase/functions/_shared/supabaseClient.ts',
      'supabase/functions/_shared/notificationPipeline.ts',
      'supabase/functions/notify-gateway/index.ts',
      'supabase/functions/social-gateway/index.ts',
      'supabase/functions/commerce-gateway/index.ts',
      'supabase/functions/outbox-worker/index.ts',
      'src/services/supabaseEdgeClient.js',
    ];
    for (const f of files) {
      const content = read(f);
      expect(content).not.toMatch(/sb_secret_[A-Za-z0-9_]{10,}/);
      expect(content).not.toMatch(/sk_live_[A-Za-z0-9]{10,}/);
      expect(content).not.toMatch(/BEGIN PRIVATE KEY-----/);
    }
  });
});
