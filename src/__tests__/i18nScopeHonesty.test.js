import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(repoRoot, rel), 'utf8');

const flatten = (obj, prefix = '') =>
  Object.entries(obj).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return value && typeof value === 'object' ? flatten(value, path) : [path];
  });

describe('i18n claims match what the code does', () => {
  const localesDir = join(repoRoot, 'src/i18n/locales');
  const locales = readdirSync(localesDir).filter((f) => f.endsWith('.json'));
  const en = JSON.parse(read('src/i18n/locales/en.json'));
  const enKeys = flatten(en);

  test('every locale carries every English key (no silent fallback)', () => {
    for (const file of locales) {
      const keys = flatten(JSON.parse(read(`src/i18n/locales/${file}`)));
      expect(new Set(keys)).toEqual(new Set(enKeys));
    }
  });

  test('the documented catalog size is the real catalog size', () => {
    // README and ENGINEERING_READINESS both state the number; it must stay true.
    expect(read('README.md')).toContain(`${enKeys.length}-key catalog`);
    expect(read('docs/ENGINEERING_READINESS.md')).toContain(`${enKeys.length} catalog keys`);
  });

  test('the docs do not claim the product is localized', () => {
    const readiness = read('docs/ENGINEERING_READINESS.md');
    expect(readiness).not.toContain('can now leave the US');
    expect(readiness).not.toMatch(/fully localized/i);
    expect(read('README.md')).not.toMatch(/fully localized/i);
  });

  test('the catalog is consumed by real screens, not only by its own test', () => {
    const consumers = readdirSync(join(repoRoot, 'src/screens'), { recursive: true })
      .filter((f) => typeof f === 'string' && f.endsWith('.jsx'))
      .filter((f) => read(join('src/screens', f)).includes('useTranslation'));
    expect(consumers.length).toBeGreaterThanOrEqual(2);
  });
});
