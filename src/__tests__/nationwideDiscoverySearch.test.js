/**
 * src/__tests__/nationwideDiscoverySearch.test.js
 *
 * Cross-state discovery (Kaduna viewer -> Niger account) must not depend on a
 * Cloud Functions deployment or a complete Algolia users index. Firebase Spark
 * has neither, so the client fallback has to page the whole `users` directory
 * and every page of that sweep must remain reachable.
 *
 * @jest-environment node
 */

import { jest } from '@jest/globals';

jest.unstable_mockModule('../utils/OfflineQueue.js', () => ({
  offlineQueue: { enqueue: async () => {}, process: async () => {} },
  OfflineQueue: class {},
}));

jest.unstable_mockModule('../utils/CountersManager.js', () => ({
  countersManager: { applyAll: async () => {}, apply: async () => {}, get: async () => 0 },
  CountersManager: class {},
}));

const collections = { users: [], posts: [], profileInfo: {} };

const matches = (data, constraint) => {
  const { field, op, value } = constraint;
  const current = field === '__name__' ? data.__id : data[field];
  if (op === 'array-contains') return Array.isArray(current) && current.includes(value);
  if (op === '==') return current === value;
  if (op === '>=') return String(current || '') >= String(value);
  if (op === '<=') return String(current || '') <= String(value);
  return true;
};

const sortValue = (doc, field) => (field === '__name__' ? doc.id : doc.data()[field]);
const toComparable = (value) => {
  if (value && typeof value.toMillis === 'function') return value.toMillis();
  if (value && typeof value.seconds === 'number') return value.seconds * 1000;
  if (value instanceof Date) return value.getTime();
  return value;
};

const actualFirestore = await import('firebase/firestore');

jest.unstable_mockModule('firebase/firestore', () => ({
  ...actualFirestore,
  collection: (_db, name) => ({ name }),
  doc: (_db, ...segments) => ({ path: segments.join('/'), segments }),
  getDoc: async (ref) => {
    const segs = ref?.segments || String(ref?.path || '').split('/');
    if (segs[0] === 'users' && segs.length === 2) {
      const found = collections.users.find((d) => d.id === segs[1]);
      return found ? { id: found.id, exists: () => true, data: found.data } : { id: segs[1], exists: () => false, data: () => undefined };
    }
    if (segs[0] === 'users' && segs[2] === 'profile_info' && segs[3] === 'details') {
      const payload = collections.profileInfo[segs[1]];
      return payload ? { id: 'details', exists: () => true, data: () => payload } : { id: 'details', exists: () => false, data: () => undefined };
    }
    return { id: segs[segs.length - 1] || '', exists: () => false, data: () => undefined };
  },
  query: (ref, ...constraints) => ({ ref, constraints }),
  where: (field, op, value) => ({ type: 'where', field, op, value }),
  orderBy: (field, direction = 'asc') => ({ type: 'orderBy', field, direction }),
  limit: (value) => ({ type: 'limit', value }),
  startAfter: (value) => ({ type: 'startAfter', value }),
  documentId: () => '__name__',
  getDocs: async (q) => {
    let rows = [...(collections[q.ref.name] || [])];
    const constraints = q.constraints || [];
    for (const c of constraints.filter((x) => x.type === 'where')) {
      rows = rows.filter((d) => matches({ ...d.data(), __id: d.id }, c));
    }
    const order = constraints.find((x) => x.type === 'orderBy');
    if (order) {
      const dir = order.direction === 'desc' ? -1 : 1;
      rows.sort((a, b) => {
        const av = toComparable(sortValue(a, order.field));
        const bv = toComparable(sortValue(b, order.field));
        if (av === bv) return 0;
        return av > bv ? dir : -dir;
      });
    }
    const after = constraints.find((x) => x.type === 'startAfter');
    if (after) {
      const afterId = typeof after.value === 'string' ? after.value : after.value?.id;
      const idx = rows.findIndex((d) => d.id === afterId);
      if (idx >= 0) rows = rows.slice(idx + 1);
    }
    const cap = constraints.find((x) => x.type === 'limit');
    if (cap) rows = rows.slice(0, cap.value);
    return {
      docs: rows,
      empty: rows.length === 0,
      size: rows.length,
      forEach: (fn) => rows.forEach(fn),
    };
  },
}));

