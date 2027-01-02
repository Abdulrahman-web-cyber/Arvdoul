/**
 * Diagnostics must not turn a broken clock origin into a fake multi-minute
 * operation, and a cancelled/leaked span must not stay "active" forever.
 */
import fs from 'node:fs';
import { describe, expect, it } from '@jest/globals';
import { DIAGNOSTICS_SCHEMA_VERSION, resolveSpanStart } from '../utils/devLoadDiagnostics.js';

describe('dev load diagnostics span origins', () => {
  it('ignores a zero, negative or future performance origin', () => {
    for (const broken of [0, -1, 9_999_999]) {
      const resolved = resolveSpanStart({
        startedAtPerf: broken,
        startedAtRel: 0,
        currentPerf: 2000,
        bootT0: 500,
      });
      expect(resolved.startedAtPerf).toBe(2000);
      expect(resolved.startedAtRel).toBe(1500);
    }
  });

  it('keeps a real inherited origin and recalculates an inconsistent relative value', () => {
    const resolved = resolveSpanStart({
      startedAtPerf: 1200,
      startedAtRel: 0,
      currentPerf: 2000,
      bootT0: 500,
    });
    expect(resolved.startedAtPerf).toBe(1200);
    expect(resolved.startedAtRel).toBe(700);
  });

  it('accepts a consistent inherited relative value', () => {
    const resolved = resolveSpanStart({
      startedAtPerf: 1200,
      startedAtRel: 700,
      currentPerf: 2000,
      bootT0: 500,
    });
    expect(resolved.startedAtRel).toBe(700);
  });

  it('uses the current monotonic clock when no origin is inherited', () => {
    const resolved = resolveSpanStart({ currentPerf: 2000, bootT0: 500 });
    expect(resolved.startedAtPerf).toBe(2000);
    expect(resolved.startedAtRel).toBe(1500);
  });

  it('stamps reactMount after the first commit, not before render', () => {
    const entry = fs.readFileSync('src/main.jsx', 'utf8');
    const bootstrap = fs.readFileSync('src/app/AppBootstrap.jsx', 'utf8');
    expect(entry).toContain("markAppMilestone('reactRootRenderRequested'");
    expect(entry).not.toContain("markAppMilestone('reactMount'");
    expect(entry.indexOf("markAppMilestone('reactRootRenderRequested'")).toBeLessThan(entry.indexOf('root.render('));
    expect(bootstrap).toContain("markAppMilestone('reactMount', 'React root committed first frame')");
  });

  it('pins stale pruning, cancellation status and the new trace schema', () => {
    const source = fs.readFileSync('src/utils/devLoadDiagnostics.js', 'utf8');
    expect(DIAGNOSTICS_SCHEMA_VERSION).toBe(4);
    expect(source).toContain('MAX_ACTIVE_SPAN_AGE_MS');
    expect(source).toContain("status: 'stale'");
    expect(source).toContain("status: cancelled ? 'cancelled' : undefined");
    expect(source).toContain("cacheStatus: cancelled ? 'cancelled' : cacheStatusOverride");
    expect(source).toContain('const isCancelled = explicitStatus === \'cancelled\'');
    expect(source).toContain('!isCancelled && durationMs >= SLOW_SPAN_THRESHOLD_MS');
    expect(source).toContain('explicitStatus');
  });
});
