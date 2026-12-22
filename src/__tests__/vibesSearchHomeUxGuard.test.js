/**
 * Guards for the nationwide Vibes pagination, search speed/result UX and the
 * single media-picker composer flow.
 *
 * @jest-environment node
 */

import fs from 'fs';
import path from 'path';

const read = (file) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

describe('nationwide Vibes discovery', () => {
  test('public Vibes page with a cursor instead of a hard 20-row cap', () => {
    const svc = read('src/services/storyService.js');
    expect(svc).toContain('_fetchPublicVibesPage');
    expect(svc).toMatch(/startAfter\(cursorSnap\)/);
    expect(svc).toMatch(/publicCursor/);
    expect(svc).toMatch(/publicPage\.hasMore/);
    expect(svc).toMatch(/publicCursor:\s*publicPage\.nextCursor/);
  });

  test('directory and home strip advance the public cursor', () => {
    const screen = read('src/screens/StoriesScreen.jsx');
    expect(screen).toContain('feedPublicCursor');
    expect(screen).toMatch(/publicCursor:\s*feedPublicCursor/);
    expect(screen).toContain("{ id: 'discover', label: 'Discover'");
    expect(screen).toMatch(/activeCategory === 'discover'/);

    const strip = read('src/components/feed/InFeedStoriesModule.jsx');
    expect(strip).toContain('publicCursor');
    expect(strip).toMatch(/publicCursor,/);
  });

  test('boosted_posts no longer ships a redundant composite index', () => {
    const indexes = JSON.parse(read('firestore.indexes.json'));
    expect(indexes.indexes.find((i) => i.collectionGroup === 'boosted_posts')).toBeUndefined();
  });
});

describe('search speed and result UX', () => {
  test('directory sweep runs concurrently and is cached', () => {
    const svc = read('src/services/searchService.js');
    expect(svc).toContain('directoryScanCache');
    expect(svc).toMatch(/Promise\.all\(\[\s*callableTask,\s*Promise\.allSettled\(userQueries/);
    expect(svc).toMatch(/scanDirectoryPage\(globalNextCursor \|\| null\)/);
    // The sweep only contributes docs the indexed page did not already fill.
    expect(svc).toMatch(/tokens\.length === 0 && docMap\.size \+ callableHitMap\.size < limitCount/);
  });

  test('results show tab counts, a more-results indicator and filter-aware empty state', () => {
    const results = read('src/components/search/SearchResults.jsx');
    expect(results).toContain('tabCounts');
    expect(results).toContain('aria-busy={loading}');
    expect(results).toMatch(/hasMore \? '\+'/);
    expect(results).toContain('Adjust filters');
  });
});

describe('one media picker per Create Story state', () => {
  test('no duplicate centre/audio/floating upload buttons', () => {
    const composer = read('src/screens/CreateStory.jsx');
    expect((composer.match(/onClick=\{openMediaPicker\}/g) || []).length).toBe(2);
    expect(composer).not.toContain('Choose Media');
    expect(composer).not.toContain('Upload Audio');
    expect(composer).not.toContain('aria-label="Replace selected media"');
  });
});
