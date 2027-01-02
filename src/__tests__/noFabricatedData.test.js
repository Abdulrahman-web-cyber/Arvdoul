/**
 * src/__tests__/videoData.test.js
 * Guards the mock-data removals:
 *   - videoData.js must NOT contain fabricated users/videos
 *   - it still exports the real VIRTUAL_GIFTS catalog
 *   - videoService must NOT reference INITIAL_VIDEOS (honest empty feed)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { XP_RULES, NEW_USER_DEFAULTS } from '../shared/levelConfig.cjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');

describe('CreatorPayoutScreen - real ledger-derived figures only', () => {
  const src = fs.readFileSync(path.join(root, 'src/screens/CreatorPayoutScreen.jsx'), 'utf8');
  test('earnings breakdown is summed from the coin ledger, not a fixed ratio', () => {
    // `(balance * 0.7)` / `(balance * 0.3)` fabricated a gifts/ad split that no
    // server ever produced.
    expect(src).not.toMatch(/balance\s*\*\s*0\.[0-9]/);
    expect(src).toContain('getCoinEarningHistory');
    expect(src).toContain('sumCredits');
  });
  test('lifetime withdrawn is computed, not a hardcoded $0.00', () => {
    expect(src).not.toMatch(/>\$0\.00</);
    expect(src).toContain('ledgerSummary?.totalPaidCents');
  });
});

describe('videoData - no fabricated content', () => {
  test('contains no fabricated users (Zaid/Elena/Marcus...) or Unsplash stock', () => {
    const src = fs.readFileSync(path.join(root, 'src/data/videoData.js'), 'utf8');
    // Only the documentary header may mention INITIAL_VIDEOS - never data
    const dataOnly = src.slice(src.indexOf('export const'));
    expect(dataOnly).not.toContain('INITIAL_VIDEOS');
    expect(dataOnly).not.toContain('https://images.unsplash.com');
    expect(src).not.toContain('zaid_dev');
    expect(src).not.toContain('elena_ui');
  });

  test('still exports the real VIRTUAL_GIFTS catalog', () => {
    const src = fs.readFileSync(path.join(root, 'src/data/videoData.js'), 'utf8');
    expect(src).toContain('export const VIRTUAL_GIFTS');
  });
});

describe('videoService - no mock feed fallback', () => {
  test('never references INITIAL_VIDEOS', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/videoService.js'), 'utf8');
    expect(src).not.toContain('INITIAL_VIDEOS');
  });
});

describe('CommentsDrawer - real commentService wiring', () => {
  test('does not write to the denied posts/{id}/comments subcollection', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/CommentsDrawer.jsx'), 'utf8');
    expect(src).not.toContain('collection(db, "posts", postId, "comments")');
    expect(src).toContain('commentService');
  });
});

describe('firestoreService - no fabricated cross-platform publish', () => {
  test('publishToPlatform does not simulate a success or invent URLs', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/firestoreService.js'), 'utf8');
    // It once slept 600ms and returned `https://<platform>.com/arvdoul_post_<id>`
    // URLs as if the post had been shared to real platforms.
    expect(src).not.toContain('Simulating cross-platform publication');
    expect(src).not.toContain('arvdoul_post_');
    // The selection UI collected a value nothing consumed (a dead prop).
    const createPost = [
      fs.readFileSync(path.join(root, 'src/screens/CreatePost.jsx'), 'utf8'),
      fs.readFileSync(path.join(root, 'src/screens/CreatePost/ComposerPanels.jsx'), 'utf8'),
      fs.readFileSync(path.join(root, 'src/screens/CreatePost/createPostReducer.js'), 'utf8'),
    ].join('\n');
    expect(createPost).not.toContain('CROSS_PLATFORMS');
    expect(createPost).not.toContain('TOGGLE_CROSS_PLATFORM');
    expect(createPost).not.toContain('CrossPlatformPanel');
  });
});

describe('VideoEditor - no demo project / fake stock catalog', () => {
  test('constants.js contains no demo project, sample layers, or stock media with fabricated metadata', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/VideoEditor/constants.js'), 'utf8');
    expect(src).not.toContain('SAMPLE_PROJECT_MEDIA');
    expect(src).not.toContain('INITIAL_LAYERS');
    expect(src).not.toContain('https://images.unsplash.com');
    expect(src).not.toContain('commondatastorage.googleapis.com/gtv-videos-bucket');
    // Stock catalogs exist but are honestly EMPTY (no licensed provider wired yet)
    expect(src).toContain('export const STOCK_VIDEOS = [];');
    expect(src).toContain('export const STOCK_AUDIO = [];');
  });

  test('VideoEditorScreen never sets fake Unsplash clip thumbnails', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/VideoEditor/VideoEditorScreen.jsx'), 'utf8');
    expect(src).not.toContain('https://images.unsplash.com');
    expect(src).toContain('captureVideoFrame'); // real frame extraction
    expect(src).toContain('analyzeAudioWaveform'); // real waveform analysis
    expect(src).not.toContain('Math.floor(Math.random() * 80) + 20'); // fake waveform
    expect(src).toContain("useState('Untitled Project')");
  });
});

describe('pollService - honest creator identity & timing', () => {
  test('never fabricates creator identity, avatars, durations, or starting pools', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/pollService.js'), 'utf8');
    expect(src).not.toContain('usr-creator');
    expect(src).not.toContain("'Arvdoul Creator'");
    expect(src).not.toContain("'@creator'");
    expect(src).not.toContain('https://images.unsplash.com');
    expect(src).not.toContain("'7 days left'");
    expect(src).not.toContain('isPredictionMarket ? 5000 : 0');
    expect(src).toContain('endsAt'); // real computed timestamp
  });
});

describe('collaborationService - no sample projects', () => {
  test('getStats contains no fabricated sample project or avatar service URLs', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/collaborationService.js'), 'utf8');
    expect(src).not.toContain('proj-sample-1');
    expect(src).not.toContain('https://i.pravatar.cc');
    expect(src).not.toContain('https://images.unsplash.com');
    expect(src).not.toContain("name: 'Arvdoul Launch Reel'");
    expect(src).toContain("where('ownerId', '==', userId)"); // real Firestore query
  });

  test('project roster size is a real denormalized count, never a fabricated 0/empty array', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/collaborationService.js'), 'utf8');
    // The project document has no `members` number or `team` array — members
    // live in the `team` subcollection. Reading those fields produced a
    // permanent `0` and a dead avatar row (N162).
    expect(src).not.toMatch(/members:\s*typeof/);
    expect(src).not.toMatch(/team:\s*Array\.isArray\(data\.team\)/);
    expect(src).toContain("typeof data.memberCount === 'number'");
  });

  test('the server keeps the denormalized memberCount in step with the team roster', () => {
    const fn = fs.readFileSync(path.join(root, 'functions/collaboration.js'), 'utf8');
    expect(fn).toContain('memberCount: 1'); // seeded when the owner is added
    expect(fn).toContain('memberCount: FieldValue.increment(1)');
    expect(fn).toContain('memberCount: FieldValue.increment(-1)');
  });

  test('the collaboration UI wires create + team management (no dead controls)', () => {
    const dashboard = fs.readFileSync(
      path.join(root, 'src/screens/Collaboration/ProjectDashboardScreen.jsx'), 'utf8');
    const detail = fs.readFileSync(
      path.join(root, 'src/screens/Collaboration/ProjectDetailScreen.jsx'), 'utf8');
    // The primary "New Project" action must reach the real create callable.
    expect(dashboard).toContain('collaborationService.createProject');
    // Team management must be reachable — these callables have no other caller.
    expect(detail).toContain('collaborationService.createInvite');
    expect(detail).toContain('collaborationService.updateMemberRole');
    expect(detail).toContain('collaborationService.removeTeamMember');
  });

  test('EventCard reads the real attendee counter, not the never-written stats.going', () => {
    const src = fs.readFileSync(
      path.join(root, 'src/screens/PostCard/EventCard.jsx'), 'utf8');
    // The real counter (functions/events.js) is stats.attendeeCount.
    expect(src).toContain('stats?.attendeeCount');
    // The phantom fields must not reappear.
    expect(src).not.toContain('stats?.going');
    expect(src).not.toContain('previewAttendees');
    // The real cover field is coverImage; `banner` is never written.
    expect(src).toContain('event.coverImage');
  });

  test('EventCard renders no never-written event fields or never-passed props', () => {
    const src = fs.readFileSync(
      path.join(root, 'src/screens/PostCard/EventCard.jsx'), 'utf8');
    // None of these is written by any event writer (eventService/CreatePost) or
    // passed by any render site, so the branches reading them could never fire.
    for (const phantom of [
      'friendsGoing', 'coinReward', 'scarcity', 'attendanceVelocity',
      'matchScore', 'friendProximity', 'userAffinity', 'distanceKm',
      'gravityLevel', 'getGravityLevel', 'stats?.interested',
    ]) {
      expect(src).not.toContain(phantom);
    }
  });

  test('LinkCard renders no fabricated safety verdict, view count or dead tip control', () => {
    const src = fs.readFileSync(
      path.join(root, 'src/screens/PostCard/LinkCard.jsx'), 'utf8');
    // The card has no metadata/safety/classify backend (PostCard passes only
    // link/tokens/onAnalytics/postId), so it must not invent any of these.
    for (const phantom of [
      'Trusted domain', 'Potentially unsafe', 'Unverified',
      'domainScore', 'aiSummary', 'aiConfidence', 'safetyWarning',
      'engagement.views', 'handleTip', 'showCoinMenu', 'Saved to bookmarks',
      'link_impression',
    ]) {
      expect(src).not.toContain(phantom);
    }
    // It renders only the publisher-supplied Open Graph fields.
    expect(src).toContain('link.title');
    expect(src).toContain('link.description');
    expect(src).toContain('link.image');
  });

  test('eventService.getEventStats never fabricates a feedbackScore 0 or a 100% attendance', () => {
    const src = fs.readFileSync(
      path.join(root, 'src/services/eventService.js'), 'utf8');
    expect(src).not.toContain('event.stats?.feedbackScore || 0');
    expect(src).toContain('unknownNumber(event.stats?.feedbackScore)');
    // A capacity-less event has no percentage; it must not claim 100%.
    expect(src).not.toMatch(/attendeePercentage:[\s\S]{0,120}: 100/);
  });

  test('ImageCard never claims a save or a report it did not perform', () => {
    const src = fs.readFileSync(
      path.join(root, 'src/screens/PostCard/ImageCard.jsx'), 'utf8');
    // The fallbacks used to toast a fake success when no handler was wired.
    expect(src).not.toContain("toast.success('Saved to bookmarks')");
    expect(src).not.toContain("toast.info('Report submitted')");
    expect(src).toContain('Saving is unavailable here');
    expect(src).toContain('Reporting is unavailable here');
  });

  test('VideoCard only advertises a swipe gesture it has a handler for', () => {
    const src = fs.readFileSync(
      path.join(root, 'src/screens/PostCard/VideoCard.jsx'), 'utf8');
    // PostCard passes no onShare/onOpenDetails/onNext/onPrev, so the hints must
    // be gated on the handler existing rather than firing an empty action.
    expect(src).toContain('const horizontalHandler = dx > 0 ? onShare : onOpenDetails;');
    expect(src).toContain('const verticalHandler = dy < 0 ? onNext : onPrev;');
    expect(src).not.toMatch(/setGestureHint\(dx > 0 \? 'share' : 'details'\);\s*setTimeout\(\(\) => setGestureHint\(null\), 800\);\s*if \(dx > 0\) \{ onShare\?\.\(\);/);
  });

  test('VideoCard only shows the quality picker when a quality ladder exists', () => {
    const src = fs.readFileSync(
      path.join(root, 'src/screens/PostCard/VideoCard.jsx'), 'utf8');
    // PostCard passes no `qualities`, so an always-on Settings button opened an
    // empty menu; the picker must be gated on `qualities.length > 0`.
    expect(src).toContain('{qualities.length > 0 && (');
    // The unused `index` prop is gone.
    expect(src).not.toMatch(/\n\s*index = 0,/);
  });
});

describe('videoUtils - no fake thumbnail service', () => {
  test('generateThumbnail never returns picsum placeholder URLs', () => {
    const src = fs.readFileSync(path.join(root, 'src/utils/videoUtils.js'), 'utf8');
    expect(src).not.toContain('picsum.photos');
  });
});

describe('CSP headers - no placeholder image hosts', () => {
  test('the shipped CSP does not permit unsplash/picsum', () => {
    // The enforced policy is the meta tag in index.html (that CSP builder was dead
    // code that was never applied, so asserting against it proved nothing).
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const cspMatch = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/);
    expect(cspMatch).toBeTruthy();
    expect(cspMatch[1]).not.toContain('images.unsplash.com');
    expect(cspMatch[1]).not.toContain('picsum.photos');
  });
});

describe('ThumbnailDesigner - no stock photo sample', () => {
  test('default canvas is a local branded gradient, not an Unsplash photo', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/ThumbnailDesigner/ThumbnailDesignerScreen.jsx'), 'utf8');
    expect(src).not.toContain('https://images.unsplash.com');
    expect(src).toContain('data:image/svg+xml'); // self-contained studio canvas
    // No demo composition: the initial layers must be the honest empty canvas
    // (image base + background only — no pre-made text/sticker layers).
    const initial = src.slice(src.indexOf('const INITIAL_LAYERS'), src.indexOf('export default function'));
    expect(initial).not.toContain("type: 'text'");
    expect(initial).not.toContain("type: 'sticker'");
    expect(initial).not.toContain("type: 'gradient'");
  });
});

describe('Service worker - never caches dev/unversioned modules', () => {
  test('sw.js only caches versioned static assets; dev URLs pass through', () => {
    const sw = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
    expect(sw).toContain("pathname.startsWith('/assets/')"); // versioned bundles only
    expect(sw).toContain("pathname.startsWith('/src/')"); // dev modules excluded
    expect(sw).toContain("pathname.startsWith('/@vite')");
    expect(sw).toMatch(/const CACHE_NAME = 'arvdoul-v\d+'/);
  });

  test('main.jsx registers the SW only in production and self-heals dev', () => {
    const main = fs.readFileSync(path.join(root, 'src/main.jsx'), 'utf8');
    expect(main).toContain('import.meta.env.PROD');
    expect(main).toContain("navigator.serviceWorker.register('/sw.js')");
    expect(main).toContain('getRegistrations()'); // dev unregister
  });

  test('index.html no longer registers the SW unconditionally', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    expect(html).not.toContain("navigator.serviceWorker.register('/sw.js')");
  });
});

describe('AI Studio - no fabricated AI output', () => {
  test('aiStudioService contains no template fallbacks or invented metrics', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/aiStudioService.js'), 'utf8');
    expect(src).not.toContain('local-fallback-template');
    expect(src).not.toContain('VIRAL_HOOK_TEMPLATES');
    expect(src).not.toContain('SAMPLE_SCRIPTS');
    expect(src).not.toContain('6:30 PM - 8:45 PM');
  });

  test('AIStudioScreen shows an honest unavailable banner instead of fake content', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/AIStudio/AIStudioScreen.jsx'), 'utf8');
    expect(src).toContain('AI gateway unavailable');
    expect(src).toContain('VITE_AI_GATEWAY_URL');
    expect(src).not.toContain('local-fallback-template');
  });
});

describe('ConflictResolutionScreen - real queued operations only', () => {
  test('no fabricated demo conflict and no hardcoded fake captions', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/ConflictResolutionScreen.jsx'), 'utf8');
    expect(src).not.toContain('conflict_post_101');
    expect(src).not.toContain("'Loving the new Arvdoul update!'");
    expect(src).toContain('offlineQueue.getPending()');
  });

  test('OfflineQueue exposes real getPending/remove for the conflict UI', () => {
    const src = fs.readFileSync(path.join(root, 'src/utils/OfflineQueue.js'), 'utf8');
    expect(src).toContain('async getPending(');
    expect(src).toContain('async remove(id)');
    // `createdAt` is an ISO string, so a `(b.createdAt - a.createdAt)`
    // comparator is NaN (a no-op) and "newest first" never held.
    expect(src).toContain('new Date(b.createdAt || 0) - new Date(a.createdAt || 0)');
  });
});

describe('NotificationsScreen - real timestamps, no invented copy', () => {
  test('never stamps every notification with a fabricated "Just now"', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/NotificationsScreen.jsx'), 'utf8');
    expect(src).not.toContain("timestamp: 'Just now'");
    expect(src).not.toContain("'interacted with your content.'");
    expect(src).toContain('createdAt?.toDate'); // real timestamp mapping
  });
});

describe('DataUsageScreen - real storage, cache and GDPR export', () => {
  test('no fake USAGE_DATA, no setTimeout-only handlers', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/DataUsageScreen.jsx'), 'utf8');
    expect(src).not.toContain('USAGE_DATA');
    expect(src).not.toContain('await new Promise(resolve => setTimeout(resolve, 1500))');
    expect(src).not.toContain('You\'ll receive an email when ready');
    expect(src).toContain('navigator.storage?.estimate'); // REAL storage numbers
    expect(src).toContain('settingsService.clearApplicationCache'); // REAL cache clearing
    expect(src).toContain('FUNCTIONS.EXPORT_USER_DATA'); // REAL GDPR Cloud Function
    const callables = fs.readFileSync(path.join(root, 'src/services/callableService.js'), 'utf8');
    expect(callables).toContain("EXPORT_USER_DATA: 'exportUserData'");
  });
});

describe('Marketplace - real coin ledger, honest listings', () => {
  test('service never fabricates buyer/creator identity, ratings or download URLs', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/marketplaceService.js'), 'utf8');
    expect(src).not.toContain('usr-buyer');
    expect(src).not.toContain('usr-creator');
    expect(src).not.toContain('Arvdoul Creator');
    expect(src).not.toContain('arvdoul.cloud/downloads');
    expect(src).not.toContain('rating: 5.0');
    expect(src).not.toContain('stock: 100');
    expect(src).toContain('FUNCTIONS.PURCHASE_MARKETPLACE_ITEM'); // server-authoritative purchase
    expect(src).toContain('creatorId: creator.uid'); // rules-compliant listing
  });

  test('screen never falls back to a fabricated 5000-coin balance', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/Marketplace/MarketplaceScreen.jsx'), 'utf8');
    expect(src).not.toContain('coins || 5000');
    expect(src).not.toContain('Physical order dispatched');
  });
});

describe('soundService - real uploads only', () => {
  test('no mixkit demo URL, no fabricated metadata, real file required', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/soundService.js'), 'utf8');
    expect(src).not.toContain('assets.mixkit.co');
    expect(src).not.toContain("'usr-creator'");
    expect(src).not.toContain('bpm: 120');
    expect(src).not.toContain("key: 'C Major'");
    expect(src).toContain('storageService.uploadFile'); // real Storage upload
    expect(src).toContain('decodeAudioData'); // real duration/waveform
  });
});

describe('Spaces & Live - no free-money tips/gifts', () => {
  test('spacesService.sendTip requires a sender and uses the real ledger', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/spacesService.js'), 'utf8');
    expect(src).toContain('creatorEarnings.sendTip(');
    expect(src).toContain('Sign in to send a tip');
    expect(src).not.toMatch(/updateDoc\([\s\S]{0,80}tipsTotalCoins/);
  });

  test('liveService delegates gifts/tips to the server callable (no client debit or write)', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/liveService.js'), 'utf8');
    const giftIdx = src.indexOf('async sendLiveGift');
    const tipIdx = src.indexOf('async sendLiveTip');
    expect(giftIdx).toBeGreaterThan(-1);
    expect(tipIdx).toBeGreaterThan(giftIdx);
    const giftBlock = src.slice(giftIdx, tipIdx);
    // The server callable moves value sender -> streamer in one transaction.
    // The old client path debited via spendCoins and then wrote a `live_gifts`
    // row that the rules deny — the coins were destroyed and the streamer was
    // never paid.
    expect(giftBlock).toContain('callFunction(FUNCTIONS.SEND_LIVE_GIFT');
    expect(giftBlock).not.toContain('spendCoins');
    expect(giftBlock).not.toContain('addDoc');
    const tipBlock = src.slice(tipIdx, src.indexOf('\n  async ', tipIdx + 1));
    expect(tipBlock).toContain('callFunction(FUNCTIONS.SEND_LIVE_TIP');
    expect(tipBlock).not.toContain('transferCoins(');
    expect(tipBlock).not.toContain('addDoc');
  });
});

describe('Badge system - real stats map', () => {
  test('rankingService.getUserBadges returns a map keyed by badge id with earned/progress', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/rankingService.js'), 'utf8');
    expect(src).toContain("result[id] = { earned: earned[id], progress: def.progress, target: def.target }");
    expect(src).toContain('followerCount'); // computed from real stats
    expect(src).toContain('first_like');
  });
});

describe('Payouts - honest account state', () => {
  test('getPayoutSettings never claims an active account when unconfigured', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/monetizationService.js'), 'utf8');
    // The server record uses `status: 'onboarding' | 'ready'`; the fallback must
    // report an honest `unconfigured` status, never a fabricated active account.
    expect(src).toContain("status: 'unconfigured'");
    expect(src).not.toContain("return { enabled: true, accountStatus: 'active', currency: 'USD' }");
    // It must unwrap the callable's `{ success, settings }` envelope; reading
    // `accountStatus` off the envelope silently missed every account.
    expect(src).toContain('data.settings ?? data');
  });

  test('CreatorPayoutScreen has no simulated Stripe timer', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/CreatorPayoutScreen.jsx'), 'utf8');
    expect(src).not.toContain("setTimeout(() => {");
    expect(src).toContain('createPayoutAccount');
  });
});

describe('Video save/report - real server paths', () => {
  test('VideoBottomSheet persists saves and submits reports for real', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/Videos/VideoBottomSheet.jsx'), 'utf8');
    expect(src).not.toContain("toast.success('Added to Watch Later')");
    expect(src).not.toContain("toast.success('Report submitted. Thank you!')");
    expect(src).toContain('saveVideo(');
    expect(src).toContain('reportVideo(');
  });

  test('videoService exposes save/unsave/getSavedVideos', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/videoService.js'), 'utf8');
    expect(src).toContain('async saveVideo(');
    expect(src).toContain('async unsaveVideo(');
    expect(src).toContain('async getSavedVideos(');
  });

  test('firestore.rules allow users/{uid}/saved_videos', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    expect(rules).toContain('match /users/{userId}/saved_videos/{videoId}');
  });
});

describe('Poll + marketplace rules compliance', () => {
  test('pollService writes top-level creatorId (rules require it)', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/pollService.js'), 'utf8');
    expect(src).toContain('creatorId: creator.uid');
  });

  test('marketplace purchase credits the seller cash earnings instead of burning the coins', () => {
    const src = fs.readFileSync(path.join(root, 'functions/monetization.js'), 'utf8');
    const start = src.indexOf('exports.purchaseMarketplaceItem');
    const body = src.slice(start, src.indexOf('exports.', start + 10));
    expect(body).toContain('creditCreatorEarnings(');
    expect(body).toContain("sourceType: 'marketplace_sale'");
    expect(body).toContain('sellerEarningsMinor: earning.creatorShareMinor');
    expect(body).not.toContain("'system:coin_supply', price");
    expect(body).not.toContain('increment(-price)');
  });
});

describe('Offline drain - notification reads are retried', () => {
  test('notificationsService retries queued reads through its own offline queue', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/notificationsService.js'), 'utf8');
    // markAsRead is queued on the notification-specific offline queue and
    // replayed by processAll -> _markReadViaCF. The general op-type drain lives
    // in src/offline/syncEngine.js (see offlineDrainIntegrity.test.js).
    expect(src).toContain("this.offlineQueue.add('markAsRead'");
    expect(src).toContain('_markReadViaCF');
    expect(src).toContain('async processAll()');
  });

  test('AppBootstrap delegates the offline drain to the canonical sync engine', () => {
    const src = fs.readFileSync(path.join(root, 'src/app/AppBootstrap.jsx'), 'utf8');
    expect(src).toMatch(/(?:from\s+|import\()['"]\.\.\/offline\/syncEngine\.js['"]/);
    expect(src).toContain('syncQueue(');
    // The old inline op-type switch was a divergent second drain that called
    // methods which do not exist; it must not come back.
    expect(src).not.toContain("case 'markAsRead':");
  });
});

describe('Video gift/follow/save - no local-only fakes', () => {
  test('VideoGiftModal transfers coins via the real ledger (no local-only deduction)', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/Videos/VideoGiftModal.jsx'), 'utf8');
    expect(src).not.toContain('?? 1250');
    expect(src).not.toContain('Math.max(0, userCoins - selectedGift.coins)');
    expect(src).toContain('creatorEarnings.sendTip(');
    expect(src).toContain('getBalance(');
  });

  test('VideoCard has no fabricated username fallback and follows for real', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/Videos/VideoCard.jsx'), 'utf8');
    expect(src).not.toContain("'abdulrahman'");
    expect(src).toContain('followUser(');
    expect(src).toContain('unfollowUser(');
  });

  test('VideoFeed persists saves server-side', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/Videos/VideoFeed.jsx'), 'utf8');
    expect(src).toContain('videoService.saveVideo(');
    expect(src).toContain('videoService.unsaveVideo(');
  });
});

describe('Video upload pipeline - server processing re-enabled', () => {
  test('videoService calls the moderation/watermark/fingerprint functions after upload', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/videoService.js'), 'utf8');
    expect(src).not.toContain('//     this.fns.processVideoEvent');
    expect(src).toContain("this.fns.processVideoEvent({ eventType: 'video.created', videoId })");
    expect(src).toContain('this.fns.moderateVideo({ videoId })');
    expect(src).toContain('this.fns.watermarkVideo({ videoId })');
  });

  test('functions/video.js processing endpoints are onCall (callable-compatible)', () => {
    const src = fs.readFileSync(path.join(root, 'functions/video.js'), 'utf8');
    expect(src).toContain('exports.watermarkVideo = onCall');
    expect(src).toContain('exports.moderateVideo = onCall');
    expect(src).toContain('exports.updateViralScore = onCall');
  });

  test('audio fingerprint is honest (never a fabricated hash of the id)', () => {
    const src = fs.readFileSync(path.join(root, 'functions/video.js'), 'utf8');
    expect(src).not.toContain('chromaprint stub');
    expect(src).toContain("audioFingerprintStatus: 'unavailable'");
  });
});

describe('Badge service - no phantom badge array', () => {
  test('rankingService badge map matches the screen contract', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/rankingService.js'), 'utf8');
    expect(src).toContain("result[id] = { earned: earned[id], progress: def.progress, target: def.target }");
    expect(src).not.toContain('snap.docs.forEach((doc) => {'); // old array path removed
  });
});

describe('Cloud functions - no fake email/IAP/video processing', () => {
  test('sendEmailNotification never fakes success', () => {
    const src = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    expect(src).not.toContain('Would send to');
    expect(src).not.toContain("return { success: true, mock: true }");
    expect(src).toContain("status: 'unconfigured'"); // honest when SendGrid missing
  });

  test('the fabricated IAP verifyPurchase faucet is gone', () => {
    const src = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    // verifyPurchase checked only that App Store / Play *config keys existed*
    // and then minted coins WITHOUT ever validating the receipt against Apple
    // or Google — a fabricated verification. It had no client caller and was
    // not in the FUNCTIONS registry. Coin purchases go through the real
    // Stripe-verified monetization.js purchaseCoins path.
    expect(src).not.toContain('exports.verifyPurchase');
    expect(src).not.toContain('Receipt required for purchase verification');
    // No generic coin-mint helper may remain in the entry point either.
    expect(src).not.toContain('async function _addCoins');
    expect(src).not.toContain("reason, 'iap'");
  });

  test('processVideo storage trigger never fabricates ready', () => {
    const src = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    expect(src).not.toContain('simulate processing');
    expect(src).not.toContain("setTimeout(resolve, 5000)");
    expect(src).toContain("transcodeStatus: hasMux ? 'mux_pipeline' : 'pending_upload_completion'");
  });

  test('notification-read trigger no longer mints coins', () => {
    const src = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    expect(src).not.toContain("coins: admin.firestore.FieldValue.increment(1)");
  });

  test('addCoins has no client coin faucet', () => {
    const src = fs.readFileSync(path.join(root, 'functions/monetization.js'), 'utf8');
    expect(src).toContain('Free coin rewards are disabled');
    expect(src).not.toContain('is not allowlisted for client addCoins');
    // Coins are purchased credits; no client reason may mint them.
    expect(src).toMatch(/exports\.addCoins[\s\S]{0,500}Free coin rewards are disabled/);
  });

  test('video processing endpoints are onCall', () => {
    const src = fs.readFileSync(path.join(root, 'functions/video.js'), 'utf8');
    expect(src).toContain('exports.watermarkVideo = onCall');
    expect(src).toContain('exports.moderateVideo = onCall');
  });
});

describe('Level gate - aligned with the real 15-level curve', () => {
  test('no hardcoded monetization gate literal (max level is 15)', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/Shared/QuickAccessPanel.jsx'), 'utf8');
    expect(src).not.toContain('Level 25');
    // The gate must come from the shared config, not a literal.
    expect(src).toContain('MONETIZATION_MIN_LEVEL = LEVEL_GATES.withdrawals');
  });
});

describe('appStore - identity mirror only, no duplicate economy', () => {
  test('appStore never re-introduces a parallel in-memory coin/notification ledger', () => {
    const src = fs.readFileSync(path.join(root, 'src/store/appStore.js'), 'utf8');
    // Compare code only — the explanatory comment names the removed keys.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    // A duplicate balance that no screen read could drift from the server
    // ledger; the coin truth is Firestore (monetizationService), notifications
    // are notificationsService, settings are ThemeContext/i18n.
    for (const dead of ['coins:', 'transactions:', 'addCoins', 'deductCoins', 'getCoinBalance', 'addNotification', 'notifications:', 'subscription:', 'soundEnabled', 'setTheme']) {
      expect(code).not.toContain(dead);
    }
    // The identity mirror it does own must remain.
    expect(src).toContain('setCurrentUser');
    expect(src).toContain('clearUserData');
  });

  test('userService has no fabricated coin-balance getter', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/userService.js'), 'utf8');
    // `getCoinBalance` returned `profile?.coins || 0`, presenting an absent
    // balance as a measured 0, and had no caller anywhere (dead). The real
    // balance reads go through `walletService` (which returns null when
    // unknown, rendered as "—").
    expect(src).not.toContain('getCoinBalance');
  });

  test('QuickAccessPanel never fabricates a 1250-coin balance', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/Shared/QuickAccessPanel.jsx'), 'utf8');
    // The balance header showed a fake 1250 when the real balance was unknown;
    // an unknown balance must render as unavailable, not as invented money.
    expect(src).not.toContain('?? 1250');
  });

  test('QuickAccessPanel renders unknown profile counts as unavailable, not zero', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/Shared/QuickAccessPanel.jsx'), 'utf8');
    // videoCount/savedCount/collectionCount/likeCount/commentCount are not
    // stored on users/{uid}; rendering `|| 0` claimed "none" for an unknown
    // value. They must pass through the honest formatter.
    expect(src).not.toContain('stats.videoCount || 0');
    expect(src).not.toContain('stats.savedCount || 0');
    expect(src).not.toContain('stats.collectionCount || 0');
    expect(src).not.toContain('stats.commentCount || 0');
    expect(src).toContain('formatCount(stats.videoCount)');
    expect(src).toContain('formatCount(stats.likeCount)');
  });

  test('QuickAccessPanel reuses the canonical achievement catalog, not a local copy', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/Shared/QuickAccessPanel.jsx'), 'utf8');
    // A hand-rolled achievements array here duplicated AchievementsScreen and
    // could disagree with the server-granted items. It must delegate to the
    // shared achievementService (ACHIEVEMENTS_CATALOG).
    expect(src).toContain('achievementService.enrichAchievements');
    expect(src).toContain('achievementService.getUserAchievements');
    expect(src).not.toContain('"First Post"');
    expect(src).not.toContain('"100 Followers"');
  });
});

describe('Poll wagers - no value sink without a settlement engine', () => {
  test('pollService.votePoll is server-authoritative (votePoll CF) and never writes the poll doc client-side', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/pollService.js'), 'utf8');
    expect(src).toContain('FUNCTIONS.VOTE_POLL'); // Cloud Function path
    expect(src).not.toContain('updateDoc(pollRef, updatePayload)'); // no direct poll writes
  });

  test('functions/polls.js refuses wagers instead of debiting a pool nothing settles', () => {
    const src = fs.readFileSync(path.join(root, 'functions/polls.js'), 'utf8');
    expect(src).toContain('exports.votePoll');
    expect(src).toContain('You have already voted on this poll');
    // The wager path must not debit the ledger or burn supply until a real
    // settlement engine (payout + refund + resolver) exists. A debit here is
    // a value sink: the coins are destroyed and the pool is never released.
    expect(src).toContain('there is no settlement engine');
    expect(src).not.toContain("reason: 'poll_wager'");
    expect(src).not.toContain('poolCoins: admin.firestore.FieldValue.increment(wager)');
  });

  test('PollsScreen and pollService render no wager surface', () => {
    const screen = fs.readFileSync(path.join(root, 'src/screens/Polls/PollsScreen.jsx'), 'utf8');
    expect(screen).not.toContain('isPredictionMarket');
    expect(screen).not.toContain('poolCoins');
    expect(screen).not.toContain('wagerCoins');
    expect(screen).not.toContain('payout will trigger');
    const svc = fs.readFileSync(path.join(root, 'src/services/pollService.js'), 'utf8');
    expect(svc).not.toContain('isPredictionMarket');
    expect(svc).not.toContain('poolCoins');
  });

  test('no unfunded coin faucet: poll voter rewards credit nobody', () => {
    // `votePostPoll` once minted `poll.rewardCoins` per first-time voter while
    // debiting no balance — a creator could set 1000/voter and mint unlimited
    // coins. The reward must stay gone until an escrow model exists.
    const fn = fs.readFileSync(path.join(root, 'functions/polls.js'), 'utf8');
    expect(fn).not.toContain("reason: 'poll_vote_reward'");
    expect(fn).not.toContain('rewardCoins: firstVote');
    const card = fs.readFileSync(path.join(root, 'src/screens/PostCard/PollCard.jsx'), 'utf8');
    expect(card).not.toContain('rewardAmount');
    expect(card).not.toContain('rewardCoins');
  });
});

describe('Engagement follow - wired to the real service', () => {
  test('reels follow goes through userService, never an undefined useAuth helper', () => {
    const reels = fs.readFileSync(path.join(root, 'src/screens/ReelsScreen.jsx'), 'utf8');
    expect(reels).not.toContain('addCoins, followUser } = useAuth');
    expect(reels).toContain('getUserService().followUser(user.uid');
  });
});

describe('Spaces - honest host identity', () => {
  test('createSpace requires a real host and never fabricates identity', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/spacesService.js'), 'utf8');
    expect(src).not.toContain("'usr-creator'");
    expect(src).not.toContain("'Arvdoul Creator'");
    expect(src).not.toContain('isVerified: true');
    expect(src).toContain('Sign in to start a space');
  });
});

describe('Admin - no fabricated stats', () => {
  test('dashboard has no fake trends or email-suffix admin authz', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/Admin/AdminDashboardScreen.jsx'), 'utf8');
    expect(src).not.toContain('@arvdoul.admin');
    expect(src).not.toContain('+12% this week');
    expect(src).not.toContain('+24% this month');
    expect(src).toContain('FUNCTIONS.ADMIN_REPORT_SUMMARY');
  });

  test('rules allow admin moderation of users and posts', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    expect(rules).toContain('allow update, delete: if isOwner(userId) || isAdmin();');
    expect(rules).toContain('|| isAdmin());');
    expect(rules).toContain('match /video_reports/{reportId}');
  });
});

describe('Shared rate limiter + admin secrets', () => {
  test('rateLimit.js exists and is required by money-path modules', () => {
    const rl = fs.readFileSync(path.join(root, 'functions/rateLimit.js'), 'utf8');
    expect(rl).toContain('module.exports = { checkRateLimit');
    expect(rl).toContain('RATE_LIMIT_EXCEEDED');
    const mon = fs.readFileSync(path.join(root, 'functions/monetization.js'), 'utf8');
    expect(mon).toContain("require('./rateLimit')");
    const notif = fs.readFileSync(path.join(root, 'functions/notifications.js'), 'utf8');
    expect(notif).toContain("require('./rateLimit')");
  });

  test('admin HTTPS endpoints fail closed (no hardcoded secrets)', () => {
    const mon = fs.readFileSync(path.join(root, 'functions/monetization.js'), 'utf8');
    const notif = fs.readFileSync(path.join(root, 'functions/notifications.js'), 'utf8');
    expect(mon).not.toContain("'super-secret-change-me'");
    expect(mon).toContain('fail-closed');
    // The only 'super-secret' mention left is the explanatory comment.
    expect(notif).toContain("// `|| 'super-secret'`");
  });

  test('sendNotification is spam-hardened', () => {
    const src = fs.readFileSync(path.join(root, 'functions/notifications.js'), 'utf8');
    expect(src).toContain("checkRateLimit(senderId, 'sendNotification'");
    expect(src).toContain('Too many notifications to this recipient');
    // Type allowlist: a client cannot mint a trusted system/financial notice.
    expect(src).toContain('CLIENT_SOCIAL_NOTIFICATION_TYPES');
    expect(src).toContain('CLIENT_SELF_NOTIFICATION_TYPES');
    expect(src).toContain('cannot be sent by a client');
  });

  test('callables got rate limits', () => {
    const user = fs.readFileSync(path.join(root, 'functions/user.js'), 'utf8');
    expect(user).toContain("'deleteUserData', 2, 3600000");
    expect(user).toContain("'getMutualFriends', 60, 60000");
    const polls = fs.readFileSync(path.join(root, 'functions/polls.js'), 'utf8');
    expect(polls).toContain("'votePoll', 30, 60000");
    const exp = fs.readFileSync(path.join(root, 'functions/userExport.js'), 'utf8');
    expect(exp).toContain("'exportUserData', 1, 300000");
  });
});

describe('Storage rules - upload paths enforced', () => {
  test('sounds/videos/thumbnails paths exist with size limits', () => {
    const rules = fs.readFileSync(path.join(root, 'storage.rules'), 'utf8');
    // `{fileName=**}` matches both `sounds/{uid}/s.mp3` and the zero-segment
    // `avatars/{uid}` form, so every client write path resolves to one rule.
    expect(rules).toContain('match /sounds/{userId}/{fileName=**}');
    expect(rules).toContain('contentType.matches(\'audio/.*\')');
    expect(rules).toContain('match /videos/{userId}/{fileName=**}');
    expect(rules).toContain('match /thumbnails/{userId}/{fileName=**}');
    expect(rules).toContain('25 * 1024 * 1024');
  });

  test('every client write namespace has an owner-scoped rule', () => {
    const rules = fs.readFileSync(path.join(root, 'storage.rules'), 'utf8');
    // These are the namespaces the client actually uploads to. A namespace
    // with no rule denies every upload (the N170 defect).
    for (const ns of [
      'avatars', 'posts', 'stories', 'messages',
      'communities', 'sounds', 'videos', 'thumbnails', 'comments',
      'events', 'group-photos', 'audio_exports', 'temp', 'users',
    ]) {
      expect(rules).toContain(`match /${ns}/`);
    }
  });

  test('dead upload namespaces are not reintroduced (N507)', () => {
    const rules = fs.readFileSync(path.join(root, 'storage.rules'), 'utf8');
    // `banners` (no cover photos by product policy, no writer/reader) and
    // `live` (streaming is signalling-only, no media upload) were dead,
    // world/any-signed-in-readable upload targets. Removing the rule means a
    // write to either namespace is denied by the catch-all. Do not re-add
    // without a real writer.
    expect(rules).not.toContain('match /banners/');
    expect(rules).not.toContain('match /live/');
  });
});

describe('firebase.json - global CDN caching', () => {
  test('hashed assets immutable + sw.js no-cache', () => {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'firebase.json'), 'utf8'));
    const headers = cfg.hosting.headers || [];
    const assets = headers.find((h) => h.source === '/assets/**');
    // Non-hashed assets may be replaced under the same URL, so they are not
    // immutable; only the content-hashed regex rule is.
    expect(assets.headers.find((x) => x.key === 'Cache-Control').value).toBe('public, max-age=86400');
    const hashedAssets = headers.find((h) => h.regex && h.regex.includes('/assets/'));
    expect(hashedAssets.headers.find((x) => x.key === 'Cache-Control').value).toContain('immutable');
    const sw = headers.find((h) => h.source === '/sw.js');
    expect(sw.headers.find((x) => x.key === 'Cache-Control').value).toContain('no-cache');
  });
});

describe('Ranking service - N+1 killed', () => {
  test('every board is one bounded read over its source collection', () => {
    // Boards used to read `rankings/creators/{category}` and then hydrate each row
    // with a per-user read. They now rank the `users` / `communities` documents
    // directly (the `rankings` collections have no writer and their dynamic
    // collection ids cannot be indexed), so one bounded query per page replaces
    // both the materialized read and the hydration fan-out.
    const src = fs.readFileSync(path.join(root, 'src/services/rankingService.js'), 'utf8');
    expect(src).not.toContain("const userSnap = await getDoc(userRef);");
    expect(src).not.toContain('_fetchUsersByIds');
    expect(src).not.toMatch(/collection\(\s*this\.firestore,\s*'rankings'/);
    expect(src).toContain('async _readRankedUsers(orderField, offset)');
    expect(src).toContain("collection(this.firestore, 'communities')");
  });
});

describe('Unbounded queries bounded', () => {
  test('soundService no longer scans the whole sounds collection', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/soundService.js'), 'utf8');
    expect(src).not.toContain('const allSounds = await getDocs(soundsCol);');
    expect(src).toContain('limit(200)');
    expect(src).toContain("getDoc(doc(firestore, 'sounds', id))");
  });

  test('collections items + blocks reads are bounded', () => {
    const cols = fs.readFileSync(path.join(root, 'src/services/collectionsService.js'), 'utf8');
    expect(cols).toContain('limit(pageSize)');
    // The block/mute reads moved onto the graph spine, which bounds every edge
    // list; the feed must delegate rather than query `blocks`/`mutes` itself,
    // and it must honour a MUTE as well as a block (muting was a dead control).
    const feed = fs.readFileSync(path.join(root, 'src/services/feedService.js'), 'utf8');
    expect(feed).toContain('getHiddenAuthorIds(userId)');
    expect(feed).not.toMatch(/collection\(\s*this\.firestore,\s*'(blocks|mutes)'/);
    const spine = fs.readFileSync(path.join(root, 'src/services/socialGraphService.js'), 'utf8');
    expect(spine).toContain('MAX_PAGE_SIZE');
    // The shared hidden-author reader unions all three safety edges (N223/N225).
    expect(spine).toContain("this._collectEdgesBounded(userId, 'blocked'");
    expect(spine).toContain("this._collectEdgesBounded(userId, 'blocked_by'");
    expect(spine).toContain("this._collectEdgesBounded(userId, 'muted'");
    expect(spine).toContain('this.listEdges(userId, kind');
  });

  test('the Sparks video feed hides blocked/blocked-by/muted authors (N224)', () => {
    // `videoService.getVideoFeed`'s direct `videos`/`posts` fallback query had no
    // moderation filter, so a blocked or muted creator's Sparks still surfaced.
    const video = fs.readFileSync(path.join(root, 'src/services/videoService.js'), 'utf8');
    expect(video).toContain('getHiddenAuthorIds(userId)');
    expect(video).toContain('this._getHiddenAuthors(safeUserId)');
  });

  test('comments hide authors blocked in either direction (N226)', () => {
    // `CommentsDrawer` filtered blocked commenters from the outgoing `blocked`
    // list only, so a user who blocked the viewer still had their comments
    // rendered to the viewer. It now uses the both-direction reader.
    const svc = fs.readFileSync(path.join(root, 'src/services/userService.js'), 'utf8');
    expect(svc).toContain('async getBlockedUserIds(userId)');
    expect(svc).toContain('getBlockedPairIds(userId)');
    const drawer = fs.readFileSync(path.join(root, 'src/screens/CommentsDrawer.jsx'), 'utf8');
    expect(drawer).toContain('getHiddenAuthorIds(currentUser.uid)');
    expect(drawer).not.toContain('getBlockedUsers(currentUser.uid)');
  });

  test('the video comments sheet hides blocked authors in both directions (N229)', () => {
    // `VideoComments` (used by ReelsScreen, VideoFeed and VideoDetailScreen)
    // rendered every comment with no block filter, so a blocked user's comments
    // showed on Sparks/Reels even though the post CommentsDrawer filtered them.
    const sheet = fs.readFileSync(path.join(root, 'src/components/Videos/VideoComments.jsx'), 'utf8');
    expect(sheet).toMatch(/userService\.getBlockedUserIds\(uid\)|getHiddenAuthorIds\(uid\)/);
    expect(sheet).toContain('comments.filter((c) => !blockedUserIds.has(c.user?.id))');
    // Replies are filtered too, not just top-level comments.
    expect(sheet).toContain('comment.replies || []).filter((r) => !blockedUserIds?.has(r.user?.id))');
  });

  test('the story/Vibe feed hides blocked/blocked-by/muted authors (N230)', () => {
    // The story fan-out writes a `users/{uid}/feeds/{storyId}` row for every
    // follower, and neither the read path nor the write fan-out consulted the
    // block graph, so a blocked/blocked-by/muted creator's Vibes still surfaced
    // in the viewer's strip. The read path now drops hidden `ownerId`s.
    const story = fs.readFileSync(path.join(root, 'src/services/storyService.js'), 'utf8');
    expect(story).toContain('getHiddenAuthorIds(userId)');
    expect(story).toContain('!hiddenAuthors.has(e.ownerId)');
    // Both the paginated read and the realtime subscription must filter.
    const matches = story.match(/filter\(e => !(?:hiddenAuthors|hiddenSet)\.has\(e\.ownerId\)\)/g) || [];
    expect(matches.length).toBe(2);
  });

  test('the live comment list hides blocked/blocked-by/muted authors (N232)', () => {
    // `liveService.getLiveComments` polled `live_comments` with no block filter,
    // so a blocked viewer-blocker's comments still appeared in the live chat.
    const live = fs.readFileSync(path.join(root, 'src/services/liveService.js'), 'utf8');
    expect(live).toContain('getHiddenAuthorIds(viewerId)');
    expect(live).toContain('.filter(c => !hiddenAuthors.has(c.userId))');
    // The viewer id must actually be passed in, or the filter is inert.
    const screen = fs.readFileSync(path.join(root, 'src/screens/LiveScreen.jsx'), 'utf8');
    expect(screen).toMatch(/getLiveComments\((?:watching\.id|streamId|watchStreamId), \{ limit: 50, viewerId: user\.uid \}\)/);
  });

  test('the PostCard inline comment preview hides blocked authors (N233)', () => {
    // `PostCard`'s `InlineComments` previewed the two latest comments with no
    // block filter, so a blocked user's comment surfaced under every post card.
    const card = fs.readFileSync(path.join(root, 'src/screens/PostCard.jsx'), 'utf8');
    expect(card).toContain('userService.getBlockedUserIds(uid)');
    expect(card).toContain('preview.filter((c) => !blockedUserIds.has(c.userId || c.user?.id))');
    // The viewer must be threaded in, or the filter never runs.
    expect(card).toContain('currentUser={currentUser}');
  });

  test('community posts hide blocked/blocked-by/muted authors (N234)', () => {
    // `communityService.getCommunityPosts` queried the community feed with no
    // block filter, so a blocked member's posts still rendered in the community.
    const svc = fs.readFileSync(path.join(root, 'src/services/communityService.js'), 'utf8');
    expect(svc).toContain('getHiddenAuthorIds(viewerId)');
    expect(svc).toMatch(/\.filter\(\(?p\)? => !hiddenAuthors\.has\(p\.authorId \|\| p\.userId\)\)/);
    // The viewer id must actually be passed in, or the filter is inert.
    const screen = fs.readFileSync(path.join(root, 'src/screens/Community/CommunityDetailScreen.jsx'), 'utf8');
    expect(screen).toMatch(/getCommunityPosts(Page)?\(communityId, \{ viewerId: user\?\.uid/);
  });

  test('the event discovery feed hides blocked/blocked-by/muted organizers (N235)', () => {
    // `eventService.listEvents` queried the discovery feed with no block
    // filter, so a blocked organizer's event still appeared in Explore/Events.
    const svc = fs.readFileSync(path.join(root, 'src/services/eventService.js'), 'utf8');
    expect(svc).toContain('getHiddenAuthorIds(viewerId)');
    expect(svc).toContain('.filter(e => !hiddenAuthors.has(e.organizerId) || e.organizerId === viewerId)');
    // The viewer id must actually be passed in, or the filter is inert.
    const screen = fs.readFileSync(path.join(root, 'src/screens/Event/EventDiscoveryScreen.jsx'), 'utf8');
    expect(screen).toContain('viewerId: user?.uid');
  });

  test('event discovery paginates on the raw page size, not the block-filtered length (N243)', () => {
    // `listEvents` filtered hidden organizers out of the page and then derived
    // `hasMore` from the filtered length. A hidden organizer on a full page
    // shortened `events` below EVENTS_PER_PAGE and falsely reported the end of
    // the list, stranding every later page.
    const svc = fs.readFileSync(path.join(root, 'src/services/eventService.js'), 'utf8');
    // `rawDocs` is `querySnapshot.docs` before the block/organizer filter.
    expect(svc).toMatch(/const hasMore = (?:querySnapshot\.docs|rawDocs)\.length === EVENTS_PER_PAGE;/);
    expect(svc).not.toContain('const hasMore = events.length === EVENTS_PER_PAGE;');
  });

  test('poll and marketplace discovery hide blocked creators (N236)', () => {
    // `pollService.getPolls` and `marketplaceService.getProducts` listed their
    // collections with no block filter, so a blocked creator's polls/listings
    // still surfaced in the Polls and Marketplace discovery screens.
    const poll = fs.readFileSync(path.join(root, 'src/services/pollService.js'), 'utf8');
    expect(poll).toContain('getHiddenAuthorIds(viewerId)');
    expect(poll).toContain('if (hiddenAuthors.has(data.creatorId)) return;');
    const market = fs.readFileSync(path.join(root, 'src/services/marketplaceService.js'), 'utf8');
    expect(market).toContain('getHiddenAuthorIds(viewerId)');
    expect(market).toContain('if (hiddenAuthors.has(data.creatorId)) return;');
    // The viewer id must actually be passed in, or the filter is inert.
    const pollsScreen = fs.readFileSync(path.join(root, 'src/screens/Polls/PollsScreen.jsx'), 'utf8');
    expect(pollsScreen).toContain('getPolls(selectedCategory, user?.uid)');
    const marketScreen = fs.readFileSync(path.join(root, 'src/screens/Marketplace/MarketplaceScreen.jsx'), 'utf8');
    expect(marketScreen).toMatch(/getProducts(Page)?\(selectedCategory, user\?\.uid/);
  });

  test('sound catalog and live spaces hide blocked creators (N237)', () => {
    // `soundService.getTrendingSounds` and `spacesService.getActiveSpaces` listed
    // their collections with no block filter, so a blocked creator's sounds and a
    // blocked host's live space still surfaced in the Sounds / Spaces rails.
    const sound = fs.readFileSync(path.join(root, 'src/services/soundService.js'), 'utf8');
    expect(sound).toContain('getHiddenAuthorIds(viewerId)');
    expect(sound).toContain('if (hiddenAuthors.has(data.creatorId)) return;');
    const spaces = fs.readFileSync(path.join(root, 'src/services/spacesService.js'), 'utf8');
    expect(spaces).toContain('getHiddenAuthorIds(viewerId)');
    expect(spaces).toContain('if (hiddenAuthors.has(data.hostId)) return;');
    // The viewer id must actually be passed in, or the filter is inert.
    const soundsScreen = fs.readFileSync(path.join(root, 'src/screens/Sounds/SoundsScreen.jsx'), 'utf8');
    expect(soundsScreen).toContain('getTrendingSounds(selectedGenre, user?.uid)');
    const spacesScreen = fs.readFileSync(path.join(root, 'src/screens/Spaces/SpacesScreen.jsx'), 'utf8');
    expect(spacesScreen).toContain('getActiveSpaces(selectedCategory, user?.uid)');
  });

  test('the leaderboards expose no per-period control and only real metrics (N533)', () => {
    // A "Today / This week / This month / This year" selector sat above every
    // board while nothing computed a per-period aggregate — switching it changed
    // no result. The boards now rank all-time aggregates and the selector is gone.
    const cfg = fs.readFileSync(path.join(root, 'src/services/rankingService.js'), 'utf8');
    expect(cfg).not.toContain('TIME_RANGES');
    expect(cfg).toContain('export const RANKING_TIME_RANGE');
    // Every exposed board must map to a field the service orders by.
    expect(cfg).toContain("FOLLOWERS: { id: 'followers'");
    expect(cfg).toContain("POSTS: { id: 'posts'");
    expect(cfg).toContain("const orderField = category === 'posts' ? 'stats.postCount' : 'stats.memberCount';");
    const screen = fs.readFileSync(path.join(root, 'src/screens/Rankings/RankingsScreen.jsx'), 'utf8');
    expect(screen).not.toContain('TimeRangeSelector');
  });

  test('the leaderboards hide blocked/blocked-by/muted users (N239)', () => {
    // `RankingsScreen` lists ranked users with no block filter, so a blocked user
    // could still be ranked and shown.
    const svc = fs.readFileSync(path.join(root, 'src/services/rankingService.js'), 'utf8');
    expect(svc).toContain('const hidden = await this._getHiddenAuthors(viewerId)');
    expect(svc).toContain('this._isHidden(hidden, u.id, viewerId)');
    // The facade must forward the viewer id, or the screen's argument is dropped.
    expect(svc).toContain('getCreatorRankings: (c, t, o, v) => getRankingService().getCreatorRankings(c, t, o, v)');
    const screen = fs.readFileSync(path.join(root, 'src/screens/Rankings/RankingsScreen.jsx'), 'utf8');
    expect(screen).toContain('getCreatorRankings(activeCategory, RANKING_TIME_RANGE, offset, user?.uid)');
  });

  test('the feed block-cache invalidators target the key the writer uses (N238)', () => {
    // `_getHiddenAuthorsCached` writes `hidden_${userId}`; the invalidators
    // deleted `blocked_${userId}` / `block_${userId}`, so both were no-ops.
    const svc = fs.readFileSync(path.join(root, 'src/services/feedService.js'), 'utf8');
    expect(svc).toContain("this.blockCache.delete(`hidden_${userId}`)");
    expect(svc).not.toContain("this.blockCache.delete(`blocked_${userId}`)");
    expect(svc).not.toContain("this.blockCache.delete(`block_${userId}`)");
  });

  test('follower/following/friends lists hide blocked users (N240)', () => {
    // `listConnections`/`listMutualConnections` hydrated a masked profile for a
    // blocked/blocked-by/muted user, so the row (and the account) still appeared
    // in the viewer's own lists. Both now drop hidden ids — but the safety
    // management lists (blocked/muted/restricted) must stay intact.
    const svc = fs.readFileSync(path.join(root, 'src/services/socialGraphService.js'), 'utf8');
    expect(svc).toContain('const visibleIds = hidden ? ids.filter((id) => id !== viewerId && !hidden.has(id)) : ids;');
    expect(svc).toContain('const visibleIds = hidden ? mutualIds.filter((id) => id !== effectiveViewerId && !hidden.has(id)) : mutualIds;');
    expect(svc).toContain("const SAFETY_EDGE_KINDS = new Set(['blocked', 'blocked_by', 'muted', 'restricted']);");
    expect(svc).toContain('const hiddenPrefetch = viewerId && !isSafetyList');
    expect(svc).toContain('this.getHiddenAuthorIds(viewerId)');
  });

  test('the live discovery list hides blocked/blocked-by/muted hosts (N241)', () => {
    // `getActiveLiveStreams` listed every live stream with no block filter, so a
    // blocked/blocked-by/muted host's stream still surfaced in LiveScreen.
    const svc = fs.readFileSync(path.join(root, 'src/services/liveService.js'), 'utf8');
    expect(svc).toContain('const hidden = await this._getHiddenAuthors(options.viewerId);');
    expect(svc).toContain('streams = streams.filter((s) => !hidden.has(s.userId));');
    // The viewer id must actually be passed in, or the filter is inert.
    const screen = fs.readFileSync(path.join(root, 'src/screens/LiveScreen.jsx'), 'utf8');
    expect(screen).toContain('getActiveLiveStreams({ limit: 30, viewerId: user?.uid })');
  });

  test('the Sparks grid feed hides blocked/blocked-by/muted creators (N242)', () => {
    // `VideosScreen` called `getVideoFeed(null, …)`, so `safeUserId` became
    // `'anonymous_user'` and the hidden-author filter was inert — a blocked or
    // muted creator's Sparks still surfaced in the grid/list view.
    const screen = fs.readFileSync(path.join(root, 'src/screens/VideosScreen.jsx'), 'utf8');
    expect(screen).not.toContain('videoService.getVideoFeed(null, {');
    expect(screen).toContain('videoService.getVideoFeed(user?.uid ?? null, {');
    expect(screen).toContain("import { useAuth } from '../context/AuthContext';");
    expect(screen).toContain('const { user } = useAuth();');
  });
});

describe('searchService - honest trending hashtags, never fabricated counts', () => {
  test('the no-Algolia facet fallback derives counts from real posts', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/searchService.js'), 'utf8');
    // It once returned a hardcoded list of tags with invented counts
    // (`count: 120`, `count: 98`, ...) presented as "N posts" in TrendingSection.
    expect(src).not.toContain('fallbackTags');
    expect(src).not.toMatch(/count:\s*(120|98|85|64|52|47|39)\b/);
    expect(src).toContain('_hashtagFacetsFromPosts');
    expect(src).toContain('doc.data().hashtags');
  });
});

describe('UI/UX - a11y + states', () => {
  test('Escape handling is wired into key modals', () => {
    const hook = fs.readFileSync(path.join(root, 'src/hooks/useEscapeClose.js'), 'utf8');
    expect(hook).toContain("e.key !== 'Escape'");
    for (const f of ['src/screens/Spaces/SpacesScreen.jsx', 'src/screens/Marketplace/MarketplaceScreen.jsx',
                     'src/screens/Sounds/SoundsScreen.jsx', 'src/screens/LiveScreen.jsx']) {
      const src = fs.readFileSync(path.join(root, f), 'utf8');
      expect(src.includes('useEscapeClose') || src.includes('useDialogA11y')).toBe(true);
    }
  });

  test('global focus-visible + reduced-motion kill-switch in tailwind.css', () => {
    const css = fs.readFileSync(path.join(root, 'src/styles/tailwind.css'), 'utf8');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('prefers-reduced-motion: reduce');
  });

  test('icon-only buttons have aria-labels', () => {
    const rail = fs.readFileSync(path.join(root, 'src/components/Videos/VideoActionRail.jsx'), 'utf8');
    expect(rail).toContain('"Unlike video" : "Like video"');
    expect(rail).toContain('aria-label="Comment on video"');
    const topbar = fs.readFileSync(path.join(root, 'src/components/Videos/VideoTopBar.jsx'), 'utf8');
    expect(topbar).toContain('aria-pressed');
  });

  test('Marketplace buy has processing state', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/Marketplace/MarketplaceScreen.jsx'), 'utf8');
    expect(src).toContain('buyingId');
    expect(src).toContain("'Processing…'");
  });

  test('MessagingScreen shows a cold-only ConversationsSkeleton instead of blocking warm cache or inline animate-pulse', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/MessagingScreen.jsx'), 'utf8');
    expect(src).toContain('ConversationsSkeleton');
    expect(src).toContain('loadingConversations && filteredConversations.length === 0');
    const skeletonStart = src.indexOf('ConversationsSkeleton');
    const skeletonEnd = src.indexOf('function ', skeletonStart + 20);
    const skeletonBody = skeletonEnd > skeletonStart ? src.slice(skeletonStart, skeletonEnd) : src.slice(skeletonStart, skeletonStart + 2000);
    expect(skeletonBody).not.toContain('animate-pulse');
  });

  test('LiveScreen cleans up intervals on unmount while live', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/LiveScreen.jsx'), 'utf8');
    expect(src).toContain('myStreamRef.current && user?.uid');
    expect(src).toContain('endLiveStream(myStreamRef.current.id');
  });
});

describe('Messaging master-spec: security rules', () => {
  test('messages create requires senderId == uid(); receipts-only non-owner updates', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    expect(rules).toContain('request.resource.data.senderId == uid()');
    expect(rules).toContain("affectedKeys().hasOnly(['readBy', 'deliveredTo'])");
    expect(rules).toContain('isConvModerator() || isAdmin()');
  });

  test('supergroup monthly shards are covered by rules', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    // A wildcard cannot share a path segment with literal text:
    // `match /messages_{year}_{month}/{messageId}` made the entire ruleset
    // fail to compile (so `firebase deploy` rejected it and the old rules
    // stayed live). The subcollection is matched as a single wildcard and
    // validated by name instead.
    expect(rules).toMatch(/match\s+\/\{messageShardCollection\}\/\{messageId\}/);
    expect(rules).toContain("collection.matches('messages_[0-9]{4}_[0-9]{2}')");
  });

  test('last_messages writes are participant-scoped (no spoofing)', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    const block = rules.slice(rules.indexOf('match /last_messages'), rules.indexOf('match /last_messages') + 500);
    expect(block).toContain('uid() in');
  });

  test('unread counters are owner-scoped (rules exist — was default-deny dead)', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    expect(rules).toContain("match /unread_counters/{counterId}");
    expect(rules).toContain("counterId.matches('.*_' + uid())");
    expect(rules).toContain('match /user_unread_totals/{userId}');
  });

  test('group invites are admin-managed', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    // Top-level collection (the client reads/writes it at the root), with the
    // admin gate resolved from the invite's own conversationId. `isConvAdmin()`
    // is scoped to the `conversations/{id}` block and cannot be referenced here.
    const start = rules.indexOf('match /group_invites');
    const block = rules.slice(start, rules.indexOf('match /message_dedupe', start));
    expect(block).toContain("c.get('admins', [])");
    expect(block).toContain('request.resource.data.createdBy == uid()');
  });

  test('conversation updates cannot mutate roles/admins unless admin', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    expect(rules).toContain('request.resource.data.admins == resource.data.admins');
    expect(rules).toContain('request.resource.data.roles == resource.data.roles');
  });
});

describe('Messaging master-spec: backend behavior', () => {
  test('reactions moved to per-user subcollection (no message-doc rewrite)', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/messagesService.js'), 'utf8');
    expect(src).toContain("'reactions', userId");
    expect(src).toContain('collectionGroup(this.firestore, \'reactions\')');
    expect(src).not.toContain("transaction.update(msgRef, { reactions,");
  });

  test('offline queue keeps failed messages (no silent loss) + status listeners', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/messagesService.js'), 'utf8');
    expect(src).toContain('this.maxAttempts = 5');
    expect(src).toContain("status: 'failed'");
    expect(src).toContain('_emitStatus');
    expect(src).toContain('onStatus(cb)');
    expect(src).not.toContain('await this.removeFirst();');
  });

  test('typing indicator is throttled (2s) — spec §19', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/messagesService.js'), 'utf8');
    expect(src).toContain('lastTypingWriteAt');
    expect(src).toContain('now - last < 2000');
  });

  test('conversation-level read position used by ChatScreen (spec §17)', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/ChatScreen.jsx'), 'utf8');
    expect(src).toContain('markConversationAsRead(conversationId, uid)');
    expect(src).not.toContain('markMessageAsRead(m.id, conversationId, uid)');
  });

  test('unread counters increment server-side via triggers', () => {
    const src = fs.readFileSync(path.join(root, 'functions/messaging.js'), 'utf8');
    expect(src).toContain('exports.onMessageCreated');
    expect(src).toContain('exports.onShardedMessageCreated');
    // The fan-out bound comes from the shared limits module and equals the
    // group cap, so every legal group gets a badge (it used to be a bare 200
    // while the group cap claimed 250 and the invite cap was 50).
    expect(src).toContain("require('./messagingLimits.cjs')");
    expect(src).not.toMatch(/UNREAD_INCREMENT_MAX_PARTICIPANTS\s*=\s*\d+/);
  });
});

describe('Messaging master-spec: chat UX', () => {
  test('date separators, sender grouping, unread divider, jump-to-latest', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/ChatScreen.jsx'), 'utf8');
    expect(src).toContain("kind: 'date'");
    expect(src).toContain("kind: 'unread'");
    expect(src).toContain('groupStart');
    expect(src).toContain('New messages');
    expect(src).toContain('jump-to-latest');
    expect(src).toContain('newSinceScroll');
  });

  test('conversation details panel: pinned / media / search', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/ChatScreen.jsx'), 'utf8');
    expect(src).toContain('getPinnedMessages');
    expect(src).toContain('getConversationMedia');
    expect(src).toContain('searchMessagesAlgolia');
    expect(src).toContain('Conversation details');
  });

  test('MessageBubble supports grouping (isGroupStart)', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/messaging/MessageBubble.jsx'), 'utf8');
    expect(src).toContain('isGroupStart = true');
  });

  test('chat reconnects cleanly on online event', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/ChatScreen.jsx'), 'utf8');
    expect(src).toContain("window.addEventListener('online', goOnline)");
  });
});

describe('Vibes master-spec: server-enforced access (spec §6/26/28/60)', () => {
  test('stories read requires active lifecycle + visibility + no-block', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    const block = rules.slice(rules.indexOf('match /stories/{storyId}'), rules.indexOf('match /archived_stories'));
    expect(block).toContain("s.get('expiresAt', null) == null || s.get('expiresAt', request.time) > request.time"); // expiry server-enforced
    expect(block).toContain("s.get('moderationStatus', 'approved') != 'rejected'"); // moderation enforced
    expect(block).toContain("vis == 'followers'"); // audience enforced
    expect(block).toContain("ownerId == viewerId"); // private = owner only
    expect(block).toContain('documents/blocks/'); // blocking enforced
    expect(block).toContain('allow read: if isSignedIn()'); // never `allow read: if true`
  });

  test('reactions/comments respect allowReactions/allowComments + active state', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    expect(rules).toContain("vibeData().get('allowReactions', true) == true");
    expect(rules).toContain("vibeData().get('allowComments', true) == true");
  });

  test('create requires status published + moderation pending; archive is owner-only', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    expect(rules).toContain("request.resource.data.status == 'published'");
    expect(rules).toContain("request.resource.data.moderationStatus == 'pending'");
    expect(rules).toContain("allow read, update, delete: if isSignedIn() && resource.data.userId == uid();");
  });
});

describe('Vibes master-spec: lifecycle + client mirror (spec §4)', () => {
  test('createStory writes status published + processingState', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/storyService.js'), 'utf8');
    expect(src).toContain("status: 'published'");
    expect(src).toContain("processingState: 'done'");
  });

  test('_canViewStory mirrors expiry/status/block/private rules', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/storyService.js'), 'utf8');
    expect(src).toContain("story.status === 'expired'");
    // Expiry is mirrored through the single `_isStoryExpired` helper (shared by
    // `getUserStories`) instead of an inline toDate()/Date comparison.
    expect(src).toContain('this._isStoryExpired(story)');
    expect(src).toMatch(/\n {2}_isStoryExpired\(/);
    // Block check goes through the graph spine: a point read of an absent edge
    // is denied by the `resource.data` rule and would silently skip the check.
    expect(src).toContain("getSocialGraphService().getRelationship(viewerId, story.userId)");
    expect(src).toContain('edge.isBlocking || edge.isBlockedBy');
    expect(src).toContain("story.visibility === STORY_CONFIG.VISIBILITY.PRIVATE");
  });
});

describe('Vibes master-spec: one canonical viewer (spec §99)', () => {
  test('duplicate viewers are deleted and the feed no longer ships a shadow strip', () => {
    for (const dead of ['src/components/Stories/StoryViewer.jsx', 'src/components/Stories/StoryList.jsx',
                        'src/components/Stories/StoriesCarousel.jsx', 'src/components/Home/Stories.jsx',
                        'src/components/feed/VibeStrip.jsx']) {
      expect(fs.existsSync(path.join(root, dead))).toBe(false);
    }
  });

  test('StoriesScreen consumes deep-link state and clears it', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/StoriesScreen.jsx'), 'utf8');
    expect(src).toContain('location.state?.vibeUserId');
    expect(src).toContain('navigate(location.pathname, { replace: true, state: null })');
  });

  test('viewer has keyboard nav + unavailable state + aria labels', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/StoriesScreen.jsx'), 'utf8');
    expect(src).toContain("e.key === 'ArrowRight'");
    expect(src).toContain("e.key === 'Escape'");
    expect(src).toContain('Vibe unavailable');
    expect(src).toContain('aria-label="Close Vibes viewer"');
  });
});

describe('Vibes master-spec: cost control (spec §57/58)', () => {
  test('analytics are buffered and flushed to shards, never per-tap doc writes', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/storyService.js'), 'utf8');
    expect(src).toContain('_analyticsBuffer');
    expect(src).toContain('flushAnalyticsBuffer');
    expect(src).toContain("'analytics_shards'");
    expect(src).not.toContain("'stats.forwardTaps': increment(1)");
    expect(src).not.toContain("'stats.completions': increment(1)");
  });

  test('aggregator rolls up analytics shards into stats without wiping canonical callable counters', () => {
    const src = fs.readFileSync(path.join(root, 'functions/stories.js'), 'utf8');
    expect(src).toContain("doc.ref.collection('analytics_shards')");
    expect(src).toContain("finalCompletions = Math.max(completions, Number(existingStats.completions) || 0)");
    expect(src).toContain("'stats.completions': finalCompletions");
    expect(src).toContain("'stats.completionRate'");
  });

  test('story create seeds only counters a real writer maintains', () => {
    // `viewerCount` and `likes` had no writer (story reactions live in
    // `reaction_shards` -> `stats.reactions`; viewers are the owner-only
    // `viewers` list), so a seeded `0` advertised an unmeasured metric as a
    // measured zero. Only server-aggregated counters may be seeded.
    const src = fs.readFileSync(path.join(root, 'src/services/storyService.js'), 'utf8');
    expect(src).not.toMatch(/stats:\s*\{[^}]*viewerCount: 0/);
    expect(src).not.toMatch(/stats:\s*\{[^}]*\blikes: 0/);
  });
});

describe('Vibes scoring v2 (spec §37/38/39)', () => {
  test('feed scoring computes affinity (follow), remaining-time freshness, and per-creator diversity cap', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/storyService.js'), 'utf8');
    expect(src).toContain('followMap.set(cid, true)'); // relationship signal
    expect(src).toContain('const affinity = followMap.get(s.userId) ? 1 : 0.1;');
    expect(src).toContain('remainingFactor = 0.8 + 0.4 * fraction'); // freshness
    expect(src).toContain('MAX_STORIES_PER_CREATOR'); // diversity
    expect(src).toContain('const diverse = scored.filter(');
    expect(src).not.toContain('const score = recency * w.recency + engagement * w.engagement;'); // old no-affinity formula gone
  });
});

describe('Vibes analytics producers (spec §23/58)', () => {
  test('StoriesScreen reports completion and forward/back taps to the buffered service', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/StoriesScreen.jsx'), 'utf8');
    expect(src).toContain('reportStoryCompletion(currentItem.id)');
    expect(src).toContain("trackStoryAnalytics(currentItem.id, 'forward')");
    expect(src).toContain("trackStoryAnalytics(currentItem.id, 'back')");
  });
});

describe('Messaging saved messages (spec §33)', () => {
  test('rules: users/{uid}/saved_messages owner-scoped', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    expect(rules).toContain('match /users/{userId}/saved_messages/{messageId}');
  });

  test('service has save/unsave/isSaved/getSavedMessages with reference snapshots', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/messagesService.js'), 'utf8');
    expect(src).toContain('async saveMessage(conversationId, messageId, userId)');
    expect(src).toContain('async unsaveMessage(messageId, userId)');
    expect(src).toContain('async getSavedMessages(userId');
    expect(src).toContain("'users', userId, 'saved_messages'");
  });

  test('MessageBubble menu has Save/Unsave; ChatScreen wires it + Saved tab', () => {
    const bubble = fs.readFileSync(path.join(root, 'src/components/messaging/MessageBubble.jsx'), 'utf8');
    expect(bubble).toContain("{isSaved ? 'Unsave' : 'Save'}");
    const chat = fs.readFileSync(path.join(root, 'src/screens/ChatScreen.jsx'), 'utf8');
    expect(chat).toContain('toggleSaveMessage');
    expect(chat).toContain("id: 'saved', label: 'Saved'");
  });
});

describe('Message requests (spec §35)', () => {
  test('rules: create by sender, respond by recipient only', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    const start = rules.indexOf('match /message_requests');
    const block = rules.slice(start, start + 1200);
    expect(block).toContain('request.resource.data.senderId == uid()');
    expect(block).toContain('resource.data.recipientId == uid()');
  });

  test('service: send/get/respond + idempotent deterministic id; privacy-block sends a request', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/messagesService.js'), 'utf8');
    expect(src).toContain('async sendMessageRequest(recipientId, senderId)');
    expect(src).toContain('async getMessageRequests(userId');
    expect(src).toContain('async respondToMessageRequest(');
    expect(src).toContain("'message_requests', `${recipientId}_${senderId}`");
    expect(src).toContain("reqErr.code = 'messaging/request-sent'");
  });

  test('MessagingScreen shows an Accept/Decline requests section', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/MessagingScreen.jsx'), 'utf8');
    expect(src).toContain('getMessageRequests(');
    expect(src).toContain('Message requests (');
    expect(src).toContain('handleRequestResponse(req.id, true)');
  });

  test('message_requests composite index exists', () => {
    const idx = JSON.parse(fs.readFileSync(path.join(root, 'firestore.indexes.json'), 'utf8'));
    const ok = idx.indexes.some((i) => i.collectionGroup === 'message_requests' &&
      i.fields.some((f) => f.fieldPath === 'recipientId') && i.fields.some((f) => f.fieldPath === 'status'));
    expect(ok).toBe(true);
  });
});

describe('Chat pagination (spec §15)', () => {
  test('ChatScreen has load-older with scroll-position preservation', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/ChatScreen.jsx'), 'utf8');
    expect(src).toContain('loadOlderMessages');
    expect(src).toContain('Load earlier messages');
    expect(src).toContain('el.scrollTop = el.scrollHeight - prevHeight + el.scrollTop');
  });
});

describe('Vibes interactions are REAL (no toast-only fakes)', () => {
  test('StoriesScreen gift calls server-authoritative sendVibeGift (was toast-only free coins)', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/StoriesScreen.jsx'), 'utf8');
    expect(src).not.toContain("const monetization = getMonetizationService();\n    toast.success(`Sent 250");
    expect(src).toContain('sendVibeGift(');
    expect(src).toContain('VIRTUAL_GIFTS');
    expect(src).toContain("You cannot gift yourself");
  });

  test('StoriesScreen reply calls replyToStory (was toast-only)', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/StoriesScreen.jsx'), 'utf8');
    expect(src).toContain('replyToStory(currentItem.id, text)');
    expect(src).not.toContain("toast.success(`Reply sent to ${currentStory?.user?.name}`);\n    setReplyText('');");
  });

  test('StoriesScreen reaction calls reactToStory (was toast-only)', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/StoriesScreen.jsx'), 'utf8');
    expect(src).toContain('reactToStory(currentItem.id, emoji)');
  });

  test('reactToStory no longer writes story-doc stats (rules: creator-only updates)', () => {
    const svc = fs.readFileSync(path.join(root, 'src/services/storyService.js'), 'utf8');
    expect(svc).not.toContain("'stats.reactions.${oldReaction}'");
    expect(svc).not.toContain('transaction.update(storyRef, {');
  });

  test('replyToStory delegates atomically to replyToVibe and commentOnStory increments analytics shards', () => {
    const svc = fs.readFileSync(path.join(root, 'src/services/storyService.js'), 'utf8');
    expect(svc).toContain("callFunction(FUNCTIONS.REPLY_TO_VIBE");
    expect(svc).toContain("await this._incrementAnalyticsShard(storyId, 'comments', 1);");
  });

  test('aggregator rolls replies + comments into stats without clobbering replyToVibe totals', () => {
    const fn = fs.readFileSync(path.join(root, 'functions/stories.js'), 'utf8');
    expect(fn).toContain("replies += d.replies || 0;");
    expect(fn).toContain("finalReplies = Math.max(replies, Number(existingStats.replies) || 0)");
    expect(fn).toContain("'stats.replies': finalReplies");
  });

  test('shards are bounded counters writable by any signed-in user (aggregator owns doc stats)', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    const block = rules.slice(rules.indexOf('match /stories/{storyId}'), rules.indexOf('match /archived_stories'));
    expect(block).toContain('match /view_shards/{shardId}');
    expect(block).toContain('match /reaction_shards/{shardId}');
    // Any signed-in user may increment the shards, but only within the shard's
    // known counter keys — arbitrary writes into the aggregation collections
    // are refused.
    expect(block).toContain('allow write: if isSignedIn() &&');
    expect(block).toMatch(/view_shards[\s\S]*?hasOnly\(\['count', 'updatedAt'\]\)/);
    expect(block).toMatch(/analytics_shards[\s\S]*?hasOnly\(\[/);
    // story-doc updates remain creator-only and exclude the moderation fields
    expect(block).toContain('allow update: if isSignedIn() && request.auth.uid == resource.data.userId &&');
    expect(block).toContain('allow delete: if isSignedIn() && request.auth.uid == resource.data.userId;');
    expect(block).toMatch(/hasAny\(\[\s*'moderationStatus'/);
  });
});

describe('CreateStory honest offline state (spec §53)', () => {
  test('queued publish shows honest queued message, not "shared to followers"', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/CreateStory.jsx'), 'utf8');
    expect(src).toContain("'Publish queued — your Vibe will appear automatically when the connection recovers.'");
    expect(src).not.toContain("'Story shared to your followers! 🌟'");
    // Audience is now a real control: the payload sends the chosen visibility
    // (public/followers/private), never a hardcoded claim.
    expect(src).toMatch(/visibility:\s*audience/);
  });
});

describe('Account isolation (audit N002) - persisted identity cannot bleed accounts', () => {
  test('appStore never persists identity (no persist middleware at all)', () => {
    const src = fs.readFileSync(path.join(root, 'src/store/appStore.js'), 'utf8');
    // The mirror is memory-only; there is no persisted blob left that could
    // rehydrate account A's identity into account B's session.
    expect(src).not.toContain('persist(');
    expect(src).not.toContain('arvdoul-app-store');
  });

  test('getStoredUser refuses a cached user blob from a different session uid', () => {
    const src = fs.readFileSync(path.join(root, 'src/utils/security.js'), 'utf8');
    expect(src).toContain("localStorage.getItem('arvdoul_uid')");
    expect(src).toContain('parsed.uid !== sessionUid');
  });

  test('profile identity is bound to the live auth session', () => {
    const highlights = fs.readFileSync(path.join(root, 'src/screens/Profile/HighlightsScreen.jsx'), 'utf8');
    expect(highlights).toContain('const currentUser = authUser || (authUid && storeUser?.uid === authUid ? storeUser : null);');
    expect(highlights).not.toContain('const currentUser = storeUser || authUser;');

    const creatorDashboard = fs.readFileSync(path.join(root, 'src/screens/Profile/CreatorDashboardScreen.jsx'), 'utf8');
    expect(creatorDashboard).toContain('const currentUserId = authUser?.uid || null');
    expect(creatorDashboard).not.toContain('getStoredUid');
    expect(creatorDashboard).toContain('userProfile?.uid === currentUserId');
  });

  test('the delegating connections screens do not re-derive identity', () => {
    // Followers/Following/Friends only choose a tab; ConnectionsScreen itself
    // resolves the viewer from the live auth context, so passing a store-mirror
    // `currentUser` prop was dead and a N002 regression risk.
    for (const rel of [
      'src/screens/Profile/FollowersScreen.jsx',
      'src/screens/Profile/FollowingScreen.jsx',
      'src/screens/Profile/FriendsScreen.jsx',
    ]) {
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      expect(src).not.toContain('currentUser={');
      expect(src).not.toContain('storeUser');
    }
    const connections = fs.readFileSync(path.join(root, 'src/screens/Profile/ConnectionsScreen.jsx'), 'utf8');
    expect(connections).toContain('const currentUser = authUser || null');
    expect(connections).toContain('const currentUserId = authUser?.uid || null');
    expect(connections).not.toContain('getStoredUid');
    expect(connections).not.toContain('storeUser');
  });
});

describe('Auth - signup never grants fabricated coins/levels', () => {
  test('authService creates profiles without a hardcoded starting balance', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/authService.js'), 'utf8');
    expect(src).not.toContain('coins: 50');
    expect(src).not.toContain('coins: profile.coins || 50');
    expect(src).not.toContain('coins: profile?.coins || 50');
    expect(src).not.toContain('coins: profile.coins || 0');
  });
});

describe('Monetization - canonical level curve (no duplicated drift)', () => {
  test('monetizationService reads LEVELS from the shared levelConfig', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/monetizationService.js'), 'utf8');
    // The import must carry the canonical LEVELS table (aliased) plus the
    // shared helpers it actually uses; do not re-import symbols that are dead.
    expect(src).toMatch(
      /import \{ LEVELS as CANONICAL_LEVELS,[^}]*?GIFT_CATALOG,[^}]*?getLevelInfo[^}]*?\} from ['"]\.\.\/shared\/levelConfig\.cjs['"];/
    );
    expect(src).toContain('LEVELS: CANONICAL_LEVELS,');
    expect(src).not.toContain('{ level: 2, xpRequired: 100, coinReward: 10 },');
  });
});

describe('Wallet - real purchase + canonical economics', () => {
  test('WalletScreen wires the real PaymentModal contract and purchaseCoins', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/Economy/WalletScreen.jsx'), 'utf8');
    expect(src).toContain('monetizationService.purchaseCoins(paymentPkg.id, paymentMethodId, helpers, purchaseKey)');
    expect(src).toContain('onConfirm={confirmPurchase}');
    expect(src).not.toContain('onSuccess={() => {');
  });

  test('WalletScreen payout threshold derives from the shared cash-payout minimum', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/Economy/WalletScreen.jsx'), 'utf8');
    expect(src).toContain('MIN_CREATOR_PAYOUT_MINOR');
    expect(src).not.toContain('coinsToUsd(MIN_WITHDRAWAL_COINS)');
    expect(src).not.toContain('placeholder="Coins to withdraw (min 5,000)"');
  });
});

describe('Video service - no synthetic creator identity', () => {
  test('videoService never invents an author name/handle/title', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/videoService.js'), 'utf8');
    expect(src).not.toContain("'Arvdoul Creator'");
    expect(src).not.toContain("'ARVDOUL Video'");
    expect(src).not.toContain("username: item.authorUsername || 'creator'");
  });

  test('VideoCard no longer hardcodes a person name as the avatar alt', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/Videos/VideoCard.jsx'), 'utf8');
    expect(src).not.toContain("'Abdulrahman'");
  });
});

describe('Passport - no synthetic holder identity', () => {
  test('passportService reports an absent displayName as null', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/passportService.js'), 'utf8');
    expect(src).not.toContain("'Citizen of Arvdoul'");
    // The passport reads the projected profile, so the invariant is now pinned to
    // the projected variable — still no synthetic fallback for an absent name.
    expect(src).toContain('pickDisplayName([projected.displayName, projected.name], { fallback: null })');
  });
});

describe('PostCard / CommentsDrawer - live-session identity only', () => {
  test('no fabricated local_user identity is written from localStorage', () => {
    const card = fs.readFileSync(path.join(root, 'src/screens/PostCard.jsx'), 'utf8');
    expect(card).not.toContain("'local_user'");
    expect(card).toContain('const uid = currentUser?.uid || null;');

    const drawer = fs.readFileSync(path.join(root, 'src/screens/CommentsDrawer.jsx'), 'utf8');
    expect(drawer).not.toContain("displayName: 'You'");
    expect(drawer).toContain("toast.error('Please sign in to comment');");
  });
});

describe('VideoAnalytics RevenueTab - real payout wiring', () => {
  test('uses walletService for balances and monetizationService for payout settings', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/VideoAnalyticsScreen.jsx'), 'utf8');
    expect(src).toContain("import('../services/walletService.js')");
    expect(src).toContain("import('../services/monetizationService.js')");
    expect(src).toContain('walletService.getWalletOverview(user.uid)');
    expect(src).not.toContain('monSvc.getWalletOverview');
  });
});


describe('Profile level - no fabricated Level 1 / Citizen standing', () => {
  test('ProfileFeedGrid uses the canonical name/avatar helpers, not a Citizen stub', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/profile/ProfileFeedGrid.jsx'), 'utf8');
    // The feed fabricated an author name ('Citizen') and rendered the raw avatar
    // URL, bypassing the placeholder-rejection and fallback the read model owns.
    expect(src).not.toContain("|| 'Citizen'");
    expect(src).toContain('pickDisplayName([profile?.displayName, item.authorName]');
    expect(src).toContain('resolveAvatarUrl(');
  });

  test('ProfileHeroSection does not invent a level or rank when none is stored', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/profile/ProfileHeroSection.jsx'), 'utf8');
    expect(src).not.toMatch(/return \{ level: 1, title: 'Citizen'/);
    expect(src).not.toMatch(/\(\) => 'Citizen'/);
  });

  test('ProfilePublicScreen does not default a missing level to 1', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/Profile/ProfilePublicScreen.jsx'), 'utf8');
    expect(src).not.toContain('Number(profileData.level) || 1');
    expect(src).not.toContain('effectiveProfile.level || 1');
  });

  test('N500 — ProfilePublicScreen does not coerce a missing likes count to a measured 0', () => {
    // `likesReceived`/`likesCount` have no writer anywhere, so `resolveCount`
    // (fallback 0) made every public profile claim a measured "0 likes". The
    // metric grid renders unknown as '—'; the screen must keep it unknown.
    const src = fs.readFileSync(path.join(root, 'src/screens/Profile/ProfilePublicScreen.jsx'), 'utf8');
    expect(src).not.toContain('likesReceived: resolveCount(');
    expect(src).toContain('const publicLikeCandidates = [');
    expect(src).toContain('const resolvedLikes = publicLikeCandidates.length > 0');
    expect(src).not.toMatch(/likesReceived:\s*resolvedLikes\s*\?\?\s*0/);
  });

  test('N501 — socialGraphService.getSummary does not fabricate a measured friendCount of 0', () => {
    // `friendCount` has no writer anywhere (friendships resolve live via
    // `areFriends`), so `resolveCount` (fallback 0) fabricated a "0 friends"
    // summary. `followerCount`/`followingCount` DO have real server writers
    // (`functions/userCounters.js`), so they legitimately keep `resolveCount`.
    const src = fs.readFileSync(path.join(root, 'src/services/socialGraphService.js'), 'utf8');
    expect(src).not.toContain('friendCount: resolveCount(');
    expect(src).toContain('friendCount: unknownNumber(data.friendCount)');
  });

  test('citizenship surfaces render an em-dash, not a fabricated tier/rank', () => {
    // The citizenship card and roadmap modal defaulted a missing rank/tier to a
    // concrete standing ('Arrival' / 'Citizen'), which is the same class of
    // fabrication as a `|| 1` level default: it asserts standing the profile
    // does not have.
    const card = fs.readFileSync(path.join(root, 'src/components/profile/ProfileCitizenshipCard.jsx'), 'utf8');
    expect(card).not.toContain("passport.rankTitle || 'Arrival'");
    expect(card).toContain("passport.rankTitle || '—'");

    const roadmap = fs.readFileSync(path.join(root, 'src/components/profile/ProfileSystemRoadmapModal.jsx'), 'utf8');
    expect(roadmap).not.toContain("currentCitizenTier?.tier || 'Citizen'");
    expect(roadmap).toContain("currentCitizenTier?.tier || '—'");
    expect(roadmap).not.toContain("currentCitizenTier?.icon || '🏛️'");
  });

  test('ProfileFeaturedSection does not declare an unused capabilities prop', () => {
    // The prop was threaded through the public screen but never read inside the
    // component - a dead prop that implied a gate that did not exist.
    const src = fs.readFileSync(path.join(root, 'src/components/profile/ProfileFeaturedSection.jsx'), 'utf8');
    expect(src).not.toContain('capabilities');
  });

  test('surfaces render the canonical name/handle helpers, not a Citizen stub', () => {
    // TopAppBar and ConnectionsScreen invented a 'Citizen'/'citizen' identity
    // whenever the real display name/handle was missing, and AboutScreen printed
    // 'Citizen' as a rank. All three now use the read model (or an em-dash).
    const bar = fs.readFileSync(path.join(root, 'src/components/Shared/TopAppBar.jsx'), 'utf8');
    expect(bar).toContain('resolveActorName');
    expect(bar).not.toContain("effectiveUser?.displayName || 'Citizen'");
    expect(bar).not.toContain("|| 'citizen'");

    const conn = fs.readFileSync(path.join(root, 'src/screens/Profile/ConnectionsScreen.jsx'), 'utf8');
    expect(conn).toContain('resolveActorName');
    expect(conn).not.toContain("citizen.displayName || 'Citizen'");
    expect(conn).not.toContain("citizen.username || 'citizen'");

    const about = fs.readFileSync(path.join(root, 'src/screens/Profile/AboutScreen.jsx'), 'utf8');
    expect(about).not.toContain("rankTitle || 'Citizen'");
  });
});

describe('Analytics view dedupe is transactional and server-authoritative (N019/N010)', () => {
  test('client trackProfileView delegates to the callable, never writes Firestore', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/analyticsService.js'), 'utf8');
    const body = src.slice(src.indexOf('async trackProfileView'), src.indexOf('async getProfileViewers'));
    expect(body).toContain('FUNCTIONS.TRACK_PROFILE_VIEW');
    // The client must not touch the analytics collections directly.
    expect(body).not.toContain("'profile_views'");
    expect(body).not.toContain("'profile_analytics'");
  });

  test('rules deny all client writes to profile_views and profile_analytics', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    const blockFor = (name) => {
      const start = rules.indexOf(`match /${name}/`);
      return rules.slice(start, rules.indexOf('match /', start + 10));
    };
    for (const name of ['profile_views', 'profile_analytics']) {
      const block = blockFor(name);
      expect(block).toContain('allow write: if false;');
      expect(block).not.toMatch(/allow create:\s*if isSignedIn/);
    }
  });

  test('trackProfileView callable owns the dedupe transaction and the counter shards', () => {
    const src = fs.readFileSync(path.join(root, 'functions/analytics.js'), 'utf8');
    expect(src).toContain('db.runTransaction');
    expect(src).toContain('getUserIdFromContext');
    expect(src).toContain('checkRateLimit');
    expect(src).toContain("'counter_shards'");
    const index = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
    expect(index).toContain("require('./analytics.js')");
  });

  test('server and client derive counter shard ids identically (byte-identical hash + shard count)', () => {
    // AGENTS.md: the server shard key must stay byte-identical to hashString()
    // in src/utils/CountersManager.js because the client SUMS counter_shards on
    // read. A guard that merely greps for `5381` does not catch a drifted
    // algorithm, a different modulus, or a changed shard count — any of which
    // makes client and server write/read different documents and the counter
    // silently wrong. Extract the real function bodies and the shard counts and
    // compare them exactly.
    const client = fs.readFileSync(path.join(root, 'src/utils/CountersManager.js'), 'utf8');
    const server = fs.readFileSync(path.join(root, 'functions/analytics.js'), 'utf8');

    const extractFn = (src, name) => {
      const m = src.match(new RegExp(`function\\s+${name}\\s*\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n\\}`));
      return m && m[0].replace(/\s+/g, ' ').trim();
    };
    const clientHash = extractFn(client, 'hashString');
    const serverHash = extractFn(server, 'hashString');
    expect(clientHash).toBeTruthy();
    expect(serverHash).toBe(clientHash);

    const extractInt = (src, patterns) => {
      for (const re of patterns) {
        const m = src.match(re);
        if (m) return Number(m[1]);
      }
      return null;
    };
    const clientShards = extractInt(client, [/shards\s*=\s*(\d+)/]);
    const serverShards = extractInt(server, [/COUNTER_SHARDS\s*=\s*(\d+)/]);
    expect(clientShards).toBe(serverShards);

    // The shard document id layout must match too: `${hash}__${field}__${index}`.
    const layout = (src) => {
      const m = src.match(/`\$\{hashString\([^`]*?\)\}__\$\{[^}]*\}__\$\{[^}]*\}`/);
      return m && m[0];
    };
    expect(layout(server)).toBeTruthy();
    expect(layout(server)).toBe(layout(client));
  });
});

describe('Offline sync - single canonical queue instance (N014)', () => {
  test('syncEngine re-exports the shared queue instead of constructing its own', () => {
    const src = fs.readFileSync(path.join(root, 'src/offline/syncEngine.js'), 'utf8');
    expect(src).not.toContain('new OfflineQueue()');
    expect(src).toContain("from '../utils/OfflineQueue'");
  });
});

describe('Audit logging - real action + metadata (not a swapped signature)', () => {
  test('every auditLogger.log call passes the action string first', () => {
    const walk = (dir) => {
      let out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out = out.concat(walk(full));
        else if (/\.(js|jsx)$/.test(entry.name)) out.push(full);
      }
      return out;
    };
    const offenders = [];
    for (const file of walk(path.join(root, 'src'))) {
      const src = fs.readFileSync(file, 'utf8');
      const re = /auditLogger\.log\(\s*([^\n]*)/g;
      let m;
      while ((m = re.exec(src))) {
        const firstArg = m[1].trim();
        if (!/^['"]/.test(firstArg)) {
          offenders.push(`${path.relative(root, file)}: ${firstArg.slice(0, 40)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test('admin screens no longer pass an actor email into audit metadata', () => {
    const adminDir = path.join(root, 'src/screens/Admin');
    for (const file of fs.readdirSync(adminDir)) {
      const src = fs.readFileSync(path.join(adminDir, file), 'utf8');
      expect(src).not.toMatch(/actorEmail:/);
    }
  });
});

describe('Admin economy - real data, server-side settlement', () => {
  const screen = () => fs.readFileSync(path.join(root, 'src/screens/Admin/AdminEconomyScreen.jsx'), 'utf8');

  test('renders no seeded treasury figures or fake creators', () => {
    const src = screen();
    for (const seed of ['4825900', '144777', 'usr_sarah_craft', 'leo.sound@example.com', 'payout-101', 'tx-901']) {
      expect(src).not.toContain(seed);
    }
  });

  test('never writes a payout status directly from the client', () => {
    const src = screen();
    expect(src).not.toMatch(/updateDoc\(\s*doc\([^)]*payout_requests/);
    expect(src).not.toContain("'payout_requests'");
    const adminSvc = fs.readFileSync(path.join(root, 'src/services/adminService.js'), 'utf8');
    expect(adminSvc).toContain("'withdrawal_requests'");
  });

  test('approve/reject go through the creator payout callables', () => {
    const src = screen();
    expect(src).toContain('FUNCTIONS.APPROVE_CREATOR_PAYOUT');
    expect(src).toContain('FUNCTIONS.REJECT_CREATOR_PAYOUT');
    expect(src).toContain('FUNCTIONS.GET_ECONOMY_SUMMARY');
  });

  test('the Stripe settlement path exists exactly once', () => {
    const settlement = fs.readFileSync(path.join(root, 'functions/withdrawalSettlement.js'), 'utf8');
    expect(settlement).toContain('stripe.transfers.create');
    const monetization = fs.readFileSync(path.join(root, 'functions/monetization.js'), 'utf8');
    expect(monetization).not.toContain('stripe.transfers.create');
    expect(monetization).toContain("require('./withdrawalSettlement')");
  });

  test('admin callables for the economy are exported', () => {
    const admin = fs.readFileSync(path.join(root, 'functions/admin.js'), 'utf8');
    expect(admin).toContain('exports.getEconomySummary =');
    expect(admin).toContain('exports.adminDecideWithdrawal =');
  });
});

describe('Admin system health - measured telemetry only', () => {
  const src = () => fs.readFileSync(path.join(root, 'src/screens/Admin/AdminSystemHealthScreen.jsx'), 'utf8');

  test('no hardcoded uptime or latency figures', () => {
    const s = src();
    for (const seed of ['99.98%', '99.95%', '99.90%', '99.99%', 'latency: 42', 'latency: 28', 'latency: 85']) {
      expect(s).not.toContain(seed);
    }
    expect(s).not.toContain('All Systems Operational');
  });

  test('no random latency estimates', () => {
    const s = src();
    expect(s).not.toMatch(/Math\.random\(\)\s*\*\s*20/);
    expect(s).not.toMatch(/s\.latency \* \(0\.9/);
  });

  test('uses the RUM service for real web vitals', () => {
    expect(src()).toContain('rumService.getWebVitals()');
  });
});

describe('Admin community governance - live directory, server-authoritative', () => {
  const src = () => fs.readFileSync(path.join(root, 'src/screens/Admin/AdminCommunityManagementScreen.jsx'), 'utf8');

  test('renders no seeded community directory', () => {
    const s = src();
    for (const seed of ['comm-101', 'comm-102', 'comm-103', 'comm-104', 'usr_crypto_bot', 'quick-arbitrage-alerts']) {
      expect(s).not.toContain(seed);
    }
  });

  test('reads and mutates through the admin callables, never direct writes', () => {
    const s = src();
    expect(s).toContain('FUNCTIONS.ADMIN_LIST_COMMUNITIES');
    expect(s).toContain('FUNCTIONS.ADMIN_SET_COMMUNITY_VERIFIED');
    expect(s).toContain('FUNCTIONS.ADMIN_ISSUE_COMMUNITY_STRIKE');
    expect(s).not.toMatch(/updateDoc\(\s*doc\([^)]*'communities'/);
  });

  test('community governance callables are exported server-side', () => {
    const admin = fs.readFileSync(path.join(root, 'functions/admin.js'), 'utf8');
    expect(admin).toContain('exports.adminListCommunities =');
    expect(admin).toContain('exports.adminSetCommunityVerified =');
    expect(admin).toContain('exports.adminIssueCommunityStrike =');
  });
});

describe('Admin creator verification - live queue, server-authoritative', () => {
  const src = () => fs.readFileSync(path.join(root, 'src/screens/Admin/AdminVerificationScreen.jsx'), 'utf8');

  test('renders no seeded applicant queue', () => {
    const s = src();
    for (const seed of ['verif-201', 'verif-202', 'verif-203', 'verif-204', 'usr_sarah_craft', '@sarahcraft']) {
      expect(s).not.toContain(seed);
    }
  });

  test('decisions go through applyVerificationDecision, not direct user writes', () => {
    const s = src();
    expect(s).toContain('FUNCTIONS.APPLY_VERIFICATION_DECISION');
    expect(s).not.toMatch(/updateDoc\(\s*doc\([^)]*'users'/);
    expect(s).not.toMatch(/updateDoc\(\s*doc\([^)]*'creator_verifications'/);
  });

  test('requirements come from the shared profile contract', () => {
    expect(src()).toContain('CREATOR_VERIFICATION_REQUIREMENTS');
  });
});

describe('Admin support tickets - persisted replies only', () => {
  const src = () => fs.readFileSync(path.join(root, 'src/screens/Admin/AdminSupportTicketsScreen.jsx'), 'utf8');

  test('agent replies go through the admin callable, not a client write', () => {
    const s = src();
    expect(s).toContain('FUNCTIONS.ADMIN_RESOLVE_SUPPORT_TICKET');
    expect(s).toContain('FUNCTIONS.ADMIN_LIST_SUPPORT_TICKETS');
    expect(s).not.toMatch(/updateDoc\(\s*doc\([^)]*'support_tickets'/);
    expect(s).not.toContain("utils/AuditLogger.js");
    const admin = fs.readFileSync(path.join(root, 'functions', 'admin.js'), 'utf8');
    expect(admin).toContain('adminResolveSupportTicket');
    expect(admin).toContain("writeAudit(actorUid, 'support_ticket_updated'");
  });
});

describe('Admin audit logs - real server-written trail', () => {
  test('reads the collection the server actually writes to', () => {
    const adminSvc = fs.readFileSync(path.join(root, 'src/services/adminService.js'), 'utf8');
    expect(adminSvc).toContain("_readCollection('moderation_logs'");
    expect(adminSvc).not.toContain("'audit_logs'");
    const admin = fs.readFileSync(path.join(root, 'functions/admin.js'), 'utf8');
    expect(admin).toContain("db.collection('moderation_logs').add(");
  });
});

describe('Admin screens - server-authoritative admin gate', () => {
  test('admin screens never read the unreadable admins collection', () => {
    for (const file of [
      'AdminDashboardScreen.jsx',
      'AdminContentManagementScreen.jsx',
      'AdminModerationQueueScreen.jsx',
    ]) {
      const s = fs.readFileSync(path.join(root, 'src/screens/Admin', file), 'utf8');
      expect(s).not.toMatch(/getDoc\(\s*doc\(firestore, 'admins'/);
      expect(s).toContain('fetchAdminStatus');
    }
  });

  test('moderation decisions go through the resolve callable', () => {
    const s = fs.readFileSync(path.join(root, 'src/screens/Admin/AdminModerationQueueScreen.jsx'), 'utf8');
    expect(s).toContain('FUNCTIONS.RESOLVE_USER_REPORT');
    expect(s).not.toMatch(/updateDoc\(\s*doc\(firestore, collectionName/);
  });

  test('a denied admin sees a denial state, never an empty dashboard', () => {
    // AdminDashboardScreen held the denial in `error` but never rendered it, so
    // a non-admin (or a failed count query) saw a full grid of zeros that read
    // like real, empty platform data. Every admin surface must render the
    // denial explicitly — now through the single shared PermissionDenied
    // primitive (three hand-rolled copies were consolidated).
    const primitive = fs.readFileSync(
      path.join(root, 'src/design-system/PermissionDenied.jsx'),
      'utf8'
    );
    expect(primitive).toContain('Access Denied');
    for (const file of [
      'AdminDashboardScreen.jsx',
      'AdminContentManagementScreen.jsx',
      'AdminModerationQueueScreen.jsx',
    ]) {
      const s = fs.readFileSync(path.join(root, 'src/screens/Admin', file), 'utf8');
      expect(s).toMatch(/<PermissionDenied\b/);
    }
    const dash = fs.readFileSync(path.join(root, 'src/screens/Admin/AdminDashboardScreen.jsx'), 'utf8');
    expect(dash).toMatch(/if \(error\)/);
    expect(dash).toContain('{error}');
  });
});

describe('Admin feature flags - platform-wide, server-authoritative', () => {
  const src = () => fs.readFileSync(path.join(root, 'src/screens/Admin/AdminFeatureFlagsScreen.jsx'), 'utf8');

  test('platform toggles go through the governance callable', () => {
    const s = src();
    expect(s).toContain('FUNCTIONS.SET_FEATURE_FLAG_OVERRIDE');
    expect(s).toContain('FUNCTIONS.GET_FEATURE_FLAG_OVERRIDES');
    expect(s).not.toContain("from '../../utils/AuditLogger.js'");
  });

  test('the flag registry lives in the shared module only', () => {
    const service = fs.readFileSync(path.join(root, 'src', 'services', 'featureFlagService.js'), 'utf8');
    expect(service).toContain("from '../shared/featureFlagRegistry.cjs'");
    expect(service).not.toContain("'feed.ml_ranking': {");
    const server = fs.readFileSync(path.join(root, 'functions', 'featureFlags.js'), 'utf8');
    expect(server).toContain("require('./featureFlagRegistry.cjs')");
    expect(server).toContain('isKnownFlag');
  });

  test('the server module is required by index.js and audited', () => {
    const index = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
    expect(index).toContain("require('./featureFlags.js')");
    // Flag governance reuses the canonical admin helper and audit writer
    // instead of re-declaring an isAdmin check or a second audit collection.
    const server = fs.readFileSync(path.join(root, 'functions', 'featureFlags.js'), 'utf8');
    expect(server).toContain("require('./auth')");
    expect(server).toContain("require('./admin')");
    expect(server).not.toContain("collection('admins')");
    const admin = fs.readFileSync(path.join(root, 'functions', 'admin.js'), 'utf8');
    expect(admin).toContain('module.exports.writeAudit = writeAudit');
  });
});

describe('Audio Studio - real graph, no invented signal', () => {
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

  test('the engine meters and positions come from the AudioContext, not Math.random', () => {
    const engine = read('src/screens/AudioEditor/audioEngine.js');
    expect(engine).not.toContain('Math.random');
    expect(engine).toContain('createBiquadFilter');
    expect(engine).toContain('getFloatTimeDomainData');
    expect(engine).toContain('createStereoPanner');
    expect(engine).toContain('getPosition()');
  });

  test('the studio starts empty instead of seeding demo tracks', () => {
    const screen = read('src/screens/AudioEditor/AudioEditorScreen.jsx');
    expect(screen).not.toContain('INITIAL_STUDIO_TRACKS');
    expect(screen).toContain('audioStudioEngine');
    for (const seed of ['Lead Verse 1', 'Grand Chords', 'Drum Kit & 808', 'Sub & Slap Bass']) {
      expect(screen).not.toContain(seed);
    }
  });

  test('the console draws real peaks and reports a missing waveform honestly', () => {
    const consoleSrc = read('src/screens/AudioEditor/components/MultiTrackConsole.jsx');
    expect(consoleSrc).toContain('computePeaks');
    expect(consoleSrc).toContain('Waveform unavailable');
    expect(consoleSrc).not.toContain('Math.sin(idx');
    expect(consoleSrc).not.toContain('INITIAL_STUDIO_TRACKS');
  });

  test('meters and spectrum read the engine rather than animating randomly', () => {
    const transport = read('src/screens/AudioEditor/components/TransportBar.jsx');
    const eq = read('src/screens/AudioEditor/components/EqualizerModule.jsx');
    const inspector = read('src/screens/AudioEditor/components/ClipInspectorModule.jsx');
    for (const src of [transport, eq, inspector]) {
      expect(src).not.toContain('Math.random');
      expect(src).toContain('audioStudioEngine');
    }
    expect(transport).toContain('getMeter');
    expect(eq).toContain('getPresetBands');
  });

  test('the header never claims an export succeeded on a timer', () => {
    const header = read('src/screens/AudioEditor/components/StudioHeader.jsx');
    expect(header).not.toContain('setTimeout');
    expect(header).not.toContain('exported successfully');
    expect(header).toContain('isExporting');
  });

  test('EQ presets live in one shared table', () => {
    const presets = read('src/screens/AudioEditor/audioPresets.js');
    expect(presets).toContain('export const EQ_PRESET_NAMES');
    expect(presets).toContain('export function getPresetBands');
  });
});

describe('Admin support desk - server-authoritative', () => {
  test('support list/reply callables exist and are wired into the callable service', () => {
    const admin = fs.readFileSync(path.join(root, 'functions', 'admin.js'), 'utf8');
    expect(admin).toContain('exports.adminListSupportTickets');
    expect(admin).toContain('exports.adminResolveSupportTicket');
    const svc = fs.readFileSync(path.join(root, 'src/services/callableService.js'), 'utf8');
    expect(svc).toContain("ADMIN_LIST_SUPPORT_TICKETS: 'adminListSupportTickets'");
    expect(svc).toContain("ADMIN_RESOLVE_SUPPORT_TICKET: 'adminResolveSupportTicket'");
  });
});

describe('Admin moderation queue - reads the whole routing table', () => {
  test('the server lists every report collection including post/story/ad', () => {
    const admin = fs.readFileSync(path.join(root, 'functions', 'admin.js'), 'utf8');
    expect(admin).toContain('exports.adminListModerationReports');
    for (const collection of ['post_reports', 'story_reports', 'ad_reports']) {
      expect(admin).toContain(`${collection}`);
    }
    const screen = fs.readFileSync(path.join(root, 'src/screens/Admin/AdminModerationQueueScreen.jsx'), 'utf8');
    expect(screen).toContain('FUNCTIONS.ADMIN_LIST_MODERATION_REPORTS');
  });

  test('content removal goes through the callable, not a direct posts write', () => {
    const admin = fs.readFileSync(path.join(root, 'functions', 'admin.js'), 'utf8');
    expect(admin).toContain('exports.adminModerateContent');
    expect(admin).toContain("post: 'posts'");
    const screen = fs.readFileSync(path.join(root, 'src/screens/Admin/AdminContentManagementScreen.jsx'), 'utf8');
    expect(screen).toContain('FUNCTIONS.ADMIN_MODERATE_CONTENT');
    expect(screen).not.toContain('updateDoc');
  });
});

describe('Sponsored ads - no fabricated advertisers', () => {
  const src = () => fs.readFileSync(path.join(root, 'src/components/Ads/SponsoredPostCard.jsx'), 'utf8');

  test('no hardcoded sponsor catalogue and no random fallback', () => {
    const s = src();
    expect(s).not.toContain('VERIFIED_SPONSORS');
    expect(s).not.toContain('Math.random');
    expect(s).toContain("adState === 'loading'");
  });

  test('reporting an ad goes through the server callable', () => {
    expect(src()).toContain('reportAd');
    const svc = fs.readFileSync(path.join(root, 'src/services/monetizationService.js'), 'utf8');
    expect(svc).toContain('async reportAd(');
    expect(svc).toContain('FUNCTIONS.REPORT_AD');
    expect(svc).not.toMatch(/addDoc\(collection\(this\.db, 'ad_impressions'/);
    const server = fs.readFileSync(path.join(root, 'functions', 'monetization.js'), 'utf8');
    expect(server).toContain('exports.reportAd');
  });

  test('ad_reports is covered by firestore rules', () => {
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    expect(rules).toContain('match /ad_reports/{reportId}');
  });
});

describe('Curated sample content - removed in favour of real data', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('in-feed stories render only real story groups', () => {
    const s = read('src/components/feed/InFeedStoriesModule.jsx');
    expect(s).not.toContain('DEFAULT_STORY_CREATORS');
    expect(s).not.toContain('images.unsplash.com');
  });

  test('notifications suggestions have no fabricated creators or badge counts', () => {
    const s = read('src/screens/NotificationsScreen.jsx');
    expect(s).not.toContain('CURATED_CREATORS');
    expect(s).not.toContain('images.unsplash.com');
    expect(s).not.toMatch(/id: 'Messages', label: 'Messages', badge:/);
  });

  test('story composer has no fabricated default track or "Drafts (5)" strip', () => {
    const s = read('src/screens/CreateStory.jsx');
    expect(s).not.toContain('Lost in the City');
    expect(s).not.toContain('SAMPLE_DRAFTS');
    expect(s).not.toContain('Drafts (5)');
    expect(s).toContain('soundService.getTrendingSounds');
  });

  test('reels have no starter sparks and no hardcoded like count', () => {
    const s = read('src/screens/ReelsScreen.jsx');
    expect(s).not.toContain('STARTER_SPARKS');
    expect(s).not.toContain('128.4K');
    expect(s).not.toContain('images.unsplash.com');
  });

  test('splash progress is milestone-driven, not random', () => {
    const s = read('src/screens/SplashScreen.jsx');
    expect(s).not.toContain('Math.random');
    expect(s).not.toContain('statusSequence');
  });

  test('voice recorder meter reads the real microphone, not random bars', () => {
    const s = read('src/screens/VideoEditor/components/RecordVoiceModal.jsx');
    expect(s).not.toContain('Math.random');
    expect(s).toContain('createAnalyser');
  });

  test('edit profile has no random username fallback', () => {
    const s = read('src/screens/Profile/EditProfileScreen.jsx');
    expect(s).not.toContain('Math.floor(1000 + Math.random()');
  });
});

describe('Reels - canonical service ownership, no direct Firestore', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('ReelsScreen reads the feed through videoService and never writes Firestore directly', () => {
    const s = read('src/screens/ReelsScreen.jsx');
    expect(s).not.toContain("from 'firebase/firestore'");
    expect(s).not.toContain('collection(db');
    expect(s).not.toContain('updateDoc(');
    expect(s).toContain('videoService.getVideoFeed');
    // Likes/shares are server-authoritative through the service callables.
    expect(s).toContain('videoService.likeVideo');
    expect(s).toContain('videoService.shareVideo');
  });

  test('ReelsScreen honours the playback.autoPlayVideos setting', () => {
    const s = read('src/screens/ReelsScreen.jsx');
    expect(s).toContain('autoPlayVideos');
    expect(s).toMatch(/autoPlay=\{autoPlayEnabled\}/);
  });
});

describe('CreateStory - creative tools write real payload fields', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('story payload carries stickers, link, location and tagged users', () => {
    const s = read('src/screens/CreateStory.jsx');
    expect(s).toContain('linkUrl:');
    expect(s).toContain('location:');
    expect(s).toContain('taggedUsers:');
    expect(s).toContain('buildStickers');
    // The dead Draw tool (no compositing pipeline) must not be advertised.
    expect(s).not.toContain("id: 'draw'");
    // Flash drives the real camera torch instead of a cosmetic toast.
    expect(s).toContain('applyConstraints');
    expect(s).toContain('getCapabilities');
  });
});

describe('Action wiring - buttons call the real service signature', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('draft cloud sync uses the real firestoreService signature', () => {
    const s = read('src/screens/CreatePost.jsx');
    // saveDraft(draftId, userId, draftData); get/deleteDraft(draftId).
    expect(s).toContain('saveDraft(draftPayload.id, uid, draftPayload)');
    expect(s).toContain('getDraft(draftId)');
    expect(s).toContain('deleteDraft(draftId)');
    // The old calls passed (userId, draft) / (userId, draftId) and were silently
    // swallowed, so drafts never synced.
    expect(s).not.toContain('saveDraft(userRef.current.uid, draft)');
    expect(s).not.toContain("typeof services.current.firestore.saveDraft === 'function'");
  });

  test('ad reporting calls reportAd directly instead of gating on a typeof check', () => {
    const s = read('src/components/Ads/SponsoredPostCard.jsx');
    expect(s).toContain('getMonetizationService().reportAd(ad.id, placement)');
    expect(s).not.toContain('Reporting is unavailable right now.');
  });

  test('username generation calls the service without a dead capability guard', () => {
    const s = read('src/screens/Profile/EditProfileScreen.jsx');
    expect(s).toContain('userService.generateUniqueUsername(base, uid)');
    expect(s).not.toContain('Username generation is unavailable right now.');
  });
});


describe('Watch XP - the milestone award is real and server-authoritative', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('VideoCard awards through the level service, not an unpassed callback', () => {
    const s = read('src/screens/PostCard/VideoCard.jsx');
    // The component used to call onXpEarned?.() with hardcoded xp values, but
    // PostCard never passed the prop, so watching a video awarded nothing.
    expect(s).not.toContain('onXpEarned');
    expect(s).toContain("action: 'video_watched'");
    expect(s).toContain('levelSystemService.awardExperience({ userId: currentUser.uid');
    // No hardcoded XP amounts may remain in the card.
    expect(s).not.toMatch(/reason: 'watch_\d+', xp: \d+/);
  });

  test('video_watched resolves to a shared XP rule, never a component literal', () => {
    const rule = XP_RULES.video_watched;
    expect(rule).toBeDefined();
    expect(rule.xp).toBeGreaterThan(0);
    expect(rule.dailyCap).toBeGreaterThanOrEqual(rule.xp);
  });
});

describe('Rewarded ads - real inventory only, no invented sponsor or reward', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('monetizationService.getAd never fabricates a default campaign', () => {
    const s = read('src/services/monetizationService.js');
    expect(s).not.toContain('Discover Arvdoul Premium');
    expect(s).not.toContain("ad_${placement}_default");
    // No inventory means null, and the fallback query is placement-scoped.
    expect(s).toContain('return null;');
    expect(s).toContain("where('placements', 'array-contains', placement)");
  });

  test('watchAd logs impressions without granting XP or coins', () => {
    const s = read('functions/monetization.js');
    expect(s).toContain("collection('ads').doc(adId).get()");
    expect(s).toContain("ad.active !== true");
    expect(s).toContain('watchDurationSeconds must be >= 5');
    expect(s).toContain('const verifiedWatchSeconds = Math.min(seconds, maxWatchSeconds);');
    expect(s).toContain('watchDurationSeconds: verifiedWatchSeconds');
    expect(s).toContain("rewardType: 'none'");
    expect(s).toContain('xpAwarded: 0');
    expect(s).not.toContain("awardXpSafe(uid, 'ad_reward_claimed'");
  });

  test('HomeScreen does not offer rewarded ad XP buttons or flows', () => {
    const s = read('src/screens/HomeScreen.jsx');
    expect(s).not.toContain("watchAd('feed_reward', 'rewarded_ad'");
    expect(s).not.toContain('ad_reward_claimed');
    expect(s).not.toContain('Watch Sponsored Ad for XP');
    expect(s).not.toContain('+15 Free Coins');
    expect(s).not.toContain('Arvdoul Creator Rewards');
  });

  test('SponsoredPostCard renders real creative fields and the shared reward', () => {
    const s = read('src/components/Ads/SponsoredPostCard.jsx');
    expect(s).not.toContain('ad.rewardCoins || 5');
    expect(s).not.toContain('AD_REWARD_COINS');
    expect(s).toContain('adMediaUrl');
    expect(s).toContain('adClickUrl');
  });

  test('sponsored stories claim no coin reward and track a real impression', () => {
    const s = read('src/screens/StoriesScreen.jsx');
    // There is no server story-reward path, so the UI must not promise coins
    // nor call a monetization method that does not exist.
    expect(s).not.toContain('rewardCoins');
    expect(s).not.toContain('recordAdClick');
    expect(s).not.toContain('ARVDOUL Coins credited');
    expect(s).toContain("recordAdImpression(currentStory.id, 'stories_click')");
  });

  test('story ad impressions go through the server-authoritative callable', () => {
    const screen = read('src/screens/StoriesScreen.jsx');
    expect(screen).toContain("recordAdImpression(storyId, 'stories')");
    // ad_impressions is server-write-only: no direct client addDoc/updateDoc.
    const s = read('src/services/storyService.js');
    expect(s).not.toContain("collection(this.firestore, 'ad_impressions')");
    expect(s).not.toContain('_logSponsoredStory');
    expect(s).not.toContain('lastAdImpression: serverTimestamp()');
  });

  test('feed/conversation ads use the real creative shape and no random ids', () => {
    const feed = read('src/services/feedService.js');
    expect(feed).toContain("ad.media?.url");
    expect(feed).not.toContain("ad.title || 'Sponsored'");
    const msgs = read('src/services/messagesService.js');
    expect(msgs).toContain('ad.title || adName');
    expect(msgs).not.toContain('impressionId: `imp_');
    expect(msgs).not.toContain('AD_REWARD_COINS: 2');
  });

  test('monetizationService defines no shadow subscription/ad reward tables', () => {
    const s = read('src/services/monetizationService.js');
    // The canonical tiers live in shared/levelConfig.cjs; a second table here
    // (PREMIUM/CREATOR/ENTERPRISE) contradicted the shared config.
    expect(s).not.toContain('SUBSCRIPTION_TIERS: {');
    expect(s).not.toContain('AD_REWARD_COINS: {');
  });

  test('a queued purchase/ad reports offlineQueued, never success', () => {
    // Returning `success: true` for a queued op made the UI announce "+N coins"
    // for coins the server never granted (a queued op may never replay).
    const s = read('src/services/monetizationService.js');
    const queuedSuccess = s.match(/success: true, offlineQueued: true/g) || [];
    const queuedNeutral = s.match(/success: false, offlineQueued: true/g) || [];
    expect(queuedSuccess.length).toBe(0);
    expect(queuedNeutral.length).toBeGreaterThanOrEqual(2); // purchaseCoins + watchAd
  });

  test('progression is never fabricated as Level 1 when absent', () => {
    // Audit N005/U-4: a missing level must render as unavailable, not as a
    // plausible-but-false "Level 1". `|| 1` / `Number(x) || 1` re-introduce it.
    const store = read('src/store/profileStore.js');
    expect(store).not.toContain('levelData?.level || 1');
    expect(store).toContain('levelData?.level ?? null');

    const myScreen = read('src/screens/Profile/ProfileMyScreen.jsx');
    expect(myScreen).not.toContain("currentUser?.level) || 1");
    expect(myScreen).not.toContain('effectiveProfile?.level || 1');

    const dashboard = read('src/components/profile/ProfileCreatorDashboard.jsx');
    expect(dashboard).not.toContain('Number(userLevel) || 1');

    // Same rule for the gate-bearing reads: a missing level must surface as
    // "not available", never as a Level-1 floor that could unlock or mislabel.
    const wallet = read('src/services/walletService.js');
    expect(wallet).not.toContain('Number(userData.level) || 1');
    expect(wallet).toContain('resolveLevelValue(userData.level)');

    const live = read('src/services/liveService.js');
    expect(live).not.toContain('snap.data().level || 1');

    const creator = read('src/services/creatorService.js');
    expect(creator).not.toContain('Number(userProfile.level) || 1');

    const quickAccess = read('src/components/Shared/QuickAccessPanel.jsx');
    expect(quickAccess).not.toContain('currentUser?.level || 1');

    const achievementsScreen = read('src/screens/Achievements/AchievementsScreen.jsx');
    expect(achievementsScreen).not.toContain('user.level || 1');
    // A missing streak is unknown, not "1 day": the `|| 1` floor fabricated
    // progress on every streak achievement for a brand-new account.
    expect(achievementsScreen).not.toContain('user.activeStreak || 1');
    expect(achievementsScreen).not.toContain('user.activeDaysCount || 1');

    const progressScreen = read('src/screens/Progression/ProgressScreen.jsx');
    expect(progressScreen).not.toContain('profile?.activeStreak) || 1');
    expect(progressScreen).not.toContain('profile?.activeDaysCount) || 1');
    expect(progressScreen).toContain("activeStreak ?? '—'");

    const achievementsService = read('src/services/achievementService.js');
    expect(achievementsService).not.toContain('userStats.level || 1');

    // Title eligibility is a gate-bearing read: `Number(stats.level) || 1` gave
    // every minLevel-gated title to a viewer whose standing had not loaded,
    // while the server (the authority) would reject it.
    const titleService = read('src/services/titleService.js');
    expect(titleService).not.toContain('Number(stats.level) || 1');
    expect(titleService).toContain('Number(stats.level) || 0');

    const titlesScreen = read('src/screens/Titles/TitlesScreen.jsx');
    expect(titlesScreen).not.toContain('inspectingTitle.minLevel || 1');
  });

  test('server-side title grants never floor an absent level to 1', () => {
    const src = fs.readFileSync(path.join(root, 'functions/levelSystem.js'), 'utf8');
    // The server is the authority for claimTitle/applyForCreator; an absent
    // level must fail the gate closed (0), not silently pass it as Level 1.
    expect(src).not.toContain('Number(userData.level) || 1');
    expect(src).toContain('Number(userData.level) || 0');
  });

  test('creator dashboard does not fabricate a trend line or ranking label', () => {
    const dashboard = read('src/components/profile/ProfileCreatorDashboard.jsx');
    // A single total was stretched into a 7-point "history" ([0,0,0,0,0,0,total])
    // and an absent ranking rendered as the literal 'Creator'. Both fabricated a
    // signal the analytics data did not contain.
    expect(dashboard).not.toContain('0, 0, 0, 0, 0, 0');
    expect(dashboard).toContain('No trend data yet');
    expect(dashboard).not.toMatch(/:\s*'Creator';/);
  });
});


describe('Profile hero - no fabricated join date or presence field', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('formatJoinedDate returns null instead of an invented "Joined May 2022"', () => {
    const s = read('src/components/profile/ProfileHeroSection.jsx');
    expect(s).not.toContain('Joined May 2022');
  });

  test('the online dot reads presence.status, the field the projection writes', () => {
    const s = read('src/components/profile/ProfileHeroSection.jsx');
    // `presence.state` is never written anywhere; the read model writes `status`.
    expect(s).toContain("profile?.presence?.status === 'online'");
    expect(s).not.toContain("profile?.presence?.state === 'online'");
  });
});

describe('Profile progression - masked standing is never re-defaulted to 0', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('ProfileMyScreen passes the projected streak through un-defaulted', () => {
    const s = read('src/screens/Profile/ProfileMyScreen.jsx');
    // `?? 0` turned a masked null back into a real-looking 0-day streak (N041/N044).
    expect(s).not.toContain('streak={displayedProfile?.activeStreak ?? 0}');
    expect(s).toContain('streak={displayedProfile?.activeStreak}');
  });
});

describe('Profile gates read the shared level config, never a restated literal', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('the hero verification badge does not hardcode the gate level', () => {
    const s = read('src/components/profile/ProfileHeroSection.jsx');
    // AGENTS.md: "A literal like LEVEL >= 10 in JSX is a bug."
    expect(s).not.toContain('Level 15 to Verify');
    expect(s).toContain('LEVEL_GATES?.verifiedPriority');
  });

  test('the verification modal reads the gate from the shared config', () => {
    const s = read('src/components/profile/ProfileVerificationModal.jsx');
    expect(s).not.toContain('?? 15');
    expect(s).toContain('LEVEL_GATES.verifiedPriority');
  });

  test('the verification modal renders the real requirements checklist', () => {
    const s = read('src/components/profile/ProfileVerificationModal.jsx');
    // CREATOR_VERIFICATION_REQUIREMENTS was imported but unused while the form
    // showed a vague static list; the applicant could not see why they fail.
    expect(s).toContain('CREATOR_VERIFICATION_REQUIREMENTS.MIN_FOLLOWERS');
    expect(s).toContain('CREATOR_VERIFICATION_REQUIREMENTS.REQUIRE_EMAIL_VERIFIED');
    expect(s).toContain('CREATOR_VERIFICATION_REQUIREMENTS.REQUIRE_PHONE_VERIFIED');
    expect(s).toContain('checklist.map');
    expect(s).not.toContain('Authentic, notable individual or creator with consistent activity.');
  });

  test('the roadmap modal derives citizenship criteria from CITIZEN_TIERS', () => {
    const s = read('src/components/profile/ProfileSystemRoadmapModal.jsx');
    expect(s).toContain("CITIZEN_TIERS.find((t) => t.tier === 'Citizen')");
    // The level/days criteria must not be restated as literals in the JSX.
    expect(s).not.toContain('currentLevel >= 5');
    expect(s).not.toContain('activeDays >= 7');
  });

  test('the royal eligibility checklist reads thresholds from ROYAL_ELIGIBILITY', () => {
    const s = read('src/components/profile/ProfileSystemRoadmapModal.jsx');
    // The Duke/King checklist used to restate Level 70/90, 180/365 days,
    // 85/95 reputation, 80/90 contribution, 70/90 influence and 10/25
    // achievements as bare literals in JSX — a second copy of the rule that
    // getRoyalEligibility actually enforces. It now renders from the shared
    // rule object, so the two can never drift.
    expect(s).toContain('ROYAL_ELIGIBILITY');
    expect(s).toContain('rule={ROYAL_ELIGIBILITY.duke}');
    expect(s).toContain('rule={ROYAL_ELIGIBILITY.king}');
    expect(s).not.toContain('currentLevel >= 70');
    expect(s).not.toContain('currentLevel >= 90');
    expect(s).not.toContain('reputation >= 85');
    expect(s).not.toContain('reputation >= 95');
    expect(s).not.toContain('activeDays >= 180');
    expect(s).not.toContain('activeDays >= 365');
    expect(s).not.toContain('Level 70+');
    expect(s).not.toContain('Level 90+');
  });
});

describe('Profile hero XP bar shows a consistent within-level fraction', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('the XP denominator is the level span, not the absolute next-level XP', () => {
    const s = read('src/components/profile/ProfileHeroSection.jsx');
    // `nextLevelXp` is an absolute XP total (e.g. 5000 at level 10), while the
    // numerator `xpIntoLevel` is relative, so "300 / 5000 XP" was wrong. The
    // span (nextLevelXp - currentLevelXp) is the honest denominator.
    expect(s).toContain('nextXp - currentXp');
    expect(s).toContain('Math.round(span).toLocaleString()} XP');
  });

  test('a max-level citizen sees no fabricated "100 XP" denominator', () => {
    const s = read('src/components/profile/ProfileHeroSection.jsx');
    expect(s).not.toContain('levelInfo.nextLevelXp ?? 100');
    expect(s).toContain('isMaxLevel');
  });
});

describe('Profile edit forms never reset on a whole-profile effect', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('EditProfileScreen keys its editor on authUid and preserves local dirty fields on snapshot changes', () => {
    const s = read('src/screens/Profile/EditProfileScreen.jsx');
    expect(fs.existsSync(path.join(root, 'src/components/profile/ProfileQuickEditModal.jsx'))).toBe(false);
    expect(s).toContain('key={authUid}');
    expect(s).toContain("if (!localDirty) { form[key] = remote[key];");
  });
});

describe('TitlesScreen never invents the standing it evaluates against', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('eligibility is evaluated with the real scores, not 25/50/20 defaults', () => {
    const s = read('src/screens/Titles/TitlesScreen.jsx');
    // A fabricated qualifying score made a locked title look claimable while the
    // server (the authority) would reject the claim.
    expect(s).not.toContain('reputationScore: Number(profile?.reputationScore || profile?.reputation) || 50');
    expect(s).not.toContain('contributionScore: Number(profile?.contributionScore || profile?.contribution) || 25');
    expect(s).not.toContain('influenceScore: Number(profile?.influenceScore || profile?.influence) || 20');
    expect(s).toContain('reputationScore: profile?.reputationScore ?? profile?.reputation ?? null');
  });
});

describe('Marketplace purchase never fabricates a receipt', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('a missing purchaseMarketplaceItem result throws instead of inventing an order', () => {
    const s = read('src/services/marketplaceService.js');
    // The old fallback minted `ARV-ORD-<Date.now()>`, status 'Completed' and the
    // local product price when the callable failed — a fake receipt for money
    // that never moved.
    expect(s).not.toContain('ARV-ORD-');
    expect(s).not.toContain("status: 'Completed'");
    expect(s).toContain("if (!result.success || !result.order)");
  });
});

describe('Wallet availability mirrors the server hold (lockedCoins)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('walletService derives availableCoins from lockedCoins, not a partial status sum', () => {
    const s = read('src/services/walletService.js');
    expect(s).toContain('const lockedRaw = balanceData.lockedCoins;');
    // Availability mirrors the server hold; an unknown balance or hold stays
    // null rather than advertising 0 spendable coins.
    expect(s).toContain('const availableCoins = coins == null || normalizedLocked == null');
    expect(s).toContain(': Math.max(0, coins - normalizedLocked);');
    expect(s).toContain('availableCoins,');
    // `pending_review` requests lock coins too; omitting it over-reported balance.
    expect(s).toContain("['pending', 'pending_review', 'processing']");
  });

  test('monetizationService.getUserLevel delegates to the shared curve', () => {
    const s = read('src/services/monetizationService.js');
    expect(s).toContain('const info = getLevelInfo(experience)');
    // The local level-table re-derivation (levels.find/findIndex) is gone.
    expect(s).not.toContain('levels.find(l => l.level === currentLevel)');
    expect(s).not.toContain('currentLevel = data.level || 1;');
  });
});

describe('Profile feed grid quick actions hit the real services', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('like / save / share call firestoreService instead of local-only state', () => {
    const s = read('src/components/profile/ProfileFeedGrid.jsx');
    // These used to be pure local setState (and a local-only bookmark toast):
    // a like or save that never reached the server, shown as if it had.
    expect(s).toContain('firestoreService.likePost(');
    expect(s).toContain('firestoreService.unlikePost(');
    expect(s).toContain('firestoreService.savePost(');
    expect(s).toContain('firestoreService.unsavePost(');
    expect(s).toContain('firestoreService.sharePost(');
    // The optimistic overlay must roll back on failure, not lie.
    expect(s).toContain('Could not update like');
    expect(s).toContain('Could not update saved post');
  });

  test('the audio tab plays a real media element instead of toggling an icon', () => {
    const s = read('src/components/profile/ProfileFeedGrid.jsx');
    // The "player" had no <audio> element, so the play button never produced
    // sound; the source must be the stored URL and playback must be real.
    expect(s).toContain('<audio');
    expect(s).toContain('audioElRef');
    expect(s).toContain('.play()');
    expect(s).toContain('.pause()');
  });

  test('the audio tab does not fabricate duration/BPM/genre', () => {
    const s = read('src/components/profile/ProfileFeedGrid.jsx');
    // These defaults made an arbitrary post look like a mastered track.
    expect(s).not.toMatch(/item\.duration\s*\|\|\s*'2:45'/);
    expect(s).not.toMatch(/item\.bpm\s*\|\|\s*120/);
    expect(s).not.toMatch(/item\.genre\s*\|\|\s*'Electronic'/);
  });
});

describe('Messaging never claims E2EE the app cannot deliver', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('no surface advertises end-to-end encryption', () => {
    // E2EE needs per-user key provisioning (generateUserKeys/unlockPrivateKey),
    // which has no caller and no server path, so no message is ever encrypted
    // and no one holds a public key. A lock badge / "E2EE protected" label is
    // therefore a fabricated security claim.
    expect(read('src/screens/ChatScreen.jsx')).not.toContain('End-to-end encrypted');
    expect(read('src/components/messaging/MessageBubble.jsx')).not.toContain('End-to-end encrypted');
    expect(read('src/screens/ConversationSettingsScreen.jsx')).not.toContain('E2EE');
    for (const rel of ['src/screens/ChatScreen.jsx', 'src/screens/ConversationSettingsScreen.jsx']) {
      expect(read(rel)).not.toContain('Verify Encryption Safety Code');
      expect(read(rel)).not.toContain('SafetyNumberModal');
    }
    expect(fs.existsSync(path.join(root, 'src/components/messaging/SafetyNumberModal.jsx'))).toBe(false);
    // MenuScreen described Direct Messages as "End-to-end encrypted" too.
    expect(read('src/screens/Menu/MenuScreen.jsx')).not.toMatch(/[Ee]nd-to-end encrypted/i);
  });

  test('the auth screens do not claim encryption or security the app cannot back', () => {
    // The login/forgot-password/verify-email footers advertised "End-to-end
    // encrypted" and "Military-grade security" — neither is true (no E2EE key
    // provisioning; the only transport guarantee is TLS). Replace with what the
    // stack actually delivers (TLS in transit + Firebase Auth).
    for (const file of [
      'src/screens/LoginScreen.jsx',
      'src/screens/ForgotPassword.jsx',
      'src/screens/VerifyEmailScreen.jsx',
      'src/screens/ResetPassword.jsx',
    ]) {
      const s = read(file);
      expect(s).not.toMatch(/[Ee]nd-to-end encrypted/i);
      expect(s).not.toMatch(/[Mm]ilitary-grade/i);
    }
  });

  test('a text send cannot be blocked by the encryption gate', () => {
    // The send path must fall back to plaintext when keys are absent; an
    // unconditional throw would make every text message fail to send.
    const s = read('src/services/messagesService.js');
    expect(s).toContain('canEncrypt');
    expect(s).not.toMatch(/throw new Error\('Your public key not found'\)/);
    expect(s).not.toMatch(/has no public key/);
  });
});

describe('Passport visa stamps read their gates from the shared config', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('no stamp threshold is restated as a literal in passportService', () => {
    const s = read('src/services/passportService.js');
    // The stamp gates (streak 7, 3 achievements, 1 title) were literals in both
    // the eligibility math and the "Requires ..." copy; a config change would
    // have left the description advertising a gate the code no longer used.
    expect(s).toContain('PASSPORT_STAMP_GATES.civicStreak');
    expect(s).toContain('PASSPORT_STAMP_GATES.honorsAchievements');
    expect(s).not.toContain('activeStreak >= 7');
    expect(s).not.toContain('verifiedAchievements.length >= 3');
    expect(s).not.toContain('Requires Level 10 or a 7-day');
    expect(s).not.toContain('or Level 15 citizenship standing');
    expect(s).not.toContain('at least 3 verified achievements');
  });

  test('the shared config owns the passport stamp gates', () => {
    const s = read('src/shared/levelConfig.cjs');
    expect(s).toContain('PASSPORT_STAMP_GATES');
    expect(s).toContain('civicStreak: 7');
  });
});

describe('Royal-eligibility copy is rendered from the shared rule', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('PassportScreen royal candidacy copy reads ROYAL_ELIGIBILITY', () => {
    const s = read('src/screens/Citizenship/PassportScreen.jsx');
    expect(s).toContain('ROYAL_ELIGIBILITY.duke.minLevel');
    expect(s).toContain('ROYAL_ELIGIBILITY.king.minLevel');
    expect(s).not.toContain('Requires Level 70, 180 Active Days');
    expect(s).not.toContain('Requires Level 90, 365 Active Days');
  });

  test('PerksRewardsScreen prestige copy reads MAX_LEVEL / ROYAL_ELIGIBILITY', () => {
    const s = read('src/screens/Progression/PerksRewardsScreen.jsx');
    expect(s).toContain('Level {MAX_LEVEL}');
    expect(s).toContain('ROYAL_ELIGIBILITY.duke.minLevel');
    expect(s).toContain('ROYAL_ELIGIBILITY.king.minLevel');
    expect(s).not.toContain('Level 70 + High Reputation');
    expect(s).not.toContain('Level 90 + Impeccable');
  });
});

describe('No user-facing gate text restates a threshold literal', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('ConnectionsScreen reads the follower gate from the shared config', () => {
    const s = read('src/screens/Profile/ConnectionsScreen.jsx');
    expect(s).toContain('LEVEL_GATES.publicFollowers}+');
    expect(s).not.toContain('At Level 3+');
  });

  test('EditProfileScreen section comments do not carry stale gate numbers', () => {
    const s = read('src/screens/Profile/EditProfileScreen.jsx');
    expect(s).not.toContain('Creators or Level 10+');
    expect(s).not.toContain('Royal Family or Level 35+');
  });

  test('ProfileVerificationModal never fabricates a Level 0 standing', () => {
    const s = read('src/components/profile/ProfileVerificationModal.jsx');
    expect(s).not.toContain('Level {userLevel || 0}');
    expect(s).toContain("userLevel !== null ? `Level ${userLevel}` : 'Unranked'");
  });
});

describe('ProfileCitizenshipCard resolves the real viewer relationship', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('the card forwards a viewerId instead of always resolving PUBLIC', () => {
    const card = read('src/components/profile/ProfileCitizenshipCard.jsx');
    expect(card).toContain('viewerId = null');
    expect(card).toContain('passportService.getPassport(userId, viewerId || (isOwner ? userId : null), profile)');
    expect(card).not.toContain('passportService.getPassport(userId, isOwner ? userId : null, profile)');
  });

  test('ProfileFeedGrid threads the current user into the card', () => {
    const grid = read('src/components/profile/ProfileFeedGrid.jsx');
    expect(grid).toContain('viewerId={currentUserId}');
  });
});


describe('Store and help copy read the shared config, never restated literals', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('SubscriptionScreen derives tiers, ids and prices from SUBSCRIPTION_TIERS', () => {
    const src = read('src/screens/SubscriptionScreen.jsx');
    expect(src).toContain('import { SUBSCRIPTION_TIERS }');
    expect(src).toContain('Object.entries(SUBSCRIPTION_TIERS)');
    // The old table hardcoded $24.99/enterprise/10,000 coins while the server
    // charges $19.99 for `premium` and rejects `createSubscription('creator')`.
    expect(src).not.toContain("id: 'enterprise'");
    expect(src).not.toContain("id: 'creator'");
    expect(src).not.toMatch(/price:\s*'\$\d/);
    expect(src).not.toContain('10,000 coins');
  });

  test('HelpCenter verification copy reads CREATOR_VERIFICATION_REQUIREMENTS', () => {
    const src = read('src/screens/Help/HelpCenterScreen.jsx');
    expect(src).toContain('CREATOR_VERIFICATION_REQUIREMENTS.MIN_FOLLOWERS');
    expect(src).not.toContain('at least 1,000 followers');
    expect(src).not.toContain('last 90 days');
  });
});

describe('Offline status screen reads the real queue, never a fixed count', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('OfflineStatusScreen subscribes to the canonical sync engine', () => {
    const s = read('src/screens/OfflineStatusScreen.jsx');
    // It once rendered a hardcoded "Pending writes: 3" — a fabricated number.
    expect(s).not.toContain('Pending writes: 3');
    expect(s).not.toMatch(/>\s*Pending writes:\s*\d/);
    expect(s).toContain('subscribeSyncStatus');
    expect(s).toContain("from '../offline/syncEngine.js'");
  });
});

describe('Composer moderation never claims a pass it did not verify', () => {
  const src = [
    fs.readFileSync(path.join(root, 'src/screens/CreatePost.jsx'), 'utf8'),
    fs.readFileSync(path.join(root, 'src/screens/CreatePost/ComposerPanels.jsx'), 'utf8'),
  ].join('\n');

  test('a failed moderation call renders an "unavailable" state, not "passed"', () => {
    // The catch branch used to dispatch `{ approved: true, fallback: true }`,
    // so an unreachable moderation provider rendered "Content passed
    // moderation" — a fabricated approval. It must surface the unknown state.
    expect(src).not.toContain('approved: true, flags: [], fallback: true');
    expect(src).toContain('unknown: true');
    expect(src).toContain('Moderation check unavailable');
  });

  test('the approval copy is gated on a real approved flag', () => {
    expect(src).toMatch(/state\.moderationStatus\.approved\s*\?[\s\S]*?Content passed moderation/);
  });
});

describe('Admin content list reads the real nested post stats', () => {
  const src = fs.readFileSync(path.join(root, 'src/screens/Admin/AdminContentManagementScreen.jsx'), 'utf8');

  test('views/likes come from posts/{id}.stats, not a fabricated top-level field', () => {
    // Posts store engagement under `stats` (firestoreService writes
    // `stats: { likes, views, ... }`); the admin card read `item.views`/
    // `item.likes`, which never exist, so every row rendered "0 views 0 likes".
    expect(src).toContain('formatStat(item.stats?.views)');
    expect(src).toContain('formatStat(item.stats?.likes)');
    expect(src).not.toContain('{item.views || 0}');
    expect(src).not.toContain('{item.likes || 0}');
  });
});

describe('Admin rank titles are never fabricated from a missing level', () => {
  test('a non-finite level renders "—", not the lowest rank', () => {
    const s = fs.readFileSync(path.join(root, 'src/screens/Admin/AdminVerificationScreen.jsx'), 'utf8');
    expect(s).not.toContain('getRankTitle(applicant.level || 0)');
    expect(s).toContain('Number.isFinite(');
    // The economy queue no longer renders creator levels; it must not invent one.
    const economy = fs.readFileSync(path.join(root, 'src/screens/Admin/AdminEconomyScreen.jsx'), 'utf8');
    expect(economy).not.toContain('getRankTitle(payout.level');
  });
});

describe('Admin aggregate counts never fabricate a measured zero', () => {
  const svc = fs.readFileSync(path.join(root, 'src/services/adminService.js'), 'utf8');
  const dash = fs.readFileSync(path.join(root, 'src/screens/Admin/AdminDashboardScreen.jsx'), 'utf8');

  test('adminService.count returns null (unknown) on failure, not 0', () => {
    // A failed aggregate rendered as 0 showed an unmeasured collection as an
    // empty one; the dashboard printed "0 users" while the query had thrown.
    expect(svc).toContain('return null;');
    expect(svc).not.toMatch(/Returns 0 on failure/);
  });

  test('the dashboard renders an unknown stat as — and revenue as unavailable', () => {
    expect(dash).toContain("value === null || value === undefined");
    expect(dash).toContain("'Unavailable'");
    expect(dash).not.toContain('stats.revenue.toLocaleString()');
    expect(dash).toContain('revenue: null');
  });
});

describe('BottomNav coin balance is unknown, not zero, before the profile loads', () => {
  const src = fs.readFileSync(path.join(root, 'src/components/Shared/BottomNav.jsx'), 'utf8');

  test('an absent balance renders — rather than claiming 0 coins', () => {
    expect(src).toContain('const coinBalance = effectiveUser?.coins ?? null;');
    expect(src).not.toContain('effectiveUser?.coins ?? 0');
    expect(src).toContain('return "—";');
  });
});

describe('MenuScreen and RankingsScreen use the read model, not a Citizen stub', () => {
  test('MenuScreen renders the canonical name/handle and an unknown balance as —', () => {
    const s = fs.readFileSync(path.join(root, 'src/screens/Menu/MenuScreen.jsx'), 'utf8');
    expect(s).not.toContain('activeUser?.displayName || "Citizen"');
    expect(s).not.toContain('activeUser?.username || "citizen"');
    // The name resolves through the read model to a real uid prefix, never a
    // generic "Member"/"Citizen" word.
    expect(s).toContain('resolveActorName(');
    expect(s).toContain('pickHandle(');
    // A missing balance must not claim an empty wallet. Menu reads the
    // authoritative monetization balance, not the world-readable users seed.
    expect(s).not.toMatch(/activeUser\?\.coins\s*:\s*0/);
    expect(s).toContain('const userCoins = typeof coinBalance === "number" ? coinBalance : null;');
    expect(s).toContain('userCoins === null');
    // An unknown level must stay unavailable, not become Level 1 / Citizen.
    expect(s).not.toContain('Number.isFinite(profileLevel) ? profileLevel : 1');
    expect(s).toContain('Level unavailable');
    expect(s).not.toContain('|| "Citizen"} Tier');
  });

  test('RankingsScreen resolves identity through the read model', () => {
    const s = fs.readFileSync(path.join(root, 'src/screens/Rankings/RankingsScreen.jsx'), 'utf8');
    expect(s).not.toContain("item.user?.displayName || item.community?.name || 'Citizen'");
    expect(s).toContain('pickDisplayName(');
    expect(s).toContain('deriveHandle(');
  });
});

describe('Wallet/economy surfaces never fabricate an empty balance', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('WalletScreen shows a retry state, not "0 Coins", when the read fails', () => {
    const s = read('src/screens/Economy/WalletScreen.jsx');
    expect(s).toContain('loadError && !wallet');
    expect(s).toContain("value === null || value === undefined ? '—'");
    // The balance must never be coerced to 0.
    expect(s).not.toContain('(wallet?.availableCoins || user?.coins || 0).toLocaleString()');
  });

  test('walletService.getTransactions fails closed instead of returning []', () => {
    const s = read('src/services/walletService.js');
    expect(s).toContain('[WalletService] getTransactions failed:');
    expect(s).not.toContain('getTransactions fallback');
  });

  test('CoinsScreen renders an unknown balance as —, not 0', () => {
    const s = read('src/screens/CoinsScreen.jsx');
    expect(s).not.toContain("Number(bal?.coins ?? bal?.balance ?? 0)");
    expect(s).toContain("const value = typeof bal === 'number' ? bal : (bal?.coins ?? bal?.balance ?? null);");
    expect(s).toContain('balance === null');
  });

  test('ProfileMetricsGrid renders an unknown coin count as —', () => {
    const s = read('src/components/profile/ProfileMetricsGrid.jsx');
    expect(s).not.toContain('profile?.balance ?? 0;');
    expect(s).toContain('item.count !== null');
    expect(s).toContain("if (num === undefined || num === null) return '—';");
  });

  test('VideoAnalyticsScreen renders an unknown pending payout, not $0.00', () => {
    const s = read('src/screens/VideoAnalyticsScreen.jsx');
    expect(s).not.toContain("(walletRes.value?.pendingCoins || 0) : 0");
    expect(s).toContain('pendingCoins: null');
  });
});

describe('Analytics surfaces never fabricate zeroed metrics on a failed read (N154)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('analyticsStore surfaces the failure instead of an all-zero fallback', () => {
    const s = read('src/store/analyticsStore.js');
    expect(s).not.toContain('Load analytics fallback used');
    expect(s).not.toContain('fallbackAnalytics');
    expect(s).toContain('state.analytics = null');
    expect(s).toContain('state.error =');
  });

  test('analyticsService rethrows a failed read instead of caching fabricated zeros', () => {
    const s = read('src/services/analyticsService.js');
    // The old "resilient fallback" returned (and cached) 0 views / 0 reach /
    // 0 coins as if measured, cleared the caller error branch and poisoned the
    // cache so later reads never retried.
    expect(s).not.toContain('fallbackAnalytics');
    expect(s).toContain('Get user analytics failed');
    expect(s).toMatch(/logger\.error\('Get user analytics failed'[\s\S]*?throw error;/);
  });

  test('ProfileCreatorDashboard renders an unknown metric as —, not 0', () => {
    const s = read('src/components/profile/ProfileCreatorDashboard.jsx');
    expect(s).not.toMatch(/Number\(analytics\?\.totalViews\)\s*\|\|\s*0/);
    expect(s).toContain('readMetric(analytics?.totalViews)');
    expect(s).toContain('readMetric(analytics?.coinsEarned)');
    expect(s).toContain("known ? formatCompact(cell.count) : '—'");
  });

  test('ProfileCreatorDashboard sparkline series never coerce an unrecorded day to 0', () => {
    const s = read('src/components/profile/ProfileCreatorDashboard.jsx');
    // `Number(d.views) || 0` drew a flat-then-spike line through fabricated
    // zeros for days the server never recorded; a series with any unknown point
    // must fall back to the explicit "no trend data" placeholder.
    expect(s).not.toMatch(/Number\(d\.(views|reach|engagement|coins)\)\s*\|\|\s*0/);
    expect(s).toContain('unknownNumber');
    expect(s).toContain('readMetric(point[key])');
    expect(s).toContain('valid[key] && buffers[key].length >= 2 ? buffers[key] : null');
  });
});

describe('Ranking badge aggregates stay unknown when a post counter is missing (N294)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('getUserBadges sums counters via unknownNumber and nulls an incomplete total', () => {
    const s = read('src/services/rankingService.js');
    // `Number(p.stats?.likes || p.likes || 0)` treated a post whose stats block
    // was never written as a measured 0, understating the badge total.
    expect(s).not.toContain('totalLikes += Number(p.stats?.likes || p.likes || 0);');
    expect(s).toContain('const n = unknownNumber(raw);');
    expect(s).toContain('if (!countsComplete) {');
  });
});

describe('Perks screen never derives an XP bar from a fabricated 0 experience (N300)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('PerksRewardsScreen keeps an unwritten experience total unknown', () => {
    const s = read('src/screens/Progression/PerksRewardsScreen.jsx');
    // `Number(profile?.experience) || 0` fed a fabricated 0 into getLevelInfo,
    // rendering a measured "0 XP to Level 2" bar for a profile that stored none.
    expect(s).not.toContain('const experience = Number(profile?.experience) || 0;');
    expect(s).toContain('const hasExperience = experienceRaw != null && Number.isFinite(Number(experienceRaw));');
    expect(s).toContain("{!hasExperience");
    expect(s).toContain('{hasExperience ? (');
  });
});

describe('Story insights and coin leaderboard never fabricate 0 (N299)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('storyService insights read every counter via unknownNumber', () => {
    const s = read('src/services/storyService.js');
    expect(s).not.toContain('comments: story.stats?.comments || 0');
    expect(s).not.toContain('completionRate: story.stats?.completionRate || 0');
    expect(s).toContain('comments: unknownNumber(story.stats?.comments),');
    expect(s).toContain('backTaps: unknownNumber(story.stats?.backTaps),');
  });

  test('the cross-user coin leaderboard is removed (N324)', () => {
    // A leaderboard ordered by `coins` across `users/{uid}` can only run if the
    // balance is world-readable; the balance now lives on users_private/{uid},
    // so the cross-user ranking was removed with it (it had no screen caller).
    const s = read('src/services/monetizationService.js');
    expect(s).not.toContain('getCoinLeaderboard');
    expect(s).not.toContain("orderBy('coins'");
  });
});

describe('Community stats never fabricate 0 for an unwritten counter (N298)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('getCommunityStats reads every counter via unknownNumber and nulls an incomplete engagement total', () => {
    const s = read('src/services/communityService.js');
    // `community.stats?.memberCount || 0` and the weighted `(stats.likes || 0)`
    // sum reported a measured 0 for counters the community doc never wrote.
    expect(s).not.toContain('memberCount: community.stats?.memberCount || 0');
    expect(s).not.toContain('totalEngagement += (stats.likes || 0) + (stats.comments || 0) * 2 + (stats.shares || 0) * 3;');
    expect(s).toContain('memberCount: unknownNumber(community.stats?.memberCount),');
    expect(s).toContain('if (!engagementComplete) totalEngagement = null;');
  });
});

describe('Creator engagement aggregate stays unknown when a post counter is missing (N297)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('analyticsService sums top-post engagement via unknownNumber and nulls an incomplete total', () => {
    const s = read('src/services/analyticsService.js');
    // `sum + (s.likes || 0) + (s.comments || 0) + (s.shares || 0)` treated a
    // post whose stats block was never written as a measured 0 engagement. The
    // sum now lives in `_computeRecentEngagement` (shared by both read paths).
    expect(s).not.toContain('return sum + (s.likes || 0) + (s.comments || 0) + (s.shares || 0);');
    expect(s).toContain('const n = unknownNumber(raw);');
    expect(s).toContain('if (!complete) totalEngagement = null;');
  });
});

describe('Creator payout rows show the real amount and settlement state (N296)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('a withdrawal row never renders a fabricated amount or a hardcoded "Completed"', () => {
    const s = read('src/screens/CreatorPayoutScreen.jsx');
    // `tx.amount?.toLocaleString?.() || tx.amount` printed the raw (possibly
    // undefined) value and a hardcoded "Completed" badge claimed a settlement
    // the ledger never reported.
    expect(s).not.toContain("tx.amount?.toLocaleString?.() || tx.amount");
    expect(s).toContain('unknownNumber(tx.amountMinor)');
    expect(s).toContain('unknownNumber(tx.amount)');
    expect(s).toContain("const label = amt == null ? '—'");
    expect(s).toContain("state === 'completed' || state === 'settled'");
    expect(s).toContain("state === 'pending' || state === 'processing' || state === 'pending_review'");
  });
});

describe('Audio card media session shows the real author, not a fabricated one (N295)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('AudioCard omits the artist for an unknown author instead of inventing one', () => {
    const s = read('src/screens/PostCard/AudioCard.jsx');
    // The OS media card hardcoded artist: 'Arvdoul Creator' for every audio post.
    expect(s).not.toContain("artist: 'Arvdoul Creator'");
    expect(s).toContain('pickDisplayName([authorName], { fallback: null })');
    expect(s).toContain('authorName,');
  });

  test('PostCard passes the real author name into AudioCard', () => {
    const s = read('src/screens/PostCard.jsx');
    expect(s).toMatch(/<AudioCard[\s\S]*?authorName=\{post\.authorName\}[\s\S]*?\/>/);
  });
});

describe('Live post stats never fabricate 0 for an unwritten counter (N293)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('subscribeToPostStats reports unknown counters as null, not 0', () => {
    const s = read('src/services/firestoreService.js');
    // `stats.likes ?? 0` fired a fabricated 0 into PostCard's UPDATE_STATS on
    // every realtime tick for a post whose stats block was never written.
    expect(s).not.toContain('likes: stats.likes ?? 0,');
    expect(s).toContain('likes: unknownNumber(stats.likes),');
    expect(s).toContain('views: unknownNumber(stats.views),');
  });

  test('PostCard keeps its prior count for a null realtime payload', () => {
    const s = read('src/screens/PostCard.jsx');
    expect(s).toContain('likeCount: action.payload.likes ?? state.likeCount');
  });
});

describe('Verification standing bar never fabricates 5% progress (N292)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('an unknown level shows no standing progress, not a 5% floor', () => {
    const s = read('src/components/profile/ProfileVerificationModal.jsx');
    // `(userLevel || 0) / requiredLevel` with `Math.max(5, …)` drew a 5% bar for
    // an account whose level had not loaded — a fabricated standing claim.
    expect(s).not.toContain('((userLevel || 0) / requiredLevel)');
    expect(s).toContain('standingProgress');
    expect(s).toContain('? Math.min(100, Math.max(5, (userLevel / requiredLevel) * 100))');
  });
});

describe('Video analytics chart drops unrecorded days instead of plotting 0 (N291)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('the per-day view series never coerces a missing day to 0', () => {
    const s = read('src/screens/VideoAnalyticsScreen.jsx');
    expect(s).not.toContain('views: d.views || 0');
    expect(s).toContain('.filter((d) => d.views !== null)');
    expect(s).not.toContain('d.views || 0) / seriesMax');
  });
});

describe('Achievement progress is unknown, not a fabricated 0, when unmeasurable (N290)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('a boolean/gate criterion yields null progress, not 0', () => {
    const s = read('src/services/achievementService.js');
    // `let progress = isEarned ? 100 : 0` claimed a measured 0% for criteria
    // (isCreator, isRoyal, hostedLive, hasPassport, …) that have no numeric
    // fraction to measure.
    expect(s).not.toContain('let progress = isEarned ? 100 : 0;');
    expect(s).toContain('let progress = isEarned ? 100 : null;');
    expect(s).toContain('return Math.min(100, Math.round((cur / tgt) * 100));');
  });

  test('both achievement surfaces render a null progress as Locked, not "null%"', () => {
    const screen = read('src/screens/Achievements/AchievementsScreen.jsx');
    expect(screen).toContain("item.progress == null ? (");
    const panel = read('src/components/Shared/QuickAccessPanel.jsx');
    expect(panel).toContain("achievement.progress == null ? 'Locked'");
    expect(panel).toContain('achievement.progress != null && (');
  });
});

describe('Profile/progression surfaces render unknown counts, not 0 (N155)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('ProfileMetricsGrid formatNumber does not fabricate 0 for a missing count', () => {
    const s = read('src/components/profile/ProfileMetricsGrid.jsx');
    expect(s).not.toContain("if (num === undefined || num === null) return '0';");
    expect(s).toContain("if (num === undefined || num === null) return '—';");
    expect(s).not.toContain('profile?.followersCount ?? 0');
  });

  test('RankingsScreen renders an unknown score as —, not 0', () => {
    const s = read('src/screens/Rankings/RankingsScreen.jsx');
    expect(s).not.toContain('item.score?.toLocaleString() || 0');
    expect(s).toContain("typeof item.score === 'number'");
  });

  test('ProgressScreen renders unknown XP/coins as —, not 0', () => {
    const s = read('src/screens/Progression/ProgressScreen.jsx');
    expect(s).not.toContain('Total XP: {(user?.experience || 0).toLocaleString()}');
    expect(s).not.toContain('{user?.coins || 0}');
  });

  test('walletService leaves an unknown balance null instead of 0', () => {
    const s = read('src/services/walletService.js');
    // The balance is read from users_private/{uid} (N324), never the public doc.
    expect(s).not.toContain("Number(userData.coins || userData.coinBalance || 0)");
    expect(s).toContain('const coins = finiteOrNull(balanceData.coins ?? balanceData.coinBalance);');
  });

  test('PostOptionsDrawer does not derive a creator score from follower count', () => {
    const s = read('src/screens/PostOptionsDrawer.jsx');
    expect(s).not.toContain('Math.floor((profile?.followerCount || 0) / 1000)');
  });

  test('WalletScreen sends cash payouts to Creator Earnings', () => {
    const s = read('src/screens/Economy/WalletScreen.jsx');
    expect(s).not.toContain('amount > (wallet?.availableCoins || 0)');
    expect(s).toContain("navigate('/creator-payout')");
    expect(s).toContain('Coins are non-cash spending credits');
  });
});

describe('A count the ledger did not confirm is unknown, never 0 (N156)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('the canonical search formatCount renders unknown as —', () => {
    // The policy now lives in one shared module; search delegates to it.
    const s = read('src/lib/searchUtils.jsx');
    expect(s).toContain('return formatCompactCount(num);');
    const policy = read('src/lib/compactCount.cjs');
    expect(policy).toContain("if (value === null || value === undefined || value === '') return fallback;");
    expect(policy).toContain('if (!Number.isFinite(n)) return fallback;');
    // The old body printed `num.toString()` for anything that reached the end,
    // so an absent count rendered as the literal string "undefined"/"0".
    expect(s).not.toContain('return num.toString();');
    expect(policy).not.toContain('return value.toString();');
  });

  test('search result mapping leaves absent counts null instead of 0', () => {
    const s = read('src/lib/searchUtils.jsx');
    expect(s).not.toContain('followers: result.followers || result.followerCount || 0');
    expect(s).toContain('followers: result.followers ?? result.followerCount ?? null');
  });

  test('search cards do not coerce absent counts to 0 before formatting', () => {
    for (const rel of [
      'src/components/search/CreatorCarousel.jsx',
      'src/components/search/TrendingSection.jsx',
      'src/components/search/SearchResults.jsx',
    ]) {
      const s = read(rel);
      expect(s).not.toMatch(/followers \|\| [\w.]+ \|\| 0/);
      expect(s).not.toMatch(/views \|\| [\w.]+ \|\| 0/);
    }
  });

  test('QuickAccessPanel routes every count through the unknown-safe formatter', () => {
    const s = read('src/components/Shared/QuickAccessPanel.jsx');
    for (const key of ['postCount', 'followerCount', 'followingCount']) {
      expect(s).not.toContain(`value: stats.${key} || 0,`);
      expect(s).toContain(`value: formatCount(stats.${key})`);
    }
  });

  test('monetizationService.getBalance reports unknown as null, not 0', () => {
    const s = read('src/services/monetizationService.js');
    expect(s).not.toContain('if (!userSnap.exists()) return 0;');
    expect(s).not.toContain("log.error('Failed to get balance:', e);\n      return 0;");
    // A null balance cannot be ranked; the lowest title would be fabricated.
    expect(s).toContain('if (balance === null) return null;');
  });

  test('the profile store reads the numeric balance, not a `.coins` off a number', () => {
    const s = read('src/store/profileStore.js');
    expect(s).not.toContain('balanceResult?.coins || 0');
    expect(s).not.toContain('balanceData?.coins || 0');
    expect(s).toContain("balance = typeof balanceResult === 'number' ? balanceResult : null;");
  });

  test('AuthContext mirrors counts as null (unknown), never a fabricated 0', () => {
    const s = read('src/context/AuthContext.jsx');
    expect(s).not.toContain('coins: userProfile?.coins || 0');
    expect(s).not.toContain('postCount: userProfile?.postCount || 0');
    expect(s).toContain('postCount: userProfile?.postCount ?? null');
  });

  test('the tip modal never claims "0 coins" for an unread balance', () => {
    const s = read('src/components/profile/ProfileTipModal.jsx');
    expect(s).not.toContain('setUserBalance(res?.coins || 0)');
    expect(s).toContain('walletService.getWalletOverview(currentUserId)');
    expect(s).toContain('Number.isFinite(spendable) ? spendable : null');
  });

  test('the verification flow never records a fabricated 0 follower count', () => {
    const modal = read('src/components/profile/ProfileVerificationModal.jsx');
    expect(modal).not.toContain('followerCount: profile.followerCount || 0');
    const service = read('src/services/userService.js');
    expect(service).not.toContain('followerCount: Number(applicationData.followerCount || 0)');
    const admin = read('src/screens/Admin/AdminVerificationScreen.jsx');
    expect(admin).not.toContain('Number(applicant.followerCount ?? applicant.followersCount ?? 0)');
  });

  test('PostOptionsDrawer renders an unknown author follower count as —', () => {
    const s = read('src/screens/PostOptionsDrawer.jsx');
    expect(s).not.toContain('followerCount: safePost.followerCount || 0');
    expect(s).toContain('followerCount: safePost.followerCount ?? null');
  });

  test('formatViewCount renders an absent count as —, not 0', () => {
    const s = read('src/utils/videoUtils.js');
    expect(s).not.toContain("    return '0';\n  }");
    expect(s).toContain("if (views === null || views === undefined || typeof views !== 'number' || isNaN(views)) {");
    expect(s).toContain("return '—';");
  });

  test('video surfaces never coerce an absent stat to 0 before formatting', () => {
    for (const rel of [
      'src/components/Videos/VideoCard.jsx',
      'src/screens/VideoDetailScreen.jsx',
      'src/screens/VideosScreen.jsx',
    ]) {
      const s = read(rel);
      expect(s).not.toMatch(/formatViewCount\([\w?.]+ \|\| 0\)/);
      expect(s).not.toMatch(/stats\?\.(views|likes|comments|shares) \|\| 0/);
    }
  });

  test('videoService keeps an absent stat unknown, never a fake 0', () => {
    const s = read('src/services/videoService.js');
    expect(s).not.toContain('likes: item.stats?.likes ?? item.likes ?? 0');
    expect(s).toContain('likes: item.stats?.likes ?? item.likes ?? null');
  });

  test('the reels action rail never fabricates a 0 stat', () => {
    const s = read('src/screens/ReelsScreen.jsx');
    expect(s).not.toContain('likes: v.likes ?? v.stats?.likes ?? 0');
    expect(s).toContain('likes: v.likes ?? v.stats?.likes ?? null');
    expect(s).not.toContain('(currentReel.stats.likes || 0).toLocaleString()');
  });

  test('VideoActionRail defaults a missing stat to null, not 0', () => {
    const s = read('src/components/Videos/VideoActionRail.jsx');
    expect(s).not.toContain('likes = 0,');
    expect(s).toContain('likes = null,');
  });

  test('CreatePost analytics preview has no fabricated metrics or growth rate', () => {
    const s = read('src/screens/CreatePost/CreatorInsightsDrawer.jsx');
    expect(s).not.toContain('analyticsData?.totalViews ?? 0');
    expect(s).not.toContain('analyticsData?.coinsEarned ?? 0');
    // `: 12` invented a "+12% this week" growth rate when no delta was known.
    expect(s).not.toContain('Math.round(analyticsData.changes.engagement) : 12');
  });

  test('StoriesScreen renders an unknown view total as —, not 0', () => {
    const s = read('src/screens/StoriesScreen.jsx');
    expect(s).not.toContain('viewsCount: String(storiesArr[0]?.stats?.views || 0)');
    expect(s).not.toContain('currentStory.viewsCount ?? 0}');
  });

  test('comment surfaces keep an absent like total unknown', () => {
    const videoComments = read('src/components/Videos/VideoComments.jsx');
    expect(videoComments).not.toContain('{comment.likes || 0}');
    expect(videoComments).not.toContain('{reply.likes || 0}');
    const commentsDrawer = read('src/screens/CommentsDrawer.jsx');
    expect(commentsDrawer).not.toContain('formatCount(comment.likes || 0)');
  });

  test('ProfileFeedGrid comment counts go through the unknown-safe helper', () => {
    const s = read('src/components/profile/ProfileFeedGrid.jsx');
    expect(s).not.toContain('{item.comments || 0}');
    expect(s).toContain('const commentCount = useCallback');
  });

  test('PerksRewardsScreen never claims an empty treasury for an unknown balance', () => {
    const s = read('src/screens/Progression/PerksRewardsScreen.jsx');
    expect(s).not.toContain('const userCoins = Number(profile?.coins) || 0;');
    expect(s).toContain('const canAfford = userCoins != null && userCoins >= g.coins;');
  });

  test('PostAnalyticsScreen reads the real `stats` shape and renders unknown as —', () => {
    const s = read('src/screens/PostAnalyticsScreen.jsx');
    // These top-level fields are never written; reading them fabricated "0".
    expect(s).not.toContain('postDoc.viewsCount || postDoc.views || 0');
    expect(s).not.toContain('postDoc.likesCount || postDoc.likes?.length || 0');
    expect(s).toContain('postDoc.stats?.views');
    // The "Virality Score" was a High/Medium/Normal bucket invented from the
    // view count; it now renders the server's real `trendingScore` (or
    // "Unavailable"), never a fabricated label.
    expect(s).not.toContain('Virality Score');
    expect(s).not.toMatch(/> 1000 \? 'High'/);
    expect(s).toContain('metrics.trendingScore');
  });

  test('PostCard analytics panel and comment preview do not fabricate a 0', () => {
    const s = read('src/screens/PostCard.jsx');
    expect(s).not.toContain('(postAnalytics.totalViews || 0)');
    expect(s).not.toContain('(postAnalytics.totalLikes || 0)');
    expect(s).not.toContain('View all {totalComments} comments');
    // The engagement reducer must not shift an unknown total from a fake 0.
    expect(s).not.toContain('likeCount: state.likeCount + (action.payload ? 1 : -1)');
  });

  test('PollCard renders an unknown vote total as —', () => {
    const s = read('src/screens/PostCard/PollCard.jsx');
    expect(s).not.toContain('{(opt.votes ?? 0).toLocaleString()} votes');
  });

  test('analyticsService sums engagement from the real `stats` shape', () => {
    const s = read('src/services/analyticsService.js');
    expect(s).not.toContain("p.likesCount || p.likes || 0");
    expect(s).toContain('const s = p.stats || {};');
  });

  test('postService.getPost unwraps the firestoreService envelope', () => {
    const s = read('src/services/postService.js');
    expect(s).not.toContain('return await this.fs.getPost(postId);');
    expect(s).toContain('return res.post;');
  });

  test('community/event/admin counts render an unknown total as —', () => {
    for (const f of [
      'src/screens/Community/CommunityDirectoryScreen.jsx',
      'src/screens/Community/CommunityDetailScreen.jsx',
      'src/screens/Event/EventDiscoveryScreen.jsx',
      'src/screens/Event/EventDetailScreen.jsx',
    ]) {
      expect(read(f)).not.toMatch(/stats\?\.(memberCount|activityScore|attendeeCount)\s*\|\|\s*0/);
    }
  });

  test('VideoAnalyticsScreen maps per-video counts from `stats`', () => {
    const s = read('src/screens/VideoAnalyticsScreen.jsx');
    expect(s).not.toContain('views: p.views || 0,');
    expect(s).not.toContain('likes: p.likeCount || 0,');
    expect(s).toContain('p.stats?.likes ?? p.likeCount');
  });

  test('SavedScreen does not map a fabricated `likes` field nothing renders', () => {
    // The saved-items list never displays a like count, so `likes: p.likeCount || 0`
    // (and a hardcoded `likes: 0` for videos) invented engagement on every card.
    const s = read('src/screens/SavedScreen.jsx');
    expect(s).not.toContain('likes: p.likeCount || 0,');
    expect(s).not.toMatch(/likes:\s*0,/);
  });

  test('LiveScreen viewer counts are unknown (null), never a fabricated 0', () => {
    const s = read('src/screens/LiveScreen.jsx');
    expect(s).not.toContain('const [viewerCount, setViewerCount] = useState(0)');
    expect(s).not.toContain('const [watchViewers, setWatchViewers] = useState(0)');
  });

  test('CreatorDashboard renders unmeasured metrics as —', () => {
    const s = read('src/screens/Profile/CreatorDashboardScreen.jsx');
    expect(s).not.toContain("value: analytics?.totalViews || 0");
    expect(s).not.toContain("value: analytics?.totalEngagement || 0");
    expect(s).not.toContain("Number(analytics?.coinsEarned || 0).toLocaleString()");
    expect(s).toContain("if (typeof num !== 'number' || Number.isNaN(num)) return '—';");
  });

  test('CreatorPayoutScreen keeps an unknown balance unknown', () => {
    const s = read('src/screens/CreatorPayoutScreen.jsx');
    expect(s).not.toContain('const [balance, setBalance] = useState(0)');
    expect(s).not.toContain("Number(b?.coins || b?.balance || 0)");
    expect(s).not.toContain('100% secure payouts');
  });

  test('ProfileSystemRoadmapModal does not turn absent XP into 0', () => {
    const s = read('src/components/profile/ProfileSystemRoadmapModal.jsx');
    expect(s).not.toContain('const currentXp = profile?.experience || profile?.xp || 0;');
    expect(s).toContain('XP not yet recorded');
    // Royal eligibility dimensions stay unknown, not a fabricated 0/requirement.
    expect(s).not.toContain("Number(profile?.activeDaysCount || profile?.activeDays || 0)");
    expect(s).toContain("{known ? row.current : '—'}");
  });

  test('CollectionsScreen does not offer a Public/Private control the rules cannot honour', () => {
    // `collections` is owner-scoped in firestore.rules (read/update/delete all
    // require resource.data.userId == uid()), so a "Public" folder is readable
    // by nobody. The toggle collected a flag the service dropped and no read
    // path honoured — a dead control claiming a visibility that does not exist.
    const s = read('src/screens/CollectionsScreen.jsx');
    expect(s).not.toContain('isPrivate');
    expect(s).not.toContain('private or public folders');
    expect(s).toContain('Only you');
  });
  test('VideoCard reads the real comment stat key', () => {
    const s = read('src/components/Videos/VideoCard.jsx');
    expect(s).not.toContain('formatViewCount(video?.commentsCount)');
    expect(s).toContain('video?.comments ?? video?.commentsCount');
  });

  test('CreatorPayoutScreen renders unknown earnings as "—", never a fabricated 0', () => {
    const s = read('src/screens/CreatorPayoutScreen.jsx');
    expect(s).toContain("useState({ gifts: null, ads: null, other: null })");
    expect(s).toContain("earnings.gifts == null ? '—'");
    expect(s).toContain("earnings.ads == null ? '—'");
    expect(s).toContain("ledgerSummary?.totalPaidCents == null ? '—'");
    expect(s).not.toContain('Number(tx.amount) || 0');
    expect(s).toContain('const amount = unknownNumber(tx.amount);');
  });

  test('AdminVerificationScreen treats an absent strike count as unknown, not 0', () => {
    // `strikesCount` is written only on `communities`; a verification applicant
    // never carries it, so `?? 0` fabricated a clean "0 strikes ✓" and passed
    // the strike gate. Unknown must fail the gate closed.
    const s = read('src/screens/Admin/AdminVerificationScreen.jsx');
    expect(s).not.toContain('Number(applicant.strikesCount ?? 0)');
    expect(s).toContain('applicant.strikesCount == null ? null');
    expect(s).toContain('strikesCount !== null && strikesCount <=');
  });

  test('analytics coinsEarned/engagement are derived live, never the never-incremented stored 0', () => {
    // `profile_analytics.coinsEarned`/`totalEngagement` are seeded to 0 at
    // creation and NO writer increments them, so reading the stored field
    // reported a fabricated measured "0 coins earned" / "0 engagement" for a
    // creator who actually has a wallet balance and post engagement. Both are
    // now derived live: coins from the wallet balance on `users/{uid}`,
    // engagement from the creator's recent public posts.
    const svc = read('src/services/analyticsService.js');
    // The fabricated stored reads are gone.
    expect(svc).not.toContain('coinsEarned: data.coinsEarned || 0');
    expect(svc).not.toContain("coinsEarned: typeof data.coinsEarned === 'number' ? data.coinsEarned : null");
    expect(svc).not.toContain("totalEngagement: typeof data.totalEngagement === 'number' ? data.totalEngagement : null");
    // The live derivation is wired in.
    expect(svc).toContain('_readLiveCoinBalance(userId)');
    expect(svc).toContain('_computeRecentEngagement(userId');
    expect(svc).toContain('coinsEarned: liveCoins');
    expect(svc).toContain('totalEngagement: liveEngagement.totalEngagement');
    const screen = read('src/screens/VideoAnalyticsScreen.jsx');
    expect(screen).not.toContain('total: data.coinsEarned || 0');
    expect(screen).toContain('total: resolvedRevenueTotal');
  });

  test('the profile_analytics seed carries only the counters trackProfileView maintains', () => {
    // Only `views`/`reach` are incremented in the daily series; a seeded
    // `engagement: 0` / `coins: 0` rendered as a measured flat zero sparkline
    // for a creator with no engagement reading. The seed must not fabricate
    // per-day engagement/coins either.
    const fn = fs.readFileSync(path.join(root, 'functions/analytics.js'), 'utf8');
    expect(fn).not.toContain('views: 1, reach: 1, engagement: 0, coins: 0');
    expect(fn).not.toContain('engagement: todayStats.engagement || 0');
    expect(fn).not.toContain('coins: todayStats.coins || 0');
    expect(fn).toContain('dailyStats: { [today]: { views: 1, reach: isNewReach ? 1 : 0 } }');
  });
});

describe('CreatePost publish fails closed without a real identity', () => {
  const src = fs.readFileSync(path.join(root, 'src/screens/CreatePost/postPublishPipeline.js'), 'utf8');

  test('publishPost never mints a synthetic uid or placeholder author name', () => {
    expect(src).not.toContain('arvdoul_uid');
    expect(src).not.toContain('`user_${Date.now().toString(36)}`');
    expect(src).not.toContain('"Arvdoul Creator"');
    expect(src).toContain('You must be signed in to publish');
  });
});

describe('Author identity is never fabricated across write + hydrate paths', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('CreatePost derives the author name/handle from real identity only', () => {
    const src = read('src/screens/CreatePost/postPublishPipeline.js');
    expect(src).not.toContain('"Arvdoul User"');
    expect(src).not.toContain('`user_${userNow.uid.slice(0, 8)}`');
    expect(src).toContain('resolveActorName([userNow.displayName, userNow.name, userNow.username], userNow.uid)');
    expect(src).toContain('deriveHandle(userNow.username) || deriveHandle(userNow.email)');
  });

  test('firestoreService derives names/handles via the read model, never literals', () => {
    const src = read('src/services/firestoreService.js');
    expect(src).not.toContain("'Arvdoul User'");
    expect(src).not.toContain('`user_${uid.slice(0, 8)}`');
    expect(src).not.toContain('`user_${postData.authorId?.slice(0,8)}`');
    expect(src).toContain('resolveActorName([me.displayName, auth?.currentUser?.displayName, me.username], uid)');
    expect(src).toContain("deriveHandle(me.username) || deriveHandle(me.email)");
  });

  test('HomeScreen.hydratePost never invents "Arvdoul User"', () => {
    const src = read('src/screens/HomeScreen.jsx');
    expect(src).not.toContain("'Arvdoul User'");
    expect(src).toContain('resolveActorName([post.authorName, post.authorUsername], authorId)');
  });

  test('commentService never mints User_<uid> / user_<uid> identities', () => {
    const src = read('src/services/commentService.js');
    expect(src).not.toContain('`User_${userId.slice(0, 8)}`');
    expect(src).not.toContain('`user_${userId.slice(0, 8)}`');
    expect(src).toContain('resolveActorName([options.userName], userId)');
    expect(src).toContain("deriveHandle(options.userUsername) || ''");
  });

  test('SavedScreen + videoService use the read model for saved-item authors', () => {
    const saved = read('src/screens/SavedScreen.jsx');
    expect(saved).not.toContain("|| 'creator'");
    expect(saved).toContain('deriveHandle(p.authorHandle)');
    const video = read('src/services/videoService.js');
    expect(video).toContain('username: deriveHandle(data.authorUsername)');
    expect(video).not.toContain("username: data.authorUsername || 'creator'");
  });

  test('liveService never stamps a comment author "Anonymous"', () => {
    // An unresolved author must stay null; the LiveScreen render site then
    // shows the real uid prefix rather than a fabricated "Anonymous"/"User".
    const src = read('functions/live.js');
    expect(src).not.toContain("|| 'Anonymous'");
    expect(src).toContain('const displayName = user?.displayName || user?.username || null;');
  });

  test('LiveScreen resolves a real host name, never a "Streamer" placeholder', () => {
    const src = read('src/screens/LiveScreen.jsx');
    expect(src).not.toContain("|| 'Streamer'");
    expect(src).not.toContain("|| 'User'");
    expect(src).toMatch(/resolveActorName\(\s*\[[^\]]+\],\s*stream\?\.userId/);
  });

  test('moderation + monetization reports never write "Arvdoul user"', () => {
    const mod = read('functions/moderation.js');
    expect(mod).not.toContain("'Arvdoul user'");
    expect(mod).toContain("reporter.username || reporter.displayName || reporter.name || null");
    const mon = read('functions/monetization.js');
    expect(mon).not.toContain("'Arvdoul user'");
    expect(mon).toContain('reporter.username || reporter.displayName || null');
  });

  test('the notification fallback body is a real sentence, not "<name> like"', () => {
    const src = read('functions/notifications.js');
    expect(src).not.toContain('`${senderName} ${notificationData.type}`');
    expect(src).toContain('sent you a notification');
  });

  test('the admin moderation queue never renders an undefined reporter handle', () => {
    const src = read('src/screens/Admin/AdminModerationQueueScreen.jsx');
    expect(src).not.toContain('@{report.reporterName}');
    expect(src).not.toContain('@{selectedReport.reportedItemName}');
    expect(src).toContain('const reporterLabel = (report)');
    expect(src).toContain('const reportedItemLabel = (report)');
  });
});

describe('firestoreService.createPost fails closed on identity', () => {
  const src = fs.readFileSync(path.join(root, 'src/services/firestoreService.js'), 'utf8');

  test('never signs in anonymously or trusts a caller-supplied authorId', () => {
    // A missing session used to trigger `signInAnonymously` (a throwaway uid
    // that owns the post but is never the real author) and, failing that, a
    // fallback that accepted `postData.authorId` verbatim — both fabricate the
    // author. The service must require a real signed-in uid.
    expect(src).not.toContain('signInAnonymously');
    expect(src).not.toContain("currentUser = { uid: postData.authorId");
    expect(src).not.toContain('|| postData.authorPhoto');
    expect(src).toContain('User not authenticated. Please sign in to publish.');
  });
});

describe('CreatePost media upload fails closed — never persists a session-scoped URL', () => {
  const src = [
    fs.readFileSync(path.join(root, 'src/screens/CreatePost/postMediaPipeline.js'), 'utf8'),
    fs.readFileSync(path.join(root, 'src/screens/CreatePost/createPostStorage.js'), 'utf8'),
  ].join('\n');

  test('a failed Storage upload does not fall back to a data: URL', () => {
    expect(src).not.toContain('convertFileToDataURL');
    expect(src).not.toContain('Storage upload fallback to data URL');
    expect(src).not.toContain('Storage upload timed out');
  });

  test('a `blob:`/`data:` URL is never stored as a post media URL', () => {
    expect(src).toMatch(/\.startsWith\(['"]blob:['"]\)/);
    expect(src).toMatch(/\.startsWith\(['"]data:['"]\)/);
  });

  test('uploadMedia surfaces a failure instead of resolving partial media', () => {
    expect(src).toContain('failures.push(');
    expect(src).toContain('if (failures.length > 0)');
    expect(src).toContain('throw new Error(failures[0])');
    expect(src).not.toContain('Background media upload fallback');
  });

  test('a generated blob: thumbnail is uploaded or dropped, never persisted', () => {
    expect(src).toContain('generateVideoThumbnailBlob');
    expect(src).toContain('return uploadedThumb.downloadURL;');
    expect(src).toContain('thumbnail: thumbUrl || uploadRes.downloadURL');
  });

  test('firestoreService.createPost drops blob:/data: media as defense in depth', () => {
    // Even a caller that hand-builds a post must not be able to persist a
    // session-scoped URL into `posts/{id}.media`.
    const svc = fs.readFileSync(path.join(root, 'src/services/firestoreService.js'), 'utf8');
    expect(svc).toMatch(/val\.startsWith\(['"]blob:['"]\)\s*\|\|\s*val\.startsWith\(['"]data:['"]\)/);
  });
});

describe('Creator dashboard never fabricates growth rate or active days (N172)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('analyticsService leaves growthRate/activeDays unknown, never a measured 0', () => {
    // Nothing computes a growth rate into `profile_analytics`, and active days
    // live on the user doc (`activeDaysCount`), never the analytics doc. The
    // old `growthRate: 0` / `activeDays: <post count>` rendered a permanent
    // green "+0.0%" and a streak derived from the number of recent posts.
    const svc = read('src/services/analyticsService.js');
    expect(svc).not.toContain('growthRate: 0,');
    expect(svc).not.toContain('growthRate: data.growthRate || 0');
    expect(svc).toContain("growthRate: typeof data.growthRate === 'number' ? data.growthRate : null");
    expect(svc).not.toContain('activeDays: topPosts.length > 0 ? Math.min(topPosts.length, days) : 0');
    expect(svc).not.toContain('activeDays: data.activeDays || 0');
    expect(svc).toContain("activeDays: typeof data.activeDays === 'number' ? data.activeDays : null");
  });

  test('period-over-period changes are unknown (null), never a fabricated 0%', () => {
    // With no previous period (or a zero baseline) there is no measured change;
    // the old all-zero default and `: 0` fallbacks rendered a confident "0%".
    const svc = read('src/services/analyticsService.js');
    expect(svc).not.toContain('views: previousTotalViews > 0 ? ((analytics.totalViews - previousTotalViews) / previousTotalViews) * 100 : 0');
    expect(svc).toContain('views: previousTotalViews > 0 ? ((analytics.totalViews - previousTotalViews) / previousTotalViews) * 100 : null');
    const screen = read('src/screens/VideoAnalyticsScreen.jsx');
    expect(screen).not.toContain('viewsChange: data.changes?.views || 0');
    expect(screen).not.toContain('change: 0,');
  });

  test('the dashboard only renders a growth rate that is a real number', () => {
    const s = read('src/screens/Profile/CreatorDashboardScreen.jsx');
    expect(s).not.toContain('analytics?.growthRate !== undefined');
    expect(s).toContain("typeof analytics?.growthRate === 'number'");
  });

  test('the dashboard reads active days from the profile, not the analytics doc', () => {
    const s = read('src/screens/Profile/CreatorDashboardScreen.jsx');
    expect(s).not.toContain('{analytics.activeDays} days');
    expect(s).toContain('typeof activeDaysCount === \'number\' ? `${activeDaysCount} days` : \'—\'');
    expect(s).toContain('profileSupplement?.activeDaysCount ?? null');
  });

  test('the identity mirror carries the canonical activeDaysCount', () => {
    const ctx = read('src/context/AuthContext.jsx');
    expect(ctx).toContain('activeDaysCount: userProfile?.activeDaysCount ?? userProfile?.activeDays ?? null');
  });

  test('the server seed and store fallback never fabricate growth/active days', () => {
    const fn = read('functions/analytics.js');
    expect(fn).not.toContain('growthRate: 0,');
    expect(fn).not.toContain('activeDays: 1,');
    const store = read('src/store/analyticsStore.js');
    expect(store).not.toContain('state.growthRate = 0;');
    expect(store).not.toContain('state.activeDays = 0;');
  });

  test('PerksRewardsScreen does not floor an unknown active-day count to 1', () => {
    const s = read('src/screens/Progression/PerksRewardsScreen.jsx');
    expect(s).not.toContain('Number(profile?.activeDaysCount || profile?.activeDays) || 1');
  });
});

describe('Creator ranking never fabricates a percentile from an unmaintained field (N174)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('getCreatorRanking only ranks a positive, maintained score', () => {
    // `profile_analytics.coinsEarned` is never incremented server-side, so the
    // old `orderBy('coinsEarned')` ranked every creator against all-zero data
    // and handed out an arbitrary "Top 1%" label.
    const svc = read('src/services/analyticsService.js');
    expect(svc).toContain("typeof userScore === 'number' && userScore > 0");
    expect(svc).not.toContain("label: 'New Creator'");
    expect(svc).toContain("label: null,");
  });

  test('N480 — a failed ranking read is unknown, never a measured totalCreators of 0', () => {
    // `getUserAnalytics` caught a ranking failure and returned
    // `{ rank: null, totalCreators: 0, percentile: null }` — a fabricated
    // measured population of 0 (and keys the real result never has). The
    // honest shape reports the ranking as unavailable.
    const svc = read('src/services/analyticsService.js');
    expect(svc).not.toContain('totalCreators: 0');
    // Both the `getUserAnalytics` catch and `getCreatorRanking`'s own catch must
    // report an unknown population, never a measured 0.
    expect((svc.match(/position: null,\s*percentile: null,\s*label: null,\s*total: null/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(svc).not.toMatch(/position: null,\s*percentile: null,\s*label: null,\s*total: 0/);
  });

  test('the dashboard does not default an absent rank to "New Creator"', () => {
    const s = read('src/screens/Profile/CreatorDashboardScreen.jsx');
    expect(s).not.toContain("ranking.label || 'New Creator'");
  });
});

describe('Follower growth is never an invented straight line (N176)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('getFollowerGrowth returns only measured snapshots', () => {
    // With no `user_daily_stats` snapshots the old code fabricated a flat
    // straight line from `followerCount / days`, presenting an invented trend
    // as measured. It now returns [] until real snapshots exist.
    const svc = read('src/services/analyticsService.js');
    expect(svc).not.toContain('estimatedDailyGrowth');
    expect(svc).not.toContain('Fallback (legacy behavior): estimated growth');
  });
});

describe('Ranking pagination and trend honesty (N178)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('rankingService pages with a bounded limit + slice, not startAfter(offset)', () => {
    // `startAfter(offset)` passes a raw number to the modular SDK, which treats
    // it as a field value compared against `score` — silently dropping page 2+.
    const svc = read('src/services/rankingService.js');
    expect(svc).not.toMatch(/startAfter\(offset\)/);
    expect(svc).toContain('limit(offset + RANKING_CONFIG.PAGE_SIZE)');
  });

  test('an unmeasured ranking trend stays null, never a fabricated 0', () => {
    const svc = read('src/services/rankingService.js');
    expect(svc).not.toMatch(/trend: data\.trend \|\| 0/);
    // No stored per-period trend exists yet, so every row reports `trend: null`
    // (the screen renders "no data") instead of a fabricated 0 or "−".
    expect(svc).toContain('trend: null');
    const screen = read('src/screens/Rankings/RankingsScreen.jsx');
    expect(screen).toContain('if (trend == null)');
  });
});

describe('New-creator analytics fallback never invents a series or a reach estimate (N181)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('the new-creator fallback ships no synthetic daily series', () => {
    // The fallback used to build a `days`-long all-zero series with a single
    // final spike, which the chart and the dashboard sparkline rendered as
    // measured per-day data. It now reports no series until real snapshots exist.
    const svc = read('src/services/analyticsService.js');
    expect(svc).not.toContain('dailyStats[dailyStats.length - 1].views = totalViews;');
    expect(svc).not.toContain("views: 0,\n            reach: 0,\n            engagement: 0,\n            coins: 0,");
  });

  test('reach is the measured counter, never max(views, followers)', () => {
    // `Math.max(totalViews, followerCount)` presented an estimate as a
    // measurement whenever the real sharded reach counter was absent.
    const svc = read('src/services/analyticsService.js');
    expect(svc).not.toContain('Math.max(totalViews, followerCount)');
  });

  test('an absent totalViews renders unknown, not a fabricated 0', () => {
    const screen = read('src/screens/VideoAnalyticsScreen.jsx');
    expect(screen).not.toContain('totalViews: data.totalViews || 0');
    expect(screen).toContain("totalViews: typeof data.totalViews === 'number' ? data.totalViews : null");
  });
});

describe('Displayed amounts/counts render unknown, never a fabricated 0 (N183)', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('the shared unknownNumber helper distinguishes 0 from unknown', async () => {
    const { unknownNumber } = await import('../lib/unknownNumber.js');
    expect(unknownNumber(0)).toBe(0);
    expect(unknownNumber('0')).toBe(0);
    expect(unknownNumber(12)).toBe(12);
    expect(unknownNumber('1,200')).toBe(null);
    expect(unknownNumber(undefined)).toBe(null);
    expect(unknownNumber(null)).toBe(null);
    expect(unknownNumber('')).toBe(null);
    expect(unknownNumber(NaN)).toBe(null);
    expect(unknownNumber(Infinity)).toBe(null);
    expect(unknownNumber(false)).toBe(null);
  });

  test('admin economy renders payout/transaction amounts through the guard', () => {
    const src = read('src/screens/Admin/AdminEconomyScreen.jsx');
    expect(src).not.toContain('formatCoinsAsUsd(payout.amount || 0)');
    expect(src).not.toContain('formatCoinsAsUsd(tx.amount || 0)');
    // The approval toast must not announce a fabricated "$0.00" when the server
    // omitted the settled amount.
    expect(src).not.toContain('Number(result.usdAmount || 0).toFixed(2)');
    expect(src).toContain('unknownNumber');
  });

  test('conversation settings never asserts a 0 member count', () => {
    const src = read('src/screens/ConversationSettingsScreen.jsx');
    expect(src).not.toContain('participants?.length || 0');
    expect(src).toContain('unknownNumber');
  });

  test('question answers do not coerce a missing upvote count to 0', () => {
    const src = read('src/screens/PostCard/QuestionCard.jsx');
    expect(src).not.toContain('answer.upvotes || 0');
    expect(src).toContain('unknownNumber(answer.upvotes)');
  });

  test('QuestionCard does not default a missing viewer reputation to 0', () => {
    // `userReputation = 0` fabricated a "Your reputation: 0" line when the
    // parent passed null (unknown). PostCard passes null when the value is not
    // a number, so the prop default must be null and render "—".
    const src = read('src/screens/PostCard/QuestionCard.jsx');
    expect(src).not.toContain('userReputation = 0,');
    expect(src).toContain('userReputation = null,');
  });
});

describe('N184 — no fabricated counts sweep (round 2)', () => {
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
  test('highlights, sounds, collections, community and progress counts render unknown, not 0', () => {
    const cases = [
      ['src/screens/Profile/HighlightsScreen.jsx', 'highlight.storyCount || 0'],
      ['src/components/Videos/VideoBottomSheet.jsx', 'col.itemCount || 0'],
      ['src/screens/Community/CommunityDetailScreen.jsx', 'bannedUsers?.length || 0'],
      ['src/screens/Admin/AdminCommunityManagementScreen.jsx', 'Number(comm.strikesCount) || 0'],
      ['src/screens/Progression/ProgressScreen.jsx', 'levelInfo?.xpToNext || 0'],
      ['src/screens/Progression/ProgressScreen.jsx', 'levelInfo?.progress || 0'],
      // A missing visa list / never-read tip total must render unknown, not a
      // measured 0 (or a raw `undefined.toLocaleString()` throw).
      ['src/screens/Citizenship/PassportScreen.jsx', 'filter(s => s.verified).length || 0'],
      ['src/screens/Spaces/SpacesScreen.jsx', 'tipsTotalCoins.toLocaleString()'],
    ];
    for (const [file, literal] of cases) {
      const src = read(file);
      expect(src).not.toContain(literal);
      expect(src).toContain('unknownNumber');
    }
  });

  test('the sound card claims no reel usage, because no writer records it', () => {
    // `sounds/{id}.reelsCountNum` had no writer (nothing links a published reel
    // back to its sound), so a card that rendered "N Reels" always showed a
    // fabricated 0. The field and the label are gone; a count must not return
    // without a real server aggregate behind it.
    const src = read('src/screens/Sounds/SoundsScreen.jsx');
    expect(src).not.toContain('reelsCount');
    const svc = read('src/services/soundService.js');
    expect(svc).not.toContain('reelsCountNum:');
  });
});

describe('Identity — no external avatar service, no invented handle', () => {
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

  test('the quick-access panel never leaks the display name to ui-avatars.com', () => {
    const src = read('src/components/Shared/QuickAccessPanel.jsx');
    // An external avatar service receives the user's display name as a query
    // param — a third-party data leak that also bypasses the shared fallback.
    expect(src).not.toContain('ui-avatars.com');
    expect(src).toContain('getSafeAvatarUrl');
  });

  test('VideoComments never invents a "user" handle for a missing username', () => {
    const src = read('src/components/Videos/VideoComments.jsx');
    expect(src).not.toContain("username: c.userUsername || 'user'");
    expect(src).toContain('deriveHandle(c.userUsername)');
    expect(src).not.toContain('@{replyTo.user.username}');
  });

  test('SavedScreen routes author avatars through resolveAvatarUrl', () => {
    const src = read('src/screens/SavedScreen.jsx');
    expect(src).not.toContain("p.authorPhoto || '/assets/default-profile.png'");
    expect(src).not.toContain("v.creator?.avatar || '/assets/default-profile.png'");
    expect(src).toContain('resolveAvatarUrl');
  });
});

describe('Analytics — per-day metrics stay unknown, not a fabricated 0', () => {
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

  test('getEngagementTrends keeps an unrecorded day null', () => {
    const src = read('src/services/analyticsService.js');
    expect(src).not.toContain('engagement: stat.engagement || 0');
    expect(src).not.toContain('likes: stat.likes || 0');
    expect(src).toContain("const asKnown = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);");
    expect(src).toContain('engagement: asKnown(stat.engagement)');
    expect(src).toContain('reach: asKnown(stat.reach)');
  });
});

describe('N184 — no fabricated counts sweep (round 4)', () => {
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

  test('CoinsScreen transaction rows never render a fabricated amount', () => {
    const src = read('src/screens/CoinsScreen.jsx');
    expect(src).not.toContain('tx.amount?.toLocaleString?.() ?? tx.amount');
    expect(src).toContain('unknownNumber(tx.amount)');
    expect(src).toContain("amount == null ? '—'");
  });

  test('QuestionCard bounty and reputation coerce through unknownNumber', () => {
    const src = read('src/screens/PostCard/QuestionCard.jsx');
    expect(src).not.toContain('question?.bounty ?? 0');
    expect(src).not.toContain('getReputationLevel(userReputation)');
    expect(src).not.toContain("typeof userReputation === 'number' ? userReputation : '—'");
    expect(src).toContain('unknownNumber(question?.bounty)');
    expect(src).toContain('unknownNumber(userReputation)');
    // N384: an absent reputation must not be coerced to a fabricated 0 that
    // then renders a "Unestablished" badge for an unmeasured score.
    expect(src).not.toContain('unknownNumber(userReputation) ?? 0');
  });
});

describe('N184 — no fabricated counts sweep (round 3)', () => {
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

  test('wallet ledger rows never fabricate a 0 amount', () => {
    const src = read('src/screens/Economy/WalletScreen.jsx');
    expect(src).not.toContain('(tx.amount || 0)');
    expect(src).toContain('unknownNumber(tx.amount)');
    // An unreadable amount renders as an explicit unavailable state.
    expect(src).toContain("amount == null ? '—'");
  });

  test('post analytics counters render unknown, not 0', () => {
    const src = read('src/services/firestoreService.js');
    expect(src).toContain('totalLikes: unknownNumber(stats.likes)');
    expect(src).toContain('totalComments: unknownNumber(stats.comments)');
    expect(src).toContain('totalShares: unknownNumber(stats.shares)');
    expect(src).not.toMatch(/totalLikes: stats\.likes \|\| 0/);
  });
});

describe('N314 — liveService never reports a peak-viewer metric no writer maintains', () => {
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

  test('startLiveStream does not seed a stats.peakViewers counter', () => {
    // `peakViewers` was written once (0) at creation and never updated by any
    // writer, so every read reported a measured "peak 0" for a stream that had
    // thousands of viewers. The genuine, writer-maintained counters stay.
    const src = read('functions/live.js');
    expect(src).not.toMatch(/peakViewers\s*:/);
    expect(src).not.toMatch(/stats\?\.peakViewers/);
    // The maintained counters must still be seeded.
    expect(src).toContain('totalViewers: 0,');
    expect(src).toContain('totalTips: 0,');
    expect(src).toContain('totalGifts: 0,');
    expect(src).toContain('coinsEarned: 0,');
  });

  test('endLiveStream, getLiveEarnings and getLiveAnalytics omit peakViewers', () => {
    const src = read('src/services/liveService.js');
    expect(src).not.toMatch(/peakViewers,/);
    expect(src).not.toMatch(/peakViewers\s*:/);
  });
});

describe('N320 — lifetime earnings are never a fabricated measured zero', () => {
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

  test('NEW_USER_DEFAULTS does not seed totalEarned', () => {
    // No server path increments a lifetime-earnings counter, so a seeded 0
    // renders as a *measured* "0 earned" on the wallet/creator surfaces. Absent
    // must mean unknown, not zero.
    expect(NEW_USER_DEFAULTS.totalEarned).toBeUndefined();
    const cfg = read('src/shared/levelConfig.cjs');
    expect(cfg).not.toMatch(/^\s*totalEarned:\s*0,/m);
  });

  test('the users create rule does not pin totalEarned (so it stays unknown)', () => {
    const rules = read('firestore.rules');
    const start = rules.indexOf("allow create: if isOwner(userId)");
    const block = rules.slice(start, rules.indexOf(']);', rules.indexOf('contributionScore', start)));
    expect(block).not.toContain("get('totalEarned', null)");
  });

  test('createUserProfile does not seed totalEarned on a new account', () => {
    const src = read('src/services/userService.js');
    expect(src).not.toMatch(/totalEarned:\s*NEW_USER_DEFAULTS\.totalEarned/);
  });

  test('the wallet and creator surfaces render absent earnings as unknown, not 0', () => {
    // QuickAccessPanel already guards `!= null`; WalletScreen now reads the
    // creator cash balance and renders "—" when that callable is unavailable.
    const qap = read('src/components/Shared/QuickAccessPanel.jsx');
    expect(qap).toContain('userStats.totalEarned != null');
    const wallet = read('src/screens/Economy/WalletScreen.jsx');
    expect(wallet).toContain('creatorEarningsService.getCashBalance()');
    expect(wallet).toContain("creatorCash ? formatMoneyMinor(creatorCash.lifetimeEarnedMinor) : '—'");
    expect(wallet).not.toContain("wallet?.totalEarned == null ? '—'");
  });
});

describe('N343 — ProfileProgression never fabricates a "0 XP" bar from a missing XP value', () => {
  const src = fs.readFileSync(path.join(root, 'src/components/profile/ProfileProgression.jsx'), 'utf8');
  test('the experience prop does not default to a fabricated 0', () => {
    // `experience = 0` made `getLevelInfo(0)` render "0 XP earned / 100 XP to
    // Level N" for a profile that stores a level but no XP — a fabricated
    // measured zero, the exact class the component doc claims to avoid.
    expect(src).not.toMatch(/experience\s*=\s*0\b/);
    expect(src).toMatch(/experience\s*=\s*null\b/);
  });
  test('the XP curve is consulted only when a real XP value exists', () => {
    expect(src).not.toMatch(/getLevelInfo\(\s*experience\s*\|\|\s*0\s*\)/);
    expect(src).toContain('getLevelInfo(validExperience)');
    expect(src).toContain('validExperience !== null');
  });
  test('the XP bar is gated on the resolved XP info, not the level alone', () => {
    expect(src).toContain('const hasBar = progress !== null;');
    expect(src).toContain('{hasBar && (');
  });
});

describe('N384 — QuestionCard reputation badge uses the canonical 0-100 bands', () => {
  const src = fs.readFileSync(path.join(root, 'src/screens/PostCard/QuestionCard.jsx'), 'utf8');

  test('no local reputation threshold table diverging from REPUTATION_BANDS', () => {
    // A local table (100/500/1000/5000) once used a scale the canonical
    // 0-100 reputation model can never reach, so the badge never fired below
    // 100 and mislabelled a 100 as "Skilled".
    expect(src).not.toMatch(/reputation\s*>=\s*5000/);
    expect(src).not.toMatch(/reputation\s*>=\s*1000/);
    expect(src).not.toMatch(/label:\s*'Legend'/);
  });

  test('the badge is derived from the canonical getReputationBand', () => {
    expect(src).toContain('getReputationBand');
    expect(src).toContain("from '../../services/levelSystemService.js'");
  });

  test('an absent reputation does not coerce to a fabricated 0', () => {
    expect(src).not.toMatch(/getReputationLevel\(unknownNumber\([^)]*\)\s*\?\?\s*0\)/);
  });
});

describe('N385 — no placeholder date word in place of an absent timestamp', () => {
  test('CreatorPayoutScreen renders "—", not "Recent", for an absent createdAt', () => {
    const src = fs.readFileSync(path.join(root, 'src/screens/CreatorPayoutScreen.jsx'), 'utf8');
    expect(src).not.toMatch(/:\s*'Recent'\s*}/);
    expect(src).toContain("if (!tx.createdAt) return '—';");
    expect(src).toContain("Number.isNaN(d.getTime()) ? '—'");
  });
});

describe('N386 — video project "Recent Projects" shows a real relative save time', () => {
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

  test('a saved project stores a real timestamp, not a display string', () => {
    const src = read('src/screens/VideoEditor/VideoEditorScreen.jsx');
    expect(src).not.toMatch(/updatedAtText\s*:/);
    expect(src).toMatch(/updatedAt:\s*new Date\(\)\.toISOString\(\)/);
  });

  test('the header derives the label from the timestamp and never defaults to "Just now"', () => {
    const src = read('src/screens/VideoEditor/components/EditorHeader.jsx');
    // A stored "Just now" string claimed a project saved days ago was just saved.
    expect(src).not.toMatch(/updatedAtText/);
    expect(src).not.toMatch(/formatSavedAt\([^)]*\)\s*\|\|\s*'Just now'/);
    expect(src).toContain('formatSavedAt(p.updatedAt)');
  });
});

describe('N388 — ProfileHeroSection creator pill uses the canonical identity badge', () => {
  const src = fs.readFileSync(path.join(root, 'src/components/profile/ProfileHeroSection.jsx'), 'utf8');

  test('the pill label is derived, not the literal "Top Creator"', () => {
    // 'Top Creator' is reserved for creators at LEVEL_GATES.verifiedPriority;
    // the literal claimed that standing for every creator regardless of level.
    expect(src).toMatch(/getIdentityBadge/);
    expect(src).toMatch(/creatorLabel/);
    expect(src).not.toMatch(/>\s*Top Creator\s*</);
  });
});

describe('N389 — saved items / collections show a real date, not "Recently"', () => {
  const saved = fs.readFileSync(path.join(root, 'src/screens/SavedScreen.jsx'), 'utf8');
  const collections = fs.readFileSync(path.join(root, 'src/screens/CollectionsScreen.jsx'), 'utf8');
  const svc = fs.readFileSync(path.join(root, 'src/services/firestoreService.js'), 'utf8');

  test('an absent save timestamp renders "—", never "Recently"', () => {
    expect(saved).not.toMatch(/savedAt:\s*[^,]*\|\|\s*'Recently'/);
    expect(saved).toContain("formatSavedDate(p.savedAt)");
    expect(saved).toContain("formatSavedDate(v.savedAt)");
    expect(saved).toMatch(/item\.savedAt \|\| '—'/);
  });

  test('collections fall back to "—" for a missing updatedAt', () => {
    expect(collections).not.toMatch(/:\s*'Recently'/);
    expect(collections).toMatch(/c\.lastUpdated \|\| '—'/);
  });

  test('getSavedPosts preserves the real savedAt timestamp', () => {
    expect(svc).toMatch(/savedAt:\s*entry\.savedAt \|\| null/);
  });
});

describe('N390 — Marketplace does not render a zero-star rating as if measured', () => {
  const src = fs.readFileSync(path.join(root, 'src/screens/Marketplace/MarketplaceScreen.jsx'), 'utf8');

  test('a product with no reviews shows "No reviews yet", not a bare 0 rating', () => {
    expect(src).toMatch(/prod\.rating > 0/);
    expect(src).toMatch(/No reviews yet/);
    // The unconditional `{prod.rating} ({prod.reviewsCount})` rendered "0 (0)".
    expect(src).not.toMatch(/<Star className="w-3\.5 h-3\.5 fill-yellow-400" \/> \{prod\.rating\} \(\{prod\.reviewsCount\}\)/);
  });

  test('"N sold" is only shown once a sale has happened', () => {
    expect(src).toMatch(/prod\.salesCount > 0/);
  });
});

describe('N391 — PassportScreen renders "—" instead of a fabricated civic identity', () => {
  const src = fs.readFileSync(path.join(root, 'src/screens/Citizenship/PassportScreen.jsx'), 'utf8');

  test('a missing citizen tier / rank / name is not laundered into a concrete standing', () => {
    // The screen defaulted a missing tier to 'Resident'/'Platform Resident',
    // the holder name to 'Citizen Holder', the handle to 'State Resident' and
    // the rank to 'Arrival' — asserting standing the profile may not have.
    expect(src).not.toMatch(/citizenTier\?\.tier \|\| '(Resident|Platform Resident)'/);
    expect(src).not.toMatch(/displayName \|\| 'Citizen Holder'/);
    expect(src).not.toMatch(/'State Resident'/);
    expect(src).not.toMatch(/rankTitle \|\| 'Arrival'/);
    expect(src).toMatch(/citizenTier\?\.tier \|\| '—'/);
    expect(src).toMatch(/rankTitle \|\| '—'/);
  });
});

describe('N392 — missing timestamps are omitted, not claimed as "just now"', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('PostCard omits the posted-at label when createdAt is absent', () => {
    const s = read('src/screens/PostCard.jsx');
    expect(s).not.toMatch(/catch \{ return 'just now'; \}/);
    expect(s).toMatch(/postedDateTime && \(/);
    expect(s).toMatch(/<time dateTime=\{postedDate\?\.toISOString\(\)\}>\{postedDateTime\}<\/time>/);
  });

  test('CommentsDrawer renders no age rather than "just now" for a timeless comment', () => {
    const s = read('src/screens/CommentsDrawer.jsx');
    expect(s).not.toMatch(/if \(!comment\?\.createdAt\) return 'just now'/);
    expect(s).toMatch(/\{timeAgo && <span/);
  });

  test('ProjectDetailScreen returns null for an absent timestamp', () => {
    const s = read('src/screens/Collaboration/ProjectDetailScreen.jsx');
    expect(s).not.toMatch(/if \(!value\) return 'just now'/);
    expect(s).toMatch(/if \(!value\) return null;/);
  });
});

describe('N393 — community member lists use the read model, not synthetic "Citizen_xxxxx" names', () => {
  const src = fs.readFileSync(path.join(root, 'src/screens/Community/CommunitySettingsScreen.jsx'), 'utf8');

  test('a member without a display name is "Member", never `Citizen_<id>`', () => {
    expect(src).not.toMatch(/Citizen_\$\{/);
    expect(src).toMatch(/resolveActorName\(\[info\?\.displayName, info\?\.name\], id\)/);
  });
});

describe('N394 — event countdown, post stats/ranking and author placeholders are not fabricated', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('EventCard shows no "TBD" placeholder for an unknown date', () => {
    const s = read('src/screens/PostCard/EventCard.jsx');
    expect(s).not.toMatch(/text: 'TBD'/);
    expect(s).not.toMatch(/format\(startDate, 'MMM d'\) : 'TBD'/);
  });

  test('HomeScreen.hydratePost leaves an absent createdAt/stats/ranking absent', () => {
    const s = read('src/screens/HomeScreen.jsx');
    expect(s).not.toContain("post.createdAt || new Date()");
    expect(s).not.toContain('stats: post.stats || { likes: 0, comments: 0, shares: 0 }');
    expect(s).toMatch(/rankingMetadata: post\.rankingMetadata \?\? null/);
  });

  test('QuestionCard and PollsScreen fall back to "Member", never "Anonymous"', () => {
    const q = read('src/screens/PostCard/QuestionCard.jsx');
    expect(q).not.toContain("answer.userName || 'Anonymous'");
    expect(q).toContain("resolveActorName([answer.userName], answer.userId)");
    const p = read('src/screens/Polls/PollsScreen.jsx');
    expect(p).not.toContain("poll.creator?.name || 'Anonymous'");
  });
});

describe('N395 — named-user surfaces resolve identity through the read model', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('NotificationsScreen never labels a person "User"/"Follower"/"Suggested"', () => {
    const s = read('src/screens/NotificationsScreen.jsx');
    expect(s).not.toContain("|| 'User'");
    expect(s).not.toContain("|| 'Follower'");
    expect(s).not.toContain("|| 'Suggested'");
    expect(s).not.toContain("|| 'user'");
    expect(s).toContain("resolveActorName([reqUser.displayName, reqUser.username, reqUser.name], reqUser.id || reqUser.uid || reqId)");
  });

  test('AdminUserManagementScreen falls back to "Member", never "User"', () => {
    const s = read('src/screens/Admin/AdminUserManagementScreen.jsx');
    expect(s).not.toContain("u.displayName || 'User'");
    expect(s).toContain("resolveActorName([u.displayName, u.username], u.id || u.uid)");
  });

  test('LoginScreen welcome toast omits the name when it is unknown', () => {
    const s = read('src/screens/LoginScreen.jsx');
    expect(s).not.toContain("userInfo?.displayName || 'User'");
    expect(s).toContain("pickDisplayName([userInfo?.displayName, userInfo?.name, userInfo?.username], { fallback: null })");
  });

  test('VibeAudienceModal and ConversationSettings resolve a searched/member name', () => {
    const audience = read('src/components/vibes/studio/VibeAudienceModal.jsx');
    expect(audience).not.toContain("|| 'User'");
    expect(audience).toContain('resolveActorName([u.displayName, u.name, u.username], id)');
    const settings = read('src/screens/ConversationSettingsScreen.jsx');
    expect(settings).not.toContain("directPeerProfile?.displayName || 'User'");
    expect(settings).toContain('resolveActorName([directPeerProfile?.displayName, directPeerProfile?.username]');
  });

  test('CommentsDrawer never labels a commenter or the viewer "User"', () => {
    const s = read('src/screens/CommentsDrawer.jsx');
    expect(s).not.toContain("comment.userName || 'User'");
    expect(s).toContain("resolveActorName([comment?.userName], comment?.userId)");
  });
});

describe('N396 — discovery shortcuts claim no ranking they do not compute', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('SearchScreen discovery cards are navigation, not fabricated trend claims', () => {
    const s = read('src/screens/SearchScreen.jsx');
    expect(s).not.toContain("'Trending Reels'");
    expect(s).not.toContain("'Most viewed this week'");
    expect(s).not.toContain("'Viral Posts'");
    expect(s).not.toContain("'Most shared'");
    expect(s).not.toContain("'Top Creators'");
    // Cards are real controls wired to a handler.
    expect(s).toContain('onClick={() => onSelect?.(item.key)}');
    expect(s).toContain('<SpotlightHubs onSelect={handleCategoryClick}');
  });
});

describe('N397 — TitlesScreen renders the granted title or nothing', () => {
  const src = fs.readFileSync(path.join(root, 'src/screens/Titles/TitlesScreen.jsx'), 'utf8');

  test('a profile with no granted title is not shown as "Resident"/"Citizen Resident"', () => {
    // The screen defaulted the active title to the Level-1 'Resident' standing
    // and the civic badge to 'Citizen Resident'/'Verified Sovereign' — asserting
    // a rank the platform had not granted.
    expect(src).not.toMatch(/\|\| 'Resident'/);
    expect(src).not.toContain("'Citizen Resident'");
    expect(src).not.toContain("'Verified Sovereign'");
    expect(src).toContain("const activeTitleObj = profile?.primaryTitle");
    expect(src).toContain("{profile?.isVerified ? 'Verified' : 'Unverified'}");
  });
});

describe('N398 — profile surfaces render real identity or a neutral blank', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('ProfileCitizenshipCard does not assert a "Resident" tier when unknown', () => {
    const s = read('src/components/profile/ProfileCitizenshipCard.jsx');
    expect(s).not.toContain("{passport.citizenTier?.tier || 'Resident'}");
    expect(s).toContain("{passport.citizenTier?.tier || '—'}");
  });

  test('ProfileFeaturedSection resolves the creator name through the read model', () => {
    const s = read('src/components/profile/ProfileFeaturedSection.jsx');
    expect(s).not.toContain("profile?.displayName || 'Creator'");
    expect(s).toContain("pickDisplayName([profile?.displayName, profile?.name], { fallback: '—' })");
  });

  test('ProfileQRCodeModal resolves handle + name without "user"/"Creator"', () => {
    const s = read('src/components/profile/ProfileQRCodeModal.jsx');
    expect(s).not.toContain("profile?.username || 'user'");
    expect(s).not.toContain("profile?.displayName || profile?.name || 'Creator'");
    expect(s).toContain("pickHandle([profile?.username, profile?.handle]) || ''");
  });

  test('ProfileAvatar accessible name carries no invented identity label', () => {
    const s = read('src/components/profile/ProfileAvatar.jsx');
    expect(s).not.toContain("name || 'User'");
    expect(s).not.toContain("name || 'Member'");
    expect(s).toContain("aria-label={name ? `${name}'s avatar");
  });

  test('ProfileTipModal records real party names, never "Creator"/"Supporter"', () => {
    const s = read('src/components/profile/ProfileTipModal.jsx');
    expect(s).not.toContain("recipient.displayName || recipient.username || 'Creator'");
    expect(s).not.toContain("currentUser.displayName || currentUser.username || 'Supporter'");
    expect(s).toContain("pickDisplayName([recipient?.displayName, recipient?.username], { fallback: null })");
  });
});

describe('N399 — poll options and event host never fabricate a label', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('PollCard does not label a malformed option "Option"', () => {
    const s = read('src/screens/PostCard/PollCard.jsx');
    expect(s).not.toMatch(/text:\s*opt\??\.text\s*\?\?\s*['"]Option['"]/);
    expect(s).toMatch(/text:\s*opt\??\.text\s*\?\?\s*opt\??\.label\s*\?\?\s*['"]—['"]/);
  });

  test('EventCard does not render "Unknown host" for a missing host', () => {
    const s = read('src/screens/PostCard/EventCard.jsx');
    expect(s).not.toContain("'Unknown host'");
    expect(s).toContain('{hostDisplay &&');
  });
});

describe('N400 — marketplace seller + review count are real or absent', () => {
  const src = fs.readFileSync(path.join(root, 'src/screens/Marketplace/MarketplaceScreen.jsx'), 'utf8');

  test('a seller with no name is not labelled "Seller"', () => {
    expect(src).not.toContain("prod.creator?.name || 'Seller'");
    expect(src).not.toContain("selectedProduct.creator?.name || 'Seller'");
    expect(src).toContain("pickDisplayName([prod.creator?.name, prod.creator?.displayName, prod.creator?.username], { fallback: '—' })");
  });

  test('an unknown review count is omitted, not claimed as 0', () => {
    expect(src).not.toContain("unknownNumber(prod.reviewsCount) ?? 0");
    expect(src).toContain("unknownNumber(prod.reviewsCount) != null");
  });
});

describe('N401 — messaging/call identity is real or a uid prefix', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('messagesService stores senderName only when real', () => {
    const s = read('src/services/messagesService.js');
    expect(s).not.toContain("senderName: sender.displayName || 'User'");
    expect(s).toContain("senderName: pickDisplayName([sender.displayName, sender.username], { fallback: null })");
  });

  test('callService never labels an unresolved peer "User"', () => {
    const s = read('src/services/callService.js');
    expect(s).not.toContain("name: 'User'");
    expect(s).not.toContain("profile.displayName || profile.username || 'User'");
    expect(s).toContain("pickDisplayName([profile.displayName, profile.username]");
  });

  test('ChatScreen resolves sender labels, never a generic "User"', () => {
    const s = read('src/screens/ChatScreen.jsx');
    expect(s).not.toMatch(/\|\| 'User'/);
    expect(s).toContain('resolveSenderLabel');
  });

  test('MessagingScreen request rows resolve a real name or uid prefix', () => {
    const s = read('src/screens/MessagingScreen.jsx');
    expect(s).not.toContain("req.senderName || 'Unknown user'");
    expect(s).toContain("pickDisplayName([req.senderName]");
  });

  test('MessageBubble fallback initial is neutral, not "U"', () => {
    const s = read('src/components/messaging/MessageBubble.jsx');
    expect(s).not.toContain("(senderName?.[0] || 'U')");
    expect(s).toContain("(senderName?.[0] || '?')");
  });
});

describe('N402 — auth identity and remaining surfaces never assert a generic "User"', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('AuthContext derives the session name from real data or the uid prefix', () => {
    const s = read('src/context/AuthContext.jsx');
    expect(s).not.toMatch(/\|\| 'User'/);
    expect(s).toContain('const resolvedDisplayName =');
    expect(s).toContain('!isPlaceholderProfileName(candidate)');
    expect(s).toContain('|| uidLabel;');
  });

  test('authService never seeds "User" as a display name', () => {
    const s = read('src/services/authService.js');
    expect(s).not.toMatch(/\|\| 'User'/);
    expect(s).toContain('`user ${String(user.uid).slice(0, 6)}`');
  });

  test('ProfileHeroSection resolves name/handle without ' + "'User'/'user'", () => {
    const s = read('src/components/profile/ProfileHeroSection.jsx');
    expect(s).not.toMatch(/\|\| 'User'/);
    expect(s).not.toContain("deriveHandle(displayName) || 'user'");
    expect(s).toContain('pickDisplayName([profile?.displayName, profile?.name]');
  });

  test('QuickAccessPanel / GiftScreen / CommunityDetail resolve member identity', () => {
    expect(read('src/components/Shared/QuickAccessPanel.jsx')).not.toContain('currentUser?.displayName || "User"');
    expect(read('src/screens/GiftScreen.jsx')).not.toContain("recipient?.name || 'User'");
    expect(read('src/screens/Community/CommunityDetailScreen.jsx')).not.toContain("member.displayName || 'User'");
  });
});

describe('N403 — remaining identity placeholders are resolved or neutral', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('messagingStore optimistic sender is null when unknown', () => {
    expect(read('src/store/messagingStore.js')).not.toContain("senderName: displayName || 'Unknown'");
  });

  test('RankingsScreen a11y label resolves the entrant, never "Unknown"', () => {
    const s = read('src/screens/Rankings/RankingsScreen.jsx');
    expect(s).not.toContain("|| item.community?.name || 'Unknown'");
    expect(s).toContain('pickDisplayName([item.user?.displayName, item.user?.username, item.community?.name]');
  });

  test('EditProfile / ProfileMy avatar fallbacks are not "Citizen"', () => {
    expect(read('src/screens/Profile/EditProfileScreen.jsx')).not.toContain("formData.displayName || 'Citizen'");
    expect(read('src/screens/Profile/ProfileMyScreen.jsx')).not.toContain("deriveHandle(currentUser?.email) || 'Citizen'");
  });

  test('CommunitySettings does not assert a "Guest" role', () => {
    expect(read('src/screens/Community/CommunitySettingsScreen.jsx')).not.toContain("myRole || 'Guest'");
  });

  test('GroupInfo resolves the added member name through the read model', () => {
    const s = read('src/screens/GroupInfoScreen.jsx');
    expect(s).not.toContain("targetUser.displayName || 'Member'");
    expect(s).toContain('resolveActorName([req.displayName, req.username], req.userId)');
  });
});

describe('N404 — monetization stats do not fabricate a balance/level for an unknown uid', () => {
  test('getMonetizationStats returns null (unknown), never balance 0 / level 1', () => {
    const s = fs.readFileSync(path.join(root, 'src/services/monetizationService.js'), 'utf8');
    expect(s).not.toContain("return { balance: 0, level: { level: 1, progress: 0 }, totalTransactions: 0 };");
    expect(s).toContain('return { balance: null, level: null, totalTransactions: null };');
  });
});

describe('N405 — identity derivation never invents a civic/creator name', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('deriveProfileIdentity defaults to no fabricated display name', () => {
    const s = read('src/services/profileReadModel.js');
    expect(s).not.toContain("displayFallback = 'Citizen'");
    expect(s).toContain('const displayName = resolvedDisplayName || (resolvedId ? `user ${String(resolvedId).slice(0, 6)}` : \'—\');');
  });

  test('public/preview screens pass a null display fallback', () => {
    expect(read('src/screens/Profile/ProfilePublicScreen.jsx')).not.toContain("displayFallback: 'Creator'");
    expect(read('src/screens/Profile/ProfilePreviewScreen.jsx')).not.toContain("displayFallback: 'Arvdoul Citizen'");
  });

  test('AboutScreen resolves a nameless profile to the real uid prefix, never "Arvdoul Citizen" (N504)', () => {
    // The About (details) surface still coerced a missing display name to the
    // literal 'Arvdoul Citizen' — a fabricated civic identity, while the
    // canonical `deriveProfileIdentity` and the sibling ProfilePreviewScreen
    // resolve the real uid prefix.
    const s = read('src/screens/Profile/AboutScreen.jsx');
    expect(s).not.toContain("fallback: 'Arvdoul Citizen'");
    expect(s).toContain('`user ${String(targetId).slice(0, 6)}`');
  });

  test('userService derives name/handle from the uid prefix, never Member/Creator/creator', () => {
    const s = read('src/services/userService.js');
    expect(s).not.toContain("(isSelfUser ? 'Member' : 'Creator')");
    expect(s).not.toContain(": 'creator')");
    expect(s).toContain('`user ${String(targetUid).slice(0, 6)}`');
  });
});

describe('N407 — notification/actor labels never say "Someone"/"Unknown"', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('resolveActorName falls back to a uid prefix, never a generic word', () => {
    const s = read('src/services/profileReadModel.js');
    expect(s).toContain('export function resolveActorName');
    expect(s).toContain("return userId ? `user ${String(userId).slice(0, 6)}` : '—';");
  });

  test('client services/screens derive actor labels from real data or the uid prefix', () => {
    for (const rel of [
      'src/services/userService.js',
      'src/services/storyService.js',
      'src/services/messagesService.js',
      'src/services/commentService.js',
      'src/services/notificationsService.js',
      'src/components/Shared/IncomingCallBanner.jsx',
      'src/screens/ChatScreen.jsx',
    ]) {
      expect(read(rel)).not.toContain("'Someone'");
    }
  });

  test('cloud functions do not fabricate a "Someone"/"Unknown" actor', () => {
    for (const rel of [
      'functions/comments.js',
      'functions/notifications.js',
      'functions/monetization.js',
    ]) {
      const s = read(rel);
      expect(s).not.toContain("'Someone'");
      expect(s).not.toContain("'Unknown'");
    }
  });
});

describe('N408 — no unbacked cryptographic / audit claims in the UI', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('the passport border stamp is earned, not unconditionally verified', () => {
    const s = read('src/services/passportService.js');
    expect(s).not.toContain('Permanent right of passage and cryptographic peer clearance');
    expect(s).toContain('const hasIdentityCredential = isVerified === true');
    expect(s).toContain('issuedAt: hasIdentityCredential ? issueDate : null');
  });

  test('no screen claims cryptographic stamping/attestation', () => {
    for (const rel of [
      'src/screens/Citizenship/PassportScreen.jsx',
      'src/screens/Titles/TitlesScreen.jsx',
      'src/screens/Achievements/AchievementsScreen.jsx',
    ]) {
      expect(read(rel).toLowerCase()).not.toContain('cryptograph');
    }
  });
});

describe('N409 — graph/comment/feed surfaces never assert a generic "Creator"/"User"', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('socialGraphService resolves an absent name to the uid prefix, not "Creator"', () => {
    const s = read('src/services/socialGraphService.js');
    expect(s).not.toContain("pickDisplayName([raw.displayName, raw.name], { fallback: 'Creator' })");
    expect(s).toContain('`user ${String(raw.id || raw.uid || \'\').slice(0, 6)}`');
  });

  test('VideoComments and ProfileFeedGrid never fabricate an author name', () => {
    const v = read('src/components/Videos/VideoComments.jsx');
    expect(v).not.toContain("pickDisplayName([c.userName], { fallback: 'User' })");
    const p = read('src/components/profile/ProfileFeedGrid.jsx');
    expect(p).not.toContain("item.authorName], { fallback: 'Creator' })");
  });
});

describe('N410 — verification/reward surfaces do not overstate what the platform verifies', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('ProfileVerificationModal describes a reviewed creator badge, not identity "establishment"', () => {
    const s = read('src/components/profile/ProfileVerificationModal.jsx');
    expect(s).not.toContain('established the authentic identity');
    expect(s).not.toContain("'Verified Member'");
    expect(s).toContain('reviewed this creator');
  });

  test('Titles/Achievements do not label a locked item "Audited"', () => {
    const t = read('src/screens/Titles/TitlesScreen.jsx');
    expect(t).not.toContain("'Granted' : 'Audited'");
    const a = read('src/screens/Achievements/AchievementsScreen.jsx');
    expect(a).not.toContain('Audit Status');
  });

  test('OfflineStatusScreen renders an unknown time as a dash, not "Unknown"', () => {
    const s = read('src/screens/OfflineStatusScreen.jsx');
    expect(s).not.toMatch(/catch \{ return 'Unknown'; \}/);
  });
});

describe('N411 — the passport identity strip is not a fabricated machine-readable zone', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('passportService exposes identityLines, not an ICAO-9303 mrtdLines', () => {
    const s = read('src/services/passportService.js');
    expect(s).not.toContain('mrtdLine2');
    expect(s).not.toContain('5ARV0001014M9912316');
    expect(s).toContain('identityLines: [identityLine1, identityLine2]');
  });

  test('PassportScreen renders identityLines and no hardcoded MRZ tail', () => {
    const s = read('src/screens/Citizenship/PassportScreen.jsx');
    expect(s).not.toContain('mrtdLines');
    expect(s).not.toContain('5ARV0001014M9912316');
    expect(s).toContain('passport.identityLines?.[0]');
  });
});

describe('N412 — the menu footer does not assert an unverifiable version/production status', () => {
  const src = fs.readFileSync(path.join(root, 'src/screens/Menu/MenuScreen.jsx'), 'utf8');

  test('no "v3.0.0 Pro • 100% Production Ready" claim', () => {
    expect(src).not.toContain('Production Ready');
    expect(src).not.toContain('v3.0.0');
  });
});

describe('N413 — profile/reel surfaces do not label an unknown author as "Creator"', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('ReelsScreen resolves an unknown reel author to a uid prefix, not "Creator"', () => {
    const s = read('src/screens/ReelsScreen.jsx');
    expect(s).not.toContain("currentReel.creator.name || 'Creator'");
    expect(s).toContain("currentReel.creator.id ? `user ${String(currentReel.creator.id).slice(0, 6)}`");
  });

  test('ProfilePublicScreen social-context name comes from the read model', () => {
    const s = read('src/screens/Profile/ProfilePublicScreen.jsx');
    expect(s).not.toContain("effectiveProfile?.displayName || 'Creator'");
  });

  test('ProfileVerificationModal submits a resolved applicant name, not a generic "Creator"', () => {
    const s = read('src/components/profile/ProfileVerificationModal.jsx');
    expect(s).not.toContain("applicantName: profile.displayName || 'Creator'");
  });

  test('avatar/video-creator surfaces do not label an unknown person "Member"/"Creator"', () => {
    const avatar = read('src/components/profile/ProfileAvatar.jsx');
    expect(avatar).not.toContain("'Member'");
    const info = read('src/components/Videos/VideoCreatorInfo.jsx');
    expect(info).not.toContain("creator.name || 'Creator'");
    const modal = read('src/components/profile/ProfileVerificationModal.jsx');
    expect(modal).not.toContain("pendingApplication.category || 'Creator'");
  });
});

describe('N414 — username generator and identity copy do not assert unverified uniqueness', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('EditProfileScreen re-checks availability instead of claiming "guaranteed unique"', () => {
    const s = read('src/screens/Profile/EditProfileScreen.jsx');
    expect(s).not.toContain('title="Generate a guaranteed unique username via userService"');
    expect(s).not.toContain("setFormData(prev => ({ ...prev, username: uniqueUser }));\n      setUsernameAvailability('available');");
    expect(s).toContain('const res = await userService.checkUsernameAvailability(raw, uid);');
  });

  test('QR scanner / QR modal drop the "100% reliable"/"100% unique" claims', () => {
    expect(read('src/components/profile/ProfileQRScannerModal.jsx')).not.toContain('100% reliable');
    expect(read('src/components/profile/ProfileQRCodeModal.jsx')).not.toContain('100% unique global identity code');
  });

  test('userService does not describe a random-suffixed handle as "guaranteed"', () => {
    expect(read('src/services/userService.js')).not.toContain('// Guaranteed fallback');
  });
});

describe('N415 — no residual fabricated identity defaults in read model / verification', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('resolveAvatarUrl does not pass a literal "User" name', () => {
    const s = read('src/services/profileReadModel.js');
    expect(s).not.toContain("getSafeAvatarUrl(photoURL, displayName || 'User'");
  });

  test('avatar helpers do not default a display name to "User"', () => {
    const s = read('src/utils/avatarUtils.js');
    expect(s).not.toMatch(/displayName = 'User'/);
    expect(s).not.toContain("return 'U';");
    expect(read('src/services/userService.js')).not.toMatch(/displayName = 'User'/);
  });

  test('verification applications do not persist "Applicant"/"Creator"', () => {
    const s = read('src/services/userService.js');
    expect(s).not.toContain("applicationData.applicantName || applicationData.displayName || 'Applicant'");
    expect(s).not.toContain("applicationData.category || 'Creator'");
  });
});

describe('N416 — no fabricated person/era labels on list, event, sound and passport surfaces', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('sound lists show a neutral placeholder, never an invented "Unknown artist"', () => {
    const s = read('src/screens/Sounds/SoundsScreen.jsx');
    expect(s).not.toContain("'Unknown artist'");
  });

  test('reposts resolve the original author from real data, never "Original author"', () => {
    const s = read('src/screens/PostCard.jsx');
    expect(s).not.toContain("'Original author'");
    expect(s).toContain('resolveActorName');
  });

  test('event roster resolves attendee names, never an invented "Attendee"', () => {
    const s = read('src/screens/Event/EventDetailScreen.jsx');
    expect(s).not.toContain("'Attendee'");
    expect(s).not.toContain("'attendee'");
    expect(s).toContain('resolveActorName');
  });

  test('passport never mints a CITIZEN handle or Genesis/Epoch issuance date', () => {
    const svc = read('src/services/passportService.js');
    expect(svc).not.toContain("'CITIZEN'");
    expect(svc).not.toContain("'Genesis Era'");
    expect(svc).not.toContain("'Epoch I'");
    const screen = read('src/screens/Citizenship/PassportScreen.jsx');
    expect(screen).not.toContain("'CITIZEN'");
    expect(screen).not.toContain("'Genesis Era'");
    expect(screen).not.toContain("'Perpetual'");
    expect(screen).not.toContain("'Registered'");
  });

describe('N417 — no generic person-word fallback ("Member"/"Creator") on named-user surfaces', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const files = [
    'src/screens/NotificationsScreen.jsx',
    'src/screens/Admin/AdminUserManagementScreen.jsx',
    'src/screens/PostCard/QuestionCard.jsx',
    'src/screens/BlockedAccountsScreen.jsx',
    'src/screens/Rankings/RankingsScreen.jsx',
    'src/screens/Polls/PollsScreen.jsx',
    'src/screens/GroupInfoScreen.jsx',
    'src/screens/Profile/ConnectionsScreen.jsx',
    'src/screens/StoriesScreen.jsx',
    'src/screens/Community/CommunityDetailScreen.jsx',
    'src/screens/Community/CommunitySettingsScreen.jsx',
    'src/components/Shared/TopAppBar.jsx',
    'src/screens/Menu/MenuScreen.jsx',
    'src/screens/CommentsDrawer.jsx',
    'src/store/profileStore.js',
  ];

  test('no surface falls back to a fabricated "Member" person label', () => {
    for (const f of files) {
      expect(read(f)).not.toContain("fallback: 'Member'");
    }
  });

  test('each surface resolves an absent name through resolveActorName (a real uid prefix)', () => {
    for (const f of files) {
      expect(read(f)).toContain('resolveActorName');
    }
  });

  test('the post-prediction panel reports a labeled window, never a fabricated "best time"', () => {
    const s = read('src/screens/CreatePost/ComposerPanels.jsx');
    expect(s).not.toContain('state.insights.bestTime');
    expect(s).not.toContain('Best time:');
    expect(s).toContain('suggestedWindow');
    const fn = read('functions/moderation.js');
    const start = fn.indexOf('exports.predictPostPerformance');
    const body = fn.slice(start, start + 4000);
    expect(body).not.toMatch(/Tuesday 18:00|Saturday 10:00/);
  });
});

describe('N418 — the menu never asserts an unbacked version/number claim on a launcher badge', () => {
  const src = fs.readFileSync(path.join(root, 'src/screens/Menu/MenuScreen.jsx'), 'utf8');

  test('no "AI 3.0" model-version claim', () => {
    expect(src).not.toContain('AI 3.0');
  });

  test('no "Top 100" leaderboard-size claim', () => {
    expect(src).not.toContain('Top 100');
  });
});

describe('N419 — the composer draft preview and social-context card assert no fabricated engagement or name', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('the draft preview does not render a measured "0" like/comment count', () => {
    const s = read('src/screens/CreatePost/ComposerPanels.jsx');
    expect(s).not.toContain('{/* Mock interaction footer */}');
    expect(s).toContain('Preview — engagement appears after publishing');
    expect(s).not.toContain('<span>Just now</span>');
  });

  test('ProfileSocialContext/ProfileMutualFriends do not default the target to "Creator"', () => {
    const ctx = read('src/components/profile/ProfileSocialContext.jsx');
    expect(ctx).not.toContain("targetName = 'Creator'");
    expect(ctx).toContain("targetName || 'this profile'");
    const mutual = read('src/components/profile/ProfileMutualFriends.jsx');
    expect(mutual).not.toContain("targetName = 'Creator'");
  });
});
});

