/**
 * Stale-closure guards for callbacks whose dependency arrays omitted a value
 * they read. Each one was a real cross-account or stale-state bug:
 *
 *  - CommentsDrawer.handleLoadMore passed the previous viewer's uid to
 *    `getCommentsByPost`, so block filtering used the wrong viewer after an
 *    account switch.
 *  - PostCard's viewer-state effect ignored `viewerState.reaction`, so a batched
 *    reaction never hydrated and the card showed the local default.
 *  - ProfileMyScreen.handleRefresh captured the initial `taggedState`, so a
 *    refresh after opening the Tagged tab skipped reloading it.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('stale callback dependency arrays', () => {
  test('comment pagination depends on the current viewer uid', () => {
    const src = read('src/screens/CommentsDrawer.jsx');
    expect(src).toContain('getCommentsByPost(postId');
    expect(src).toContain('}, [postId, ranking, postState.hasMore, postState.loadingMore, postState.nextCursor, appendComments, setLoadingMore, currentUser?.uid]);');
  });

  test('post viewer-state hydration depends on the batched reaction', () => {
    const src = read('src/screens/PostCard.jsx');
    expect(src).toMatch(/viewerState\?\.hydrated, viewerState\?\.liked, viewerState\?\.saved, viewerState\?\.reaction/);
  });

  test('profile refresh depends on the loaded tagged state', () => {
    const src = read('src/screens/Profile/ProfileMyScreen.jsx');
    expect(src).toContain('taggedState.uid === uid');
    expect(src).toContain('}, [loadContext, loadTagged, taggedState.uid, taggedState.status]);');
  });

  test('community channel history ignores a slow response from a previous channel', () => {
    const src = read('src/components/Community/CommunityChannels.jsx');
    expect(src).toMatch(/const loadSeqRef = useRef\(0\)/);
    expect(src).toMatch(/const seq = \+\+loadSeqRef\.current/);
    expect(src).toMatch(/if \(seq !== loadSeqRef\.current\) return;/);
  });
});
