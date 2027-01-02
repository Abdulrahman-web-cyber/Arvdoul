/**
 * Exercise the real span store (not a source-string approximation): active,
 * cancelled, cache-hit and coalesced outcomes must be represented accurately.
 * The module is loaded dynamically after the test-only flag is set so its
 * module-scope `IS_DEV` decision sees the opt-in.
 */
globalThis.__ARVDOUL_TEST_DEV_DIAGNOSTICS__ = true;
const diagnostics = await import('../utils/devLoadDiagnostics.js');

describe('dev load diagnostics real span lifecycle', () => {
  beforeEach(() => diagnostics.clearDevLoadDiagnostics());

  it('starts an active span and closes it with a done status', () => {
    const finish = diagnostics.startLoadSpan({ category: 'network', label: 'Test request' });
    expect(diagnostics.getDevLoadSnapshot().activeSpans).toHaveLength(1);
    finish({ cacheStatus: 'hit', reason: 'cached' });
    const span = diagnostics.getDevLoadSnapshot().recentSpans[0];
    expect(span.status).toBe('done');
    expect(span.cacheStatus).toBe('hit');
    expect(diagnostics.getDevLoadSnapshot().activeSpans).toHaveLength(0);
  });

  it('marks an aborted tracker as cancelled without counting a network miss', async () => {
    const controller = new AbortController();
    const pending = diagnostics.trackLoadSpan(
      { category: 'network', label: 'Abortable', signal: controller.signal },
      () => new Promise(() => {}),
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    const snapshot = diagnostics.getDevLoadSnapshot();
    const span = snapshot.recentSpans[0];
    expect(span.status).toBe('cancelled');
    expect(span.cacheStatus).toBe('cancelled');
    expect(span.bottleneckHint).toBeNull();
    expect(snapshot.stats.networkMisses).toBe(0);
    expect(snapshot.stats.slowCount).toBe(0);
  });

  it('counts a cache hit and a coalesced join separately', async () => {
    await diagnostics.trackLoadSpan({ category: 'profile', label: 'Hit' }, (tracker) => {
      tracker.markCacheHit('warm');
      return 1;
    });
    await diagnostics.trackLoadSpan({ category: 'profile', label: 'Join' }, (tracker) => {
      tracker.markCoalesced('inflight');
      return 2;
    });
    const stats = diagnostics.getDevLoadSnapshot().stats;
    expect(stats.cacheHits).toBe(1);
    expect(stats.coalescedCount).toBe(1);
    expect(stats.networkMisses).toBe(0);
  });
});