describe('N420 — level perks and royal copy never advertise financial rates the server does not honour', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const cfg = read('src/shared/levelConfig.cjs');

  test('LEVEL_PERKS makes no XP-multiplier / coin-bonus / fee-rebate claim', () => {
    // functions/xpAward.js applies `rule.xp` with no level multiplier,
    // functions/monetization.js credits `pkg.coins` with no store bonus, and
    // there is no platform withdrawal fee at all (withdrawalSettlement.js), so
    // none of these can be honoured.
    expect(cfg).not.toMatch(/\d+x XP Multiplier/);
    expect(cfg).not.toContain('Coin Store Bonus');
    expect(cfg).not.toContain('Fee Rebate');
    expect(cfg).not.toContain('earning multiplier');
  });

  test('the shared config stays byte-identical in functions/', () => {
    expect(read('functions/levelConfig.cjs')).toBe(cfg);
  });

  test('the royal roadmap modal states titles/standing, not veto or broadcast powers', () => {
    const s = read('src/components/profile/ProfileSystemRoadmapModal.jsx');
    expect(s).not.toContain('XP Multiplier');
    expect(s).not.toContain('Fee Rebate');
    expect(s).not.toContain('Constitutional Council Veto');
    expect(s).not.toContain('Global Broadcast Alert');
    expect(s).not.toContain('Immortalization');
  });

  test('the video editor canvas reports the real resolution, never a hardcoded 4K', () => {
    const canvas = read('src/screens/VideoEditor/components/PreviewCanvas.jsx');
    expect(canvas).not.toMatch(/>\s*4K\s*</);
    expect(canvas).toContain('resolutionLabel');
    const drawer = read('src/screens/VideoEditor/components/MediaDrawer.jsx');
    expect(drawer).not.toContain('4K Videos');
  });
});

