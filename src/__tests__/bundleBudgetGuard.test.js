import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';

describe('production bundle budget (N1071)', () => {
  it('every npm build runs the budget check', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    expect(pkg.scripts['check:bundle']).toBe('node scripts/check-bundle-budget.mjs');
    expect(pkg.scripts.postbuild).toBe('node scripts/check-bundle-budget.mjs');
  });

  it('the budget has a per-chunk and total ceiling', () => {
    const script = fs.readFileSync('scripts/check-bundle-budget.mjs', 'utf8');
    expect(script).toContain('MAX_CHUNK_BYTES = 750 * 1024');
    expect(script).toContain('MAX_TOTAL_BYTES = 11 * 1024 * 1024');
    expect(script).toContain("join(process.cwd(), 'dist', 'assets')");
  });
});
