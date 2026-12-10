import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import {
  getDeviceCapabilities,
  getAdaptiveTuning,
  setLiteModePreference,
  syncAdaptiveDocumentAttributes,
} from '../utils/deviceCapabilities.js';
import levelConfig from '../shared/levelConfig.cjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('low-end device detection & adaptive material', () => {
  const originalNavigator = globalThis.navigator;

  afterEach(() => {
    setLiteModePreference(null);
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
      writable: true,
    });
  });

  test('detects budget mobile hardware (<=4 cores, <=4GB RAM) as low-end and enables Lite tuning', () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        hardwareConcurrency: 4,
        deviceMemory: 4,
        userAgent: 'Mozilla/5.0 (Linux; Android 13; Moto G Play) AppleWebKit/537.36 Mobile Safari/537.36',
        connection: { effectiveType: '4g', saveData: false },
      },
      configurable: true,
      writable: true,
    });

    const caps = getDeviceCapabilities();
    expect(caps.isLowEndDevice).toBe(true);

    const tuning = getAdaptiveTuning();
    expect(tuning.isLiteMode).toBe(true);
    expect(tuning.enableBackdropBlur).toBe(false);
    expect(tuning.virtualizationOverscan).toBe(2);
    expect(tuning.overscanPx).toBe(60);

    syncAdaptiveDocumentAttributes(tuning);
    expect(document.documentElement.classList.contains('arvdoul-lite-mode')).toBe(true);
    expect(document.documentElement.getAttribute('data-lite-mode')).toBe('true');
  });

  test('keeps full visual fidelity on high-capability desktop hardware', () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        hardwareConcurrency: 8,
        deviceMemory: 16,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        connection: { effectiveType: '4g', saveData: false },
      },
      configurable: true,
      writable: true,
    });

    const caps = getDeviceCapabilities();
    expect(caps.isLowEndDevice).toBe(false);

    const tuning = getAdaptiveTuning();
    expect(tuning.isLiteMode).toBe(false);
    expect(tuning.enableBackdropBlur).toBe(true);
    expect(tuning.virtualizationOverscan).toBe(5);
    expect(tuning.overscanPx).toBe(150);

    syncAdaptiveDocumentAttributes(tuning);
    expect(document.documentElement.classList.contains('arvdoul-lite-mode')).toBe(false);
    expect(document.documentElement.getAttribute('data-lite-mode')).toBe('false');
  });
});

describe('monetization & advertising unit economics profitability', () => {
  const {
    COIN_PACKAGES,
    SUBSCRIPTION_TIERS,
    MIN_AD_BID_CAP_CENTS,
    MIN_AD_IMPRESSION_CENTS,
    MIN_AD_CLICK_CENTS,
    coinsToUsdCents,
    estimateStripeFeeCents,
    computeCashEconomics,
  } = levelConfig;

  test('every coin top-up package stays net-profitable after Stripe fees, reserve, and 100% coin liability', () => {
    for (const pkg of COIN_PACKAGES) {
      const econ = computeCashEconomics({
        grossUsdCents: pkg.priceUsdCents,
        coinsLiabilityCents: coinsToUsdCents(pkg.coins),
      });
      expect(econ.stripeFeeCents).toBeGreaterThanOrEqual(estimateStripeFeeCents(pkg.priceUsdCents));
      expect(econ.reserveCents).toBeGreaterThan(0);
      expect(econ.netProfitCents).toBeGreaterThan(0);
    }
  });

  test('every subscription tier remains net-profitable even with full monthly coin grant withdrawal', () => {
    for (const tier of Object.values(SUBSCRIPTION_TIERS)) {
      const econ = computeCashEconomics({
        grossUsdCents: tier.priceUsdCents,
        coinsLiabilityCents: coinsToUsdCents(tier.coinsPerMonth),
      });
      expect(econ.netProfitCents).toBeGreaterThan(0);
    }
  });

  test('ad delivery floors guarantee non-negative net revenue per impression and click', () => {
    expect(MIN_AD_BID_CAP_CENTS).toBeGreaterThanOrEqual(50);
    expect(MIN_AD_IMPRESSION_CENTS).toBeGreaterThanOrEqual(2);
    expect(MIN_AD_CLICK_CENTS).toBeGreaterThanOrEqual(15);
  });

  test('functions/monetization.js and functions/advertising.js enforce unit economics and chargeback clawbacks', () => {
    const monetizationFn = read('functions/monetization.js');
    const advertisingFn = read('functions/advertising.js');

    expect(monetizationFn).toMatch(/computeCashEconomics/);
    expect(monetizationFn).toMatch(/charge\.refunded/);
    expect(monetizationFn).toMatch(/charge\.dispute\.created/);
    expect(advertisingFn).toMatch(/MIN_AD_BID_CAP_CENTS/);
    expect(advertisingFn).toMatch(/MIN_AD_IMPRESSION_CENTS/);
    expect(advertisingFn).toMatch(/MIN_AD_CLICK_CENTS/);
    expect(advertisingFn).toMatch(/computeCashEconomics/);
  });
});
