/**
 * Regression suite verifying Batch 1-5 fixes across messaging, comments,
 * video offline queue, profile bio hydration, composer chrome, QR modals,
 * EditProfile surfaces, Firebase boot connection probe, and firestore.rules.
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jest } from '@jest/globals';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Audit fixes regression suite', () => {
  test('messagesService.markConversationAsRead executes all shard reads before any write', async () => {
    const { messagesService } = await import('../services/messagesService.js');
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
          set: (ref, data) => {
            wrote = true;
            order.push(`set:${ref.path}`);
          },
          update: (ref, data) => {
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
    const { messagesService } = await import('../services/messagesService.js');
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

  test('messagesService._recordRateLimit and commentService._checkSpamRate never touch Firestore rate_limits', async () => {
    const { messagesService } = await import('../services/messagesService.js');
    const { commentService } = await import('../services/commentService.js');

    const msgFsDocSpy = jest.fn(() => {
      throw new Error('Must not query Firestore rate_limits');
    });
    const origMsgFs = messagesService.fs;
    messagesService.fs = { ...origMsgFs, doc: msgFsDocSpy };

    const origCommentMethods = commentService.firestoreMethods;
    commentService.firestoreMethods = {
      ...origCommentMethods,
      doc: () => {
        throw new Error('Must not query Firestore rate_limits');
      },
    };

    try {
      const mRes = await messagesService._recordRateLimit('u_rate_1');
      expect(mRes.allowed).toBe(true);
      expect(msgFsDocSpy).not.toHaveBeenCalled();

      const cRes = await commentService._checkSpamRate('u_rate_1');
      expect(cRes.allowed).toBe(true);
    } finally {
      messagesService.fs = origMsgFs;
      commentService.firestoreMethods = origCommentMethods;
    }
  });

  test('videoService binds OfflineVideoQueue to itself with sync(serviceInstance = this.service)', async () => {
    const { videoService } = await import('../services/videoService.js');
    expect(videoService.offlineQueue).toBeDefined();
    expect(videoService.offlineQueue.service).toBe(videoService);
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
    expect(editProfileSrc).toContain('--epf-card-bg:#0B1230');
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
    expect(createStorySrc).toContain('h-[calc(100dvh-1.5rem)]');
    expect(createStorySrc).toContain("!['adjust', 'overlays', 'freehand', 'poll', 'text', 'link', 'location', 'mention', 'question', 'timer'].includes(activeTool)");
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
  });
});