describe('N421 — service config blocks never assert capabilities the app does not implement', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('notificationsService declares no unimplemented security/compliance/monetization channels', () => {
    const s = read('src/services/notificationsService.js');
    // Nothing reads these keys, and none of the claims is true: notifications
    // are plaintext Firestore docs (no TLS_1.3/AES_256 config the client sets),
    // there is no email/websocket/desktop delivery channel, and no per-open /
    // per-click coin reward or ad revenue share exists in functions/.
    expect(s).not.toContain('TLS_1.3');
    expect(s).not.toContain('AES_256');
    expect(s).not.toContain('REVENUE_SHARE');
    expect(s).not.toContain('SPONSORED_NOTIFICATIONS');
    expect(s).not.toContain('ENGAGEMENT_REWARDS');
    expect(s).not.toContain('WEB_SOCKET');
    expect(s).not.toContain('PROVIDERS: [');
  });
});

describe('N422 — subscription tiers advertise only the server-granted coin credit', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('SubscriptionScreen lists no perk the server does not grant', () => {
    const s = read('src/screens/SubscriptionScreen.jsx');
    // functions/monetization.js#createSubscription only calls
    // creditSubscriptionCoins (monthly coins); nothing reads a subscription to
    // gate ads, support, badges, analytics, discounts or branding.
    expect(s).not.toContain('Ad-free browsing');
    expect(s).not.toContain('Priority support');
    expect(s).not.toContain('Advanced analytics');
    expect(s).not.toContain('Boost discounts');
    expect(s).not.toContain('Priority payouts');
    expect(s).not.toContain('Dedicated support');
    expect(s).not.toContain('Custom branding');
    expect(s).toContain('coins monthly');
  });

  test('CoinsScreen lists no perk the server does not grant', () => {
    const s = read('src/screens/CoinsScreen.jsx');
    expect(s).not.toContain('Ad-free browsing');
    expect(s).not.toContain('Priority support');
    expect(s).not.toContain('Advanced analytics');
    expect(s).not.toContain('Boost discounts');
    expect(s).not.toContain('Top support');
    expect(s).not.toContain('Early features');
    expect(s).toContain('coins monthly');
  });

  test('no server code reads a subscription to grant an entitlement', () => {
    const mon = read('functions/monetization.js');
    expect(mon).not.toMatch(/ad.?free/i);
    expect(mon).not.toMatch(/prioritySupport|priority_support/i);
  });
});

