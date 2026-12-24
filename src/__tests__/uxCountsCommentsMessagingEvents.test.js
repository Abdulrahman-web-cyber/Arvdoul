import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { jest } from '@jest/globals';
import { CountersManager } from '../utils/CountersManager.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('CountersManager smart zero/legacy caching & optimistic deltas', () => {
  test('caches verified empty-shard legacy sums across applyAll calls with zero redundant reads', async () => {
    const cm = new CountersManager({ shards: 3, persist: false });
    const getDoc = jest.fn(async () => ({ exists: () => false }));
    const doc = jest.fn((_fs, col, id) => ({ col, id }));
    cm._ensure = jest.fn(async () => {
      cm._firestore = {};
      cm._methods = { getDoc, doc };
      return { firestore: cm._firestore, m: cm._methods };
    });

    const first = [{ id: 'p1', stats: { likes: 4 } }];
    await cm.applyAll({ items: first, collection: 'posts', fields: ['likes'], scope: 'stats' });
    expect(first[0].stats.likes).toBe(4);
    expect(getDoc).toHaveBeenCalledTimes(3);

    const second = [{ id: 'p1', stats: { likes: 0 } }];
    await cm.applyAll({ items: second, collection: 'posts', fields: ['likes'], scope: 'stats' });
    expect(second[0].stats.likes).toBe(4);
    expect(getDoc).toHaveBeenCalledTimes(3);
  });

  test('caches verified zero counter values in get() to avoid repeat shard reads', async () => {
    const cm = new CountersManager({ shards: 3, persist: false });
    const getDoc = jest.fn(async () => ({ exists: () => false }));
    const doc = jest.fn((_fs, col, id) => ({ col, id }));
    cm._ensure = jest.fn(async () => {
      cm._firestore = {};
      cm._methods = { getDoc, doc };
      return { firestore: cm._firestore, m: cm._methods };
    });

    const v1 = await cm.get({ docPath: 'posts/p2', field: 'comments', fallback: 0 });
    const v2 = await cm.get({ docPath: 'posts/p2', field: 'comments', fallback: 0 });
    expect(v1).toBe(0);
    expect(v2).toBe(0);
    expect(getDoc).toHaveBeenCalledTimes(3);
  });

  test('invalidate(preserveOptimistic) updates cached count and hydrateFromCache applies it synchronously', () => {
    const cm = new CountersManager({ shards: 3, persist: false });
    cm.seedCachedCounts({ docPath: 'posts/p3', stats: { likes: 9 } });
    cm.invalidate({ docPath: 'posts/p3', field: 'likes', preserveOptimistic: true, delta: 1, seedHint: 9 });
    // Active optimistic delta must not be overwritten by stale snapshot seeding
    cm.seedCachedCounts({ docPath: 'posts/p3', stats: { likes: 9 } });

    const items = [{ id: 'p3', stats: { likes: 0 } }];
    cm.hydrateFromCache({ items, collection: 'posts', fields: ['likes'], scope: 'stats' });
    expect(items[0].stats.likes).toBe(10);
  });
});

