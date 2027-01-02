import fs from 'node:fs';
import path from 'node:path';
import { getFeedService } from '../services/feedService.js';
import { getVideoService } from '../services/videoService.js';
import { getCommunityService } from '../services/communityService.js';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('durable recommendation feedback', () => {
  test('merges durable post ids and topic/tag/creator signals into session state', () => {
    const svc = getFeedService();
    const merged = svc._mergePersistentFeedback(
      { hiddenPosts: ['old_post'], notInterested: ['topic_old'] },
      {
        postIds: new Set(['new_post']),
        signals: new Set(['topic_music', 'tag_afrobeats', 'creator_alice']),
      },
    );
    expect(merged.hiddenPosts.sort()).toEqual(['new_post', 'old_post']);
    expect(merged.notInterested.sort()).toEqual([
      'creator_alice', 'tag_afrobeats', 'topic_music', 'topic_old',
    ]);
  });

  test('reads one bounded owner-scoped feedback page and caches the result', async () => {
    const svc = getFeedService();
    const previous = {
      firestore: svc.firestore,
      firestoreMethods: svc.firestoreMethods,
      offlineMode: svc.offlineMode,
      initialized: svc.initialized,
    };
    let reads = 0;
    const docs = [
      {
        data: () => ({
          type: 'demote',
          postId: 'post_1',
          topics: ['Music'],
          hashtags: ['#Afrobeats'],
          authorId: 'creator_1',
        }),
      },
      { data: () => ({ type: 'demote', postId: 'post_2', topics: [], hashtags: [] }) },
    ];
    try {
      svc.offlineMode = false;
      svc.initialized = true;
      svc.firestore = {};
      svc.feedbackCache.delete('viewer_1');
      svc.firestoreMethods = {
        collection: (_db, name) => ({ name }),
        query: (ref, ...constraints) => ({ ref, constraints }),
        where: (field, op, value) => ({ field, op, value }),
        limit: (value) => ({ limit: value }),
        getDocs: async () => {
          reads += 1;
          return { forEach: (fn) => docs.forEach(fn) };
        },
      };

      const first = await svc._loadPersistentFeedback('viewer_1');
      expect(first.postIds).toEqual(new Set(['post_1', 'post_2']));
      expect(first.signals).toEqual(new Set([
        'topic_music', 'tag_afrobeats', 'creator_creator_1',
      ]));

      const second = await svc._loadPersistentFeedback('viewer_1');
      expect(second).toBe(first);
      expect(reads).toBe(1);
      expect(svc.feedbackCache.get('viewer_1').value).toBe(first);
    } finally {
      svc.firestore = previous.firestore;
      svc.firestoreMethods = previous.firestoreMethods;
      svc.offlineMode = previous.offlineMode;
      svc.initialized = previous.initialized;
      svc.feedbackCache.delete('viewer_1');
    }
  });

  test('Sparks suppresses the same durable post and creator signals', () => {
    const svc = getVideoService();
    const feedback = {
      postIds: new Set(['video_1']),
      signals: new Set(['creator_blocked_creator']),
    };
    expect(svc._isSuppressedByFeedback({ id: 'video_1' }, feedback)).toBe(true);
    expect(svc._isSuppressedByFeedback({ id: 'video_2', creatorId: 'blocked_creator' }, feedback)).toBe(true);
    expect(svc._isSuppressedByFeedback({ id: 'video_3', authorId: 'someone_else' }, feedback)).toBe(false);
  });

  test('durable feedback merged into a remote session stays bounded', () => {
    const svc = getFeedService();
    const feedback = {
      postIds: new Set(Array.from({ length: 500 }, (_, i) => `p${i}`)),
      signals: new Set(Array.from({ length: 500 }, (_, i) => `topic_t${i}`)),
    };
    const merged = svc._mergePersistentFeedback({ hiddenPosts: [], notInterested: [] }, feedback);
    expect(merged.hiddenPosts).toHaveLength(200);
    expect(merged.notInterested).toHaveLength(200);
  });

  test('Sparks caps one creator per page but fills a sparse page', () => {
    const svc = getVideoService();
    const ranked = [
      { id: 'a1', authorId: 'a' }, { id: 'a2', authorId: 'a' }, { id: 'a3', authorId: 'a' },
      { id: 'b1', authorId: 'b' }, { id: 'b2', authorId: 'b' },
    ];
    expect(svc._diversifySparks(ranked, 3).map((v) => v.id)).toEqual(['a1', 'b1', 'a2']);
    expect(svc._diversifySparks([{ id: 'a1', authorId: 'a' }, { id: 'a2', authorId: 'a' }], 5)
      .map((v) => v.id)).toEqual(['a1', 'a2']);
  });

  test('community recommendations diversify owner and category without leaving a short rail', () => {
    const svc = getCommunityService();
    const candidates = [
      { id: 'a1', name: 'A one', createdBy: 'owner_a', category: 'music', stats: { memberCount: 1000 } },
      { id: 'a2', name: 'A two', createdBy: 'owner_a', category: 'music', stats: { memberCount: 900 } },
      { id: 'a3', name: 'A three', createdBy: 'owner_a', category: 'music', stats: { memberCount: 800 } },
      { id: 'b1', name: 'B one', createdBy: 'owner_b', category: 'tech', stats: { memberCount: 700 } },
      { id: 'c1', name: 'C one', createdBy: 'owner_c', category: 'music', stats: { memberCount: 600 } },
      { id: 'd1', name: 'D one', createdBy: 'owner_d', category: 'art', stats: { memberCount: 500 } },
    ];
    const ranked = svc._rankRecommendedCommunities(candidates, 4);
    expect(ranked.map((c) => c.id)).toEqual(['a1', 'a2', 'b1', 'd1']);
    expect(ranked).toHaveLength(4);
  });

  test('demotePost writes the signals the durable reader consumes', () => {
    const source = read('src/services/feedService.js');
    expect(source).toMatch(/topics: Array\.isArray\(postDetails\?\.topics\)/);
    expect(source).toMatch(/tags: Array\.isArray\(postDetails\?\.hashtags\)/);
    expect(source).toMatch(/authorId: postDetails\?\.authorId/);
    expect(source).toMatch(/this\.feedbackCache\.delete\(userId\)/);
    expect(source).toMatch(/_loadPersistentFeedback\(userId\)/);
    expect(source).toMatch(/hiddenPosts\.has\(p\.id\) \|\| notInterestedPosts\.has\(p\.id\)/);
  });
});