describe('N423 — progression copy never claims a ceremony or status the server never grants', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('PerksRewardsScreen does not claim coronation or permanent citizenship', () => {
    const s = read('src/screens/Progression/PerksRewardsScreen.jsx');
    // getPrestigeInfo() derives a Roman-numeral prestige rank from level alone;
    // there is no coronation routine and no "permanent historical citizenship"
    // grant anywhere in functions/, so those claims cannot be honoured.
    expect(s).not.toContain('sovereign coronation eligibility');
    expect(s).not.toContain('permanent historical citizenship');
    expect(s).toContain('Roman Numeral Prestige tiers');
  });
});

describe('N424 — the Digital Passport never claims biometric capture it does not perform', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('PassportScreen labels the identity page honestly (no "Biometric Pass")', () => {
    const s = read('src/screens/Citizenship/PassportScreen.jsx');
    // No WebAuthn / navigator.credentials / face-or-fingerprint capture exists
    // anywhere in src or functions, so a "Biometric" tab and a
    // "BIOMETRIC PASS" document title advertise a capability the platform has
    // no code to back.
    expect(s).not.toMatch(/biometric/i);
    expect(s).toContain("label: 'Identity'");
  });

  test('MenuScreen does not advertise a biometric passport', () => {
    const s = read('src/screens/Menu/MenuScreen.jsx');
    expect(s).not.toMatch(/biometric/i);
  });
});

