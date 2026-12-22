/**
 * A flag that gates an unconfigured external provider must default OFF.
 *
 * This is the launch-safety counterpart to featureFlagConsumption: it does not
 * prove a flag is read, it proves a feature cannot be presented as available
 * before its provider, credentials and smoke test exist. Flip one of these only
 * in the same change that configures and verifies the provider.
 */

import { DEFAULT_FLAGS } from '../shared/featureFlagRegistry.cjs';

const MUST_DEFAULT_OFF = [
  'feed.ml_ranking',
  'feed.ads',
  'messaging.e2ee',
  'messaging.calls',
  'ai.studio',
  'stories.music_library',
  'monetization.pay_per_view',
  'monetization.coin_purchases',
  'monetization.creator_payouts',
  'monetization.marketplace',
  'monetization.paid_events',
  'monetization.brand_collabs',
  'ads.campaign_delivery',
  'ads.adsense_web',
  'search.vector',
  'search.sponsored_ads',
];

const MUST_DEFAULT_ON = [
  'feed.diversity_rerank',
  'moderation.auto_review',
  'monetization.gifts_and_tips',
];

describe('launch flag defaults', () => {
  test.each(MUST_DEFAULT_OFF)('%s is off until its provider is verified', (name) => {
    expect(DEFAULT_FLAGS[name]).toBeDefined();
    expect(DEFAULT_FLAGS[name].defaultValue).toBe(false);
  });

  test.each(MUST_DEFAULT_ON)('%s keeps its safe core default', (name) => {
    expect(DEFAULT_FLAGS[name]).toBeDefined();
    expect(DEFAULT_FLAGS[name].defaultValue).toBe(true);
  });
});
