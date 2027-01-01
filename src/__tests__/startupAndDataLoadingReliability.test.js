/**
 * Behavioral guards for the startup/data-loading fixes. Static source assertions
 * live in the dedicated guard suites; this file exercises the pieces directly so
 * a refactor cannot keep the shape while breaking the behavior.
 */
import { getStoryService } from '../services/storyService.js';
import { trackLoadSpan } from '../utils/devLoadDiagnostics.js';

describe('startup and data-loading reliability', () => {
  test('a completed full peer scan wins over the partial first-paint cache', () => {
    const service = getStoryService();
    service.feedCache.clear();
    service.feedCache.set('peer_viewer', {
      data: [{ id: 'full-scan-vibe' }],
      timestamp: Date.now(),
    });
    const resolved = service._getCachedPeerAudience('peer_viewer_partial_20', 'viewer', 20);
    expect(resolved).toEqual([{ id: 'full-scan-vibe' }]);
    service.destroy();
  });

  test('a partial peer scan is isolated from the full-scan cache key', () => {
    const service = getStoryService();
    service.feedCache.clear();
    service.feedCache.set('peer_viewer_partial_20', {
      data: [{ id: 'partial-vibe' }],
      timestamp: Date.now(),
    });
    expect(service._getCachedPeerAudience('peer_viewer_partial_20', 'viewer', 20))
      .toEqual([{ id: 'partial-vibe' }]);
    expect(service._getCachedPeerAudience('peer_viewer', 'viewer', null)).toBeNull();
    service.destroy();
  });

  test('the production load-span tracker supports the methods services call', async () => {
    const result = await trackLoadSpan(
      { category: 'test', label: 'startup reliability probe' },
      async (span) => {
        span.setOutcome('hit');
        span.setTarget?.('profile');
        span.setReason?.('unit test');
        return 'completed';
      }
    );
    expect(result).toBe('completed');
  });
});
