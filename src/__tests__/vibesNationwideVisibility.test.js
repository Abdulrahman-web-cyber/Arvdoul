/**
 * src/__tests__/vibesNationwideVisibility.test.js
 *
 * On Firebase Spark there is no story fan-out Cloud Function, so the pull leg
 * in `_fetchPeerAudienceVibesFallback` is the only delivery path for a friend's
 * Vibes. It used to read only the 60 most recent follows and then query only
 * the first 30 ids, so a friend past those windows never appeared.
 *
 * @jest-environment node
 */

import { jest } from '@jest/globals';

const listEdges = jest.fn();
const getEdgeSet = jest.fn();
const callFunction = jest.fn();

// The real AuditLogger singleton arms a module-scope flush interval that keeps
// the node test process alive.
jest.unstable_mockModule('../utils/AuditLogger.js', () => ({
  auditLogger: { log: async () => {} },
  default: { log: async () => {} },
}));

// `settingsService` imports `QUEUE_DB` from OfflineQueue, whose module-scope
// singleton opens a BroadcastChannel MessagePort that keeps this node suite
// alive. None of these paths enqueue a settings write.
jest.unstable_mockModule('../utils/OfflineQueue.js', () => ({
  QUEUE_DB: 'arvdoul_offline_queue',
  offlineQueue: { enqueue: async () => 'queued' },
}));

const hydrateProfiles = jest.fn(async (ids) => ids.map((id) => ({ id, isPrivate: false })));

jest.unstable_mockModule('../services/socialGraphService.js', () => ({
  getSocialGraphService: () => ({
    listEdges,
    getEdgeSet,
    hydrateProfiles,
    getHiddenAuthorIds: async () => new Set(),
  }),
  socialGraphService: {
    listEdges,
    getEdgeSet,
    hydrateProfiles,
    getHiddenAuthorIds: async () => new Set(),
  },
}));

jest.unstable_mockModule('../services/callableService.js', () => ({
  callFunction,
  FUNCTIONS: { GET_PERSONALIZED_VIBES: 'GET_PERSONALIZED_VIBES' },
}));

const { getStoryService } = await import('../services/storyService.js');

const makeDoc = (id, data) => ({ id, data: () => data, exists: () => true });

function makeFs(stories) {
  const match = (data, c) => {
    if (c.op === 'array-contains') return Array.isArray(data[c.field]) && data[c.field].includes(c.value);
    if (c.op === '==') return data[c.field] === c.value;
    if (c.op === 'in') return Array.isArray(c.value) && c.value.includes(data[c.field]);
    return true;
  };
  return {
    collection: (_db, name) => ({ name }),
    query: (ref, ...constraints) => ({ ref, constraints }),
    where: (field, op, value) => ({ type: 'where', field, op, value }),
    orderBy: (field, direction = 'asc') => ({ type: 'orderBy', field, direction }),
    limit: (value) => ({ type: 'limit', value }),
    startAfter: (value) => ({ type: 'startAfter', value }),
    doc: (_ref, id) => ({ id }),
    getDoc: async (ref) => {
      const found = stories.find((s) => s.id === ref?.id);
      return found ? makeDoc(found.id, found.data()) : { exists: () => false };
    },
    getDocs: async (q) => {
      let rows = q.ref.name === 'stories' ? [...stories] : [];
      for (const c of (q.constraints || []).filter((x) => x.type === 'where')) {
        rows = rows.filter((d) => match(d.data(), c));
      }
      const order = (q.constraints || []).find((x) => x.type === 'orderBy');
      if (order) {
        const dir = order.direction === 'desc' ? -1 : 1;
        rows.sort((a, b) => {
          const av = a.data()[order.field];
          const bv = b.data()[order.field];
          if (av === bv) return 0;
          return av > bv ? dir : -dir;
        });
      }
      const after = (q.constraints || []).find((x) => x.type === 'startAfter');
      if (after) {
        const afterId = typeof after.value === 'string' ? after.value : after.value?.id;
        const idx = rows.findIndex((d) => d.id === afterId);
        if (idx >= 0) rows = rows.slice(idx + 1);
      }
      const cap = (q.constraints || []).find((x) => x.type === 'limit');
      if (cap) rows = rows.slice(0, cap.value);
      return {
        docs: rows.map((d) => makeDoc(d.id, d.data())),
        empty: rows.length === 0,
        size: rows.length,
      };
    },
  };
}

test('a mutual friend beyond the old 60/30 windows still contributes connections Vibes', async () => {
  const following = Array.from({ length: 100 }, (_, i) => `friend${i}`);
  const followers = [...following];
  listEdges.mockImplementation(async (_uid, kind) => ({ ids: kind === 'following' ? following : followers }));
  getEdgeSet.mockResolvedValue(new Map());

  const stories = [
    { id: 'vibe-friend0', data: () => ({ userId: 'friend0', visibility: 'connections', isDeleted: false, createdAt: 1 }) },
    { id: 'vibe-friend80', data: () => ({ userId: 'friend80', visibility: 'connections', isDeleted: false, createdAt: 2 }) },
  ];

  const svc = getStoryService();
  svc.initialized = true;
  svc.firestore = {};
  svc.auth = { currentUser: { uid: 'viewer' } };
  svc.fs = makeFs(stories);
  svc._getHiddenAuthors = async () => new Set();
  svc.feedCache.clear();

  const result = await svc._fetchPeerAudienceVibesFallback('viewer', { pageSize: 24 });

  expect(listEdges).toHaveBeenCalledWith('viewer', 'following', { limit: 300 });
  expect(listEdges).toHaveBeenCalledWith('viewer', 'followers', { limit: 300 });
  // The old implementation resolved each peer through getEdgeSet, which capped
  // the graph at the 60 recent follows it had already read.
  expect(getEdgeSet).not.toHaveBeenCalled();
  expect(result.map((s) => s.id)).toEqual(expect.arrayContaining(['vibe-friend0', 'vibe-friend80']));
  svc.destroy();
});

