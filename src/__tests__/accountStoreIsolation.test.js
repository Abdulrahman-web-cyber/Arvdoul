import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { useSearchStore } from '../store/searchStore.js';
import { useVideoStore } from '../store/videoStore.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('persisted account stores are cleared on session change', () => {
  test('search clearSession drops recent searches and results', () => {
    useSearchStore.setState({
      query: 'private query',
      results: [{ id: 'r1' }],
      recent: ['private query'],
      trending: { hashtags: ['#x'], creators: [{ id: 'c' }] },
    });
    useSearchStore.getState().clearSession();
    const s = useSearchStore.getState();
    expect(s.query).toBe('');
    expect(s.results).toEqual([]);
    expect(s.recent).toEqual([]);
    expect(s.trending).toEqual({ hashtags: [], creators: [] });
  });

  test('video clearSession drops watch history and watch-later state', () => {
    useVideoStore.setState({
      history: [{ id: 'v1' }],
      watchLater: [{ id: 'v2' }],
      notInterestedIds: ['v3'],
      videos: [{ id: 'v4' }],
    });
    useVideoStore.getState().clearSession();
    const s = useVideoStore.getState();
    expect(s.history).toEqual([]);
    expect(s.watchLater).toEqual([]);
    expect(s.notInterestedIds).toEqual([]);
    expect(s.videos).toEqual([]);
  });

  test('AuthContext clears both stores on sign-out and account switch', () => {
    const src = fs.readFileSync(path.join(root, 'src/context/AuthContext.jsx'), 'utf8');
    expect(src).toContain('useSearchStore.getState().clearSession()');
    expect(src).toContain('useVideoStore.getState().clearSession()');
  });
});
