// src/__tests__/uiShellConsistencyGuard.test.js
//
// Mobile shell consistency. Two defects that every iOS user sees and no unit
// test caught: a bottom sheet that draws its last row under the home indicator,
// and a nested sheet that unlocked the page behind it because it restored `''`
// instead of the previous overflow value.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from '@jest/globals';

import { acquireBodyScrollLock, __getBodyScrollLockCount } from '../hooks/useBodyScrollLock.js';

const root = process.cwd();
const read = (p) => readFileSync(join(root, p), 'utf8');

const walk = (dir, out = []) => {
  for (const entry of readdirSync(join(root, dir))) {
    const rel = `${dir}/${entry}`;
    const full = join(root, rel);
    if (statSync(full).isDirectory()) walk(rel, out);
    else if (/\.(jsx|js)$/.test(entry)) out.push(rel);
  }
  return out;
};

describe('body scroll lock is ref-counted', () => {
  afterEach(() => {
    while (__getBodyScrollLockCount() > 0) acquireBodyScrollLock()();
    document.body.style.overflow = '';
  });

  it('stays locked while a second sheet holds it', () => {
    document.body.style.overflow = 'auto';
    const releaseParent = acquireBodyScrollLock();
    const releaseChild = acquireBodyScrollLock();
    expect(document.body.style.overflow).toBe('hidden');

    releaseChild();
    // The child closing must not unlock the page behind the parent sheet.
    expect(document.body.style.overflow).toBe('hidden');

    releaseParent();
    expect(document.body.style.overflow).toBe('auto');
  });

  it('restores the previous value, not an empty string', () => {
    document.body.style.overflow = 'scroll';
    const release = acquireBodyScrollLock();
    release();
    expect(document.body.style.overflow).toBe('scroll');
  });

  it('is idempotent when a release runs twice', () => {
    const release = acquireBodyScrollLock();
    release();
    release();
    expect(__getBodyScrollLockCount()).toBe(0);
  });
});

describe('no sheet hand-rolls the lock', () => {
  it('only the hook writes body overflow', () => {
    const offenders = walk('src')
      .filter((f) => !f.endsWith('useBodyScrollLock.js') && !f.includes('__tests__'))
      .filter((f) => /document\.body\.style\.overflow\s*=\s*''/.test(read(f)));
    // Restoring `''` clobbers whatever the previous lock set.
    expect(offenders).toEqual([]);
  });

  it('every fixed bottom container reserves the home indicator', () => {
    const files = walk('src')
      .filter((f) => !f.includes('__tests__'))
      .filter((f) => /fixed (?:inset-x-0 )?bottom-0/.test(read(f)));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const src = read(file);
      const hasUtility = src.includes('pb-safe');
      const hasInline = /paddingBottom:\s*['"`][^'"`]*safe-area-inset-bottom/.test(src);
      expect({ file, reserved: hasUtility || hasInline }).toEqual({ file, reserved: true });
    }
  });

  it('defines the safe-area utilities', () => {
    const css = read('src/styles/tailwind.css');
    expect(css).toContain('.pb-safe { padding-bottom: max(12px, env(safe-area-inset-bottom, 0px)); }');
    expect(css).toContain('.pt-safe { padding-top: max(0px, env(safe-area-inset-top, 0px)); }');
    expect(css).toContain('.px-safe');
  });
});

describe('touch targets are a shrinking ratchet', () => {
  // Frozen at the current count. Dense editor toolbars legitimately use a
  // 28-32px control with an expanded hit area; the rest should be 44px. This
  // number may only go down — fix a button, lower the number.
  const MAX_SUB_36PX_ICON_BUTTONS = 31;

  it('does not add more sub-36px icon buttons', () => {
    const count = walk('src')
      .filter((f) => f.endsWith('.jsx') && !f.includes('__tests__'))
      .reduce((total, file) => {
        const src = read(file);
        const blocks = src.split('<button');
        let hits = 0;
        for (const block of blocks.slice(1)) {
          const head = block.slice(0, 400);
          if (/\b(?:w-7 h-7|h-7 w-7|w-8 h-8|h-8 w-8)\b/.test(head)) hits += 1;
        }
        return total + hits;
      }, 0);
    expect(count).toBeLessThanOrEqual(MAX_SUB_36PX_ICON_BUTTONS);
  });
});
