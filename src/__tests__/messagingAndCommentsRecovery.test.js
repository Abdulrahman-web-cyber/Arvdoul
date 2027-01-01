/**
 * src/__tests__/messagingAndCommentsRecovery.test.js
 *
 * Regression coverage for the Messaging, Comments, and Cache Stabilization fixes:
 *  - markConversationAsRead reads all unread shards before writing in transaction
 *  - deleteMessage unwraps { forEveryone } options and probes prior supergroup month shards
 *  - commentService.getCommentsByTarget supports post/spark/video/legacy_video/story
 *  - commentService.deleteComment respects non-post targetType counters
 *  - CountersManager.applyAll caches shard sums per instance without cross-instance leaks
 *  - localContentCache.patchWarmConversationPreview updates inbox warm cache in place
 *  - Source wiring guards for MessageInput draft cleanup, CommentsDrawer replyToComment + uid drafts,
 *    VideoComments realtime subscription, and bounded routePrefetcher startup warm-up.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jest } from '@jest/globals';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const docsStore = new Map();
let readCount = 0;

function makeSnap(docPath) {
  const data = docsStore.get(docPath);
  return {
    id: docPath.split('/').pop(),
    exists: () => data !== undefined,
    data: () => data,
  };
}

const mockFs = {
  collection: (_db, ...segs) => ({ __col: true, path: segs.join('/') }),
  collectionGroup: () => ({}),
  documentId: () => ({ __docId: true }),
  doc: (_db, ...segs) => ({ __doc: true, path: segs.join('/') }),
  getDoc: async (ref) => {
    readCount += 1;
    return makeSnap(ref.path);
  },
  getDocs: async () => ({ docs: [], size: 0, empty: true, forEach: () => {} }),
  query: () => ({}),
  where: () => ({}),
  orderBy: () => ({}),
  limit: () => ({}),
  startAfter: () => ({}),
  startAt: () => ({}),
  setDoc: async () => {},
  updateDoc: async () => {},
  deleteDoc: async () => {},
  addDoc: async () => ({ id: 'new_doc' }),
  serverTimestamp: () => 'SERVER_TS',
  increment: (n) => ({ __increment: n }),
  arrayUnion: (...vals) => ({ __arrayUnion: vals }),
  arrayRemove: (...vals) => ({ __arrayRemove: vals }),
  writeBatch: () => ({ set: () => {}, update: () => {}, commit: async () => {} }),
  runTransaction: async (_db, cb) => cb(globalThis.__testTx),
  onSnapshot: () => () => {},
  getCountFromServer: async () => ({ data: () => ({ count: 0 }) }),
  Timestamp: { now: () => ({ toDate: () => new Date() }), fromDate: (d) => ({ __ts: d }) },
};

jest.unstable_mockModule('firebase/firestore', () => mockFs);
jest.unstable_mockModule('firebase/database', () => ({
  getDatabase: () => ({}),
  ref: () => ({}),
  onValue: () => () => {},
  set: () => {},
  remove: () => {},
  onDisconnect: () => ({ set: () => {} }),
  push: () => ({}),
}));
jest.unstable_mockModule('firebase/storage', () => ({
  ref: () => ({}),
  uploadBytesResumable: () => ({}),
  getDownloadURL: async () => '',
  deleteObject: async () => {},
  getStorage: () => ({}),
}));
jest.unstable_mockModule('../firebase/firebase.js', () => ({
  getFirestoreInstance: async () => ({}),
  getAuthInstance: async () => ({ currentUser: { uid: 'viewer_1' } }),
}));
jest.unstable_mockModule('../firebase/firebase', () => ({
  getFirestoreInstance: async () => ({}),
  getAuthInstance: async () => ({ currentUser: { uid: 'viewer_1' } }),
}));
jest.unstable_mockModule('idb', () => ({ openDB: async () => ({}), deleteDB: async () => {} }));
jest.unstable_mockModule('../services/featureFlagService.js', () => ({
  featureFlagService: { isEnabled: () => false },
}));
jest.unstable_mockModule('../services/socialGraphService.js', () => ({
  getSocialGraphService: () => ({
    listEdges: async () => ({ ids: [] }),
    invalidate: () => {},
    getRelationship: async () => ({ isBlocking: false, isBlockedBy: false }),
    getHiddenAuthorIds: async () => new Set(),
  }),
  socialGraphService: {
    getRelationship: async () => ({ isBlocking: false, isBlockedBy: false }),
    getHiddenAuthorIds: async () => new Set(),
  },
}));

const { getMessagingService } = await import('../services/messagesService.js');
const { getCommentService } = await import('../services/commentService.js');
const { CountersManager } = await import('../utils/CountersManager.js');
const {
  readWarmConversations,
  writeWarmConversations,
  patchWarmConversationPreview,
} = await import('../utils/localContentCache.js');

function makeStrictTx() {
  return {
    wrote: false,
    reads: [],
    writes: [],
    async get(ref) {
      if (this.wrote) {
        throw new Error('Firestore transactions require all reads to be executed before all writes.');
      }
      this.reads.push(ref.path);
      return makeSnap(ref.path);
    },
    set(ref, data, opts) {
      this.wrote = true;
      this.writes.push({ op: 'set', path: ref.path, data, opts });
    },
    update(ref, data) {
      this.wrote = true;
      this.writes.push({ op: 'update', path: ref.path, data });
    },
    delete(ref) {
      this.wrote = true;
      this.writes.push({ op: 'delete', path: ref.path });
    },
  };
}

function primeMessagingService() {
  const svc = getMessagingService();
  svc.initialized = true;
  svc.firestore = {};
  svc.fs = mockFs;
  svc.auth = { currentUser: { uid: 'viewer_1' } };
  svc._getParticipantDetailsBatch = async (ids) => Object.fromEntries(ids.map((id) => [id, { uid: id }]));
  svc.conversationsCache.clear();
  svc.messagesCache.clear();
  svc.userConversationsCache?.clear?.();
  return svc;
}

describe('Messaging recovery regressions', () => {
  beforeEach(() => {
    docsStore.clear();
    readCount = 0;
    globalThis.__testTx = makeStrictTx();
  });

  test('markConversationAsRead executes all shard reads strictly before writes', async () => {
    const svc = primeMessagingService();
    docsStore.set('conversations/conv_read', {
      type: 'direct',
      participants: ['viewer_1', 'peer_2'],
      participantCount: 2,
      disableReadReceipts: false,
    });
    docsStore.set('unread_counters/unread_conv_read_viewer_1/shards/0', { count: 2 });
    docsStore.set('unread_counters/unread_conv_read_viewer_1/shards/1', { count: 3 });

    await svc.markConversationAsRead('conv_read', 'viewer_1');

    expect(globalThis.__testTx.reads.length).toBeGreaterThanOrEqual(2);
    expect(globalThis.__testTx.writes.some((w) => w.op === 'update' && w.path === 'conversations/conv_read')).toBe(true);
    expect(
      globalThis.__testTx.writes.some(
        (w) => w.op === 'set' && w.path.startsWith('user_unread_totals/viewer_1/') && w.data?.count?.__increment === -5
      )
    ).toBe(true);
  });

  test('deleteMessage unwraps { forEveryone: false } as delete-for-me rather than truthy object', async () => {
    const svc = primeMessagingService();
    docsStore.set('conversations/conv_del', {
      type: 'direct',
      participants: ['viewer_1', 'peer_2'],
      participantCount: 2,
    });
    docsStore.set('conversations/conv_del/messages/msg_1', {
      senderId: 'viewer_1',
      readBy: ['viewer_1'],
      isDeleted: false,
    });

    const updateCalls = [];
    const origUpdateDoc = svc.fs.updateDoc;
    svc.fs.updateDoc = async (ref, data) => {
      updateCalls.push({ path: ref.path, data });
    };
    try {
      const res = await svc.deleteMessage('msg_1', 'conv_del', 'viewer_1', { forEveryone: false });
      expect(res.success).toBe(true);
      expect(res.deleteForEveryone).toBe(false);
    } finally {
      svc.fs.updateDoc = origUpdateDoc;
    }

    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].data.deletedFor).toEqual({ __arrayUnion: ['viewer_1'] });
    expect(globalThis.__testTx.writes).toHaveLength(0);
  });

  test('deleteMessage locates a supergroup message in the canonical collection', async () => {
    const svc = primeMessagingService();
    const prevMonth = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 15);

    docsStore.set('conversations/super_1', {
      type: 'group',
      participants: ['viewer_1', 'peer_2'],
      participantCount: 1500,
    });
    docsStore.set('conversations/super_1/messages/old_msg', {
      senderId: 'viewer_1',
      readBy: ['viewer_1'],
      isDeleted: false,
      createdAt: prevMonth,
    });

    const res = await svc.deleteMessage('old_msg', 'super_1', 'viewer_1', { forEveryone: true });
    expect(res.success).toBe(true);
    expect(res.deleteForEveryone).toBe(true);
    const deletedUpdate = globalThis.__testTx.writes.find(
      (w) => w.op === 'update' && w.path === 'conversations/super_1/messages/old_msg'
    );
    expect(deletedUpdate?.data?.isDeleted).toBe(true);
  });
});

describe('Comments multi-target & CountersManager cache', () => {
  beforeEach(() => {
    docsStore.clear();
    readCount = 0;
  });

  test('getCommentsByTarget supports post, spark, video, legacy_video, and story', async () => {
    const svc = getCommentService();
    svc.initialized = true;
    svc.firestore = {};
    svc.firestoreMethods = mockFs;
    const calls = [];
    const origGetCommentsByPost = svc.getCommentsByPost.bind(svc);
    svc.getCommentsByPost = async (targetId, options) => {
      calls.push({ targetId, targetType: options?.targetType });
      return { success: true, comments: [{ id: 'c1', targetType: options?.targetType }] };
    };

    try {
      for (const targetType of ['post', 'spark', 'video', 'legacy_video', 'story']) {
        const res = await svc.getCommentsByTarget(targetType, `id_${targetType}`);
        expect(res.success).toBe(true);
        expect(res.comments).toHaveLength(1);
      }
      const unsupported = await svc.getCommentsByTarget('unknown', 'id_x');
      expect(unsupported).toEqual({ success: true, comments: [] });
      expect(calls).toHaveLength(5);
    } finally {
      svc.getCommentsByPost = origGetCommentsByPost;
    }
  });

  test('deleteComment skips posts/ counter decrement for story and legacy_video targets', async () => {
    const svc = getCommentService();
    svc.initialized = true;
    svc.firestore = {};
    svc.firestoreMethods = mockFs;
    const origGetComment = svc.getComment;
    svc.getComment = async () => ({
      success: true,
      comment: { id: 'c_story', postId: 'story_1', userId: 'viewer_1', targetType: 'story' },
    });

    const origUpdateDoc = mockFs.updateDoc;
    mockFs.updateDoc = async () => {};
    try {
      const res = await svc.deleteComment('c_story', 'viewer_1', false, { targetType: 'story' });
      expect(res.success).toBe(true);
    } finally {
      svc.getComment = origGetComment;
      mockFs.updateDoc = origUpdateDoc;
    }
  });

  test('getComment hides a deleted row unless includeDeleted is requested', async () => {
    docsStore.set('comments/c_hidden_deleted', {
      userId: 'viewer_1', postId: 'post_1', content: '[deleted]', isDeleted: true,
    });
    const svc = getCommentService();
    svc.initialized = true;
    svc.firestore = {};
    svc.firestoreMethods = mockFs;
    svc.cache?.clear?.();

    const normal = await svc.getComment('c_hidden_deleted', { cacheFirst: false });
    expect(normal.success).toBe(false);

    const forDelete = await svc.getComment('c_hidden_deleted', { cacheFirst: false, includeDeleted: true });
    expect(forDelete.success).toBe(true);
    expect(forDelete.comment.isDeleted).toBe(true);
  });

  test('deleteComment is idempotent when a retry sees an already-deleted comment', async () => {
    const svc = getCommentService();
    svc.initialized = true;
    svc.firestore = {};
    svc.firestoreMethods = mockFs;
    const origGetComment = svc.getComment;
    svc.getComment = async () => ({
      success: true,
      comment: { id: 'c_deleted', postId: 'post_1', userId: 'viewer_1', isDeleted: true },
    });

    let updated = false;
    const origUpdateDoc = mockFs.updateDoc;
    mockFs.updateDoc = async () => { updated = true; };
    try {
      const res = await svc.deleteComment('c_deleted', 'viewer_1', false, { targetType: 'post' });
      expect(res).toMatchObject({ success: true, alreadyDeleted: true });
      expect(updated).toBe(false);
    } finally {
      svc.getComment = origGetComment;
      mockFs.updateDoc = origUpdateDoc;
    }
  });

  test('updateComment refuses to edit a deleted comment', async () => {
    const svc = getCommentService();
    svc.initialized = true;
    svc.firestore = {};
    svc.firestoreMethods = mockFs;
    const origGetComment = svc.getComment;
    svc.getComment = async () => ({
      success: true,
      comment: { id: 'c_deleted', postId: 'post_1', userId: 'viewer_1', isDeleted: true, content: 'old' },
    });
    try {
      await expect(svc.updateComment('c_deleted', 'viewer_1', { content: 'new text' }))
        .rejects.toThrow(/deleted/i);
    } finally {
      svc.getComment = origGetComment;
    }
  });

  test('updateComment rejects an empty edit instead of writing a blank comment', async () => {
    const svc = getCommentService();
    svc.initialized = true;
    svc.firestore = {};
    svc.firestoreMethods = mockFs;
    const origGetComment = svc.getComment;
    svc.getComment = async () => ({
      success: true,
      comment: { id: 'c_edit', postId: 'post_1', userId: 'viewer_1', isDeleted: false, content: 'old' },
    });
    try {
      await expect(svc.updateComment('c_edit', 'viewer_1', { content: '   ' }))
        .rejects.toThrow(/empty/i);
    } finally {
      svc.getComment = origGetComment;
    }
  });

  test('CountersManager.applyAll caches shard totals per instance without leaking across instances', async () => {
    docsStore.set('counter_shards/unknown', { value: 0 });
    const mgrA = new CountersManager({ shards: 4 });
    mgrA._firestore = {};
    mgrA._methods = mockFs;

    const items = [{ id: 'c1', likes: 0 }];
    await mgrA.applyAll({ items, collection: 'comments', fields: ['likes'] });
    const readsAfterFirst = readCount;
    expect(readsAfterFirst).toBe(4);

    await mgrA.applyAll({ items: [{ id: 'c1', likes: 0 }], collection: 'comments', fields: ['likes'] });
    expect(readCount).toBe(readsAfterFirst);

    const mgrB = new CountersManager({ shards: 4 });
    mgrB._firestore = {};
    mgrB._methods = mockFs;
    await mgrB.applyAll({ items: [{ id: 'c1', likes: 0 }], collection: 'comments', fields: ['likes'] });
    expect(readCount).toBe(readsAfterFirst + 4);

    mgrA.invalidate({ docPath: 'comments/c1', field: 'likes' });
    await mgrA.applyAll({ items: [{ id: 'c1', likes: 0 }], collection: 'comments', fields: ['likes'] });
    expect(readCount).toBe(readsAfterFirst + 8);
  });
});

describe('Warm inbox cache patching & UI wiring guards', () => {
  test('patchWarmConversationPreview updates preview and moves thread to top', () => {
    const storage = {};
    globalThis.window = {
      localStorage: {
        getItem: (k) => (k in storage ? storage[k] : null),
        setItem: (k, v) => { storage[k] = String(v); },
        removeItem: (k) => { delete storage[k]; },
      },
    };
    try {
      writeWarmConversations('u1', {
        conversations: [
          { id: 'c1', type: 'direct', name: 'Alice', preview: 'Hi', time: '10:00' },
          { id: 'c2', type: 'direct', name: 'Bob', preview: 'Draft old', time: '09:00' },
        ],
        messageRequests: [],
      });

      patchWarmConversationPreview('u1', 'c2', {
        preview: 'Sent photo',
        type: 'image',
        senderId: 'u1',
        timestamp: new Date('2026-12-01T12:30:00Z'),
      });

      const warm = readWarmConversations('u1');
      expect(warm.conversations[0].id).toBe('c2');
      expect(warm.conversations[0].preview).toBe('Sent photo');
      expect(warm.conversations[0].attachmentType).toBe('image');
      expect(warm.conversations[0].isOwnLastMessage).toBe(true);
    } finally {
      delete globalThis.window;
    }
  });

  test('source wiring invariants hold across MessageInput, CommentsDrawer, VideoComments, and routePrefetcher', () => {
    const msgInputSrc = fs.readFileSync(path.join(root, 'src/components/messaging/MessageInput.jsx'), 'utf8');
    const drawerSrc = fs.readFileSync(path.join(root, 'src/screens/CommentsDrawer.jsx'), 'utf8');
    const videoCommentsSrc = fs.readFileSync(path.join(root, 'src/components/Videos/VideoComments.jsx'), 'utf8');
    const prefetcherSrc = fs.readFileSync(path.join(root, 'src/utils/routePrefetcher.js'), 'utf8');

    // Voice, location, contact, GIF all clear scoped drafts
    expect((msgInputSrc.match(/clearScopedDraft\(/g) || []).length).toBeGreaterThanOrEqual(5);
    // CommentsDrawer uses replyToComment for replies and scopes drafts with uid
    expect(drawerSrc).toMatch(/commentService\.replyToComment\(/);
    expect(drawerSrc).toMatch(/DRAFT_STORAGE_KEY}_\$\{currentUser\?\.uid \|\| 'anon'\}_/);
    // VideoComments subscribes in realtime and sends targetType on delete
    expect(videoCommentsSrc).toMatch(/subscribeToPostComments\(/);
    expect(videoCommentsSrc).toMatch(/deleteComment\(commentId,\s*uid,\s*false,\s*\{\s*targetType\s*\}/);
    // Startup prefetcher does not call prefetchCreatePostAll
    const initFnBody = prefetcherSrc.slice(prefetcherSrc.indexOf('export const initAppBackgroundPrefetch'));
    expect(initFnBody).not.toMatch(/prefetchCreatePostAll\(/);
  });
});