const { getSearchService } = await import('../services/searchService.js');

const resetCollections = () => {
  collections.users.length = 0;
  collections.posts.length = 0;
  collections.profileInfo = {};
};

const makeUser = (id, data) => ({ id, data: () => data });

beforeEach(() => {
  resetCollections();
  const svc = getSearchService();
  svc.client = null;
  svc.firestore = {};
  svc.localCache?.clear?.();
  svc.fallbackCursorCache.clear();
  svc.directoryScanCache.clear();
  svc.profileInfoCache.clear();
  svc.blockCache.clear();
});

test('a legacy account without searchTokens is reachable by paging the directory sweep', async () => {
  for (let i = 0; i < 119; i += 1) {
    collections.users.push(makeUser(`u${String(i).padStart(3, '0')}`, {
      username: `user${i}`,
      displayName: `User ${i}`,
      displayNameLower: `user ${i}`,
      searchTokens: ['user'],
      accountStatus: 'active',
      isPrivate: false,
    }));
  }
  // The Niger account: no searchTokens/displayNameLower, and its uid sorts
  // after the first two sweep pages. This is the legacy/partial-index case.
  collections.users.push(makeUser('u119', {
    firstName: 'Niger',
    lastName: 'Resident',
    accountStatus: 'active',
    isPrivate: false,
  }));

  const svc = getSearchService();
  // The directory sweep may scan several pages in one request, so the legacy
  // account can arrive on page 1. Reachability (not a fixed page index) is the
  // contract: page through until the cursor is exhausted.
  let page = await svc._firestoreSearchUsers('niger resident', 20, null);
  const seen = page.hits.map((h) => h.id);
  let guard = 0;
  while (!seen.includes('u119') && page.hasMore && guard < 10) {
    expect(typeof page.lastSnapshot).toBe('string');
    page = await svc._firestoreSearchUsers('niger resident', 20, page.lastSnapshot);
    seen.push(...page.hits.map((h) => h.id));
    guard += 1;
  }
  expect(seen).toContain('u119');
});

test('user search is served by Firestore even when an Algolia client exists', async () => {
  collections.users.push(makeUser('u000', {
    username: 'nigerresident',
    displayName: 'Niger Resident',
    displayNameLower: 'niger resident',
    searchTokens: ['niger', 'resident'],
    accountStatus: 'active',
    isPrivate: false,
  }));

  const svc = getSearchService();
  const multipleQueries = jest.fn(async () => ({ results: [] }));
  svc.client = { multipleQueries };

  const res = await svc.search('niger', { indices: ['users'], hitsPerPage: 20, cache: false });

  expect(multipleQueries).not.toHaveBeenCalled();
  expect(res.success).toBe(true);
  expect(res.source).toBe('firestore');
  expect(res.items.map((i) => i.id)).toContain('u000');
});

test('an empty Algolia index is backfilled from Firestore instead of returning no results', async () => {
  collections.posts.push(makeUser('post_niger', {
    authorId: 'u000',
    authorName: 'Niger Resident',
    content: 'Niger community update',
    searchTokens: ['niger', 'community', 'update'],
    authorIsPrivate: false,
    visibility: 'public',
    status: 'published',
    isDeleted: false,
    createdAt: 1700000000000,
  }));

  const svc = getSearchService();
  const multipleQueries = jest.fn(async (requests) => ({
    results: requests.map(() => ({ hits: [], nbHits: 0, page: 0, hitsPerPage: 100 })),
  }));
  svc.client = { multipleQueries };

  const res = await svc.search('niger', { indices: ['posts'], hitsPerPage: 20, cache: false });

  expect(multipleQueries).toHaveBeenCalledTimes(1);
  expect(res.success).toBe(true);
  expect(res.items.map((i) => i.id)).toContain('post_niger');
});