describe('N425 — level perks and cosmetic-unlock copy only list honours-able benefits', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const cfg = read('src/shared/levelConfig.cjs');

  test('LEVEL_PERKS does not sell perks with no implementation', () => {
    // Each of these advertised a feature the codebase has no code for:
    // "Custom Badge" (no badge-colour picker / writer), "Custom Accent"
    // (no accent writer), "Enhanced Identity Card" (no music-studio or
    // collections showcase), "Citizen Council" (no proposal/vote system),
    // "Priority Cashout Review" (withdrawalSettlement has no priority queue),
    // "Nation Founder Circle" (no platform-wide event/broadcast host), and
    // "Monarch Halo" (no halo cosmetic exists).
    expect(cfg).not.toContain('Custom Badge');
    expect(cfg).not.toContain('Custom Accent');
    expect(cfg).not.toContain('Enhanced Identity Card');
    expect(cfg).not.toContain('Citizen Council');
    expect(cfg).not.toContain('Priority Cashout Review');
    expect(cfg).not.toContain('Founder Circle');
    expect(cfg).not.toContain('Monarch Halo');
    expect(cfg).not.toContain('music studio');
    expect(cfg).not.toContain('broadcast alert');
  });

  test('LEVEL_GATES drops the gates that only powered the fabricated copy', () => {
    // `giftBoost`, `earlyAccessStudio`, `customBadge`, `citizenCouncil` and
    // `founderCircle` had no reader anywhere except the fabricated copy.
    expect(cfg).not.toContain('giftBoost');
    expect(cfg).not.toContain('earlyAccessStudio');
    expect(cfg).not.toContain('customBadge');
    expect(cfg).not.toContain('citizenCouncil');
    expect(cfg).not.toContain('founderCircle');
  });

  test('MenuScreen does not claim 4K export or a 24/7 human support SLA', () => {
    const s = read('src/screens/Menu/MenuScreen.jsx');
    // The editor exports webm via MediaRecorder at the project's selected
    // resolution — it makes no 4K guarantee; support is a ticket queue, not a
    // staffed 24/7 desk.
    expect(s).not.toContain('4K');
    expect(s).not.toContain('24/7');
    expect(s).not.toContain('royalty payouts');
    // The coin store footer promised "Instant delivery • 24/7 support"; coins
    // are credited only after server-side Stripe verification and support is a
    // ticket queue, so neither claim holds.
    const coins = read('src/screens/CoinsScreen.jsx');
    expect(coins).not.toContain('Instant delivery');
    expect(coins).not.toContain('24/7');
    // No "Premium Features / exclusive features" — buying coins unlocks no
    // capability; the real coin sinks are gifts, boosts, marketplace and polls.
    expect(coins).not.toContain('Premium Features');
    expect(coins).not.toContain('exclusive features');
    // Prediction-market wagering was removed; coins do not back poll outcomes.
    expect(coins).not.toContain('back your predictions');
  });

  test('the Settings cosmetic tracker lists only real unlocks', () => {
    const s = read('src/screens/SettingsScreen.jsx');
    expect(s).not.toContain('Custom Badge');
    expect(s).not.toContain('Custom Profile Accent');
    expect(s).not.toContain('Monarch Halo');
    expect(s).toContain('Top Creator Standing');
    // Crest Radiance was a stored-only cosmetic: nothing rendered `crestAura`,
    // so advertising it here was a fabricated unlock.
    expect(s).not.toContain('Crest Radiance');
    expect(read('src/screens/Profile/EditProfileScreen.jsx')).not.toContain('crestAura');
  });
});

