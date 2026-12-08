// src/__tests__/cacheAndCounters.test.js

import { jest } from '@jest/globals';
import { CacheManager, cacheManager } from '../utils/CacheManager.js';

describe('CacheManager', () => {
  let cache;
  beforeEach(() => {
    cache = new CacheManager({ maxSize: 100, defaultTtlMs: 60000 });
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test('stores and retrieves values', () => {
    cache.set('ns', 'k1', { a: 1 });
    expect(cache.get('ns', 'k1')).toEqual({ a: 1 });
    expect(cache.get('ns', 'missing')).toBeNull();
  });

  test('deep-clones values on write and read (no aliasing)', () => {
    const original = { nested: { deep: [1, 2, 3] } };
    cache.set('ns', 'obj', original);
    const read = cache.get('ns', 'obj');
    read.nested.deep.push(4);
    expect(cache.get('ns', 'obj').nested.deep).toEqual([1, 2, 3]);
  });

  test('expires entries after TTL', () => {
    cache.set('ns', 'k', 'v', 1000);
    jest.advanceTimersByTime(1001);
    expect(cache.get('ns', 'k')).toBeNull();
  });

  test('getOrFetch computes on miss and caches on hit', async () => {
    const fetcher = jest.fn(async () => ({ data: 42 }));
    const first = await cache.getOrFetch('ns', 'k', fetcher, 5000);
    const second = await cache.getOrFetch('ns', 'k', fetcher, 5000);
    expect(first).toEqual({ data: 42 });
    expect(second).toEqual({ data: 42 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test('getOrFetch does not cache null results', async () => {
    const fetcher = jest.fn(async () => null);
    await cache.getOrFetch('ns', 'k', fetcher, 5000);
    await cache.getOrFetch('ns', 'k', fetcher, 5000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test('getOrFetch coalesces concurrent misses into one request', async () => {
    let resolveFetch;
    const fetcher = jest.fn(() => new Promise((resolve) => { resolveFetch = resolve; }));
    const first = cache.getOrFetch('ns', 'same', fetcher, 5000);
    const second = cache.getOrFetch('ns', 'same', fetcher, 5000);

    await Promise.resolve();
    expect(fetcher).toHaveBeenCalledTimes(1);
    resolveFetch({ value: 7 });

    await expect(first).resolves.toEqual({ value: 7 });
    await expect(second).resolves.toEqual({ value: 7 });
    expect(cache.getStats().coalesced).toBe(1);
    expect(cache.get('ns', 'same')).toEqual({ value: 7 });
  });

  test('clear prevents an in-flight fetch from repopulating the cache', async () => {
    let resolveFetch;
    const fetcher = jest.fn(() => new Promise((resolve) => { resolveFetch = resolve; }));
    const pending = cache.getOrFetch('ns', 'stale', fetcher, 5000);

    await Promise.resolve();
    cache.clear();
    resolveFetch({ private: true });

    await expect(pending).resolves.toEqual({ private: true });
    expect(cache.get('ns', 'stale')).toBeNull();
  });

  test('invalidatePattern removes keys with wildcard support', () => {
    cache.set('user_posts', 'u1:1', 'a');
    cache.set('user_posts', 'u1:2', 'b');
    cache.set('user_posts', 'u2:1', 'c');
    cache.invalidatePattern('user_posts:u1:*');
    expect(cache.get('user_posts', 'u1:1')).toBeNull();
    expect(cache.get('user_posts', 'u1:2')).toBeNull();
    expect(cache.get('user_posts', 'u2:1')).toBe('c');
  });

  test('invalidateUser clears user-scoped entries across namespaces', () => {
    cache.set('feed', 'home_u123', 'f');
    cache.set('profile', 'u123', 'p');
    cache.set('other', 'u456', 'x');
    cache.invalidateUser('u123');
    expect(cache.get('feed', 'home_u123')).toBeNull();
    expect(cache.get('profile', 'u123')).toBeNull();
    expect(cache.get('other', 'u456')).toBe('x');
  });

  test('invalidateUser uses boundary matching so substring UIDs do not collide', () => {
    cache.set('feed', 'home_u12', 'u12-home');
    cache.set('profile', 'u12:prefs', 'u12-prefs');
    cache.set('v1', 'u12/feed', 'u12-slash');
    cache.set('feed', 'home_u123', 'u123-home');
    cache.set('profile', 'u1234', 'u1234-profile');

    cache.invalidateUser('u12');

    expect(cache.get('feed', 'home_u12')).toBeNull();
    expect(cache.get('profile', 'u12:prefs')).toBeNull();
    expect(cache.get('v1', 'u12/feed')).toBeNull();
    expect(cache.get('feed', 'home_u123')).toBe('u123-home');
    expect(cache.get('profile', 'u1234')).toBe('u1234-profile');
  });

  test('clearNamespace only clears its own namespace', () => {
    cache.set('a', 'k', 1);
    cache.set('b', 'k', 2);
    cache.clearNamespace('a');
    expect(cache.get('a', 'k')).toBeNull();
    expect(cache.get('b', 'k')).toBe(2);
  });

  test('evicts the oldest entry when at capacity', () => {
    const small = new CacheManager({ maxSize: 2, defaultTtlMs: 60000 });
    small.set('ns', 'a', 1);
    small.set('ns', 'b', 2);
    small.set('ns', 'c', 3);
    expect(small.size).toBe(2);
    expect(small.get('ns', 'a')).toBeNull();
    expect(small.getStats().evictions).toBe(1);
  });

  test('tracks hit/miss/set statistics', () => {
    cache.set('ns', 'k', 1);
    cache.get('ns', 'k');
    cache.get('ns', 'nope');
    const stats = cache.getStats();
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(1);
    expect(stats.sets).toBe(1);
  });

  test('purgeExpired removes only expired entries', () => {
    cache.set('ns', 'expired', 1, 100);
    cache.set('ns', 'fresh', 2, 60000);
    jest.advanceTimersByTime(200);
    cache.purgeExpired();
    expect(cache.get('ns', 'expired')).toBeNull();
    expect(cache.get('ns', 'fresh')).toBe(2);
  });

  test('namespace handle scopes keys and supports keys()/entries()/size', () => {
    const ns = cache.namespace('feed', 30000);
    ns.set('home_1', 'x');
    ns.set('home_2', 'y');
    expect(ns.size).toBe(2);
    expect(ns.keys()).toEqual(expect.arrayContaining(['home_1', 'home_2']));
    expect(ns.entries().length).toBe(2);
    expect(ns.get('home_1')).toBe('x');
    ns.clear();
    expect(ns.size).toBe(0);
  });
});

describe('global cacheManager singleton', () => {
  test('is the shared instance used across services', () => {
    cacheManager.set('singleton', 'check', true, 60000);
    expect(cacheManager.get('singleton', 'check')).toBe(true);
    cacheManager.clear();
  });
});

describe('searchService cache invalidation', () => {
  test('invalidateDistributedCache really clears cached results and reports the count', async () => {
    const { getSearchService } = await import('../services/searchService.js');
    const svc = getSearchService();
    expect(svc.ttlCache).not.toBeNull();

    const prefix = 'arvdoul_search:';
    await svc.ttlCache.set(`${prefix}a`, { stale: 1 }, 300);
    await svc.ttlCache.set(`${prefix}b`, { stale: 2 }, 300);
    await svc.ttlCache.set('other:key', { keep: true }, 300);

    const removed = await svc.invalidateDistributedCache();

    expect(removed).toBe(2);
    expect(await svc.ttlCache.get(`${prefix}a`)).toBeNull();
    expect(await svc.ttlCache.get(`${prefix}b`)).toBeNull();
    // A different namespace is left untouched.
    expect(await svc.ttlCache.get('other:key')).toEqual({ keep: true });
  });

  test('invalidateDistributedCache honours a custom prefix scope', async () => {
    const { getSearchService } = await import('../services/searchService.js');
    const svc = getSearchService();
    await svc.ttlCache.set('scopeA:1', 'x', 300);
    await svc.ttlCache.set('scopeB:1', 'y', 300);

    const removed = await svc.invalidateDistributedCache('scopeA:');

    expect(removed).toBe(1);
    expect(await svc.ttlCache.get('scopeA:1')).toBeNull();
    expect(await svc.ttlCache.get('scopeB:1')).toBe('y');
  });
});

