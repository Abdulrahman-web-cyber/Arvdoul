/**
 * src/__tests__/postCardFollowButton.test.js
 *
 * Regression guards for PostCard Follow button reliability:
 * - Normalizes viewer uid and target author id across legacy/mixed post shapes
 * - Stops pointer/touch propagation so swipe/drag wrappers cannot swallow Follow taps
 * - Keeps .pc-follow hit target bounded (inset: -8px 0) and layered (z-index: 2)
 * - Preserves freshly mutated follow edge when socialGraphService.invalidate runs
 * - Keeps offline queued follow/unfollow honest (queued toast + warm state update)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('PostCard Follow button and social-graph edge sync', () => {
  test('PostCard normalizes uid/targetAuthorId and stops pointer/touch propagation on Follow', () => {
    const src = read('src/screens/PostCard.jsx');
    expect(src).toContain('const uid = currentUser?.uid || currentUser?.id || null;');
    expect(src).toContain('const targetAuthorId = post.authorId || post.userId || post.author?.id || post.creatorId || null;');
    expect(src).toContain('{!isAuthor && uid && targetAuthorId && (');
    expect(src).toContain('.pc-follow{position:relative;z-index:2;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;min-height:26px;padding:0;border:0;background:none;cursor:pointer;touch-action:manipulation;pointer-events:auto}');
    expect(src).toContain('.pc-follow::after{content:"";position:absolute;inset:-8px 0}');
    expect(src).toContain('onPointerDown={(e) => e.stopPropagation()}');
    expect(src).toContain('onTouchStart={(e) => e.stopPropagation()}');
    expect(src).toContain('if (res?.queued)');
  });

  test('socialGraphService.invalidate supports preserveRelationshipPair and userService forwards it across follow mutations', () => {
    const graphSrc = read('src/services/socialGraphService.js');
    expect(graphSrc).toContain('Array.isArray(options?.preserveRelationshipPair)');
    expect(graphSrc).toContain('applyFollowMutation(followerId, followingId');

    const userSrc = read('src/services/userService.js');
    expect(userSrc).toContain('preserveRelationshipPair: options?.preserveRelationshipPair');
    expect(userSrc).toContain('preserveRelationshipPair: [followerId, followingId]');
    expect(userSrc).toContain('patchWarmConnectionsFollow(followerId, followingId');
  });
});
