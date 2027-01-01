// src/__tests__/homeFeedMemoStability.test.js
//
// InlineComments is memoized; an inline `onViewAll` arrow recreates on every
// post-card render and defeats it.

import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (rel) => readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('home feed card memo stability', () => {
  const card = read('src/screens/PostCard.jsx');

  it('InlineComments stays memoized', () => {
    expect(card).toMatch(/const InlineComments = React\.memo/);
  });

  it('passes a stable onViewAll handler', () => {
    expect(card).toContain('handleInlineViewAllComments');
    expect(card).toContain('onViewAll={handleInlineViewAllComments}');
    expect(card).not.toContain('onViewAll={() => onOpenComments?.(post)}');
  });
});
