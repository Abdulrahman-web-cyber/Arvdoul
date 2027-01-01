// src/__tests__/themeMidnightSkeleton.test.js
//
// Midnight is a dark theme. The pre-hydration script must paint it dark (or the
// first frame flashes the light lavender canvas), and dark skeletons must use
// navy glass instead of translucent white that reads as sky blue.

import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (rel) => readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('midnight theme and dark skeleton surfaces', () => {
  it('pre-hydration treats midnight as dark', () => {
    const html = read('index.html');
    expect(html).toContain("saved === 'midnight'");
    expect(html).toContain("root.classList.remove('light', 'dark', 'midnight')");
    expect(html).toContain("root.classList.add('midnight')");
  });

  it('signup resolves darkness from the theme context, not theme === dark only', () => {
    const src = read('src/screens/SignupStep1Personal.jsx');
    expect(src).toContain('ctxIsDark');
    expect(src).toContain('theme === "midnight"');
  });

  it('dark skeletons use navy glass, not white overlays', () => {
    const src = read('src/components/UI/Skeleton.jsx');
    expect(src).not.toContain('bg-white/[');
    expect(src).toContain('var(--arv-bg-dark-glass)');
  });
});
