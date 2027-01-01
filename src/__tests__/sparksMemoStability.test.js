// src/__tests__/sparksMemoStability.test.js
//
// VideoCard is React.memo. Sparks' feed must pass stable callbacks (the card
// now forwards the video to each handler), or every feed render re-renders all
// cards — the low-end Sparks jank class.

import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (rel) => readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('Sparks card memo stability', () => {
  const card = read('src/components/Videos/VideoCard.jsx');
  const feed = read('src/components/Videos/VideoFeed.jsx');

  it('VideoCard stays memoized and forwards the video to handlers', () => {
    expect(card).toMatch(/memo\(/);
    for (const name of ['onLike', 'onComment', 'onShare', 'onSave', 'onGift', 'onReport']) {
      expect(card).toContain(`${name}?.(video)`);
    }
    expect(card).toContain('onFollow(video, finalState)');
  });

  it('feed passes stable handlers, not per-render arrows', () => {
    expect(feed).toContain('onLike={handleLike}');
    expect(feed).toContain('onComment={handleComment}');
    expect(feed).toContain('onShare={handleShare}');
    expect(feed).toContain('onSave={handleSave}');
    expect(feed).toContain('onGift={handleGift}');
    expect(feed).toContain('onReport={handleReport}');
    expect(feed).toContain('onFollow={handleFollowChange}');
    expect(feed).not.toMatch(/onLike=\{\(\) =>/);
    expect(feed).not.toMatch(/onFollow=\{\(/);
  });

  it('follow change derives the creator from the video', () => {
    expect(feed).toContain('const handleFollowChange = useCallback((video, nextState)');
  });
});