test('a stale service auth object still reads peer Vibes from the live window session', async () => {
  listEdges.mockResolvedValue({ ids: ['friend0'] });
  getEdgeSet.mockResolvedValue(new Map());

  const svc = getStoryService();
  svc.initialized = true;
  svc.firestore = {};
  svc.auth = null;
  global.window = { _arvdoul_auth: { currentUser: { uid: 'viewer' } } };
  svc.fs = makeFs([
    { id: 'vibe-friend0', data: () => ({ userId: 'friend0', visibility: 'connections', isDeleted: false, createdAt: 1 }) },
  ]);
  svc._getHiddenAuthors = async () => new Set();
  svc.feedCache.clear();

  try {
    const result = await svc._fetchPeerAudienceVibesFallback('viewer', { pageSize: 24 });
    expect(result.map((s) => s.id)).toContain('vibe-friend0');
  } finally {
    delete global.window;
    svc.destroy();
  }
});

test('public Vibes still load when the service auth object has not caught up', async () => {
  const svc = getStoryService();
  svc.initialized = true;
  svc.firestore = {};
  svc.auth = null;
  global.window = { _arvdoul_auth: { currentUser: { uid: 'viewer' } } };
  svc.fs = makeFs([
    { id: 'vibe-public', data: () => ({ userId: 'stranger', visibility: 'public', isDeleted: false, createdAt: 1 }) },
  ]);

  try {
    const result = await svc._fetchPublicVibesFallback('viewer', 24);
    expect(result.map((s) => s.id)).toContain('vibe-public');
  } finally {
    delete global.window;
    svc.destroy();
  }
});

test('public discovery is merged even when the callable returns a following page', async () => {
  callFunction.mockResolvedValue({
    feed: [{ id: 'vibe-following', userId: 'followed', visibility: 'public', isDeleted: false, createdAt: 3 }],
  });
  listEdges.mockImplementation(async (_uid, kind) => ({ ids: kind === 'following' ? ['friend0'] : ['friend0'] }));
  getEdgeSet.mockResolvedValue(new Map());

  const stories = [
    { id: 'vibe-friend0', data: () => ({ userId: 'friend0', visibility: 'connections', isDeleted: false, createdAt: 2 }) },
    { id: 'vibe-stranger', data: () => ({ userId: 'stranger', visibility: 'public', isDeleted: false, createdAt: 1 }) },
  ];
  const fs = makeFs(stories);
  const queries = [];
  const baseGetDocs = fs.getDocs;
  fs.getDocs = (q) => {
    queries.push(q);
    return baseGetDocs(q);
  };

  const svc = getStoryService();
  svc.initialized = true;
  svc.firestore = {};
  svc.auth = { currentUser: { uid: 'viewer' } };
  svc.fs = fs;
  svc._getHiddenAuthors = async () => new Set();
  svc.feedCache.clear();

  const result = await svc._fetchPersonalizedVibes('viewer', 24);
  expect(result.map((s) => s.id)).toEqual(expect.arrayContaining([
    'vibe-following', 'vibe-friend0', 'vibe-stranger',
  ]));

  const publicQuery = queries.find((q) => q.ref?.name === 'stories'
    && q.constraints?.some((c) => c.field === 'visibility' && c.value === 'public')
    && !q.constraints?.some((c) => c.field === 'userId'));
  expect(publicQuery).toBeTruthy();
  expect(publicQuery.constraints.some((c) => c.field === 'expiresAt')).toBe(false);
  svc.destroy();
});

test('public Vibes page past the newest 20 so distant creators stay reachable', async () => {
  const stories = Array.from({ length: 21 }, (_, i) => ({
    id: `vibe-${i}`,
    data: () => ({ userId: `creator-${i}`, visibility: 'public', isDeleted: false, createdAt: 100 - i }),
  }));
  const svc = getStoryService();
  svc.initialized = true;
  svc.firestore = {};
  svc.auth = { currentUser: { uid: 'viewer' } };
  svc.fs = makeFs(stories);
  svc.feedCache.clear();

  const first = await svc._fetchPublicVibesPage('viewer', 20);
  expect(first.stories).toHaveLength(20);
  expect(first.hasMore).toBe(true);
  expect(first.nextCursor?.id).toBe('vibe-19');

  const second = await svc._fetchPublicVibesPage('viewer', 20, { cursor: first.nextCursor });
  expect(second.stories.map((s) => s.id)).toEqual(['vibe-20']);
  expect(second.hasMore).toBe(false);
  svc.destroy();
});


test('destroy clears the analytics flush timer and its beforeunload listener', () => {
  const svc = getStoryService();
  const addEventListener = jest.fn();
  const removeEventListener = jest.fn();
  global.window = { addEventListener, removeEventListener };

  try {
    svc._startAnalyticsFlushTimer();
    expect(svc._analyticsFlushTimer).toBeTruthy();
    expect(addEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function));
    const handler = addEventListener.mock.calls.find(([event]) => event === 'beforeunload')?.[1];

    svc.destroy();

    expect(svc._analyticsFlushTimer).toBeNull();
    expect(svc._analyticsFlushHandler).toBeNull();
    expect(removeEventListener).toHaveBeenCalledWith('beforeunload', handler);
  } finally {
    delete global.window;
    svc.destroy();
  }
});
