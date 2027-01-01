// src/__tests__/searchDebounceAndHonestProgress.test.js
//
// Two product guarantees that were not held:
// 1. Typing in search fired a full multi-index search per keystroke. Only an
//    explicit action (Enter, tab, filter, suggestion, URL) searches immediately.
// 2. The Vibe publish HUD showed fabricated percentages (8/14/20) before any
//    upload was measured. It must stay indeterminate until a real measurement.

import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (rel) => readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('search debounce', () => {
  const src = read('src/hooks/useSearch.js');

  it('debounces non-immediate (typing) searches', () => {
    expect(src).toMatch(/if \(options\.debounce\)/);
    expect(src).toContain('pendingSearchTimerRef');
    expect(src).toMatch(/setTimeout\(\(\) => \{/);
  });

  it('an immediate action cancels any pending typing search', () => {
    expect(src).toMatch(/if \(options\.debounce\)[\s\S]{0,600}return;/);
    expect(src).toMatch(/clearTimeout\(pendingSearchTimerRef\.current\)/);
  });
});

describe('honest publish progress', () => {
  it('the Vibe composer never seeds a fabricated percentage', () => {
    const src = read('src/screens/CreateStory.jsx');
    expect(src).not.toMatch(/setUploadProgress\(\s*8\s*\)/);
    expect(src).not.toMatch(/setUploadProgress\([^;]*uploadFile\s*\?\s*14\s*:\s*20/);
  });

  it('the overlay is indeterminate until a real measurement exists', () => {
    const src = read('src/components/vibes/studio/VibePreviewAndPublishModals.jsx');
    expect(src).toContain('hasMeasuredProgress');
    expect(src).toContain('arv-progress-indeterminate');
    expect(src).toMatch(/hasMeasuredProgress\s*&&/);
  });
});