describe('N426 — the Digital Passport reports the real account status', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('PassportScreen does not hardcode "Active Citizen"', () => {
    const s = read('src/screens/Citizenship/PassportScreen.jsx');
    expect(s).not.toContain('Active Citizen');
    expect(s).toContain('passport.accountStatus');
  });

  test('passportService exposes the account status and never assumes active', () => {
    const svc = read('src/services/passportService.js');
    expect(svc).toContain('accountStatus: (profile.accountStatus || profile.accountState || null)');
  });
});

describe('N430 — royal standing resolves the stored title object, not a string', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  test('ProfileHeroSection and EditProfileScreen resolve royal standing via the read model', () => {
    const hero = read('src/components/profile/ProfileHeroSection.jsx');
    // `setActiveTitle` writes `activeTitle` as an object; the old raw
    // `activeTitle === 'duke'` string compare never matched a granted title.
    expect(hero).toContain('resolveRoyalFlag(profile)');
    expect(hero).not.toMatch(/\.activeTitle\s*===/);
    const edit = read('src/screens/Profile/EditProfileScreen.jsx');
    expect(edit).toContain('resolveRoyalFlag(profile)');
    expect(edit).not.toMatch(/\.activeTitle\s*===/);
  });

  test('the roadmap modal advertises only the royal benefits the platform renders', () => {
    const m = read('src/components/profile/ProfileSystemRoadmapModal.jsx');
    // There is no golden halo frame, no separate crown badge and no ambient
    // violet aura unlocked by royal standing — the aura is a level-unlocked
    // crest ring and the title renders as a badge + a passport field.
    expect(m).not.toContain('Radiant Halo');
    expect(m).not.toContain('ambient violet profile aura');
    expect(m).toContain('Royal Family badge');
  });
});