describe('Feedback banner, post counts cache, comments drawer, messaging UX, and events fixes', () => {
  test('AppBootstrap and tailwind.css render compact bottom-center responsive feedback banners', () => {
    const bootstrap = read('src/app/AppBootstrap.jsx');
    const css = read('src/styles/tailwind.css');
    const postCard = read('src/screens/PostCard.jsx');
    const homeScreen = read('src/screens/HomeScreen.jsx');

    expect(bootstrap).toMatch(/position="bottom-center"/);
    expect(bootstrap).toMatch(/visibleToasts=\{2\}/);
    expect(bootstrap).toMatch(/duration=\{2800\}/);
    expect(css).toMatch(/\.arvdoul-toast/);
    expect(postCard).not.toMatch(/toast\.success\(['"](?:Liked|Reacted)/i);
    expect(homeScreen).not.toMatch(/toast\.success\(['"]Feed refreshed/i);
  });

  test('firestoreService applies shard stats scope and patches cached post counts in place', () => {
    const fsSvc = read('src/services/firestoreService.js');
    expect(fsSvc).toMatch(/_getCachedPostStatSeed\(postId, field\)/);
    expect(fsSvc).toMatch(/_patchCachedPostStat\(postId, field, delta/);
    expect(fsSvc).toMatch(/user_posts_/);
    expect(fsSvc).toMatch(/user_posts_likes_\$\{resolvedAuthorId\}/);
    expect(fsSvc).toMatch(/scope:\s*'stats'/);
  });

  test('CommentsDrawer enforces unified composer, theme-aware voice player, and restrained toast noise', () => {
    const drawer = read('src/screens/CommentsDrawer.jsx');
    expect(drawer).toMatch(/CommentComposer/);
    expect(drawer).toMatch(/CommentVoicePlayer/);
    expect(drawer).toMatch(/SmilePlus/);
    expect(drawer).toMatch(/min-h-\[44px\]/);

    const likeStart = drawer.indexOf('const handleLike =');
    const likeSlice = drawer.slice(likeStart, likeStart + 1200);
    expect(likeSlice).not.toMatch(/toast\.success/);
  });

  test('Messaging UI preserves touchscreen laptop Enter-to-send, contrast, and 44px touch targets', () => {
    const input = read('src/components/messaging/MessageInput.jsx');
    const bubble = read('src/components/messaging/MessageBubble.jsx');
    const chat = read('src/screens/ChatScreen.jsx');
    const inbox = read('src/screens/MessagingScreen.jsx');

    expect(input).toMatch(/matchMedia\?\.\('\(pointer:\s*coarse\)'\)/);
    expect(input).toMatch(/matchMedia\?\.\('\(hover:\s*none\)'\)/);
    expect(bubble).toMatch(/bg-\[color-mix\(in_srgb,var\(--arv-surface-selected\)_15%,transparent\)\].*border-\[color-mix\(in_srgb,var\(--arv-brand-violet\)_40%,transparent\)\].*text-\[var\(--arv-brand-violet\)\]/);
    expect(bubble).toMatch(/min-w-\[44px\] min-h-\[44px\]/);
    expect(chat).toMatch(/min-h-\[44px\]/);
    expect(inbox).toMatch(/text-\[var\(--arv-brand-violet\)\] dark:text-\[var\(--arv-brand-soft-violet\)\]/);
  });

  test('Events subsystem fixes discovery loop, detail links/back layout, create validation, composer fields, and EventCard', () => {
    const discovery = read('src/screens/Event/EventDiscoveryScreen.jsx');
    const detail = read('src/screens/Event/EventDetailScreen.jsx');
    const createScreen = read('src/screens/Event/CreateEventScreen.jsx');
    const composerEvent = read('src/screens/CreatePost/CreateEvent.jsx');
    const reducer = read('src/screens/CreatePost/createPostReducer.js');
    const pipeline = read('src/screens/CreatePost/postPublishPipeline.js');
    const eventCard = read('src/screens/PostCard/EventCard.jsx');

    expect(discovery).toMatch(/pageRef/);
    expect(discovery).toMatch(/searchQueryRef/);
    expect(discovery).toMatch(/aria-label="Search events"/);
    expect(detail).toMatch(/sanitizeExternalUrl/);
    expect(detail).toMatch(/top-4 inset-x-4/);
    expect(createScreen).not.toMatch(/border-\$\{option\.color/);
    expect(createScreen).toMatch(/!validateStep\(1\)/);
    expect(createScreen).toMatch(/!validateStep\(2\)/);
    expect(createScreen).toMatch(/!validateStep\(3\)/);
    expect(composerEvent).toMatch(/SET_EVENT_TYPE/);
    expect(composerEvent).toMatch(/SET_EVENT_END_DATE/);
    expect(reducer).toMatch(/SET_EVENT_END_DATE/);
    expect(pipeline).toMatch(/endDate:\s*current\.typeData\?\.event\?\.endDate/);
    expect(eventCard).toMatch(/BRAND_GRADIENT/);
    expect(eventCard).toMatch(/useAdaptiveMaterial/);
    expect(eventCard).toMatch(/min-h-\[44px\]|min-height:\s*4[48]px/);
  });
});
