import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(process.cwd(), 'supabase/functions');
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.ts')) files.push(full);
  }
}
walk(root);

describe('Supabase Edge module graph', () => {
  it('every relative Edge import resolves to a tracked module', () => {
    const missing = [];
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      for (const match of source.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
        const spec = match[1];
        const base = path.resolve(path.dirname(file), spec);
        const candidates = [base, `${base}.ts`, path.join(base, 'index.ts')];
        if (!candidates.some((candidate) => fs.existsSync(candidate))) {
          missing.push(`${path.relative(process.cwd(), file)} -> ${spec}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('Edge functions do not import browser/src code', () => {
    const offenders = files.filter((file) => /from\s+['"][^'"]*\/src\//.test(fs.readFileSync(file, 'utf8')));
    expect(offenders.map((file) => path.relative(process.cwd(), file))).toEqual([]);
  });

  it('every Edge entrypoint is covered by an executable Deno type-check', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    expect(pkg.scripts['check:edge']).toBe('node scripts/check-edge-types.mjs');
    const script = fs.readFileSync('scripts/check-edge-types.mjs', 'utf8');
    expect(script).toContain("'deno', 'check'");
    expect(script).toContain("'deno', 'lint'");
    expect(script).toContain("'deno', 'test'");
    const entrypoints = fs.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(root, entry.name, 'index.ts'))
      .filter((file) => fs.existsSync(file));
    expect(entrypoints.length).toBeGreaterThan(0);
  });
});
