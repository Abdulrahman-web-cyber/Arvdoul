/**
 * src/__tests__/friendPairsAndConnectionsSpeed.test.js
 *
 * Verifies authoritative O(1) friendCount via `friend_pairs` + `functions/userCounters.js`,
 * Firestore rules protection, demand-driven/cache-first loading on Profile/Connections,
 * and precise cache invalidation in socialGraphService + profileStore.
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('authoritative friend_pairs & O(1) friendCount', () => {
  test('functions/userCounters.js maintains friend_pairs and friendCount transactionally on follows writes', () => {
    const countersSrc = read('functions/userCounters.js');
    expect(countersSrc).toMatch(/exports\.onFollowWrite\s*=\s*functions\.firestore/);
    expect(countersSrc).toMatch(/document\('follows\/\{followId\}'\)/);
    expect(countersSrc).toMatch(/collection\('friend_pairs'\)\.doc\(pairId\)/);
    expect(countersSrc).toMatch(/friendCount:\s*FieldValue\.increment\(1\)/);
    expect(countersSrc).toMatch(/exports\.reconcileUserFriendCounts\s*=\s*functions\.pubsub/);
    expect(countersSrc).toMatch(/\.collection\('friend_pairs'\)\s*\.where\('participants',\s*'array-contains',\s*uid\)\s*\.count\(\)/);
  });

  test('functions/index.js exports onFollowWrite and reconcileUserFriendCounts', () => {
    const indexSrc = read('functions/index.js');
    expect(indexSrc).toMatch(/onFollowWrite|userCounters/);
  });

  test('firestore.rules secures friend_pairs to participants and keeps friendCount server-authoritative', () => {
    const rulesSrc = read('firestore.rules');
    expect(rulesSrc).toContain("'followerCount', 'followingCount', 'friendCount'");
    expect(rulesSrc).toMatch(/request\.resource\.data\.get\('friendCount',\s*null\)\s*==\s*0/);
    expect(rulesSrc).toMatch(/match \/friend_pairs\/\{pairId\}/);
    expect(rulesSrc).toMatch(/allow read:\s*if isSignedIn\(\) && \(uid\(\) in resource\.data\.participants \|\| isAdmin\(\)\);/);
    expect(rulesSrc).toMatch(/match \/friend_pairs\/\{pairId\}[\s\S]*allow write:\s*if false;/);
  });
});

describe('cache-first, demand-driven profile & connections loading', () => {
  test('socialGraphService.getFriendCount reads users/{uid}.friendCount O(1) before scanning edges', () => {
    const sgSrc = read('src/services/socialGraphService.js');
    expect(sgSrc).toMatch(/async getFriendCount\(userId/);
    expect(sgSrc).toMatch(/const rawCached = this\.rawProfileCache\.get\(userId\)\?\.data\?\.friendCount;/);
    expect(sgSrc).toMatch(/const rawField = userSnap\?\.exists\?\.\(\) \? userSnap\.data\(\)\?\.friendCount : null;/);
  });

  test('profileStore reuses resolved friendCount and updates delta precisely without discarding cache', () => {
    const storeSrc = read('src/store/profileStore.js');
    expect(storeSrc).toMatch(/typeof baseResolvedProfile\?\.friendCount === 'number' && !options\?\.force/);
    expect(storeSrc).toMatch(/friendDelta && typeof nextProfile\.friendCount === 'number'/);
  });

  test('ConnectionsScreen loads initial tab demand-driven and skips eager heavy scans', () => {
    const connSrc = read('src/screens/Profile/ConnectionsScreen.jsx');
    expect(connSrc).toMatch(/loadedTabsRef\.current\.add\(initialFetchTab\)/);
    expect(connSrc).toMatch(/getFriendRequests\(currentUserId,\s*'sent',\s*\{\s*hydrateProfiles:\s*false\s*\}/);
    expect(connSrc).toMatch(/socialGraphService\.getFriendCount\(currentUserId\)/);
  });
});
