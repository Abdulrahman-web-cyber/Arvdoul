import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const storeDir = path.join(ROOT, 'src/store');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('a persisted store is purged on sign-out', () => {
  const cache = read('src/utils/localContentCache.js');

  test('every persisted store key is registered for the purge', () => {
    const keys = fs.readdirSync(storeDir)
      .filter((name) => name.endsWith('.js'))
      .flatMap((name) => [...read(`src/store/${name}`).matchAll(/name:\s*'(arvdoul-[^']+)'/g)].map((m) => m[1]));
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(cache).toContain(`'${key}'`);
    }
  });

  test('the purge actually removes each registered key', () => {
    expect(cache).toMatch(/for \(const key of PERSISTED_STORE_KEYS\) storage\.removeItem\(key\)/);
    expect(cache).toMatch(/export const PERSISTED_STORE_KEYS/);
  });

  test('the search store is one of them', () => {
    expect(read('src/store/searchStore.js')).toContain("name: 'arvdoul-search-store'");
    expect(cache).toContain("'arvdoul-search-store'");
  });
});
