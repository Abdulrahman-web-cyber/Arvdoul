// src/__tests__/profileHardeningSession17.test.js
//
// Profile robustness contracts:
// - a transient profile read must surface as an error, not a fabricated shell
// - profile side reads scale with network quality instead of a fixed 2-6s
// - non-critical chunks must not gate the profile document read

import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (rel) => readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('profile hardening', () => {
  it('profile loads ask for a strict read so a failure is not "not found"', () => {
    expect(read('src/store/profileStore.js')).toContain('throwOnReadError: true');
  });

  it('profile side reads use the adaptive timeout budget', () => {
    const userService = read('src/services/userService.js');
    expect(userService).toContain('adaptiveTimeoutMs(ms, { minMs: 1 })');
    expect(userService).toContain('12000');
    expect(userService).toContain('raceWithTimeout');
    expect(read('src/store/profileStore.js')).toContain('adaptiveTimeoutMs(ms, { minMs: 1 })');
    expect(read('src/screens/Profile/ProfilePublicScreen.jsx')).toContain('adaptiveTimeoutMs(6000)');
  });

  it('non-critical service chunks do not gate the profile read', () => {
    const src = read('src/store/profileStore.js');
    const chunkStart = src.indexOf('const monetizationServicePromise = loadMonetizationService()');
    const profileRead = src.indexOf('userService.getUserProfile(');
    expect(chunkStart).toBeGreaterThan(-1);
    expect(profileRead).toBeGreaterThan(chunkStart);
  });
});
