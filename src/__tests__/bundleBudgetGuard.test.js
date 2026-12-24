import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

describe('production bundle budget (N1071)', () => {
  it('every npm build runs the budget check', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    expect(pkg.scripts['check:bundle']).toBe('node scripts/check-bundle-budget.mjs');
    expect(pkg.scripts.postbuild).toBe('node scripts/check-bundle-budget.mjs');
  });

  it('does not namespace-import a whole icon library into a chunk', () => {
    const offenders = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(full);
        } else if (/\.jsx?$/.test(entry.name)) {
          const source = fs.readFileSync(full, 'utf8');
          if (/import\s+\*\s+as\s+\w+\s+from\s+['"]lucide-react['"]/.test(source)) {
            offenders.push(full);
          }
        }
      }
    };
    walk('src');
    expect(offenders).toEqual([]);
  });

  it('the budget has a per-chunk and total ceiling', () => {
    const script = fs.readFileSync('scripts/check-bundle-budget.mjs', 'utf8');
    expect(script).toContain('MAX_CHUNK_BYTES = 650 * 1024');
    expect(script).toContain('MAX_TOTAL_BYTES = 10.25 * 1024 * 1024');
    expect(script).toContain("join(process.cwd(), 'dist', 'assets')");
  });
});
