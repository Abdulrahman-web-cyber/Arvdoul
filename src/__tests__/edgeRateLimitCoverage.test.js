/**
 * Expensive/amplification Edge handlers must enforce a per-user rate limit.
 * Without Deno locally this is a source-level check (behavioural verification is
 * blocked on the Deno toolchain), but it still fails if the guard is dropped.
 */
import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function handlerBody(src, name) {
  const start = src.indexOf(`export async function ${name}(`);
  if (start === -1) return null;
  const next = src.indexOf('export async function ', start + 10);
  return src.slice(start, next === -1 ? src.length : next);
}

describe('Edge rate-limit coverage for amplification paths', () => {
  const video = read('supabase/functions/_shared/videoAndMediaHandlers.ts');
  const commerce = read('supabase/functions/_shared/commerceHandlers.ts');

  it.each([
    ['videoAndMediaHandlers.ts', video, 'handleGetVideoRecommendations'],
    ['videoAndMediaHandlers.ts', video, 'handleProcessVideoEvent'],
    ['commerceHandlers.ts', commerce, 'handleTrackAdConversion'],
  ])('%s :: %s enforces enforceRateLimit', (_file, src, name) => {
    const body = handlerBody(src, name);
    expect(body).not.toBeNull();
    expect(body).toMatch(/enforceRateLimit\s*\(/);
  });

  it('the ad-conversion limiter fails closed (money-adjacent)', () => {
    const body = handlerBody(commerce, 'handleTrackAdConversion');
    expect(body).toMatch(/enforceRateLimit\([^)]*,\s*true\s*\)/);
  });

  it('both files import enforceRateLimit', () => {
    expect(video).toMatch(/enforceRateLimit/);
    expect(commerce).toMatch(/enforceRateLimit/);
  });
});
