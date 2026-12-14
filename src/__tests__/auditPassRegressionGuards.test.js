// Regression guards for the production-audit repair pass.
//
// Each block pins an invariant that was violated by a real defect, so the
// defect cannot silently return. These are static-source assertions (the
// cheapest reliable check for a wiring/contract invariant); behavioural
// coverage for the same paths lives in the service tests.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('call ring lifecycle', () => {
  const calls = read('functions/calls.js');

  it('sweeps calls whose ring deadline passed (bounded, scheduled)', () => {
    expect(calls).toMatch(/exports\.expireStaleCalls\s*=\s*functions\.pubsub\.schedule\(/);
    const sweep = calls.slice(calls.indexOf('exports.expireStaleCalls'));
    expect(sweep).toMatch(/where\('status', 'in', \['initiated', 'ringing'\]\)/);
    expect(sweep).toMatch(/where\('expiresAt', '<=', now\)/);
    expect(sweep).toMatch(/limit\(200\)/);
    expect(sweep).toMatch(/status: 'timed_out'/);
    expect(sweep).toMatch(/sendMissedCallNotifications\(docSnap\.id, transitioned\)/);
    expect(calls).toMatch(/type: 'missed_call'/);
  });

  it('is merged into the deployed function set', () => {
    expect(read('functions/index.js')).toMatch(/merge\(require\('\.\/calls\.js'\)\)/);
  });

  it('has the composite index its query needs', () => {
    const indexes = JSON.parse(read('firestore.indexes.json')).indexes;
    const match = indexes.find(
      (i) =>
        i.collectionGroup === 'calls' &&
        i.fields.some((f) => f.fieldPath === 'status') &&
        i.fields.some((f) => f.fieldPath === 'expiresAt')
    );
    expect(match).toBeDefined();
  });
});