describe('N476 — comment stats never report unwritten aggregates as measured', () => {
  test('getCommentStats returns null (unknown) for aggregates with no writer', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/commentService.js'), 'utf8');
    // `averageLikes`/`averageReplies`/`topCommenters` had no writer anywhere;
    // returning `0`/`[]` presented them as measured statistics.
    expect(src).not.toContain('averageLikes: 0');
    expect(src).not.toContain('averageReplies: 0');
    expect(src).not.toContain('topCommenters: []');
    expect(src).toContain('averageLikes: null');
    expect(src).toContain('topCommenters: null');
  });

  test('N481 — the comment create path seeds no counter with no writer', () => {
    const src = fs.readFileSync(path.join(root, 'src/services/commentService.js'), 'utf8');
    // `viewCount`/`shareCount`/`sentimentScore` had no writer anywhere and no
    // reader (comments are not search-indexed), and `reports` was superseded by
    // the server-written `reportCount` (`functions/moderation.js`
    // `reportContent`, read by AdminContentManagementScreen). Seeding them as
    // `0` presented unmeasured metrics as measured zeros on every comment doc.
    expect(src).not.toMatch(/^\s*viewCount: 0,\s*$/m);
    expect(src).not.toMatch(/^\s*shareCount: 0,\s*$/m);
    expect(src).not.toMatch(/^\s*sentimentScore: 0,\s*$/m);
    expect(src).not.toMatch(/^\s*reports: 0,\s*$/m);
    // N498 — `moderationScore` is server-written only (`functions/comments.js`
    // `moderateComment`); the client seed presented "not yet scored" as 0.
    expect(src).not.toMatch(/^\s*moderationScore: 0,\s*$/m);
  });
});

