/**
 * src/shared/featureFlagRegistry.cjs - ARVDOUL FEATURE FLAG REGISTRY
 *
 * The canonical, hand-edited list of every platform feature flag: name,
 * default value, type and operator-facing description. This is the ONLY place
 * a flag may be declared.
 *
 * Why a shared .cjs file: Cloud Functions package only the `functions/`
 * directory, so the client service and the server-side flag governance
 * callables cannot share a file in place. scripts/sync-shared-config.mjs
 * copies this file byte-identically into functions/, and
 * src/__tests__/sharedConfigSync.test.js fails CI if the copy drifts.
 *
 * Rules:
 *  - Registering a flag here is what makes it settable. The server rejects any
 *    name not present in this registry (fail-closed).
 *  - Never re-declare a flag name or default in a component or service.
 */

const DEFAULT_FLAGS = Object.freeze({
  'feed.ml_ranking': {
    defaultValue: true,
    type: 'boolean',
    description: 'ML-based feed ranking (Cloud Function). Off = fallback scoring.',
  },
  'feed.diversity_rerank': {
    defaultValue: true,
    type: 'boolean',
    description: 'Author/category/topic diversity enforcement on feed pages.',
  },
  'feed.ads': {
    defaultValue: true,
    type: 'boolean',
    description: 'Ad insertion in the feed (monetization).',
  },
  'messaging.e2ee': {
    defaultValue: true,
    type: 'boolean',
    description: 'End-to-end encryption for direct messages.',
  },
  'messaging.calls': {
    defaultValue: true,
    type: 'boolean',
    description: 'Voice/video calls in messaging (WebRTC).',
  },
  'ai.studio': {
    defaultValue: true,
    type: 'boolean',
    description: 'AI Studio (captions, scripts, images).',
  },
  'stories.music_library': {
    defaultValue: true,
    type: 'boolean',
    description: 'Licensed music library for stories.',
  },
  'monetization.pay_per_view': {
    defaultValue: true,
    type: 'boolean',
    description: 'Pay-per-view videos.',
  },
  'monetization.coin_purchases': {
    defaultValue: true,
    type: 'boolean',
    description: 'Emergency kill switch for paid Stripe coin top-ups and subscriptions.',
  },
  'monetization.creator_payouts': {
    defaultValue: true,
    type: 'boolean',
    description: 'Emergency kill switch for creator cash payout requests and settlement.',
  },
  'monetization.gifts_and_tips': {
    defaultValue: true,
    type: 'boolean',
    description: 'Emergency kill switch for creator gifts and tips across posts, messages, live, Vibes, and Sparks.',
  },
  'monetization.marketplace': {
    defaultValue: true,
    type: 'boolean',
    description: 'Emergency kill switch for creator marketplace coin checkout purchases.',
  },
  'monetization.paid_events': {
    defaultValue: true,
    type: 'boolean',
    description: 'Kill switch for paid event ticket checkout and organizer settlement.',
  },
  'monetization.brand_collabs': {
    defaultValue: true,
    type: 'boolean',
    description: 'Kill switch for paid brand collaboration milestone funding and release.',
  },
  'ads.campaign_delivery': {
    defaultValue: true,
    type: 'boolean',
    description: 'Master circuit breaker for Advertising Center campaign serving and billing.',
  },
  'ads.adsense_web': {
    defaultValue: false,
    type: 'boolean',
    description: 'Fail-closed Google AdSense web serving kill switch (requires verified site, consent, and placement eligibility).',
  },
  'search.vector': {
    defaultValue: true,
    type: 'boolean',
    description: 'Vector search (Pinecone) alongside Algolia.',
  },
  'search.sponsored_ads': {
    defaultValue: true,
    type: 'boolean',
    description: 'Advertising Center sponsored placement in search discovery and results.',
  },
  'moderation.auto_review': {
    defaultValue: true,
    type: 'boolean',
    description: 'Automated moderation pipeline on publish.',
  },
});

/** Flag names as a lookup set, for fail-closed validation on the server. */
const FLAG_NAMES = Object.freeze(Object.keys(DEFAULT_FLAGS));

/** @returns {boolean} whether `name` is a registered flag. */
function isKnownFlag(name) {
  return Object.prototype.hasOwnProperty.call(DEFAULT_FLAGS, name);
}

module.exports = { DEFAULT_FLAGS, FLAG_NAMES, isKnownFlag };