describe('call document shape has one contract', () => {
  const callService = read('src/services/callService.js');
  const messaging = read('functions/messaging.js');

  it('the server writer stamps calleeIds + a ring deadline', () => {
    const calls = read('functions/calls.js');
    expect(calls).toMatch(/calleeIds: callees/);
    expect(calls).toMatch(/expiresAt,/);
    expect(calls).toMatch(/ringTimeoutMs: RING_TIMEOUT_MS/);
    // The client joins the server-issued document; it never creates one.
    expect(callService).not.toMatch(/calleeIds: \[peerId\]/);
    expect(callService).not.toMatch(/RING_TIMEOUT_MS/);
  });

  it('callSignaling creates the call for every conversation member', () => {
    const start = messaging.indexOf('exports.callSignaling');
    const body = messaging.slice(start, start + 4000);
    expect(body).toMatch(/calleeIds/);
    expect(body).toMatch(/expiresAt: admin\.firestore\.Timestamp\.fromMillis/);
    expect(body).toMatch(/participants: memberIds/);
  });

  it('the ring watcher resolves calleeIds, never the singular legacy field alone', () => {
    const start = callService.indexOf('async watchIncomingCalls');
    const body = callService.slice(start, start + 2500);
    expect(body).toMatch(/Array\.isArray\(data\.calleeIds\)/);
    expect(body).toMatch(/callees\.includes\(selfUid\)/);
    expect(body).not.toMatch(/if \(data\.calleeId !== selfUid\) return;/);
    expect(body).toMatch(/expiresAtMs && expiresAtMs < Date\.now\(\)/);
  });

  it('the incoming banner dismisses itself when the ring deadline passes', () => {
    const banner = read('src/components/Shared/IncomingCallBanner.jsx');
    expect(banner).toMatch(/incoming\.expiresAtMs/);
    expect(banner).toMatch(/setTimeout\(\(\) => setIncoming\(null\)/);
  });
});

describe('offline queues are owner-scoped', () => {
  const videoService = read('src/services/videoService.js');

  it('video queue stamps the owner and never replays another account', () => {
    expect(videoService).toMatch(/const ownerUid = this\._ownerUid\(\);/);
    expect(videoService).toMatch(/await db\.add\('queue', \{[\s\S]{0,200}ownerUid,/);
    expect(videoService).toMatch(/if \(!liveUid \|\| item\.ownerUid !== liveUid\) continue;/);
    expect(videoService).toMatch(/async purgeOwner\(uid\)/);
  });

  it('sign-out purges the video queue with the other per-service queues', () => {
    const auth = read('src/context/AuthContext.jsx');
    expect(auth).toMatch(/purgeVideoQueueForOwner/);
    expect(videoService).toMatch(/purgeVideoQueueForOwner: \(uid\) =>/);
  });
});

describe('no fabricated statistics', () => {
  it('an unavailable notification stat reports openRate as unknown, not 0', () => {
    const svc = read('src/services/notificationsService.js');
    expect(svc).not.toMatch(/openRate: 0 \}/);
    expect(svc).toMatch(/openRate: null/);
  });
});

describe('server-maintained aggregates', () => {
  it('total post likes reads the server aggregate first', () => {
    const svc = read('src/services/firestoreService.js');
    const start = svc.indexOf('getUserTotalPostLikes');
    const body = svc.slice(start, start + 4000);
    expect(body).toMatch(/metrics\?\.likesCount|metrics\.likesCount/);
    expect(body).toMatch(/getDoc\(/);
  });

  it('the metrics map is server-authoritative in rules and contracts', () => {
    expect(read('firestore.rules')).toMatch(/metrics/);
    expect(read('src/config/profileContracts.js')).toMatch(/SERVER_AUTHORITATIVE_FIELDS/);
    expect(read('src/config/profileContracts.js')).toMatch(/'metrics'/);
  });

  it('reposting credits the share action, never post creation', () => {
    const svc = read('src/services/firestoreService.js');
    const start = svc.indexOf('async repostPost');
    const body = svc.slice(start, start + 6000);
    expect(body).toMatch(/action: 'post_shared'/);
    expect(body).not.toMatch(/action: 'post_created'/);
  });
});

describe('sounds ordering uses a populated timestamp', () => {
  it('orders by createdAtTS, not the unwritten reelsCountNum', () => {
    const svc = read('src/services/soundService.js');
    expect(svc).not.toMatch(/orderBy\('reelsCountNum'/);
    expect(svc).toMatch(/orderBy\('createdAtTS', 'desc'\)/);
  });

  it('the composite index the genre query needs exists', () => {
    const indexes = JSON.parse(read('firestore.indexes.json')).indexes;
    const match = indexes.find(
      (i) =>
        i.collectionGroup === 'sounds' &&
        i.fields.some((f) => f.fieldPath === 'genre') &&
        i.fields.some((f) => f.fieldPath === 'createdAtTS')
    );
    expect(match).toBeDefined();
  });
});

describe('notification delivery honours the recipient', () => {
  const writer = read('functions/notificationWriter.js');
  const notifications = read('functions/notifications.js');
  const pushQueue = read('functions/pushQueue.js');

  it('one gate serves every producer, and a transactional type is never silenced', () => {
    expect(writer).toMatch(/async function shouldDeliver\(/);
    expect(writer).toMatch(/const gate = await shouldDeliver\(recipientId, notificationDoc\.type/);
    expect(writer).toMatch(/if \(!gate\.deliver\) return null;/);
    expect(writer).toMatch(/if \(!prefKey\) return \{ deliver: true \};/);
    expect(writer).toMatch(/if \(prefs\[prefKey\] === false\) return \{ deliver: false/);
  });

  it('the category map has a single definition', () => {
    expect(writer).toMatch(/CATEGORY_PREF_MAP = \{/);
    expect(notifications).not.toMatch(/CATEGORY_PREF_MAP = \{/);
    expect(notifications).toMatch(/CATEGORY_PREF_MAP,/);
    expect(pushQueue).toMatch(/const gate = await shouldDeliver\(userId/);
    expect(pushQueue).toMatch(/if \(!gate\.deliver\) return \{ queued: 'skipped'/);
  });
});

describe('notifications route somewhere real', () => {
  it('every gift notification carries an actionUrl', () => {
    const fn = read('functions/monetization.js');
    const giftBlocks = fn.split('writeNotification(').slice(1).filter((b) => /gift/i.test(b.slice(0, 400)));
    expect(giftBlocks.length).toBeGreaterThanOrEqual(3);
    for (const block of giftBlocks) {
      expect(block.slice(0, 900)).toMatch(/actionUrl:/);
    }
  });

  it('a failed mark-read rolls the row back to unread instead of hiding the failure', () => {
    const screen = read('src/screens/NotificationsScreen.jsx');
    const start = screen.indexOf('markNotificationAsRead(nid, user.uid)');
    const body = screen.slice(start, start + 500);
    expect(body).toMatch(/\.catch\(\(err\) =>/);
    expect(body).toMatch(/unread: true/);
  });
});

describe('server aggregates are written and protected', () => {
  it('achievement metrics persist even when no new achievement was earned', () => {
    const fn = read('functions/levelSystem.js');
    const start = fn.indexOf('async function evaluateAchievementsForUser');
    const body = fn.slice(start, start + 6500);
    expect(body).toMatch(/metricsUpdatedAt/);
    // The commit must not sit behind `newlyEarned.length > 0` alone.
    expect(body).toMatch(/if \(newlyEarned\.length > 0 \|\| Object\.keys\(persistableMetrics\)\.length > 0(?:\s*\|\|\s*needsLevelHeal)?(?:\s*\|\|\s*Object\.keys\(standing\)\.length > 0)?\)/);
  });

  it('a truncated likes sample is reported as unknown, never as a total', () => {
    const svc = read('src/services/firestoreService.js');
    const start = svc.indexOf('getUserTotalPostLikes');
    const body = svc.slice(start, start + 6000);
    expect(body).toMatch(/snap\.size >= effectiveLimit/);
    expect(body).toMatch(/return null;/);
  });
});

describe('lifecycle writes are idempotent', () => {
  it('removing a story from a highlight checks membership first', () => {
    const svc = read('src/services/storyService.js');
    const start = svc.indexOf('async removeFromHighlight');
    const body = svc.slice(start, start + 1500);
    expect(body).toMatch(/if \(!storySnap\.exists\(\)\) return \{ success: true, alreadyRemoved: true \};/);
  });

  it('story reaction insights read the field the callable writes', () => {
    const svc = read('src/services/storyService.js');
    expect(svc).not.toMatch(/_recordReactionShard/);
    expect(svc).toMatch(/reactionBreakdown/);
    const start = svc.indexOf('async _getShardedReactionCounts');
    expect(svc.slice(start, start + 400)).toMatch(/stats/);
  });

  it('unsaving a video that was never saved does not decrement the counter', () => {
    const svc = read('src/services/videoService.js');
    const start = svc.indexOf('async unsaveVideo');
    const body = svc.slice(start, start + 1600);
    // Unsaving is server-authoritative: the callable is idempotent and owns
    // the counter, so the client must not decrement a counter itself.
    expect(body).toMatch(/toggleVideoSave\(\{ videoId, save: false \}\)/);
    expect(body).toMatch(/alreadyUnsaved/);
    expect(body).not.toMatch(/increment\([^)]*-1/);
  });

  it('a linked event that fails to publish is reported, not swallowed', () => {
    const pipeline = read('src/screens/CreatePost/postPublishPipeline.js');
    expect(pipeline).not.toMatch(/await eventService\.publishEvent\(createdEvent\.id, userNow\.uid\)\.catch\(\(\) => \{\}\)/);
    expect(pipeline).toMatch(/eventPublishError/);
    expect(read('src/screens/CreatePost.jsx')).toMatch(/result\.eventPublishError/);
  });
});
