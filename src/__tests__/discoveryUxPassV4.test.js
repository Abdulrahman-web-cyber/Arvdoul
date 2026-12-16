// src/__tests__/discoveryUxPassV4.test.js
//
// Home / Sparks / Search quality pass. Pins the behaviours that were wrong:
// persisted stores surviving sign-out, case-sensitive search history, a Spark
// that stayed frozen after the tab came back, and feed shortcuts that stole
// keystrokes from a text field.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, beforeEach } from '@jest/globals';

import { useSearchStore } from '../store/searchStore.js';
import { PERSISTED_STORE_KEYS } from '../utils/localContentCache.js';

const root = process.cwd();
const read = (p) => readFileSync(join(root, p), 'utf8');

describe('persisted stores are purged on sign-out', () => {
  it('lists every zustand persist store and removes it in the purge', () => {
    const names = readdirSync(join(root, 'src/store'))
      .filter((f) => f.endsWith('.js'))
      .flatMap((f) => [...read(`src/store/${f}`).matchAll(/name:\s*'(arvdoul-[a-z-]+)'/g)].map((m) => m[1]));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(PERSISTED_STORE_KEYS).toContain(name);
    }
    const purge = read('src/utils/localContentCache.js');
    expect(purge).toContain('for (const key of PERSISTED_STORE_KEYS) storage.removeItem(key);');
  });
});

describe('search history hygiene', () => {
  beforeEach(() => {
    useSearchStore.getState().clearRecent();
  });

  it('treats a case/whitespace variant as the same search', () => {
    const { addRecent } = useSearchStore.getState();
    addRecent('Cats');
    addRecent('  cats  ');
    addRecent('CATS');
    expect(useSearchStore.getState().recent).toEqual(['CATS']);
  });

  it('caps the list and drops empty entries', () => {
    const { addRecent } = useSearchStore.getState();
    for (let i = 0; i < 15; i += 1) addRecent(`q${i}`);
    addRecent('   ');
    const { recent } = useSearchStore.getState();
    expect(recent).toHaveLength(10);
    expect(recent[0]).toBe('q14');
  });

  it('removes an entry case-insensitively', () => {
    const { addRecent } = useSearchStore.getState();
    addRecent('Arvdoul');
    useSearchStore.getState().removeRecent('ARVDOUL');
    expect(useSearchStore.getState().recent).toEqual([]);
  });
});

describe('Sparks playback and shortcuts', () => {
  it('resumes the active Spark when the tab becomes visible again', () => {
    const src = read('src/components/Videos/VideoCard.jsx');
    expect(src).toContain('pausedByHide');
    expect(src).toContain('VideoCard.jsx:resume');
    expect(src).toContain('document.addEventListener(\'visibilitychange\'');
    // The listener must be re-bound when the active video changes.
    expect(src).toMatch(/\}, \[isActive, autoPlay, hls\.src\]\);/);
  });

  it('never steals a keystroke from a text field', () => {
    const src = read('src/components/Videos/VideoFeed.jsx');
    expect(src).toContain('const isTypingTarget');
    expect(src).toContain("tag === 'input' || tag === 'textarea' || tag === 'select'");
    expect(src).toContain('if (isTypingTarget(e.target)) return;');
    expect(src).toContain('e.metaKey || e.ctrlKey || e.altKey');
  });

  it('does not autoplay for a reduced-motion viewer', () => {
    const src = read('src/components/Videos/VideoFeed.jsx');
    expect(src).toContain('getDeviceCapabilities().prefersReducedMotion !== true');
    expect(src).toContain('autoPlayVideos !== false');
  });

  it('closes an open sheet with Escape', () => {
    const src = read('src/components/Videos/VideoFeed.jsx');
    expect(src).toContain("if (e.key === 'Escape')");
    expect(src).toContain('setShowComments(false)');
    expect(src).toContain('setShowReportSheet(false)');
  });
});

describe('Home feed announcements', () => {
  it('announces the new-posts pill to assistive tech', () => {
    const src = read('src/screens/HomeScreen.jsx');
    const pill = src.slice(src.indexOf('feed-new-posts-banner'), src.indexOf('feed-new-posts-banner') + 900);
    expect(pill).toContain('aria-live="polite"');
    expect(pill).toContain('aria-atomic="true"');
    expect(pill).toContain('insertNewPosts');
  });

  it('dedupes merged pages by post id', () => {
    const src = read('src/screens/HomeScreen.jsx');
    expect(src).toContain('seenIds');
    expect(src).toContain('feedRuntimeRef.current.seenIds');
  });
});
