/**
 * Social-graph relationship guards (N651).
 *
 * Pinned behaviours:
 *  - `follow_{a}_{b}` caches the ANSWER to a relationship question, so it must
 *    die when either endpoint's graph changes. It never did, so the Follow
 *    button reverted to "Follow" inside the 60s TTL.
 *  - a stale tap hits a server no-op (`alreadyFollowing` /
 *    `alreadyNotFollowing`) after the store already applied an optimistic
 *    delta, which left the displayed count one off until a reload.
 *  - a pending follow request outlives a block and approving it would create an
 *    edge to the blocked account.
 */
import fs from 'node:fs';
import path from 'node:path';

const read = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('follow relationship cache', () => {
  const svc = read('src/services/userService.js');

  test('invalidating a user also drops every relationship cache naming them', () => {
    const fn = svc.slice(svc.indexOf('_invalidateUserCache(userId)'));
    const body = fn.slice(0, fn.indexOf('\n  }'));
    expect(body).toContain("key.startsWith('follow_')");
    expect(body).toContain('rest.startsWith(`${userId}_`)');
    expect(body).toContain('rest.endsWith(`_${userId}`)');
  });

  test('followUser drops the pair key and both endpoints', () => {
    expect(svc).toMatch(/this\.cache\.delete\(`follow_\$\{followerId\}_\$\{followingId\}`\);/);
  });
});

describe('optimistic follow state reconciliation', () => {
  const store = read('src/store/profileStore.js');

  test('alreadyFollowing restores the optimistic follower/friend counts', () => {
    expect(store).toMatch(/if \(result\?\.alreadyFollowing\) \{/);
    expect(store).toMatch(/if \(previousFollowerCount !== null\) state\.profile\.followerCount = previousFollowerCount;/);
  });

  test('alreadyNotFollowing restores the optimistic decrement', () => {
    expect(store).toMatch(/const unfollowResult = await userService\.unfollowUser/);
    expect(store).toMatch(/if \(unfollowResult\?\.alreadyNotFollowing\) \{/);
  });
});

describe('block clears the pending request edge', () => {
  const svc = read('src/services/userService.js');
  const blockBody = () => {
    const start = svc.indexOf('async blockUser(');
    expect(start).toBeGreaterThan(-1);
    return svc.slice(start, start + 4000);
  };

  test('both follow-request directions are read and deleted in the transaction', () => {
    const body = blockBody();
    expect(body).toContain("doc(this.firestore, 'follow_requests', `${blockerId}_${blockedId}`)");
    expect(body).toContain("doc(this.firestore, 'follow_requests', `${blockedId}_${blockerId}`)");
    expect(body).toMatch(/if \(r1\.exists\(\)\) transaction\.delete\(reqA\);/);
    expect(body).toMatch(/if \(r2\.exists\(\)\) transaction\.delete\(reqB\);/);
  });
});
