// src/__tests__/adsenseGovernance.test.js
import { jest } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(root, rel));

const {
  OWNER_CANDIDATE_PUBLISHER_ID,
  OWNER_CANDIDATE_CLIENT_ID,
  isValidPublisherId,
  isValidAdSenseClientId,
  isValidAdSenseSlotId,
  doPublisherAndClientIdsMatch,
  isHostAllowedForAdSense,
  isLocalOrEmulatorHost,
  buildExpectedAdsTxtLine,
  readAdSenseGovernanceConfig,
} = await import('../config/adsenseConfig.js');

const {
  ADSENSE_SITE_STATES,
  resolveAdSenseState,
} = await import('../services/adsenseEligibilityStateMachine.js');

const {
  EXCLUDED_ROUTE_PREFIXES,
  isAdSenseRouteExcluded,
  resolveAdSensePlacement,
} = await import('../config/adPlacementRegistry.js');

const {
  CONSENT_STATES,
  CONSENT_REGION_MODES,
  CONSENT_TTL_MS,
  consentService,
} = await import('../services/consentService.js');

const {
  evaluateAdSafety,
} = await import('../services/adSafetyService.js');

const {
  AD_SLOT_STATES,
  evaluateAdSenseEligibility,
} = await import('../services/adsenseEligibilityEngine.js');

const {
  adsenseLoaderService,
} = await import('../services/adsenseLoaderService.js');

const {
  isPublicInfoRoute,
  resolvePostAuthDestination,
} = await import('../utils/profileCompletion.js');

