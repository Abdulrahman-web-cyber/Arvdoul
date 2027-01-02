import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function flattenKeys(value, prefix = '') {
  return Object.entries(value).flatMap(([key, child]) => (
    child && typeof child === 'object' ? flattenKeys(child, `${prefix}${key}.`) : [`${prefix}${key}`]
  ));
}

describe('i18n documentation states its measured scope', () => {
  const catalog = JSON.parse(read('src/i18n/locales/en.json'));
  const keyCount = flattenKeys(catalog).length;

  test('the catalog has the documented key count', () => {
    expect(keyCount).toBe(230);
  });

  test('the documented consumer count matches the code', () => {
    const screens = fs.readdirSync(path.join(ROOT, 'src/screens'))
      .filter((name) => name.endsWith('.jsx'))
      .filter((name) => read(`src/screens/${name}`).includes('useTranslation'));
    expect(screens.sort()).toEqual(['NotFoundScreen.jsx', 'OfflineStatusScreen.jsx', 'SettingsScreen.jsx']);
    expect(read('docs/ENGINEERING_READINESS.md')).toContain('230');
    expect(read('docs/ENGINEERING_READINESS.md')).toMatch(/3 screens \(404, Settings, Offline status\) plus the bottom navigation/);
    expect(read('README.md')).toMatch(/230-key catalog/);
  });

  test('no doc claims the product is localized', () => {
    for (const doc of ['README.md', 'docs/ENGINEERING_READINESS.md']) {
      expect(read(doc)).not.toMatch(/fully locali[sz]ed|product is locali[sz]ed/i);
    }
  });
});
