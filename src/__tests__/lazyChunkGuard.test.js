import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      walk(full, out);
    } else if (/\.(jsx?|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('lazy chunks survive a deploy (N1064)', () => {
  it('no production module uses bare React.lazy(() => import(...))', () => {
    const offenders = walk('src').filter((file) => {
      const source = fs.readFileSync(file, 'utf8');
      return /\blazy\s*\(\s*\(\)\s*=>\s*import\(/.test(source);
    });
    expect(offenders).toEqual([]);
  });
});
