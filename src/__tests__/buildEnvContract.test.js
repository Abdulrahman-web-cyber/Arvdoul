import { describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const script = path.resolve(process.cwd(), 'scripts/validate-build-env.mjs');

function run(extraEnv = {}, args = ['--strict']) {
  const env = { ...process.env, ...extraEnv };
  delete env.VITE_SUPABASE_URL;
  delete env.VITE_SUPABASE_PUBLISHABLE_KEY;
  delete env.VITE_FIREBASE_VAPID_KEY;
  Object.assign(env, extraEnv);
  return spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8' });
}

describe('production build environment contract', () => {
  it('fails strict validation when the Supabase URL is missing', () => {
    const result = run({ VITE_FIREBASE_VAPID_KEY: 'test-vapid', VITE_SUPABASE_PUBLISHABLE_KEY: 'test-key' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('VITE_SUPABASE_URL');
  });

  it('fails strict validation when the VAPID key is missing', () => {
    const result = run({ VITE_SUPABASE_URL: 'https://example.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'test-key' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('VITE_FIREBASE_VAPID_KEY');
  });

  it('passes strict validation when required production values are present', () => {
    const result = run({
      VITE_SUPABASE_URL: 'https://example.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'test-key',
      VITE_FIREBASE_VAPID_KEY: 'test-vapid',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('VITE_SUPABASE_URL');
  });
});
