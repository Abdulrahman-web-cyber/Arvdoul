import fs from 'node:fs';
import path from 'node:path';
import { cacheManager } from '../utils/CacheManager.js';
import { levelSystemService } from '../services/levelSystemService.js';
import { rumService } from '../services/rumService.js';

const ROOT = process.cwd();
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Platform Performance, Capacity & Reliability Remediation', () => {
  afterEach(() => {
    cacheManager.clear();
  });

  test('firestore.indexes.json respects Firestore 200 composite index limit and removes dead COLLECTION_GROUP bloat', () => {
    const idx = JSON.parse(readSrc('firestore.indexes.json'));
    const list = idx.indexes || [];
    expect(list.length).toBeGreaterThan(100);
    expect(list.length).toBeLessThanOrEqual(200);

    const unusedCG = list.filter(
      (ix) =>
        ix.queryScope === 'COLLECTION_GROUP' &&
        ['archived_stories', 'highlights', 'notifications'].includes(ix.collectionGroup),
    );
    expect(unusedCG).toEqual([]);
    expect(list.some((ix) => ix.collectionGroup === 'report_impressions')).toBe(false);
  });

  test('CacheManager invalidation clears LevelSystemService namespace cache safely', () => {
    levelSystemService._cache.set('level_user_abc', { level: 5, experience: 1000 });
    expect(levelSystemService._cache.get('level_user_abc')?.level).toBe(5);

    cacheManager.namespace('levels').invalidateUser('user_abc');
    expect(levelSystemService._cache.get('level_user_abc')).toBeNull();
  });

  test('RUMService forwards route transition timing metrics when attached to metricsService', async () => {
    const { metricsService } = await import('../services/metricsService.js');
    rumService.attachToMetrics();
    await new Promise((resolve) => setTimeout(resolve, 20));
    rumService.startRouteTiming('/home');
    const measured = rumService.endRouteTiming('/home');

    expect(typeof measured).toBe('number');
    const promText = metricsService.getPrometheusMetrics();
    expect(promText).toContain('rum_route_last_ms');
    expect(promText).toContain('rum_route_transition_ms');
  });

  test('Boot readiness, lazy chunk fallback, Spark callable soft-circuits, and Edge concurrency contracts exist', () => {
    const firebaseSrc = readSrc('src/firebase/firebase.js');
    const bootstrapSrc = readSrc('src/app/AppBootstrap.jsx');
    const lazySrc = readSrc('src/utils/lazyWithRetry.js');
    const callableSrc = readSrc('src/services/callableService.js');
    const workerSrc = readSrc('supabase/functions/outbox-worker/index.ts');
    const commGw = readSrc('supabase/functions/community-events-gateway/index.ts');

    expect(firebaseSrc).toContain('awaitReady(');
    expect(firebaseSrc).toContain('raceWithTimeout');
    expect(bootstrapSrc).toContain('ensureAdMobInitialized');
    expect(lazySrc).toContain('setTimeout(() => reject(lastErr), 4000)');

    for (const fnName of ['searchGlobalUsers', 'getPersonalizedVibes', 'getAd', 'getSubscriptionStatus', 'trackProfileView']) {
      expect(callableSrc).toContain(fnName);
    }

    expect(workerSrc).toContain('drainNotificationPushQueue');
    expect(readSrc('supabase/functions/social-gateway/index.ts')).toContain('calleeIds.map');
    expect(commGw).toContain('drainNotificationPushQueue');
    expect(commGw).toContain('immediateDrain: false');
  });
});
