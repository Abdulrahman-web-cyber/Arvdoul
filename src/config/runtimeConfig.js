// src/config/runtimeConfig.js
//
// Client-safe configuration readiness validator for Arvdoul.
// Inspects public Vite/runtime environment variables and reports structured
// readiness without ever exposing secrets or throwing on optional services.

function readEnv(key) {
  try {
    if (typeof import.meta !== 'undefined' && import.meta.env && key in import.meta.env) {
      return String(import.meta.env[key] || '').trim();
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof process !== 'undefined' && process.env && key in process.env) {
      return String(process.env[key] || '').trim();
    }
  } catch {
    // Ignore
  }
  return '';
}

function resolveFirebaseClientStatus() {
  const apiKey = readEnv('VITE_FIREBASE_API_KEY');
  const projectId = readEnv('VITE_FIREBASE_PROJECT_ID');
  const appId = readEnv('VITE_FIREBASE_APP_ID');
  const authDomain = readEnv('VITE_FIREBASE_AUTH_DOMAIN');
  const databaseURL = readEnv('VITE_FIREBASE_DATABASE_URL');
  const vapidKey = readEnv('VITE_FIREBASE_VAPID_KEY');

  const coreConfigured = Boolean(apiKey && projectId && appId && authDomain);
  return {
    status: coreConfigured ? 'configured' : (projectId || apiKey ? 'partial' : 'unconfigured'),
    projectId: projectId || null,
    rtdbConfigured: Boolean(databaseURL),
    fcmVapidConfigured: Boolean(vapidKey),
    appCheckConfigured: Boolean(readEnv('VITE_FIREBASE_APPCHECK_SITE_KEY')),
  };
}

function resolveSupabaseClientStatus() {
  const supabaseUrl = readEnv('VITE_SUPABASE_URL').replace(/\/+$/, '');
  const mediaApiBaseUrl = (readEnv('VITE_MEDIA_API_BASE_URL') || readEnv('VITE_API_BASE_URL')).replace(/\/+$/, '');

  let isStaticHostingWithoutGateway = false;
  if (typeof window !== 'undefined' && window.location?.hostname) {
    const host = window.location.hostname.toLowerCase();
    const isFirebaseHost = host.endsWith('.web.app') || host.endsWith('.firebaseapp.com');
    if (isFirebaseHost && !mediaApiBaseUrl) {
      isStaticHostingWithoutGateway = true;
    }
  }

  let status = 'unconfigured';
  if (supabaseUrl && !isStaticHostingWithoutGateway) {
    status = 'configured';
  } else if (supabaseUrl || mediaApiBaseUrl) {
    status = 'partial';
  }

  return {
    status,
    supabaseUrlConfigured: Boolean(supabaseUrl),
    supabaseProjectRef: supabaseUrl ? supabaseUrl.replace(/^https?:\/\//i, '').split('.')[0] : null,
    mediaApiBaseUrl: mediaApiBaseUrl || null,
    usingRelativeApiGateway: !mediaApiBaseUrl,
    staticHostGatewayWarning: isStaticHostingWithoutGateway
      ? 'Static Firebase Hosting rewrites /api/* to index.html unless VITE_MEDIA_API_BASE_URL or Cloud Run/Express proxy is configured.'
      : null,
  };
}

export function getPlatformConfigReport() {
  const firebase = resolveFirebaseClientStatus();
  const supabaseMedia = resolveSupabaseClientStatus();

  const algoliaConfigured = Boolean(readEnv('VITE_ALGOLIA_APP_ID') && readEnv('VITE_ALGOLIA_SEARCH_KEY'));
  const adsensePublisherId = readEnv('VITE_ADSENSE_PUBLISHER_ID') || readEnv('VITE_ADSENSE_CLIENT_ID');
  const admobAppId = readEnv('VITE_ADMOB_APP_ID');
  const stripeKey = readEnv('VITE_STRIPE_PUBLISHABLE_KEY');
  const realtimeWsUrl = readEnv('VITE_REALTIME_WS_URL');

  const warnings = [];
  if (firebase.status !== 'configured') {
    warnings.push('Firebase client config is incomplete in environment variables (falling back to firebase-applet-config.json if bundled).');
  }
  if (!supabaseMedia.supabaseUrlConfigured) {
    warnings.push('VITE_SUPABASE_URL is not configured.');
  }
  if (supabaseMedia.staticHostGatewayWarning) {
    warnings.push(supabaseMedia.staticHostGatewayWarning);
  }
  if (!firebase.appCheckConfigured) {
    warnings.push('VITE_FIREBASE_APPCHECK_SITE_KEY is not configured; App Check runs disabled.');
  }

  return {
    generatedAt: new Date().toISOString(),
    firebase,
    supabaseMedia,
    search: {
      status: algoliaConfigured ? 'configured' : 'partial',
      provider: algoliaConfigured ? 'algolia+firestore' : 'firestore_fallback',
    },
    ads: {
      adsense: {
        status: adsensePublisherId ? 'configured' : 'unconfigured',
        verificationEnabled: readEnv('VITE_ADSENSE_VERIFICATION_ENABLED') === 'true',
      },
      admob: {
        status: admobAppId ? 'configured' : 'unconfigured',
      },
    },
    payments: {
      stripe: {
        status: stripeKey ? 'configured' : 'unconfigured',
      },
    },
    realtimeGateway: {
      status: realtimeWsUrl ? 'configured' : 'unconfigured',
    },
    warnings,
  };
}
