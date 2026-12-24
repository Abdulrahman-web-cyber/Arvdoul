/**
 * Regression suite verifying Batch 1-5 fixes across messaging, comments,
 * video offline queue, profile bio hydration, composer chrome, QR modals,
 * EditProfile surfaces, Firebase boot connection probe, and firestore.rules.
 *
 * jsdom: several cases construct real service singletons (video offline
 * queue opens IndexedDB, messaging/profile read browser globals), so the
 * suite runs in the app's real environment.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Audit fixes regression suite', () => {
  test('messagesService.markConversationAsRead executes all shard reads before any write', async () => {
    const { getMessagesService } = await import('../services/messagesService.js');
    const messagesService = getMessagesService();
    const order = [];
    const shardData = new Map([
      ['0', { count: 2 }],
      ['3', { count: 1 }],
    ]);

    const origFs = messagesService.fs;
    const origEnsure = messagesService.ensureInitialized;
    const origGetConv = messagesService.getConversation;
    const origNotify = messagesService._notifyUnreadChanged;

    messagesService.ensureInitialized = async () => true;
    messagesService.firestore = {};
    messagesService.getConversation = async () => ({
      success: true,
      conversation: { id: 'conv_1', disableReadReceipts: false, participants: ['u1', 'u2'] },
    });
    messagesService._notifyUnreadChanged = () => {};
    messagesService.fs = {
      ...origFs,
      doc: (_db, ...segs) => ({ path: segs.join('/'), id: segs[segs.length - 1] }),
      serverTimestamp: () => 'SERVER_TS',
      increment: (n) => ({ __inc: n }),
      runTransaction: async (_db, fn) => {
        let wrote = false;
        const tx = {
          get: async (ref) => {
            if (wrote) {
              throw new Error('Firestore transactions require all reads to be executed before all writes');
            }
            order.push(`get:${ref.path}`);
            const shard = shardData.get(ref.id);
            return { exists: () => Boolean(shard), data: () => shard };
          },
          set: (ref, _data) => {
            wrote = true;
            order.push(`set:${ref.path}`);
          },
          update: (ref, _data) => {
            wrote = true;
            order.push(`update:${ref.path}`);
          },
        };
        await fn(tx);
      },
    };

    try {
      await messagesService.markConversationAsRead('conv_1', 'u1');
      const firstWriteIdx = order.findIndex((op) => op.startsWith('set:') || op.startsWith('update:'));
      expect(firstWriteIdx).toBeGreaterThan(0);
      const readsAfterWrite = order.slice(firstWriteIdx).filter((op) => op.startsWith('get:'));
      expect(readsAfterWrite).toEqual([]);
      expect(order.filter((op) => op.startsWith('get:')).length).toBe(10);
    } finally {
      messagesService.fs = origFs;
      messagesService.ensureInitialized = origEnsure;
      messagesService.getConversation = origGetConv;
      messagesService._notifyUnreadChanged = origNotify;
    }
  });

  test('messagesService._fetchLastMessages chunks documentId() in queries to <= 10 ids', async () => {
    const { getMessagesService } = await import('../services/messagesService.js');
    const messagesService = getMessagesService();
    const origFs = messagesService.fs;
    const chunkSizes = [];

    messagesService.firestore = {};
    messagesService.fs = {
      ...origFs,
      collection: (_db, name) => ({ name }),
      where: (field, op, val) => {
        if (op === 'in' && Array.isArray(val)) chunkSizes.push(val.length);
        return { field, op, val };
      },
      limit: (n) => ({ n }),
      query: (...args) => ({ args }),
      getDocs: async () => ({ forEach: () => {} }),
    };

    try {
      const ids = Array.from({ length: 23 }, (_, i) => `c_${i}`);
      await messagesService._fetchLastMessages(ids);
      expect(chunkSizes).toEqual([10, 10, 3]);
      expect(chunkSizes.every((len) => len <= 10)).toBe(true);
    } finally {
      messagesService.fs = origFs;
    }
  });

  test('commentService._checkSpamRate never touches the server-only rate_limits collection', async () => {
    const { getMessagesService } = await import('../services/messagesService.js');

    // A client-written limiter cannot bound an attacker: `rate_limits` is
    // `allow read, write: if false`, so the old shard read/write cost 11 denied
    // rule evaluations per comment and enforced nothing. It must not come back.
    expect(typeof getMessagesService()._recordRateLimit).toBe('undefined');

    const commentSrc = read('src/services/commentService.js');
    expect(commentSrc).not.toContain("'rate_limits'");
    const spamCheck = commentSrc.slice(commentSrc.indexOf('async _checkSpamRate('));
    const body = spamCheck.slice(0, spamCheck.indexOf('async _processMentions'));
    expect(body).not.toMatch(/firestoreMethods|this\.fs\b|getDoc|updateDoc|setDoc/);
  });

  test('videoService binds OfflineVideoQueue to itself with sync(serviceInstance = this.service)', async () => {
    const { getVideoService } = await import('../services/videoService.js');
    // `videoService` is the stateless facade; the queue lives on the instance.
    const instance = getVideoService();
    expect(instance.offlineQueue).toBeDefined();
    expect(instance.offlineQueue.service).toBe(instance);
    const src = read('src/services/videoService.js');
    expect(src).toContain('async sync(serviceInstance = this.service)');
    expect(src).toContain('new OfflineVideoQueue(this)');
  });

  test('profileStore.hydrateOwnerSnapshot updates bio and owner fields when snapshot changes', async () => {
    const { useProfileStore } = await import('../store/profileStore.js');
    useProfileStore.getState().clear?.();

    const first = useProfileStore.getState().hydrateOwnerSnapshot('u_owner_1', {
      displayName: 'Original Name',
      bio: 'Old bio',
      username: 'orig',
    });
    expect(first).toBe(true);
    expect(useProfileStore.getState().profile.bio).toBe('Old bio');

    const updated = useProfileStore.getState().hydrateOwnerSnapshot('u_owner_1', {
      displayName: 'Original Name',
      bio: 'Fresh updated bio',
      username: 'orig',
    });
    expect(updated).toBe(true);
    expect(useProfileStore.getState().profile.bio).toBe('Fresh updated bio');
  });

  test('UI chrome & surface contracts for TopAppBar, CreatePost, EditProfileScreen, QR modals, and CreateStory', () => {
    const topAppBarSrc = read('src/components/Shared/TopAppBar.jsx');
    expect(topAppBarSrc).toContain('(!composerHeaderState || composerHeaderState.step === 2)');

    const createPostSrc = read('src/screens/CreatePost.jsx');
    expect(createPostSrc).toContain('pb-24 lg:pb-6');
    expect(createPostSrc).toContain('sticky bottom-[calc(76px+env(safe-area-inset-bottom,0px))] lg:bottom-0');

    const editProfileSrc = read('src/screens/Profile/EditProfileScreen.jsx');
    expect(editProfileSrc).toContain('--epf-card-bg:linear-gradient(160deg');
    expect(editProfileSrc).toContain('data-variant="danger"');

    for (const modalRel of [
      'src/components/profile/ProfileQRCodeModal.jsx',
      'src/components/profile/ProfileQRScannerModal.jsx',
      'src/screens/Citizenship/PassportScreen.jsx',
    ]) {
      const modalSrc = read(modalRel);
      expect(modalSrc).toContain('z-[1200]');
      expect(modalSrc).toContain('pt-16 pb-20');
    }

    const createStorySrc = read('src/screens/CreateStory.jsx');
    expect(createStorySrc).toContain('h-[100dvh]');
    expect(createStorySrc).toContain('lg:h-[calc(100dvh-2rem)]');
    expect(createStorySrc).toContain("!['adjust', 'overlays', 'freehand', 'poll', 'quiz', 'emoji_slider', 'stickers', 'text', 'link', 'location', 'mention', 'question', 'timer'].includes(activeTool)");
  });

  test('firebase.js testConnection avoids admin-only system_health probe and firestore.rules guards parent gets with exists()', () => {
    const firebaseSrc = read('src/firebase/firebase.js');
    expect(firebaseSrc).not.toContain("doc(db, 'system_health', 'probe')");

    const rulesSrc = read('firestore.rules');
    expect(rulesSrc).toContain('exists(convPath)');
    expect(rulesSrc).toContain('exists(commPath)');
    expect(rulesSrc).toContain('exists(storyPath)');
    expect(rulesSrc).toContain('exists(videoPath)');
    expect(rulesSrc).toContain('exists(callPath)');
    expect(rulesSrc).toContain('exists(hPath)');
    expect(rulesSrc).toContain('exists(/databases/$(database)/documents/collections/$(collectionId))');
    expect(rulesSrc).toContain('exists(/databases/$(database)/documents/conversations/$(conversationId))');

    const storageRulesSrc = read('storage.rules');
    expect(storageRulesSrc).toContain('firestore.exists(/databases/(default)/documents/conversations/$(conversationId))');
  });

  test('Phase F: messagesService.checkMessagePermission honors accepted message_requests while enforcing blocks', async () => {
    const { getMessagesService } = await import('../services/messagesService.js');
    const messagesService = getMessagesService();
    const origIsBlocked = messagesService.isBlocked;
    const origPrivacy = messagesService.getUserPrivacySettings;
    const origFs = messagesService.fs;
    const origFirestore = messagesService.firestore;

    messagesService.firestore = {};
    messagesService.getUserPrivacySettings = async () => ({ messagePermission: 'nobody' });

    try {
      // Case 1: Blocked pair must fail with messaging/blocked even if an accepted request doc existed
      messagesService.isBlocked = async (a, b) => a === 'sender_1' && b === 'recip_1';
      messagesService.fs = {
        ...origFs,
        doc: (_db, ...segs) => ({ id: segs[segs.length - 1] }),
        getDoc: async () => ({ exists: () => true, data: () => ({ status: 'accepted' }) }),
      };
      await expect(messagesService.checkMessagePermission('sender_1', 'recip_1')).rejects.toMatchObject({
        code: 'messaging/blocked',
      });

      // Case 2: Not blocked, allowDMs === 'nobody', accepted message_requests doc exists -> permits messaging
      messagesService.isBlocked = async () => false;
      await expect(messagesService.checkMessagePermission('sender_1', 'recip_1')).resolves.toBe(true);

      // Case 3: Not blocked, allowDMs === 'nobody', no accepted request -> rejects with messaging/privacy
      messagesService.fs = {
        ...origFs,
        doc: (_db, ...segs) => ({ id: segs[segs.length - 1] }),
        getDoc: async () => ({ exists: () => false, data: () => null }),
      };
      await expect(messagesService.checkMessagePermission('sender_1', 'recip_1')).rejects.toMatchObject({
        code: 'messaging/privacy',
      });
    } finally {
      messagesService.isBlocked = origIsBlocked;
      messagesService.getUserPrivacySettings = origPrivacy;
      messagesService.fs = origFs;
      messagesService.firestore = origFirestore;
    }
  });

  test('Phase F: messagesService._sendSystemMessage writes isDeleted:false and _enforceThreadDepth forwards conversationId', async () => {
    const { getMessagesService } = await import('../services/messagesService.js');
    const messagesService = getMessagesService();
    const origFs = messagesService.fs;
    const origFirestore = messagesService.firestore;
    const origGetMessage = messagesService._getMessage;

    const written = [];
    const depthLookups = [];

    messagesService.firestore = {};
    messagesService.fs = {
      ...origFs,
      doc: (_db, ...segs) => ({ path: segs.join('/'), id: segs[segs.length - 1] }),
      serverTimestamp: () => 'SERVER_TS',
      setDoc: async (ref, data) => {
        written.push({ path: ref.path, data });
      },
    };
    messagesService._getMessage = async (convId, msgId) => {
      depthLookups.push({ convId, msgId });
      return { id: msgId, threadDepth: 1 };
    };

    try {
      await messagesService._sendSystemMessage('conv_9', 'group_created', { by: 'u1' });
      expect(written).toHaveLength(1);
      expect(written[0].data.isSystem).toBe(true);
      expect(written[0].data.isDeleted).toBe(false);

      await messagesService._enforceThreadDepth('conv_9', 'msg_root');
      expect(depthLookups).toEqual([{ convId: 'conv_9', msgId: 'msg_root' }]);

      const msgSrc = read('src/services/messagesService.js');
      expect(msgSrc).toContain('const realConvs = pageConvs.filter((c) => !c?.isAd);');
      expect(msgSrc).toContain('nextCursor: hasMore && realConvs.length ? realConvs[realConvs.length - 1].id : null');
    } finally {
      messagesService.fs = origFs;
      messagesService.firestore = origFirestore;
      messagesService._getMessage = origGetMessage;
    }
  });

  test('Phase F: CallScreen determines caller via !isIncoming, IncomingCallBanner passes callType, and GroupInfoScreen uses batched hydrateProfiles', () => {
    const callScreenSrc = read('src/screens/CallScreen.jsx');
    expect(callScreenSrc).toContain('const isCaller = !isIncoming;');
    expect(callScreenSrc).not.toContain('user.uid < peerId');
    expect(callScreenSrc).toContain('svc.getIceConfiguration(serverIceConfig)');
    expect(callScreenSrc).toContain('CALL_TERMINAL_STATES.includes(data.status)');

    const bannerSrc = read('src/components/Shared/IncomingCallBanner.jsx');
    expect(bannerSrc).toContain("if (call.callType) qs.set('type', call.callType);");

    const groupInfoSrc = read('src/screens/GroupInfoScreen.jsx');
    expect(groupInfoSrc).toContain('hydrateProfiles(missingIds)');

    const notifSvcSrc = read('src/services/notificationsService.js');
    expect(notifSvcSrc).toContain('if (this.messaging && this.messagingMethods?.deleteToken)');
  });

  test('Phase C & D: commentService._sortComments supports best/top, PollCard handles alreadyVoted, and XP/level system prevents downgrade & adds ledger idempotency', async () => {
    const { getCommentService } = await import('../services/commentService.js');
    const commentService = getCommentService();
    const comments = [
      { id: 'c1', likes: 2, dislikes: 0, repliesCount: 0, createdAt: '2026-01-01T00:00:00Z' },
      { id: 'c2', likes: 3, dislikes: 1, repliesCount: 4, createdAt: '2026-01-02T00:00:00Z' },
      { id: 'c3', likes: 10, dislikes: 1, repliesCount: 0, createdAt: '2026-01-03T00:00:00Z' },
    ];
    // top: score = likes - dislikes -> c3 (9), c1 (2) == c2 (2, newer) -> c3, c2, c1
    expect(commentService._sortComments(comments, 'top').map((c) => c.id)).toEqual(['c3', 'c2', 'c1']);
    // best: rank = likes*2 + repliesCount*3 - dislikes -> c3 (19), c2 (6+12-1=17), c1 (4) -> c3, c2, c1
    expect(commentService._sortComments(comments, 'best').map((c) => c.id)).toEqual(['c3', 'c2', 'c1']);

    const pollCardSrc = read('src/screens/PostCard/PollCard.jsx');
    expect(pollCardSrc).toContain('voteResult?.alreadyVoted');

    const functionsPollsSrc = read('functions/polls.js');
    expect(functionsPollsSrc).toContain("poll.status === 'closed'");
    expect(functionsPollsSrc).toContain('poll.endsAt || poll.closesAt');

    const xpAwardSrc = read('functions/xpAward.js');
    expect(xpAwardSrc).toContain("db.collection('idempotency_ledger').doc(safeLedgerId)");
    // Level never downgrades and never floors an absent level to a fabricated 1.
    expect(xpAwardSrc).toMatch(/Math\.max\(Number\.isFinite\(storedLevel\) \? storedLevel : 0, after\.level\)/);
    expect(xpAwardSrc).not.toContain('Number(dataDoc.level) || 1');
    // Coins are purchased-only; level-ups award XP and never mint a wallet credit.
    expect(xpAwardSrc).toContain('const coinReward = 0;');
    expect(xpAwardSrc).not.toContain("collection('coin_transactions')");
    expect(xpAwardSrc).not.toContain('ledger_entries');

    const levelSysSrc = read('functions/levelSystem.js');
    expect(levelSysSrc).toMatch(/Math\.max\(Number\.isFinite\(storedLevel\) \? storedLevel : 0, expInfo\.level\)/);
    expect(levelSysSrc).not.toContain('Number(userData.level) || 1');

    const settlementSrc = read('functions/withdrawalSettlement.js');
    expect(settlementSrc).toContain('readCoinBalance');
  });
});
