/**
 * src/__tests__/securityHardeningRegression.test.js
 *
 * Deterministic PoC & regression tests verifying platform-wide security
 * hardening across Firestore/Storage rules, Express /ws media & signaling,
 * Cloud Functions (SAML, Auth revocation, Monetization/Ads, Video, Communities,
 * Collaboration, Stories, GDPR export), and client URL/DOM XSS defenses.
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { sanitizeExternalUrl } from '../config/messagingContracts.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Firestore & Storage rules hardening regressions', () => {
  const fsRules = read('firestore.rules');
  const stRules = read('storage.rules');

  test('users/{userId}/feeds is explicitly owner-read, client-write-denied, and excluded from wildcard fallback', () => {
    expect(fsRules).toMatch(/match \/users\/\{userId\}\/feeds\/\{feedItemId\}[\s\S]*allow read: if isOwner\(userId\);[\s\S]*allow write: if false;/);
    expect(fsRules).toMatch(/subcollection != 'notifications'\s*&&\s*subcollection != 'feeds'/);
  });

  test('posts/{postId} wildcard excludes viewers/daily_stats/gifts/gift_details/view_shards/like_shards', () => {
    const start = fsRules.indexOf('match /posts/{postId}');
    const nextTop = fsRules.indexOf('match /reels/{reelId}', start);
    const postBlock = fsRules.slice(start, nextTop);
    expect(postBlock).toMatch(/subcollection != 'viewers'/);
    expect(postBlock).toMatch(/subcollection != 'daily_stats'/);
    expect(postBlock).toMatch(/subcollection != 'gifts'/);
    expect(postBlock).toMatch(/subcollection != 'gift_details'/);
    expect(postBlock).toMatch(/subcollection != 'view_shards'/);
    expect(postBlock).toMatch(/subcollection != 'like_shards'/);
  });

  test('spaces/{spaceId} enforces hostId == uid(), zero initial tipsTotalCoins, and immutable tipsTotalCoins/hostId', () => {
    const start = fsRules.indexOf('match /spaces/{spaceId}');
    const end = fsRules.indexOf('match /sounds/{soundId}', start);
    const spaceBlock = fsRules.slice(start, end);
    expect(spaceBlock).toMatch(/request\.resource\.data\.hostId == uid\(\)/);
    expect(spaceBlock).toMatch(/request\.resource\.data\.get\('tipsTotalCoins', 0\) == 0/);
    expect(spaceBlock).toMatch(/diff\(resource\.data\)\.affectedKeys\(\)\.hasAny\(\['tipsTotalCoins', 'hostId'\]\)/);
  });

  test('marketplace_orders and orders lock settlement fields and restrict status transitions', () => {
    const mStart = fsRules.indexOf('match /marketplace_orders/{orderId}');
    const mEnd = fsRules.indexOf('match /monetization_products/{productId}', mStart);
    const mBlock = fsRules.slice(mStart, mEnd);
    expect(mBlock).toMatch(/amountPaidMinor.*sellerEarningsMinor.*stripePaymentIntentId/s);
    expect(mBlock).toMatch(/resource\.data\.status in \['pending', 'created', 'awaiting_payment'\]/);

    const oStart = fsRules.indexOf('match /orders/{orderId}');
    const oEnd = fsRules.indexOf('match /reports/{reportId}', oStart);
    const oBlock = fsRules.slice(oStart, oEnd);
    expect(oBlock).toMatch(/amountPaidMinor.*sellerEarningsMinor.*stripePaymentIntentId/s);
    expect(oBlock).toMatch(/request\.resource\.data\.status in \['shipped', 'delivered'\]/);
  });

  test('top-level gifts collection denies all client writes', () => {
    expect(fsRules).toMatch(/match \/gifts\/\{giftId\}[\s\S]*allow create, update, delete: if false;/);
  });

  test('storage.rules /users/{userId} restricts file size and blocks unsafe MIME types like SVG/HTML', () => {
    const start = stRules.indexOf('match /users/{userId}/{fileName=**}');
    const end = stRules.indexOf('match /temp/{userId}/{fileName=**}', start);
    const block = stRules.slice(start, end);
    expect(block).toMatch(/100 \* 1024 \* 1024/);
    expect(block).toMatch(/isSafeImage\(\)/);
    expect(block).toMatch(/application\/pdf/);
  });
});

describe('Express /ws signaling & media relay hardening', () => {
  const serverSrc = read('server.ts');

  test('enforces strict room format, accountStatus, room existence, mutual blocks, and server-derived role', () => {
    expect(serverSrc).toMatch(/ROOM_ID_RE = \/\^\(live\|space\):\[A-Za-z0-9_-\]\{1,128\}\$\//);
    expect(serverSrc).toMatch(/accountStatus === 'banned' \|\| accountStatus === 'suspended'/);
    expect(serverSrc).toMatch(/resolveAuthorizedRoomJoin/);
    expect(serverSrc).toMatch(/collection\('blocks'\)\.doc\(`\$\{uid\}_\$\{hostId\}`\)/);
    expect(serverSrc).toMatch(/hostId && hostId === uid \? 'broadcaster' : 'viewer'/);
    expect(serverSrc).not.toMatch(/const requestedRole = String\(msg\.role/);
  });

  test('restricts binary relay to media producer roles, gates host moderation events, and verifies live-gift/live-tip against Firestore', () => {
    expect(serverSrc).toMatch(/MEDIA_PRODUCER_ROLES\.has\(senderEntry\.role\)/);
    expect(serverSrc).toMatch(/HOST_ONLY_EVENTS\.has\(type\) && !HOST_MODERATION_ROLES\.has\(senderEntry\.role\)/);
    expect(serverSrc).toMatch(/collection\(colName\)\.doc\(recordId\)/);
    expect(serverSrc).toMatch(/rec\.senderId !== verifiedUid \|\| rec\.streamId !== streamId/);
    expect(serverSrc).toMatch(/relayedCelebrationIds\.has\(dedupeKey\)/);
  });
});

describe('SAML XSW/DTD/replay/domain + Admin Auth revocation + GDPR Export', () => {
  test('validateSamlStructuralIntegrity rejects XSW multi-assertion, multi-issuer, multi-NameID, and DTD payloads', () => {
    const src = read('functions/saml.js');
    const from = src.indexOf('function extractAttr');
    const to = src.indexOf('exports.verifySAMLAssertion');
    const body = src.slice(from, to);
    const factory = new Function('crypto', 'functions', `${body}; return { validateSamlStructuralIntegrity };`);
    const { validateSamlStructuralIntegrity } = factory(crypto, { logger: { warn: () => {} } });

    expect(validateSamlStructuralIntegrity('<saml:Assertion ID="a1"><saml:Issuer>idp</saml:Issuer><saml:Subject><saml:NameID>a@b.com</saml:NameID></saml:Subject><ds:SignatureValue>abc</ds:SignatureValue></saml:Assertion>').ok).toBe(true);
    expect(validateSamlStructuralIntegrity('<!DOCTYPE foo><saml:Assertion><saml:Issuer>idp</saml:Issuer><ds:SignatureValue>abc</ds:SignatureValue></saml:Assertion>').ok).toBe(false);
    expect(validateSamlStructuralIntegrity('<saml:Response><saml:Assertion ID="a1"><saml:Issuer>idp</saml:Issuer><ds:SignatureValue>abc</ds:SignatureValue></saml:Assertion><saml:Assertion ID="a2"><saml:Issuer>evil</saml:Issuer></saml:Assertion></saml:Response>').ok).toBe(false);
    expect(validateSamlStructuralIntegrity('<saml:Assertion><saml:Issuer>idp</saml:Issuer><saml:Issuer>evil</saml:Issuer><ds:SignatureValue>abc</ds:SignatureValue></saml:Assertion>').ok).toBe(false);
    expect(validateSamlStructuralIntegrity('<saml:Assertion><saml:Issuer>idp</saml:Issuer><saml:NameID>a@b.com</saml:NameID><saml:NameID>admin@b.com</saml:NameID><ds:SignatureValue>abc</ds:SignatureValue></saml:Assertion>').ok).toBe(false);
  });

  test('verifySAMLAssertion checks allowedDomains and enforces transactional replay cache', () => {
    const src = read('functions/saml.js');
    expect(src).toMatch(/tenant\.allowedDomains/);
    expect(src).toMatch(/saml_replay_cache/);
    expect(src).toMatch(/SAML assertion replay detected/);
  });

  test('applyUserAdminAction syncs Firebase Auth disabled state and revokes refresh tokens', () => {
    const adminSrc = read('functions/admin.js');
    const fn = adminSrc.slice(adminSrc.indexOf('exports.applyUserAdminAction'), adminSrc.indexOf('exports.applyVerificationDecision'));
    expect(fn).toMatch(/admin\.auth\(\)\.updateUser\(userId,\s*\{\s*disabled:\s*true\s*\}\)/);
    expect(fn).toMatch(/admin\.auth\(\)\.revokeRefreshTokens\(userId\)/);
    expect(fn).toMatch(/admin\.auth\(\)\.updateUser\(userId,\s*\{\s*disabled:\s*false\s*\}\)/);
  });

  test('exportUserData collects comments by both userId and authorId', () => {
    const exportSrc = read('functions/userExport.js');
    expect(exportSrc).toMatch(/collectWhere\(db,\s*'comments',\s*'userId',\s*uid,\s*lim\)/);
    expect(exportSrc).toMatch(/collectWhere\(db,\s*'comments',\s*'authorId',\s*uid,\s*lim\)/);
  });
});

describe('Cloud Functions authorization, financial, and URL validation hardening', () => {
  test('monetization recordAdImpression and trackAffiliateConversion verify existence, prevent self-inflation, and deduplicate transactionally', () => {
    const monSrc = read('functions/monetization.js');
    const adImp = monSrc.slice(monSrc.indexOf('exports.recordAdImpression'), monSrc.indexOf('exports.reportAd'));
    expect(adImp).toMatch(/collection\('ad_campaigns'\)\.doc\(cleanAdId\)/);
    expect(adImp).toMatch(/skippedSelfImpression:\s*true/);
    expect(adImp).toMatch(/createFirestoreTransaction/);

    const aff = monSrc.slice(monSrc.indexOf('exports.trackAffiliateConversion'));
    expect(aff).toMatch(/linkData\.creatorId === uid/);
    expect(aff).toMatch(/collection\('affiliate_events'\)\.doc\(eventDocId\)/);
    expect(aff).toMatch(/createFirestoreTransaction/);
  });

  test('advertising converts deposit currency to USD minor cents and locks advertiser status transitions', () => {
    const adSrc = read('functions/advertising.js');
    expect(adSrc).toMatch(/convertMinorAmountToUsdCents\(amountCents,\s*effectiveCurrency\)/);
    expect(adSrc).toMatch(/ADVERTISER_MUTABLE_CAMPAIGN_STATUSES/);
    expect(adSrc).toMatch(/campaign\.status === 'rejected' \|\| campaign\.reviewStatus !== 'approved'/);
  });

  test('video.js gates shareVideo, payPerView, createRemix, and checks live stream ownership before disabling Mux stream', () => {
    const videoSrc = read('functions/video.js');
    const shareFn = videoSrc.slice(videoSrc.indexOf('exports.shareVideo'), videoSrc.indexOf('exports.toggleVideoSave'));
    expect(shareFn).toMatch(/evaluateSparkAccessForViewer\(resolved,\s*uid\)/);

    const ppvFn = videoSrc.slice(videoSrc.indexOf('exports.payPerView'), videoSrc.indexOf('exports.sendTip'));
    expect(ppvFn).toMatch(/evaluateSparkAccessForViewer\(resolved,\s*uid,\s*\{\s*checkPurchase:\s*false\s*\}\)/);

    const remixFn = videoSrc.slice(videoSrc.indexOf('async function createRemix'), videoSrc.indexOf('exports.createDuet'));
    expect(remixFn).toMatch(/evaluateSparkAccessForViewer\(original,\s*userId\)/);

    const stopFn = videoSrc.slice(videoSrc.indexOf('exports.stopLiveStream'), videoSrc.indexOf('exports.getVideoRecommendations'));
    expect(stopFn.indexOf('checkIsAdmin(uid)')).toBeLessThan(stopFn.indexOf('Video.LiveStreams.disable(liveStreamId)'));
    expect(stopFn).toMatch(/Only the stream owner can stop this live stream/);
  });

  test('communities.js blocks defaultRole escalation, banned requestToJoin, and non-member ban counter decrement', () => {
    const comSrc = read('functions/communities.js');
    expect(comSrc).toMatch(/\['member',\s*'contributor'\]\.includes\(u\.settings\.defaultRole\)/);
    expect(comSrc).toMatch(/exports\.requestToJoin[\s\S]*bannedUsers\?\.includes\(uid\)/);
    expect(comSrc).toMatch(/wasMemberOnBan = Boolean\(community\.members\?\.\[targetUserId\]\)/);
  });

  test('collaboration.js enforces party membership on createBrandPartnership and stories.js enforces http/https URLs in publishVibe', () => {
    const colSrc = read('functions/collaboration.js');
    expect(colSrc).toMatch(/targetCreatorId !== uid && targetBrandId !== uid/);

    const stSrc = read('functions/stories.js');
    expect(stSrc).toMatch(/requireSafeHttpUrl/);
    expect(stSrc).toMatch(/must use http or https/);
  });
});

describe('Client URL & DOM XSS defenses', () => {
  test('sanitizeExternalUrl rejects javascript:, data:, and vbscript: payloads while accepting https URLs', () => {
    expect(sanitizeExternalUrl('javascript:alert(document.domain)')).toBeNull();
    expect(sanitizeExternalUrl('JaVaScRiPt:alert(1)')).toBeNull();
    expect(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeExternalUrl('vbscript:msgbox(1)')).toBeNull();
    expect(sanitizeExternalUrl('https://arvdoul.com/profile?a=1')).toBe('https://arvdoul.com/profile?a=1');
  });

  test('LinkCard, AdminVerificationScreen, VibeRenderer, MarketplaceScreen, ComposerPanels use sanitizeExternalUrl and main.jsx uses safe DOM APIs', () => {
    for (const rel of [
      'src/screens/PostCard/LinkCard.jsx',
      'src/screens/Admin/AdminVerificationScreen.jsx',
      'src/components/vibes/VibeRenderer.jsx',
      'src/screens/Marketplace/MarketplaceScreen.jsx',
      'src/screens/CreatePost/ComposerPanels.jsx',
    ]) {
      expect(read(rel)).toMatch(/sanitizeExternalUrl/);
    }
    const mainSrc = read('src/main.jsx');
    expect(mainSrc).not.toMatch(/rootElement\.innerHTML\s*=/);
    expect(mainSrc).toMatch(/textContent\s*=\s*error\?\.message/);
  });
});