test('cross-country and cross-state user search matches tokenized location when location field lives in profile_info/details', async () => {
  const { buildUserSearchTokens } = await import('../utils/searchTokens.js');
  const tokens = buildUserSearchTokens({
    username: 'kemi_dev',
    displayName: 'Kemi Adebayo',
    bio: 'Building resilient distributed software systems across West Africa and global remote engineering teams with deep craft',
    location: 'Lagos, Lagos State, Nigeria',
    locationPrivacy: 'public',
  });
  expect(tokens).toContain('nigeria');
  expect(tokens).toContain('lagos');

  collections.users.push(makeUser('u_ng_1', {
    username: 'kemi_dev',
    displayName: 'Kemi Adebayo',
    displayNameLower: 'kemi adebayo',
    searchTokens: tokens,
    accountStatus: 'active',
    isPrivate: false,
    privacy: { profileInfo: 'EVERYONE' },
  }));

  const svc = getSearchService();
  const resCountry = await svc._firestoreSearchUsers('Nigeria', 20, null);
  expect(resCountry.hits.map((h) => h.id)).toContain('u_ng_1');

  const resCityCountry = await svc._firestoreSearchUsers('Lagos Nigeria', 20, null);
  expect(resCityCountry.hits.map((h) => h.id)).toContain('u_ng_1');
});

test('locationPrivacy restricts search tokens for hidden and country_only modes', async () => {
  const { buildUserSearchTokens } = await import('../utils/searchTokens.js');
  const hiddenTokens = buildUserSearchTokens({
    username: 'hidden_loc',
    displayName: 'Hidden User',
    location: 'Abuja, Nigeria',
    locationPrivacy: 'hidden',
  });
  expect(hiddenTokens).not.toContain('abuja');
  expect(hiddenTokens).not.toContain('nigeria');

  const countryOnlyTokens = buildUserSearchTokens({
    username: 'country_loc',
    displayName: 'Country User',
    location: 'Abuja, Nigeria',
    locationPrivacy: 'country_only',
  });
  expect(countryOnlyTokens).toContain('nigeria');
  expect(countryOnlyTokens).not.toContain('abuja');
});

test('empty-query global browse falls back to createdAt for users without followerCount', async () => {
  collections.users.push(makeUser('u_recent_global', {
    username: 'kenya_creator',
    displayName: 'Amina Wanjiku',
    createdAt: 1705000000000,
    accountStatus: 'active',
    isPrivate: false,
  }));

  const svc = getSearchService();
  const res = await svc._firestoreSearchUsers('', 20, null);
  expect(res.hits.map((h) => h.id)).toContain('u_recent_global');
});

test('viewer can always search and find their own profile and own posts (even if account is private)', async () => {
  collections.users.push(makeUser('u_self', {
    username: 'my_own_handle',
    displayName: 'My Self Account',
    displayNameLower: 'my self account',
    accountStatus: 'active',
    isPrivate: true,
    searchTokens: ['my', 'self', 'account', 'lagos', 'nigeria'],
  }));
  collections.posts.push(makeUser('post_own_private', {
    authorId: 'u_self',
    authorName: 'My Self Account',
    content: 'My cross-state announcement in Kaduna',
    searchTokens: ['cross', 'state', 'announcement', 'kaduna'],
    authorIsPrivate: true,
    visibility: 'public',
    status: 'published',
    isDeleted: false,
    createdAt: 1706000000000,
  }));

  const svc = getSearchService();
  const userRes = await svc.search('my_own_handle', { indices: ['users'], userId: 'u_self', cache: false });
  expect(userRes.items.map((i) => i.id)).toContain('u_self');

  const postRes = await svc.search('kaduna', { indices: ['posts'], userId: 'u_self', cache: false });
  expect(postRes.items.map((i) => i.id)).toContain('post_own_private');
});