describe('N509 — SavedScreen no longer ships an invented folder taxonomy', () => {
  const src = fs.readFileSync(path.join(root, 'src/screens/SavedScreen.jsx'), 'utf8');
  test('the invented "Design Systems / LUTs & VFX / Audio Library" chips are gone', () => {
    // The chips filtered on `item.collection`, but saved posts never carry a
    // collection field (savePost writes only savedAt/snapshot) and saved videos
    // were hardcoded to 'Saved' — so every invented folder could only ever
    // render an empty list. Dead control + fabricated category.
    expect(src).not.toContain('Design Systems');
    expect(src).not.toContain('LUTs & VFX');
    expect(src).not.toContain('Audio Library');
    expect(src).not.toContain('COLLECTIONS');
  });
  test('no fabricated "preset" content type filter or badge', () => {
    // Post types are {text,image,video,audio,poll,link}; nothing writes 'preset'.
    expect(src).not.toContain("id: 'preset'");
    expect(src).not.toContain("item.type === 'preset'");
  });
  test('saved items no longer render a meaningless "Saved" collection label', () => {
    expect(src).not.toContain('item.collection');
  });
});

describe('N510 — SavedScreen share links resolve per source', () => {
  const src = fs.readFileSync(path.join(root, 'src/screens/SavedScreen.jsx'), 'utf8');
  test('videos share to the canonical /sparks/:id, not a broken /post/:id', () => {
    expect(src).toContain("item.source === 'video' ? `/sparks/${item.id}` : `/post/${item.id}`");
    expect(src).not.toMatch(/writeText\(`\$\{window\.location\.origin\}\/post\/\$\{item\.id\}`\)/);
  });
});

describe('The shipped catalog does not advertise end-to-end encryption', () => {
  test('no locale claims E2EE in the intro pillars', () => {
    for (const locale of ['en', 'es', 'fr', 'de', 'pt', 'hi', 'ar']) {
      const catalog = JSON.parse(fs.readFileSync(path.join(root, `src/i18n/locales/${locale}.json`), 'utf8'));
      const title = catalog?.intro?.pillars?.e2ee?.title || '';
      expect(title).not.toMatch(/end-to-end|Ende-zu-Ende|ponta a ponta|de extremo a extremo|طرف إلى طرف|एंड-टू-एंड/i);
    }
  });
});
