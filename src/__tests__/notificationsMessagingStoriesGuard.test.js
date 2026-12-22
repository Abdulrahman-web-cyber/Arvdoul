/**
 * Guards for the notifications / messaging / stories / trending repairs
 * (N653-N655).
 */
import fs from 'node:fs';
import path from 'node:path';

const read = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('notification push routing (N653)', () => {
  const fn = read('functions/notifications.js');

  test('the tap target is derived from every shape producers send', () => {
    expect(fn).toContain('const pushLink = derivePushLink(payload);');
    const helper = read('functions/pushLinks.js');
    expect(helper).toContain('payload.conversationId || data.conversationId');
    expect(helper).toContain('data.clickAction');
    expect(helper).toContain('data.actionUrl');
    expect(fn).toMatch(/click_action: String\(pushLink\)/);
    expect(fn).toMatch(/url: String\(pushLink\)/);
  });

  test('client-supplied metadata.clickAction goes through the URL validator', () => {
    expect(fn).toContain('normalizeActionUrl(metadata.clickAction) || actionUrl');
    expect(fn).not.toMatch(/:\s*\(metadata\.clickAction \|\| actionUrl\);/);
  });

  test('the digest does not count its own rows nor mint an empty digest', () => {
    expect(fn).toMatch(/if \(type === 'digest'\) return;/);
    expect(fn).toMatch(/if \(Object\.keys\(byType\)\.length === 0\) return;/);
  });

  test('the Alerts badge listens to the event the inbox broadcasts', () => {
    const hook = read('src/hooks/useNavBadges.js');
    expect(hook).toContain("window.addEventListener('arvdoul:notification-incoming', onMessageEvent);");
    expect(hook).toContain("window.removeEventListener('arvdoul:notification-incoming', onMessageEvent);");
  });

  test('the per-user wildcard cannot re-grant writes on the notification inbox', () => {
    const rules = read('firestore.rules');
    expect(rules).toMatch(/allow read, write: if isOwner\(userId\) &&[\s\S]{0,160}subcollection != 'notifications'[\s\S]{0,160}subcollection != 'feeds'[\s\S]{0,160}subcollection != 'profile_info';/);
  });

  test('a replayed gift does not write a second gift_received notification', () => {
    const fnm = read('functions/monetization.js');
    expect(fnm).toMatch(/if \(isFreshGiftCommit && result && result\.receiverId/);
    // The deterministic id is the second layer: even a retry that reaches the
    // writer cannot create a second row.
    expect(fnm).toContain('id: `gift_post_${result.giftTxId}_${result.receiverId}`');
    expect(fnm).toContain('id: `gift_chat_${result.giftTxId}_${recipientId}`');
    expect(fnm).toContain('id: `gift_live_${result.giftId}_${result.recipientId}`');
  });

  test('a Vibe gift opens the Vibe, not the bare Stories tab', () => {
    const fnm = read('functions/monetization.js');
    expect(fnm).toContain('actionUrl: `/stories?vibeId=${vibeId}`');
  });
});

describe('messaging delivery (N653)', () => {
  const svc = read('src/services/messagesService.js');

  test('the idempotency key is deterministic', () => {
    const body = svc.slice(svc.indexOf('async _generateIdempotencyKey'));
    const fnBody = body.slice(0, 1200);
    const returnLine = fnBody.slice(fnBody.indexOf('return `msg_'));
    expect(returnLine).not.toContain('Date.now()');
    expect(returnLine).not.toContain('Math.random()');
    expect(fnBody).toContain('16777619');
  });

  test('a duplicate send resolves with the persisted message instead of failing', () => {
    expect(svc).toMatch(/duplicate: true \}/);
    expect(svc).not.toMatch(/throw enhanceError\(\{ code: 'messaging\/duplicate' \}/);
  });

  test('a bounded-query eviction is not treated as a deletion', () => {
    expect(svc).not.toMatch(/change\.type === 'removed'\) \{\s*callback\(\{ type: 'message_removed'/);
  });

  test('the read receipt only fires for a new newest message', () => {
    const screen = read('src/screens/ChatScreen.jsx');
    expect(screen).toContain('const newestMessageId = messages.length ? messages[messages.length - 1]?.id : null;');
    expect(screen).toMatch(/\}, \[conversationId, uid, newestMessageId, scheduleMarkAsRead\]\);/);
  });
});

describe('stories hydration and views (N654)', () => {
  const svc = read('src/services/storyService.js');

  test('the story hydration query constrains every field the list rule reads', () => {
    const hydrateAt = svc.indexOf("this.fs.where(this.fs.documentId(), 'in', chunk)");
    expect(hydrateAt).toBeGreaterThan(-1);
    const chunk = svc.slice(hydrateAt, hydrateAt + 900);
    expect(chunk).toContain("this.fs.where('isDeleted', '==', false)");
  });

  test('a view is a blind increment, not a read-modify-write transaction', () => {
    expect(svc).toContain('count: this.fs.increment(1)');
    expect(svc).not.toMatch(/const current = shardSnap\.exists \? Number\(shardSnap\.data\(\)\.count \|\| 0\)/);
  });
});

describe('trending ranking (N655)', () => {
  const feed = read('src/services/feedService.js');

  test('a deliberate zero weight stays zero', () => {
    expect(feed).toContain('const weight = dynamicWeights[source] ?? 0.1;');
  });

  test("a source's own score is not overwritten by the generic fallback", () => {
    expect(feed).toContain('if (source !== \'sponsored\' && !Number.isFinite(p._score)) {');
  });

  test('the persisted trendingScore is read when the scheduler has written one', () => {
    expect(feed).toContain('const persistedTrend = Number(p.trendingScore);');
    expect(feed).toContain("Number.isFinite(persistedTrend) && persistedTrend > 0 ? persistedTrend : computedTrend");
  });
});

describe('notification delivery (T19, T20)', () => {
  const fn = read('functions/notifications.js');

  test('a push is only queued once a notification record was delivered (T19)', () => {
    const enqueueAt = fn.indexOf('const enqueuePushTask = async (resolvedNotificationId = null) => {');
    const writeAt = fn.indexOf('const notificationId = await writeNotification(recipientId');
    expect(enqueueAt).toBeGreaterThan(-1);
    expect(writeAt).toBeGreaterThan(-1);
    // The helper is defined before the inbox decision and called after it.
    expect(fn).toMatch(/if \(notificationId\) await enqueuePushTask\(notificationId\);/);
    expect(fn).not.toMatch(/const pushQueueRef = db\.collection\('push_queue'\)\.doc\(pushId\);\n\s*await pushQueueRef\.set/);
  });

  test('dedupe runs for push-only recipients and the push id is deterministic (T20)', () => {
    // Aggregatable types pass an aggregate id, non-aggregatable ones an event
    // id; both short-circuit a replay before the push is queued.
    expect(fn).toMatch(/if \(eventId\) \{[\s\S]{0,200}const existing = await db\.collection\('users'\)/);
    expect(fn).toContain('const pushId = deterministicId ? `push_${deterministicId}` : uuidv4();');
  });
});
