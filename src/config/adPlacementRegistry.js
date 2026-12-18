// src/config/adPlacementRegistry.js
//
// Typed AdSense web placements and strict route exclusion registry.
// Financial, auth, private messaging, admin, and policy routes never serve AdSense.

export const ADSENSE_PLACEMENTS = Object.freeze({
  home: Object.freeze({
    id: 'home',
    configKey: 'adSenseSlotFeed',
    adFormat: 'auto',
    minHeight: 112,
    label: 'Home Feed',
  }),
  feed: Object.freeze({
    id: 'feed',
    configKey: 'adSenseSlotFeed',
    adFormat: 'auto',
    minHeight: 112,
    label: 'Home Feed',
  }),
  explore: Object.freeze({
    id: 'explore',
    configKey: 'adSenseSlotExplore',
    adFormat: 'auto',
    minHeight: 112,
    label: 'Explore Discovery',
  }),
  search: Object.freeze({
    id: 'search',
    configKey: 'adSenseSlotSearch',
    adFormat: 'auto',
    minHeight: 104,
    label: 'Search Results',
  }),
  sparks: Object.freeze({
    id: 'sparks',
    configKey: 'adSenseSlotSparks',
    adFormat: 'auto',
    minHeight: 112,
    label: 'Sparks Discovery',
  }),
});

export const EXCLUDED_ROUTE_PREFIXES = Object.freeze([
  '/coins',
  '/wallet',
  '/creator-payout',
  '/payouts',
  '/subscription',
  '/gift',
  '/messages',
  '/chat',
  '/call',
  '/ads',
  '/admin',
  '/settings',
  '/login',
  '/signup',
  '/verify-email',
  '/otp-verification',
  '/forgot-password',
  '/reset-password',
  '/setup-profile',
  '/intro',
  '/privacy',
  '/terms',
  '/cookies',
  '/contact',
  '/about',
  '/help',
  '/offline',
  '/conflicts',
]);

export function normalizePlacementKey(placement) {
  const key = String(placement || '').trim().toLowerCase();
  if (key === 'videos' || key === 'reels') return 'sparks';
  if (key === 'connections') return 'explore';
  return key;
}

export function isAdSenseRouteExcluded(pathname) {
  const p = String(pathname || '').trim().toLowerCase();
  if (!p || p === '/') return true;
  return EXCLUDED_ROUTE_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
}

export function resolveAdSensePlacement(placement, adNetworkConfig = {}) {
  const normalized = normalizePlacementKey(placement);
  const spec = ADSENSE_PLACEMENTS[normalized] || null;
  if (!spec) return null;
  const configuredSlot = String(
    adNetworkConfig?.[spec.configKey] || adNetworkConfig?.adSenseSlotFeed || ''
  ).trim();
  return {
    ...spec,
    slotId: configuredSlot,
  };
}
