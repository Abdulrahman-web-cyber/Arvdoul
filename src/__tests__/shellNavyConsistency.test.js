// src/__tests__/shellNavyConsistency.test.js
//
// Mandate: the dark shell (TopAppBar + bottom navigation) is deep navy, not
// black/slate, and all seven destinations are preserved.

import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (rel) => readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('deep-navy application shell', () => {
  it('bottom navigation uses navy surfaces, not near-black/slate', () => {
    const src = read('src/components/Shared/BottomNav.jsx');
    expect(src).not.toContain('#060816');
    expect(src).not.toContain('rgba(15,23,42');
    expect(src).not.toContain('rgba(17,24,39');
    expect(src).toMatch(/#080F2E|rgba\(3,7,27/);
  });

  it('top app bar uses the navy surface token and brand-ink borders', () => {
    const src = read('src/components/Shared/TopAppBar.jsx');
    expect(src).toContain('var(--arv-surface-inset)');
    expect(src).not.toContain('rgba(15,23,42');
  });

  it('preserves all seven bottom navigation destinations', () => {
    const src = read('src/components/Shared/BottomNav.jsx');
    for (const label of ['Home', 'Sparks', 'Chat', 'Create', 'Profile', 'Vibes', 'Alerts']) {
      expect(src).toContain(`label: "${label}"`);
    }
  });
});
