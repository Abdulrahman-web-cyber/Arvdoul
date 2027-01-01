// src/__tests__/syncProgress.test.js
//
// Background publishing must stay visible app-wide through the existing
// UnifiedSyncProgressBar channel, not a per-feature indicator.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { emitSyncProgress, SYNC_PROGRESS_EVENT } from '../utils/syncProgress.js';

const read = (rel) => readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('emitSyncProgress', () => {
  it('dispatches an active sync event with its source', () => {
    const events = [];
    const handler = (event) => events.push(event);
    window.addEventListener(SYNC_PROGRESS_EVENT, handler);
    try {
      emitSyncProgress('vibe_publish', true);
    } finally {
      window.removeEventListener(SYNC_PROGRESS_EVENT, handler);
    }
    expect(events).toHaveLength(1);
    expect(events[0].detail).toEqual({ source: 'vibe_publish', active: true, label: null });
  });

  it('carries an optional human label', () => {
    const events = [];
    const handler = (event) => events.push(event);
    window.addEventListener(SYNC_PROGRESS_EVENT, handler);
    try {
      emitSyncProgress('vibe_publish', true, 'Publishing Vibe…');
    } finally {
      window.removeEventListener(SYNC_PROGRESS_EVENT, handler);
    }
    expect(events[0].detail.label).toBe('Publishing Vibe…');
  });

  it('is safe with an empty source', () => {
    expect(() => emitSyncProgress('', true)).not.toThrow();
  });
});

describe('background publish wiring', () => {
  it('Vibe publishing brackets the task', () => {
    const src = read('src/screens/CreateStory.jsx');
    expect(src).toContain("emitSyncProgress('vibe_publish', true");
    expect(src).toContain("emitSyncProgress('vibe_publish', false)");
  });

  it('post publishing brackets the task', () => {
    const src = read('src/screens/CreatePost.jsx');
    expect(src).toContain("emitSyncProgress('post_publish', true");
    expect(src).toContain("emitSyncProgress('post_publish', false)");
  });

  it('the shell has one listener for the channel', () => {
    const src = read('src/components/Navigation/RouteProgressBar.jsx');
    expect(src).toContain('arvdoul:sync_progress');
    expect(src).toContain('addEventListener');
  });
});
