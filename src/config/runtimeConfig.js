// src/config/runtimeConfig.js
//
// Safe client-visible runtime configuration report (never exposes secrets).
// Used by storageService health diagnostics and Admin System Health views.

import { logIgnored } from '../utils/logIgnored.js';
import appletConfig from '../../firebase-applet-config.json' with { type: 'json' };

function readClientEnv(key) {
  try {
    if (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env[key] !== undefined) {
      return String(import.meta.env[key] || '').trim();
    }
  } catch (error) { logIgnored('src/config/runtimeConfig.js:13')(error);
    // ignore import.meta access errors in non-Vite runtimes
  }
  if (typeof process !== 'undefined' && process.env && process.env[key] !== undefined) {
    return String(process.env[key] || '').trim();
  }
  return '';
}

export function getPlatformConfigReport() {
  const projectId = readClientEnv('VITE_FIREBASE_PROJECT_ID') || String(appletConfig?.projectId || '').trim();
  const databaseId = readClientEnv('VITE_FIREBASE_DATABASE_ID') || String(appletConfig?.firestoreDatabaseId || '(default)').trim();
  const supabaseUrl = readClientEnv('VITE_SUPABASE_URL');
  const supabaseKey = readClientEnv('VITE_SUPABASE_PUBLISHABLE_KEY') || readClientEnv('VITE_SUPABASE_ANON_KEY');
  const mediaApiBaseUrl = readClientEnv('VITE_MEDIA_API_BASE_URL') || readClientEnv('VITE_API_BASE_URL');
  const aiGatewayUrl = readClientEnv('VITE_AI_GATEWAY_URL');
  const adsenseClientId = readClientEnv('VITE_ADSENSE_CLIENT_ID');
  const adsensePublisherId = readClientEnv('VITE_ADSENSE_PUBLISHER_ID');
  const vapidKey = readClientEnv('VITE_FIREBASE_VAPID_KEY');
  const appVersion = readClientEnv('VITE_APP_VERSION') || '1.0.0';

  const firebaseConfigured = Boolean(projectId);
  const supabaseMediaStatus = supabaseUrl && supabaseKey
    ? 'configured'
    : supabaseUrl || mediaApiBaseUrl
      ? 'partial'
      : 'unconfigured';

  return {
    appVersion,
    firebase: {
      configured: firebaseConfigured,
      status: firebaseConfigured ? 'configured' : 'unconfigured',
      projectId: projectId || null,
      databaseId: databaseId || '(default)',
    },
    notifications: {
      status: vapidKey ? 'configured' : 'unconfigured',
      vapidConfigured: Boolean(vapidKey),
    },
    media: {
      provider: 'supabase',
      supabaseUrlConfigured: Boolean(supabaseUrl),
      mediaApiBaseConfigured: Boolean(mediaApiBaseUrl),
      edgeGatewayUrl: supabaseUrl ? `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/media-gateway` : null,
      mode: mediaApiBaseUrl
        ? 'cross_origin_gateway'
        : supabaseUrl
          ? 'same_origin_with_edge_fallback'
          : 'same_origin_proxy',
    },
    supabaseMedia: {
      status: supabaseMediaStatus,
      supabaseUrlConfigured: Boolean(supabaseUrl),
      publishableKeyConfigured: Boolean(supabaseKey),
      mediaApiBaseConfigured: Boolean(mediaApiBaseUrl),
    },
    ads: {
      status: adsenseClientId || adsensePublisherId ? 'configured' : 'unconfigured',
      adsenseClientConfigured: Boolean(adsenseClientId),
      adsensePublisherConfigured: Boolean(adsensePublisherId),
    },
    ai: {
      gatewayConfigured: Boolean(aiGatewayUrl),
    },
  };
}

export default getPlatformConfigReport;
