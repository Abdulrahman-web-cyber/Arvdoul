// src/__tests__/adaptiveTimeoutPolicy.test.js
//
// Fixed short timeouts failed healthy reads on 2G/3G. Timeouts now scale with
// the measured network quality, centrally in raceWithTimeout and in the custom
// timers (feed, safety graph, Edge). Tests pin factor 1 for determinism.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { adaptiveTimeoutMs, getNetworkQuality, setNetworkQuality } from '../utils/networkQuality.js';

const read = (rel) => readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('adaptive timeout policy', () => {
  it('clamps and defaults sanely', () => {
    expect(adaptiveTimeoutMs(0)).toBe(1000);
    expect(adaptiveTimeoutMs(5000)).toBe(5000);
    expect(adaptiveTimeoutMs(999999, { maxMs: 60000 })).toBe(60000);
  });

  it('exposes the measured quality', () => {
    setNetworkQuality('poor');
    expect(getNetworkQuality()).toBe('poor');
    setNetworkQuality('nonsense');
    expect(getNetworkQuality()).toBe('good');
  });

  it('raceWithTimeout applies the adaptive budget (with an opt-out)', () => {
    const src = read('src/utils/raceWithTimeout.js');
    expect(src).toContain('adaptiveTimeoutMs');
    expect(src).toContain('options.adaptive === false');
  });

  it('custom service timers use the adaptive budget', () => {
    expect(read('src/services/feedService.js')).toContain('adaptiveTimeoutMs(FEED_CONFIG.PERFORMANCE.REQUEST_TIMEOUT)');
    expect(read('src/services/socialGraphService.js')).toContain('adaptiveTimeoutMs(4000)');
    expect(read('src/services/supabaseEdgeClient.js')).toContain('adaptiveTimeoutMs(8_000)');
    expect(read('src/screens/HomeScreen.jsx')).toContain('adaptiveTimeoutMs(SAFETY_TIMEOUT_MS)');
  });

  it('device capabilities publish the measured quality', () => {
    expect(read('src/utils/deviceCapabilities.js')).toContain('setNetworkQuality(networkQuality)');
  });

  it('auth waits do not fail in 1s while persistence is still settling', () => {
    const firestore = read('src/services/firestoreService.js');
    expect(firestore).toContain('adaptiveTimeoutMs(15000)');
    expect(firestore).not.toContain('setTimeout(res, 1000)');
    expect(read('src/services/storageService.js')).toContain('15000');
    expect(read('src/services/storageService.js')).toContain('raceWithTimeout');
  });
});
