/**
 * Regression guard for the `trackLoadSpan` telemetry contract.
 *
 * Services call `span.setOutcome('hit'|'coalesced')` on cache-hit/coalesce
 * paths (feed, messages, notifications, stories, social graph, edge client).
 * The tracker originally did not provide `setOutcome`, so those paths threw
 * `setOutcome is not a function` — in development AND in the production
 * fallback object. This suite pins the interface so it cannot regress.
 */
import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import { trackLoadSpan } from '../utils/devLoadDiagnostics.js';

describe('trackLoadSpan telemetry contract', () => {
  it('exposes every span method services call, including setOutcome', async () => {
    let reached = false;
    const result = await trackLoadSpan(
      { category: 'firestore', label: 'contract', detail: 'test' },
      async (span) => {
        span.setOutcome('hit');
        span.setOutcome('coalesced');
        span.markCacheHit?.();
        span.markCoalesced?.();
        span.setReason?.('reason');
        span.setTarget?.('target');
        reached = true;
        return 42;
      }
    );
    expect(result).toBe(42);
    expect(reached).toBe(true);
  });

  it('defines setOutcome on both the production fallback and the dev tracker', () => {
    const src = fs.readFileSync('src/utils/devLoadDiagnostics.js', 'utf8');
    // Production fallback (IS_DEV === false) must be a no-op, not undefined.
    expect(src).toMatch(/setOutcome:\s*\(\)\s*=>\s*\{\s*\}/);
    // Dev tracker must accept the outcome argument.
    expect(src).toMatch(/setOutcome:\s*\(outcome\)\s*=>\s*\{/);
  });
});
