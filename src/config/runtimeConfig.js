// src/config/runtimeConfig.js
//
// Safe client-visible runtime configuration report (never exposes secrets).
// Used by storageService health diagnostics and Admin System Health views.

import appletConfig from '../../firebase-applet-config.json' with { type: 'json' };

export function getPlatformConfigReport() {
  const env = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {};
  const projectId = String(env.VITE_FIREBASE_PROJECT_ID || appletConfig?.projectId || '').trim();
  const databaseId = String(env.VITE_FIREBASE_DATABASE_ID || appletConfig?.firestoreDatabaseId || '(default)').trim();
  const supabaseUrl = String(env.VITE_SUPABASE_URL || '').trim();
  const mediaApiBaseUrl = String(env.VITE_MEDIA_API_BASE_URL || env.VITE_API_BASE_URL || '').trim();
  const aiGatewayUrl = String(env.VITE_AI_GATEWAY_URL || '').trim();
  const appVersion = String(env.VITE_APP_VERSION || '1.0.0').trim();

  return {
    appVersion,
    firebase: {
      configured: Boolean(projectId),
      projectId: projectId || null,
      databaseId: databaseId || '(default)',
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
    ai: {
      gatewayConfigured: Boolean(aiGatewayUrl),
    },
  };
}

export default getPlatformConfigReport;
