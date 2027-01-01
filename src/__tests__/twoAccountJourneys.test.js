/** @jest-environment node */
/**
 * Two-account journeys against the real Firestore rules (emulator-backed).
 *
 * Every claim here is a write/read performed by a distinct authenticated
 * identity, so a rule that only works for the author, a counter a client can
 * mint, or a thread a stranger can open fails the suite instead of hiding
 * behind a mocked SDK.
 */
import fs from 'node:fs';
import path from 'node:path';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;

async function emulatorReachable() {
  if (!emulatorHost) return false;
  try {
    const res = await fetch(`http://${emulatorHost}/`);
    const serverHeader = res.headers.get('server') || '';
    if (serverHeader.toLowerCase().includes('nginx')) return false;
    return res.ok || res.status === 200;
  } catch {
    return false;
  }
}

const readFile = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

let reachable = false;
let env = null;
let fsMod = null;
let rulesUnit = null;

const ALICE = 'alice_uid';
const BOB = 'bob_uid';
const CAROL = 'carol_uid';

describe('two-account journeys (rules enforced)', () => {
  beforeAll(async () => {
    reachable = await emulatorReachable();
    if (!reachable) {
      console.warn(`[twoAccountJourneys] emulator not reachable at ${emulatorHost}; skipping`);
      return;
    }
    fsMod = await import('firebase/firestore');
    rulesUnit = await import('@firebase/rules-unit-testing');
    env = await rulesUnit.initializeTestEnvironment({
      projectId: 'demo-arvdoul-two-account',
      firestore: {
        rules: readFile('firestore.rules'),
        host: emulatorHost.split(':')[0],
        port: Number(emulatorHost.split(':')[1]),
      },
    });
  }, 60000);

  afterAll(async () => {
    if (env) await env.cleanup();
  });

  beforeEach(async () => {
    if (!env) return;
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      const { doc, setDoc, serverTimestamp } = fsMod;
      await setDoc(doc(db, 'users', ALICE), { displayName: 'Alice', isPrivate: false, accountStatus: 'active', followerCount: 0, followingCount: 0, coins: 0, level: 1 });
      await setDoc(doc(db, 'users', BOB), { displayName: 'Bob', isPrivate: false, accountStatus: 'active', followerCount: 0, followingCount: 0, coins: 0, level: 1 });
      await setDoc(doc(db, 'users', CAROL), { displayName: 'Carol', isPrivate: true, accountStatus: 'active', followerCount: 0, followingCount: 0, coins: 0, level: 1 });
      await setDoc(doc(db, 'posts', 'p1'), {
        authorId: BOB, authorName: 'Bob', authorIsPrivate: false, status: 'published',
        visibility: 'public', isDeleted: false, createdAt: serverTimestamp(),
        stats: { likes: 0, comments: 0, saves: 0, shares: 0 },
      });
      await setDoc(doc(db, 'conversations', 'c1'), { participants: [ALICE, BOB], type: 'direct', createdAt: serverTimestamp() });
      await setDoc(doc(db, 'conversations', 'c1', 'messages', 'm1'), {
        senderId: ALICE, text: 'hello bob', createdAt: serverTimestamp(), isDeleted: false,
      });
      await setDoc(doc(db, 'notifications', 'n1'), { userId: BOB, type: 'post_like', body: 'x', read: false });
    });
  });

  const as = (uid) => env.authenticatedContext(uid, { email_verified: true }).firestore();

  test('a public follow edge is creatable by the follower only', async () => {
    if (!reachable) return;
    const { doc, setDoc, serverTimestamp } = fsMod;
    await rulesUnit.assertSucceeds(setDoc(doc(as(ALICE), 'follows', `${ALICE}_${BOB}`), {
      followerId: ALICE, followingId: BOB, createdAt: serverTimestamp(),
    }));
    // Carol cannot forge a follow edge that names Alice as the follower.
    await rulesUnit.assertFails(setDoc(doc(as(CAROL), 'follows', `${ALICE}_${CAROL}`), {
      followerId: ALICE, followingId: CAROL, createdAt: serverTimestamp(),
    }));
    // A private target's edge is written only by the owner on approval.
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'follows', `${ALICE}_${CAROL}`), {
      followerId: ALICE, followingId: CAROL, createdAt: serverTimestamp(),
    }));
  });

  test('follower counts are server-authoritative, never client-written', async () => {
    if (!reachable) return;
    const { doc, updateDoc } = fsMod;
    await rulesUnit.assertFails(updateDoc(doc(as(ALICE), 'users', BOB), { followerCount: 999999 }));
    await rulesUnit.assertFails(updateDoc(doc(as(ALICE), 'users', ALICE), { followerCount: 500 }));
    await rulesUnit.assertFails(updateDoc(doc(as(ALICE), 'users', ALICE), { coins: 100000 }));
    await rulesUnit.assertFails(updateDoc(doc(as(ALICE), 'users', ALICE), { level: 99 }));
  });

  test('the sharded follower counter accepts a bounded increment', async () => {
    if (!reachable) return;
    const { doc, setDoc, updateDoc, increment } = fsMod;
    const shard = doc(as(ALICE), 'counter_shards', `followers_${BOB}_shard_0`);
    await rulesUnit.assertSucceeds(setDoc(shard, { value: 1 }));
    await rulesUnit.assertSucceeds(setDoc(shard, { value: increment(1) }, { merge: true }));
    await rulesUnit.assertFails(updateDoc(shard, { value: 999999 }));
  });

  test('a like is a viewer-scoped marker and the post counter stays server-owned', async () => {
    if (!reachable) return;
    const { doc, setDoc, updateDoc, serverTimestamp, increment } = fsMod;
    await rulesUnit.assertSucceeds(setDoc(doc(as(ALICE), 'posts', 'p1', 'likes', ALICE), {
      userId: ALICE, postId: 'p1', createdAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'posts', 'p1', 'likes', BOB), {
      userId: BOB, postId: 'p1', createdAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(updateDoc(doc(as(ALICE), 'posts', 'p1'), { stats: { likes: 999999 } }));
    await rulesUnit.assertSucceeds(setDoc(doc(as(ALICE), 'counter_shards', `likes_p1_shard_0`), { value: increment(1) }, { merge: true }));
  });

  test('a comment is authored by its writer and readable by another account', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc, serverTimestamp } = fsMod;
    await rulesUnit.assertSucceeds(setDoc(doc(as(ALICE), 'comments', 'cm1'), {
      userId: ALICE, postId: 'p1', content: 'nice', createdAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(setDoc(doc(as(CAROL), 'comments', 'cm2'), {
      userId: ALICE, postId: 'p1', content: 'forged', createdAt: serverTimestamp(),
    }));
    const seen = await rulesUnit.assertSucceeds(getDoc(doc(as(BOB), 'comments', 'cm1')));
    expect(seen.data().content).toBe('nice');
  });

  test('a comment reaction marker is writable only by the reactor', async () => {
    if (!reachable) return;
    const { doc, setDoc, serverTimestamp } = fsMod;
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'comments', 'cm1'), { userId: ALICE, postId: 'p1', content: 'nice', createdAt: serverTimestamp() });
    });
    await rulesUnit.assertSucceeds(setDoc(doc(as(BOB), 'comments', 'cm1', 'likes', BOB), { userId: BOB, createdAt: serverTimestamp() }));
    await rulesUnit.assertFails(setDoc(doc(as(BOB), 'comments', 'cm1', 'likes', ALICE), { userId: ALICE, createdAt: serverTimestamp() }));
  });

  test('a conversation thread is readable and writable only by its participants', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc, serverTimestamp } = fsMod;
    const seen = await rulesUnit.assertSucceeds(getDoc(doc(as(BOB), 'conversations', 'c1', 'messages', 'm1')));
    expect(seen.data().text).toBe('hello bob');
    await rulesUnit.assertFails(getDoc(doc(as(CAROL), 'conversations', 'c1', 'messages', 'm1')));
    await rulesUnit.assertSucceeds(setDoc(doc(as(BOB), 'conversations', 'c1', 'messages', 'm2'), {
      senderId: BOB, text: 'hi alice', createdAt: serverTimestamp(), isDeleted: false,
    }));
    await rulesUnit.assertFails(setDoc(doc(as(CAROL), 'conversations', 'c1', 'messages', 'm3'), {
      senderId: CAROL, text: 'intrusion', createdAt: serverTimestamp(), isDeleted: false,
    }));
  });

  test('a notification inbox cannot be forged by a client and is owner-read only', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc, serverTimestamp } = fsMod;
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'notifications', 'forged'), {
      userId: BOB, type: 'security_alert', body: 'fake', createdAt: serverTimestamp(),
    }));
    await rulesUnit.assertSucceeds(getDoc(doc(as(BOB), 'notifications', 'n1')));
    await rulesUnit.assertFails(getDoc(doc(as(ALICE), 'notifications', 'n1')));
  });

  test('the post engagement counter is not a client-mintable field', async () => {
    if (!reachable) return;
    const { doc, updateDoc } = fsMod;
    await rulesUnit.assertFails(updateDoc(doc(as(BOB), 'posts', 'p1'), { 'stats.comments': 5000 }));
  });

  test('XP, coins and the transaction ledger are not client-writable', async () => {
    if (!reachable) return;
    const { doc, updateDoc, setDoc, serverTimestamp } = fsMod;
    await rulesUnit.assertFails(updateDoc(doc(as(ALICE), 'users', ALICE), { experience: 999999 }));
    await rulesUnit.assertFails(updateDoc(doc(as(ALICE), 'users', ALICE), { isVerified: true }));
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'transactions', 'tx1'), {
      userId: ALICE, amount: 100000, type: 'purchase', createdAt: serverTimestamp(),
    }));
  });

  test('a private account’s post opens for an approved follower and stays closed otherwise', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc, serverTimestamp } = fsMod;
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'posts', 'p2'), {
        authorId: CAROL, authorName: 'Carol', authorIsPrivate: true, status: 'published',
        visibility: 'public', isDeleted: false, createdAt: serverTimestamp(),
        stats: { likes: 0, comments: 0, saves: 0, shares: 0 },
      });
    });
    await rulesUnit.assertFails(getDoc(doc(as(ALICE), 'posts', 'p2')));
    // The owner writes the edge on approval — that edge is what proves consent.
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'follows', `${ALICE}_${CAROL}`), {
        followerId: ALICE, followingId: CAROL, createdAt: serverTimestamp(),
      });
    });
    const seen = await rulesUnit.assertSucceeds(getDoc(doc(as(ALICE), 'posts', 'p2')));
    expect(seen.data().authorId).toBe(CAROL);
  });

  test('a report is created by its reporter and only an admin may resolve it', async () => {
    if (!reachable) return;
    const { doc, setDoc, updateDoc, serverTimestamp } = fsMod;
    await rulesUnit.assertSucceeds(setDoc(doc(as(ALICE), 'user_reports', 'r1'), {
      reporterId: ALICE, reportedUserId: BOB, reason: 'spam', status: 'pending', createdAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'user_reports', 'r2'), {
      reporterId: BOB, reportedUserId: ALICE, reason: 'forged', status: 'pending', createdAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(updateDoc(doc(as(ALICE), 'user_reports', 'r1'), { status: 'resolved' }));
  });

  test('the Friends/Followers/Following list queries resolve for a second account', async () => {
    if (!reachable) return;
    const { doc, setDoc, collection, query, where, orderBy, limit, getDocs, serverTimestamp } = fsMod;
    await env.withSecurityRulesDisabled(async (ctx) => {
      for (const uid of [ALICE, BOB, CAROL]) {
        await setDoc(doc(ctx.firestore(), 'users', uid), { displayName: uid, username: uid });
      }
      for (const [from, to] of [[ALICE, BOB], [CAROL, BOB], [BOB, ALICE]]) {
        await setDoc(doc(ctx.firestore(), 'follows', `${from}_${to}`), {
          followerId: from, followingId: to, createdAt: serverTimestamp(),
        });
      }
    });
    // Bob's followers, read by Alice (a third party, default visibility EVERYONE).
    const followers = await rulesUnit.assertSucceeds(getDocs(query(
      collection(as(ALICE), 'follows'), where('followingId', '==', BOB), orderBy('followerId'), limit(20),
    )));
    expect(followers.docs.map((d) => d.data().followerId).sort()).toEqual([ALICE, CAROL]);
    // Alice's own following list.
    const following = await rulesUnit.assertSucceeds(getDocs(query(
      collection(as(ALICE), 'follows'), where('followerId', '==', ALICE), orderBy('followingId'), limit(20),
    )));
    expect(following.docs.map((d) => d.data().followingId)).toEqual([BOB]);
    // The batch edge-existence shape the spine uses: actor equality + `in` list.
    const edges = await rulesUnit.assertSucceeds(getDocs(query(
      collection(as(ALICE), 'follows'), where('followerId', '==', ALICE), where('followingId', 'in', [BOB, CAROL]),
    )));
    expect(edges.size).toBe(1);
  });

  test('a block cuts the blocked party’s access to the blocker’s graph lists', async () => {
    if (!reachable) return;
    const { doc, setDoc, collection, query, where, orderBy, limit, getDocs, serverTimestamp } = fsMod;
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'follows', `${CAROL}_${BOB}`), {
        followerId: CAROL, followingId: BOB, createdAt: serverTimestamp(),
      });
      await setDoc(doc(ctx.firestore(), 'blocks', `${BOB}_${ALICE}`), {
        blockerId: BOB, blockedId: ALICE, createdAt: serverTimestamp(),
      });
    });
    // A block is terminal for graph lists too: the blocked party cannot read
    // the blocker's follower/following edges.
    await rulesUnit.assertFails(getDocs(query(
      collection(as(ALICE), 'follows'), where('followingId', '==', BOB), orderBy('followerId'), limit(20),
    )));
    // The blocked pair's safety edge stays private to its owner.
    await rulesUnit.assertFails(getDocs(query(
      collection(as(ALICE), 'blocks'), where('blockerId', '==', BOB), limit(20),
    )));
  });
});
