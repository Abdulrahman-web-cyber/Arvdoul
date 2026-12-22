import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('discovery and shell polish', () => {
  test('search owns a focus shortcut and a polite live region', () => {
    const search = read('src/screens/SearchScreen.jsx');
    expect(search).toMatch(/event\.key !== '\/'/);
    expect(search).toMatch(/aria-keyshortcuts="\/"/);
    expect(search).toMatch(/aria-live="polite"/);
  });

  test('a full-height feed screen is its own scroll container', () => {
    const messaging = read('src/screens/MessagingScreen.jsx');
    expect(messaging).toMatch(/overflow-y-auto/);
    expect(messaging).not.toMatch(/min-h-screen/);
  });

  test('the legacy reels URL still resolves to Sparks', () => {
    const routes = read('src/routes/AppRoutes.jsx');
    expect(routes).toMatch(/\/sparks/);
    expect(routes).toMatch(/\/reels/);
  });

  test('full-bleed sizing never uses an unbounded 100vw', () => {
    const css = read('src/index.css');
    expect(css).not.toMatch(/width:\s*100vw/);
    expect(css).toMatch(/width:\s*100%/);
  });
});