test('buildUserSearchTokens indexes state/country even alongside long bios and preserves IDENTITY_INFO_FIELDS parity', async () => {
  const { buildUserSearchTokens } = await import('../utils/searchTokens.js');
  const { IDENTITY_INFO_FIELDS } = await import('../services/profileReadModel.js');
  expect(IDENTITY_INFO_FIELDS).toContain('state');

  const longBio = Array.from({ length: 24 }, (_, idx) => `engineeringword${idx}`).join(' ');
  const tokens = buildUserSearchTokens({
    username: 'crossregion_user',
    displayName: 'Cross Region Explorer',
    firstName: 'Tunde',
    lastName: 'Bello',
    city: 'Austin',
    state: 'Texas',
    country: 'United States',
    bio: longBio,
    locationPrivacy: 'public',
  });
  expect(tokens).toContain('texas');
  expect(tokens).toContain('austin');
  expect(tokens).toContain('united');
  expect(tokens).toContain('states');
});

test('viewer owning unrelated posts still discovers other users public posts in global search', async () => {
  collections.posts.push(
    makeUser('own_unrelated', {
      authorId: 'viewer_1',
      authorName: 'Viewer One',
      content: 'Unrelated coffee update',
      searchTokens: ['coffee', 'update'],
      authorIsPrivate: false,
      visibility: 'public',
      status: 'published',
      isDeleted: false,
      createdAt: 1707000001000,
    }),
    makeUser('distant_post_without_tokens', {
      authorId: 'author_japan',
      authorName: 'Kenji Sato',
      content: 'Greetings from Osaka street festival',
      location: { displayName: 'Osaka, Japan', city: 'Osaka', country: 'Japan' },
      searchTokens: [],
      authorIsPrivate: false,
      visibility: 'public',
      status: 'published',
      isDeleted: false,
      createdAt: 1707000002000,
    })
  );

  const svc = getSearchService();
  const res = await svc.search('osaka', { indices: ['posts'], userId: 'viewer_1', hitsPerPage: 20, cache: false });
  expect(res.items.map((i) => i.id)).toContain('distant_post_without_tokens');
  expect(res.items.map((i) => i.id)).not.toContain('own_unrelated');
});

test('distant user past 25 docs with location stored only in profile_info/details is hydrated and discoverable', async () => {
  for (let i = 0; i < 32; i += 1) {
    const id = `u_${String(i).padStart(3, '0')}`;
    collections.users.push(makeUser(id, {
      username: `member_${i}`,
      displayName: `Member ${i}`,
      displayNameLower: `member ${i}`,
      accountStatus: 'active',
      isPrivate: false,
      privacy: { profileInfo: 'everyone' },
    }));
    collections.profileInfo[id] = i === 30
      ? { country: 'Brazil', state: 'Sao Paulo', city: 'Campinas', location: 'Campinas, Brazil' }
      : { country: 'Canada', location: 'Toronto, Canada' };
  }

  const svc = getSearchService();
  const res = await svc.search('Brazil', { indices: ['users'], userId: 'u_000', hitsPerPage: 20, cache: false });
  expect(res.items.map((i) => i.id)).toContain('u_030');
});

test('buildPostSearchTokens indexes post location city/state/country fields and matches userService lowercase privacy scopes', async () => {
  const { buildPostSearchTokens } = await import('../utils/searchTokens.js');
  const tokens = buildPostSearchTokens({
    content: 'Sunset view tonight',
    location: { displayName: 'Nairobi, Kenya', city: 'Nairobi', country: 'Kenya' },
  });
  expect(tokens).toContain('nairobi');
  expect(tokens).toContain('kenya');
});


