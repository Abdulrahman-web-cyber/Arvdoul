/**
 * Supabase edge auth guard (Phase A6).
 *
 * Every user-facing edge function must verify a Firebase ID token (the shared
 * `authenticateFirebaseRequest`) or the Vault-verified worker secret. A function that
 * trusts `x-user-id` or decodes a JWT without verifying it is an auth bypass.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '../..');
const functionsDir = path.join(root, 'supabase/functions');
const entrypoints = readdirSync(functionsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== '_shared')
  .map((d) => path.join(functionsDir, d.name, 'index.ts'))
  .filter((p) => {
    try { readFileSync(p); return true; } catch { return false; }
  });

describe('Supabase edge authentication', () => {
  it('finds the deployed edge functions', () => {
    expect(entrypoints.length).toBeGreaterThan(0);
  });

  it.each(entrypoints.map((p) => [path.relative(root, p), p]))(
    '%s verifies a caller or a cron secret',
    (_label, file) => {
      const src = readFileSync(file, 'utf8');
      const authenticated =
        src.includes('authenticateFirebaseRequest') ||
        src.includes('verifyFirebaseIdToken') ||
        src.includes('arvdoul_verify_outbox_cron_secret') ||
        src.includes('CRON_SECRET');
      expect(authenticated).toBe(true);
    }
  );

  it('never trusts a caller-supplied user id header', () => {
    for (const file of entrypoints) {
      const src = readFileSync(file, 'utf8');
      expect(src).not.toMatch(/headers\.get\(\s*['"]x-user-id['"]\s*\)/i);
    }
  });

  it('never ships the Supabase secret key to the browser', () => {
    const walk = (dir, out = []) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, out);
        else if (/\.(js|jsx)$/.test(entry.name)) out.push(full);
      }
      return out;
    };
    for (const file of walk(path.join(root, 'src'))) {
      expect(readFileSync(file, 'utf8')).not.toContain('VITE_SUPABASE_SECRET_KEY');
    }
  });
});