describe('Google AdSense Governance, Readiness, Consent & Brand Safety', () => {
  beforeEach(() => {
    consentService.resetForTesting();
    adsenseLoaderService.resetForTesting();
    document.head.innerHTML = '';
    delete window.adsbygoogle;
    delete window.__tcfapi;
    delete window.__arvdoulTcfConsent;
    delete window.Capacitor;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('validates publisher, client, and slot IDs and rejects malformed or mismatched identifiers', () => {
    expect(isValidPublisherId(OWNER_CANDIDATE_PUBLISHER_ID)).toBe(true);
    expect(isValidAdSenseClientId(OWNER_CANDIDATE_CLIENT_ID)).toBe(true);
    expect(doPublisherAndClientIdsMatch(OWNER_CANDIDATE_PUBLISHER_ID, OWNER_CANDIDATE_CLIENT_ID)).toBe(true);
    expect(buildExpectedAdsTxtLine(OWNER_CANDIDATE_PUBLISHER_ID)).toBe(
      `google.com, ${OWNER_CANDIDATE_PUBLISHER_ID}, DIRECT, f08c47fec0942fa0`
    );

    expect(doPublisherAndClientIdsMatch('pub-2170763830019780', 'ca-pub-9999999999999999')).toBe(false);
    expect(isValidPublisherId('ca-pub-2170763830019780')).toBe(false);
    expect(isValidAdSenseClientId('pub-2170763830019780')).toBe(false);
    expect(isValidAdSenseSlotId('1234567890')).toBe(true);
    expect(isValidAdSenseSlotId('slot-abc')).toBe(false);

    const defaults = readAdSenseGovernanceConfig({
      publisherId: OWNER_CANDIDATE_PUBLISHER_ID,
      clientId: OWNER_CANDIDATE_CLIENT_ID,
      hostname: 'arvdoul-8057b.web.app',
    });
    expect(defaults.siteStatus).toBe('UNVERIFIED');
    expect(defaults.verificationEnabled).toBe(false);
    expect(defaults.idsMatch).toBe(true);
    expect(defaults.hostAllowed).toBe(true);
  });

  test('12-state machine fails closed by default and ignores localStorage escalation hints', () => {
    const allStates = Object.values(ADSENSE_SITE_STATES);
    expect(allStates).toHaveLength(12);

    // Every non-ACTIVE state suppresses live ad requests
    for (const status of allStates) {
      if (status === ADSENSE_SITE_STATES.ACTIVE || status === ADSENSE_SITE_STATES.APPROVED) continue;
      const res = resolveAdSenseState({
        siteStatus: status,
        accountVerified: true,
        hostVerified: true,
        featureFlagEnabled: true,
        verificationEnabled: true,
        localStorageVerifiedHint: true,
      });
      expect(res.allowLiveAdRequests).toBe(false);
    }

    // Even ACTIVE fails closed unless accountVerified, hostVerified, no billing/PIN blocks, and featureFlagEnabled
    expect(
      resolveAdSenseState({
        siteStatus: ADSENSE_SITE_STATES.ACTIVE,
        accountVerified: false,
        hostVerified: true,
        featureFlagEnabled: true,
        localStorageVerifiedHint: true,
      }).allowLiveAdRequests
    ).toBe(false);

    expect(
      resolveAdSenseState({
        siteStatus: ADSENSE_SITE_STATES.ACTIVE,
        accountVerified: true,
        hostVerified: true,
        paymentBlocking: true,
        featureFlagEnabled: true,
      }).allowLiveAdRequests
    ).toBe(false);

    expect(
      resolveAdSenseState({
        siteStatus: ADSENSE_SITE_STATES.ACTIVE,
        accountVerified: true,
        hostVerified: true,
        pinBlocking: true,
        featureFlagEnabled: true,
      }).allowLiveAdRequests
    ).toBe(false);

    expect(
      resolveAdSenseState({
        siteStatus: ADSENSE_SITE_STATES.ACTIVE,
        accountVerified: true,
        hostVerified: true,
        featureFlagEnabled: false,
      }).allowLiveAdRequests
    ).toBe(false);

    const active = resolveAdSenseState({
      siteStatus: ADSENSE_SITE_STATES.ACTIVE,
      accountVerified: true,
      hostVerified: true,
      featureFlagEnabled: true,
      verificationEnabled: true,
    });
    expect(active).toMatchObject({
      state: ADSENSE_SITE_STATES.ACTIVE,
      allowLiveAdRequests: true,
      allowVerificationScript: true,
    });
  });

  test('host allowlist rejects localhost, emulators, and unknown hosts while permitting Firebase Hosting origin', () => {
    expect(isHostAllowedForAdSense('arvdoul-8057b.web.app')).toBe(true);
    expect(isHostAllowedForAdSense('arvdoul-8057b.firebaseapp.com')).toBe(true);
    expect(isHostAllowedForAdSense('localhost')).toBe(false);
    expect(isHostAllowedForAdSense('127.0.0.1')).toBe(false);
    expect(isHostAllowedForAdSense('evil-phish.example.com')).toBe(false);
    expect(isLocalOrEmulatorHost('arvdoul.local')).toBe(true);
    expect(isHostAllowedForAdSense('localhost', ['localhost'])).toBe(false);
  });

  test('excludes all financial, auth, messaging, admin, settings, and policy routes', () => {
    const blockedSamples = [
      '/',
      '/coins',
      '/wallet',
      '/creator-payout',
      '/subscription',
      '/gift',
      '/messages',
      '/chat/room-1',
      '/call/room-1',
      '/ads',
      '/admin/audit',
      '/settings',
      '/login',
      '/signup/step1',
      '/verify-email',
      '/intro',
      '/privacy',
      '/terms',
      '/cookies',
      '/contact',
      '/about',
      '/help',
    ];
    for (const p of blockedSamples) {
      expect(isAdSenseRouteExcluded(p)).toBe(true);
    }
    expect(EXCLUDED_ROUTE_PREFIXES.length).toBeGreaterThanOrEqual(20);
    expect(isAdSenseRouteExcluded('/home')).toBe(false);
    expect(isAdSenseRouteExcluded('/explore')).toBe(false);
    expect(isAdSenseRouteExcluded('/search')).toBe(false);
    expect(resolveAdSensePlacement('coins', { adSenseSlotFeed: '111222' })).toBeNull();
    expect(resolveAdSensePlacement('feed', { adSenseSlotFeed: '111222' })).toMatchObject({
      id: 'feed',
      slotId: '111222',
    });
  });

  test('consentService covers all 7 states, EEA TCF fail-closed, withdrawal, and 180-day expiry', () => {
    expect(Object.values(CONSENT_STATES)).toHaveLength(7);

    // Unknown defaults fail-closed
    expect(consentService.getState()).toBe(CONSENT_STATES.UNKNOWN);
    expect(consentService.getDecision({ regionMode: CONSENT_REGION_MODES.STANDARD }).canRequestAds).toBe(false);

    // Standard / Nigeria accept personalized & non-personalized
    const p = consentService.acceptPersonalized();
    expect(p.state).toBe(CONSENT_STATES.ACCEPTED_PERSONALIZED);
    expect(p.canRequestAds).toBe(true);
    expect(p.requestNonPersonalizedAds).toBe(0);

    const npa = consentService.acceptNonPersonalized();
    expect(npa.state).toBe(CONSENT_STATES.ACCEPTED_NON_PERSONALIZED);
    expect(npa.canRequestAds).toBe(true);
    expect(npa.requestNonPersonalizedAds).toBe(1);

    // EEA/UK/CH fails closed without verified TCF consent even when local state is personalized
    consentService.acceptPersonalized();
    const eeaBlocked = consentService.getDecision({
      regionMode: CONSENT_REGION_MODES.EEA_UK_CH_TCF_REQUIRED,
      tcfSignal: null,
    });
    expect(eeaBlocked.canRequestAds).toBe(false);
    expect(eeaBlocked.state).toBe(CONSENT_STATES.UNAVAILABLE);
    expect(eeaBlocked.reason).toBe('EEA_TCF_CONSENT_REQUIRED');

    // EEA with valid TCF purpose 1 + 3 + 4 permits personalized
    const eeaOk = consentService.getDecision({
      regionMode: CONSENT_REGION_MODES.EEA_UK_CH_TCF_REQUIRED,
      tcfSignal: {
        verified: true,
        tcString: 'CP_VALID_TC_STRING',
        purpose1Consent: true,
        personalizedAdsConsent: true,
      },
    });
    expect(eeaOk.canRequestAds).toBe(true);
    expect(eeaOk.personalized).toBe(true);

    // Reject & Withdraw fail closed
    expect(consentService.rejectAll().canRequestAds).toBe(false);
    expect(consentService.withdraw().state).toBe(CONSENT_STATES.WITHDRAWN);
    expect(consentService.getDecision().canRequestAds).toBe(false);

    // Expiry > 180 days marks EXPIRED and suppresses ads
    consentService.acceptPersonalized();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + CONSENT_TTL_MS + 10_000);
    expect(consentService.getState()).toBe(CONSENT_STATES.EXPIRED);
    expect(consentService.getDecision().canRequestAds).toBe(false);
    nowSpy.mockRestore();
  });

  test('adSafetyService blocks NSFW, deleted, reported, pending moderation, sanctioned authors, and unsafe neighbors', () => {
    expect(evaluateAdSafety({ subjectItem: { content: 'Beautiful sunset over Lagos' } }).safe).toBe(true);
    expect(evaluateAdSafety({ subjectItem: { isDeleted: true } }).safe).toBe(false);
    expect(evaluateAdSafety({ subjectItem: { reportCount: 2 } }).safe).toBe(false);
    expect(evaluateAdSafety({ subjectItem: { moderationStatus: 'under_review' } }).safe).toBe(false);
    expect(evaluateAdSafety({ subjectItem: { nsfw: true } }).safe).toBe(false);
    expect(evaluateAdSafety({ authorProfile: { isSuspended: true } }).safe).toBe(false);
    expect(evaluateAdSafety({ community: { isNsfw: true } }).safe).toBe(false);
    expect(
      evaluateAdSafety({
        subjectItem: { content: 'Safe post' },
        neighbors: [{ content: 'Normal post' }, { archived: true }],
      }).safe
    ).toBe(false);
  });

  test('eligibility engine suppresses ads unless all governance, host, runtime, consent, flag, and safety gates pass', () => {
    expect(Object.values(AD_SLOT_STATES)).toHaveLength(14);

    consentService.acceptNonPersonalized();

    // Default kill switch off -> DISABLED
    const killed = evaluateAdSenseEligibility({
      placement: 'feed',
      pathname: '/home',
      featureFlagEnabled: false,
      adNetworkConfig: {
        adSenseClientId: OWNER_CANDIDATE_CLIENT_ID,
        adSenseSlotFeed: '1234567890',
        adSenseAccountVerified: true,
      },
      accountVerified: true,
      governanceOverrides: {
        publisherId: OWNER_CANDIDATE_PUBLISHER_ID,
        clientId: OWNER_CANDIDATE_CLIENT_ID,
        siteStatus: 'ACTIVE',
        hostname: 'arvdoul-8057b.web.app',
        standalonePwa: false,
        offline: false,
        nativeCapacitor: false,
      },
    });
    expect(killed.eligible).toBe(false);
    expect(killed.lifecycleState).toBe(AD_SLOT_STATES.DISABLED);

    // Standalone PWA suppressed
    const pwa = evaluateAdSenseEligibility({
      placement: 'feed',
      pathname: '/home',
      featureFlagEnabled: true,
      adNetworkConfig: {
        adSenseClientId: OWNER_CANDIDATE_CLIENT_ID,
        adSenseSlotFeed: '1234567890',
        adSenseAccountVerified: true,
      },
      accountVerified: true,
      governanceOverrides: {
        publisherId: OWNER_CANDIDATE_PUBLISHER_ID,
        clientId: OWNER_CANDIDATE_CLIENT_ID,
        siteStatus: 'ACTIVE',
        hostname: 'arvdoul-8057b.web.app',
        standalonePwa: true,
        offline: false,
        nativeCapacitor: false,
      },
    });
    expect(pwa.eligible).toBe(false);
    expect(pwa.lifecycleState).toBe(AD_SLOT_STATES.NOT_SUPPORTED);

    // Full pass only when every single requirement is satisfied
    const passed = evaluateAdSenseEligibility({
      placement: 'feed',
      pathname: '/home',
      featureFlagEnabled: true,
      adNetworkConfig: {
        adSenseClientId: OWNER_CANDIDATE_CLIENT_ID,
        adSenseSlotFeed: '1234567890',
        adSenseAccountVerified: true,
      },
      accountVerified: true,
      governanceOverrides: {
        publisherId: OWNER_CANDIDATE_PUBLISHER_ID,
        clientId: OWNER_CANDIDATE_CLIENT_ID,
        siteStatus: 'ACTIVE',
        hostname: 'arvdoul-8057b.web.app',
        standalonePwa: false,
        offline: false,
        nativeCapacitor: false,
      },
    });
    expect(passed).toMatchObject({
      eligible: true,
      lifecycleState: AD_SLOT_STATES.ELIGIBLE,
      clientId: OWNER_CANDIDATE_CLIENT_ID,
      slotId: '1234567890',
      requestNonPersonalizedAds: 1,
    });
  });

  test('adsenseLoaderService loads script once idempotently and manages verification meta cleanly', async () => {
    expect(
      adsenseLoaderService.syncVerificationMeta({
        clientId: OWNER_CANDIDATE_CLIENT_ID,
        enabled: false,
        hostAllowed: true,
      })
    ).toBe(false);
    expect(document.head.querySelector('meta[name="google-adsense-account"]')).toBeNull();

    expect(
      adsenseLoaderService.syncVerificationMeta({
        clientId: OWNER_CANDIDATE_CLIENT_ID,
        enabled: true,
        hostAllowed: true,
      })
    ).toBe(true);
    expect(document.head.querySelector('meta[name="google-adsense-account"]')?.getAttribute('content')).toBe(
      OWNER_CANDIDATE_CLIENT_ID
    );

    const p1 = adsenseLoaderService.loadScript({
      clientId: OWNER_CANDIDATE_CLIENT_ID,
      allowScriptLoad: true,
      requestNonPersonalizedAds: 1,
      hostname: 'arvdoul-8057b.web.app',
    });
    const p2 = adsenseLoaderService.loadScript({
      clientId: OWNER_CANDIDATE_CLIENT_ID,
      allowScriptLoad: true,
      requestNonPersonalizedAds: 1,
      hostname: 'arvdoul-8057b.web.app',
    });
    const scripts = document.head.querySelectorAll('script[data-arvdoul-adsense="1"]');
    expect(scripts).toHaveLength(1);
    expect(window.adsbygoogle?.requestNonPersonalizedAds).toBe(1);
    scripts[0].onload?.();
    await expect(Promise.all([p1, p2])).resolves.toEqual([true, true]);
  });

  test('public SEO files, feature flag default off, and unauthenticated public route accessibility hold', () => {
    expect(exists('public/robots.txt')).toBe(true);
    expect(exists('public/sitemap.xml')).toBe(true);
    expect(exists('public/ads.txt')).toBe(true);
    expect(read('public/ads.txt')).toContain('google.com, pub-2170763830019780, DIRECT, f08c47fec0942fa0');

    const robots = read('public/robots.txt');
    expect(robots).toContain('Allow: /privacy');
    expect(robots).toContain('Disallow: /coins');
    expect(robots).toContain('Disallow: /admin');
    expect(robots).toContain('Sitemap: https://arvdoul-8057b.web.app/sitemap.xml');

    const html = read('index.html');
    expect(html).not.toContain('google-adsense-account');
    expect(html).toContain('https://arvdoul-8057b.web.app/');

    const flagsSrc = read('src/shared/featureFlagRegistry.cjs');
    expect(flagsSrc).toContain("'ads.adsense_web'");
    expect(flagsSrc).toMatch(/'ads\.adsense_web'[\s\S]*defaultValue:\s*false/);

    for (const pubPath of ['/about', '/privacy', '/terms', '/cookies', '/contact', '/help']) {
      expect(isPublicInfoRoute(pubPath)).toBe(true);
      expect(
        resolvePostAuthDestination({
          pathname: pubPath,
          isAuthenticated: false,
          authInitialized: true,
          authLoading: false,
          profileResolved: false,
        })
      ).toEqual({ wait: false, destination: null, allow: true });
    }
  });
});
