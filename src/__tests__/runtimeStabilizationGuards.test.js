import fs from 'node:fs';
import path from 'node:path';
import { jest } from '@jest/globals';

const read = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('Messaging index fallbacks & draft-clearing guards', () => {
  test('calls.js getCallHistory and messagesService queries fall back gracefully on missing indexes', () => {
    const callsJs = read('functions/calls.js');
    expect(callsJs).toMatch(/failed-precondition|requires an index/);
    expect(callsJs).toMatch(/_sortMs/);

    const msgSvc = read('src/services/messagesService.js');
    expect(msgSvc).toMatch(/listenMessages\s*\(/);
    expect(msgSvc).toMatch(/searchMessagesInConversation[\s\S]*requires an index/);
    expect(msgSvc).toMatch(/getConversationMedia[\s\S]*requires an index/);
    expect(msgSvc).toMatch(/getConversationSharedItems[\s\S]*requires an index/);
  });

  test('MessagingScreen and NotificationsScreen sanitize raw Firestore index errors', () => {
    const messagingScreen = read('src/screens/MessagingScreen.jsx');
    const notificationsScreen = read('src/screens/NotificationsScreen.jsx');
    expect(messagingScreen).toMatch(/requires an index|failed-precondition/);
    expect(notificationsScreen).toMatch(/requires an index|failed-precondition/);
  });

  test('ChatScreen and MessageInput clear scoped draft immediately when dispatching messages', () => {
    const chatScreen = read('src/screens/ChatScreen.jsx');
    const messageInput = read('src/components/messaging/MessageInput.jsx');
    expect(chatScreen).toContain('clearScopedDraft(');
    expect(chatScreen).toContain('patchWarmConversationPreview(');
    expect(messageInput).toContain('clearScopedDraft(uid, conversationId)');
  });
});

describe('Social graph timeout fallback & multi-tier caching', () => {
  test('socialGraphService caches actor safety edges and raw profiles cleanly', () => {
    const sg = read('src/services/socialGraphService.js');
    expect(sg).toContain('this.actorEdgeSetCache = new Map()');
    expect(sg).toContain('this.rawProfileCache = new Map()');
    expect(sg).toContain("isMissingIndex || isTimeout");
    expect(sg).toContain('readWarmSafetyGraph(');
    expect(sg).toContain('writeWarmSafetyGraph(');
    expect(sg).toContain('withPresence = false');
  });

  test('localContentCache registers LOCAL_GRAPH_WARM_PREFIX in purge list', () => {
    const cacheSrc = read('src/utils/localContentCache.js');
    expect(cacheSrc).toContain("LOCAL_GRAPH_WARM_PREFIX = 'arvdoul_graph_warm_'");
    const purgeBlock = cacheSrc.slice(cacheSrc.indexOf('WARM_PREFIXES_TO_PURGE'));
    expect(purgeBlock.slice(0, purgeBlock.indexOf('];'))).toContain('LOCAL_GRAPH_WARM_PREFIX');
  });

  test('userService reuses cached profile privacy and graph edge caches', () => {
    const userSvc = read('src/services/userService.js');
    expect(userSvc).toContain('socialGraphService.rawProfileCache');
    expect(userSvc).toContain('socialGraphService.edgeCache');
    expect(userSvc).toContain('withPresence: false');
  });

  test('useFeedCardHydration pre-warms viewer safety graph in background', () => {
    const hookSrc = read('src/hooks/useFeedCardHydration.js');
    expect(hookSrc).toContain('getHiddenAuthorIds(viewerUid)');
  });
});

describe('Likes persistence & split-state reliability guards', () => {
  test('PostCard flushes pending debounced like/reaction writes on unmount and protects dirty optimistic state', () => {
    const postCard = read('src/screens/PostCard.jsx');
    expect(postCard).toContain('pendingLikeCommitRef.current()');
    expect(postCard).toContain('pendingReactionCommitRef.current()');
    expect(postCard).toContain('dirtyLikeRef.current');
    expect(postCard).toContain('desiredLikedRef.current');
  });

  test('firestoreService unlikePost handles split user/post like documents and pre-warms CountersManager', () => {
    const fsSvc = read('src/services/firestoreService.js');
    expect(fsSvc).toContain('countersManager._ensure()');
    const unlikeStart = fsSvc.indexOf('async unlikePost(');
    const unlikeBody = fsSvc.slice(unlikeStart, unlikeStart + 1400);
    expect(unlikeBody).toContain('transaction.get(userLikeRef)');
    expect(unlikeBody).toContain('transaction.get(postLikeRef)');
    expect(unlikeBody).toContain('if (!userExists && !postLikeExists) return;');
  });

  test('CountersManager deduplicates initialization and guards _shardRef', () => {
    const cm = read('src/utils/CountersManager.js');
    expect(cm).toContain('this._ensurePromise');
    expect(cm).toContain("throw new Error('CountersManager not initialized before _shardRef')");
  });
});

describe('Comments drawer ranking & display guards', () => {
  test('CommentsDrawer rankComments returns comment IDs (not objects) and preserves pinned comment position', () => {
    const drawer = read('src/screens/CommentsDrawer.jsx');
    const fnStart = drawer.indexOf('function rankComments(');
    const fnEnd = drawer.indexOf('\nfunction ', fnStart + 20);
    const fnAltEnd = drawer.indexOf('\nconst ', fnStart + 20);
    const sliceEnd = fnEnd !== -1 ? fnEnd : fnAltEnd;
    const rankFnSrc = drawer.slice(fnStart, sliceEnd);
    expect(rankFnSrc).toContain('return ordered.map((c) => c.id)');
    expect(rankFnSrc).toContain("ranking === 'oldest'");
    expect(rankFnSrc).toContain("ranking === 'controversial'");
    expect(drawer).toContain('pendingSortRef.current');
    expect(drawer).toContain('pendingLikes.current.has(fresh.id)');
  });

  test('commentService _sortComments handles both repliesCount and raw numeric/array replies', () => {
    const cs = read('src/services/commentService.js');
    const sortStart = cs.indexOf('_sortComments(comments, sortBy)');
    expect(sortStart).toBeGreaterThan(-1);
    const sortBody = cs.slice(sortStart, sortStart + 1800);
    expect(sortBody).toContain("typeof c?.repliesCount === 'number'");
    expect(sortBody).toContain('Array.isArray(c?.replies)');
  });
});

describe('Behavioral verification of runtime fixes', () => {
  test('CountersManager._ensure resolves cleanly even when invoked concurrently', async () => {
    jest.resetModules();
    jest.unstable_mockModule('../firebase/firebase.js', () => ({
      getFirestoreInstance: async () => ({ __mockDb: true }),
      db: {},
      auth: { currentUser: null },
      storage: {},
    }));
    jest.unstable_mockModule('firebase/firestore', () => ({
      doc: () => ({}),
      getDoc: async () => ({ exists: () => false }),
      setDoc: async () => {},
      increment: (n) => n,
    }));

    const { countersManager } = await import('../utils/CountersManager.js');
    countersManager._methods = null;
    countersManager._firestore = null;
    countersManager._ensurePromise = null;

    const [a, b] = await Promise.all([countersManager._ensure(), countersManager._ensure()]);
    expect(a.m).toBe(b.m);
    expect(a.firestore).toEqual({ __mockDb: true });
    expect(() => countersManager._shardRef(a.firestore, 'posts/p1', 'likes', 0)).not.toThrow();
  });

  test('commentService._sortComments best mode orders by likes + replies fallback cleanly', async () => {
    const { getCommentService } = await import('../services/commentService.js');
    const svc = getCommentService();
    expect(svc).toBeTruthy();

    const input = [
      { id: 'c1', likes: 1, replies: 0, dislikes: 0, createdAt: '2026-01-01T00:00:00Z' },
      { id: 'c2', likes: 1, replies: 4, dislikes: 0, createdAt: '2026-01-01T00:00:00Z' },
      { id: 'c3', likes: 0, repliesCount: 5, dislikes: 0, createdAt: '2026-01-01T00:00:00Z' },
    ];
    const sorted = svc._sortComments(input, 'best');
    // c3 score = 15, c2 score = 14, c1 score = 2
    expect(sorted.map((c) => c.id)).toEqual(['c3', 'c2', 'c1']);
  });
});
