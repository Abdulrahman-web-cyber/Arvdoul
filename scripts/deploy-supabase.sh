#!/usr/bin/env bash
set -euo pipefail

# Reproducible deployment script for Arvdoul's Supabase backend.
# Requires:
#   - Supabase CLI (`supabase`) authenticated via `supabase login` or SUPABASE_ACCESS_TOKEN
#   - Target project ref: pnwyyaqgmghlwkyxrgsu

PROJECT_REF="${SUPABASE_PROJECT_REF:-pnwyyaqgmghlwkyxrgsu}"
FUNCTIONS=(
  media-gateway
  media-lifecycle
  outbox-worker
  notify-gateway
  social-gateway
  commerce-gateway
  community-events-gateway
)

if ! command -v supabase >/dev/null 2>&1; then
  echo "ERROR: supabase CLI is not installed."
  echo "Install from https://supabase.com/docs/guides/cli and run this script again."
  exit 1
fi

echo "==> Linking Supabase project ${PROJECT_REF}"
supabase link --project-ref "${PROJECT_REF}"

echo "==> Pushing pending database migrations"
supabase db push

echo "==> Deploying Edge Functions (--no-verify-jwt; Firebase RS256 / Vault-backed outbox secret / Stripe HMAC verified in-code)"
for fn in "${FUNCTIONS[@]}"; do
  echo "    -> Deploying ${fn}"
  supabase functions deploy "${fn}" --project-ref "${PROJECT_REF}" --no-verify-jwt
done

echo "==> Verifying deployed endpoints"
node scripts/verify-supabase-backend.mjs

echo "==> Reminder: verify Supabase Edge secrets are configured in Dashboard -> Edge Functions -> Secrets:"
echo "    Required: FIREBASE_PROJECT_ID, FIREBASE_PROJECT_NUMBER, FIREBASE_DATABASE_ID, ENFORCE_APP_CHECK=true, ALLOWED_ORIGINS"
echo "    Keep SUPABASE_CALL_EXPIRY_ENABLED=false until the legacy Firebase call-expiry schedule is confirmed inactive; enable only during cutover."
echo "    Required in Supabase Vault: outbox_cron_secret + outbox_worker_url (see supabase/cron/schedule_workers.sql)"
echo "    Required for Firestore Admin REST + FCM HTTP v1: FIREBASE_SERVICE_ACCOUNT_JSON (or FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY)"
echo "    Required for live Stripe payments: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET"
echo "    Then run supabase/cron/schedule_workers.sql in Supabase SQL Editor after adding Vault secrets."
