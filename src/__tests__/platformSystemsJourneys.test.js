/** @jest-environment node */
/**
 * Platform-systems journeys against the real rules (emulator-backed):
 * Vibes/stories, Sparks comments, community channels, events, group threads.
 * Each assertion runs as a distinct identity so a rule that only works for the
 * owner (or for a member) fails here instead of in production.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;

// A plain `fetch` probe silently reported "unreachable" in environments where
// `fetch` is not defined, which turned every assertion in this suite into a
// no-op while the run still reported green. Probe over node:http and make the
// absence fatal in CI. Ignore container nginx/Vite responses on 8080.
function emulatorReachable() {
  if (!emulatorHost) return Promise.resolve(false);
  return new Promise((resolve) => {
    const [host, port] = emulatorHost.split(':');
    const req = http.get({ host, port: Number(port), path: '/', timeout: 3000 }, (res) => {
      const serverHeader = String(res.headers?.server || '').toLowerCase();
      res.resume();
      if (serverHeader.includes('nginx')) {
        resolve(false);
        return;
      }
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

const readFile = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

let reachable = false;
let env = null;
let fsMod = null;
let rulesUnit = null;

const ALICE = 'alice_uid';
const BOB = 'bob_uid';
const CAROL = 'carol_uid';
const DAVE = 'dave_uid';

describe('platform systems journeys (rules enforced)', () => {
  beforeAll(async () => {
    reachable = await emulatorReachable();
    if (!reachable) {
      const message = `[platformSystemsJourneys] emulator not reachable at ${emulatorHost}`;
      if (process.env.CI) throw new Error(`${message}; rules coverage would be silently zero`);
      console.warn(`${message}; skipping`);
      return;
    }
    fsMod = await import('firebase/firestore');
    rulesUnit = await import('@firebase/rules-unit-testing');
    env = await rulesUnit.initializeTestEnvironment({
      projectId: 'demo-arvdoul-platform',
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
      const { doc, setDoc, serverTimestamp, Timestamp } = fsMod;
      const future = Timestamp.fromDate(new Date(Date.now() + 86400000));
      for (const [uid, name] of [[ALICE, 'Alice'], [BOB, 'Bob'], [CAROL, 'Carol'], [DAVE, 'Dave']]) {
        await setDoc(doc(db, 'users', uid), { displayName: name, isPrivate: false, accountStatus: 'active' });
      }
      await setDoc(doc(db, 'stories', 's_pub'), {
        userId: CAROL, visibility: 'public', isDeleted: false, status: 'active',
        moderationStatus: 'approved', expiresAt: future, createdAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'stories', 's_fol'), {
        userId: CAROL, visibility: 'followers', isDeleted: false, status: 'active',
        moderationStatus: 'approved', expiresAt: future, createdAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'videos', 'v_open'), {
        userId: BOB, visibility: 'public', allowComments: true, isDeleted: false,
        status: 'published', moderationStatus: 'approved', createdAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'videos', 'v_closed'), {
        userId: BOB, visibility: 'public', allowComments: false, isDeleted: false,
        status: 'published', moderationStatus: 'approved', createdAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'communities', 'c_secret'), {
        name: 'Secret', privacy: 'secret', ownerId: CAROL, members: { [CAROL]: true },
        createdAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'communities', 'c_secret', 'channels', 'ch1'), {
        name: 'general', type: 'text', createdAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'communities', 'c_secret', 'channels', 'ch1', 'messages', 'm1'), {
        senderId: CAROL, text: 'members only', createdAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'events', 'e1'), {
        organizerId: BOB, status: 'published', title: 'Meetup',
        attendees: { [ALICE]: true }, createdAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'conversations', 'g1'), {
        participants: [ALICE, BOB, CAROL], type: 'group', createdAt: serverTimestamp(),
      });
    });
  });

  const as = (uid) => env.authenticatedContext(uid, { email_verified: true }).firestore();

  test('T01 a followers-only Vibe is closed to a stranger and opens for an approved follower', async () => {
    if (!reachable) return;
    const { doc, getDoc, setDoc, serverTimestamp } = fsMod;
    await rulesUnit.assertSucceeds(getDoc(doc(as(ALICE), 'stories', 's_pub')));
    await rulesUnit.assertFails(getDoc(doc(as(ALICE), 'stories', 's_fol')));
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'follows', `${ALICE}_${CAROL}`), {
        followerId: ALICE, followingId: CAROL, createdAt: serverTimestamp(),
      });
    });
    await rulesUnit.assertSucceeds(getDoc(doc(as(ALICE), 'stories', 's_fol')));
  });

  test('T01b the Vibe discovery strip can list public stories but nothing else', async () => {
    if (!reachable) return;
    const { query, where, getDocs, collection } = fsMod;
    const alice = as(ALICE);

    // The strip's real shape: public + not deleted.
    const publicSnap = await getDocs(query(
      collection(alice, 'stories'),
      where('visibility', '==', 'public'),
      where('isDeleted', '==', false),
    ));
    const ids = publicSnap.docs.map((d) => d.id);
    expect(ids).toContain('s_pub');
    expect(ids).not.toContain('s_fol');

    // A list that omits the visibility constraint cannot enumerate other
    // people's stories — the rule is not a filter, so this is denied.
    await rulesUnit.assertFails(getDocs(query(
      collection(alice, 'stories'),
      where('isDeleted', '==', false),
    )));

    // Followers-only is still not listable, even with its own constraint.
    await rulesUnit.assertFails(getDocs(query(
      collection(alice, 'stories'),
      where('visibility', '==', 'followers'),
    )));
  });

  test('T02 Vibe view shards are creator-read only and bounded in value', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc, serverTimestamp } = fsMod;
    await rulesUnit.assertSucceeds(setDoc(doc(as(ALICE), 'stories', 's_pub', 'view_shards', 'shard_0'), {
      count: 1, updatedAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'stories', 's_pub', 'view_shards', 'shard_1'), {
      count: 999999, updatedAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(getDoc(doc(as(ALICE), 'stories', 's_pub', 'view_shards', 'shard_0')));
    await rulesUnit.assertSucceeds(getDoc(doc(as(CAROL), 'stories', 's_pub', 'view_shards', 'shard_0')));
  });

  test('T03 a Spark comment lives in the top-level comments collection and is author-bound', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc, serverTimestamp } = fsMod;
    // Sparks comments use the one canonical `comments` collection with a
    // `videoId` — `videos/{id}/comments` is not a path the client writes, so a
    // test against it asserted a rule that never runs.
    await rulesUnit.assertSucceeds(setDoc(doc(as(ALICE), 'comments', 'vc1'), {
      userId: ALICE, videoId: 'v_open', content: 'great', createdAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(setDoc(doc(as(CAROL), 'comments', 'vc2'), {
      userId: ALICE, videoId: 'v_open', content: 'forged', createdAt: serverTimestamp(),
    }));
    const seen = await rulesUnit.assertSucceeds(getDoc(doc(as(BOB), 'comments', 'vc1')));
    expect(seen.data().videoId).toBe('v_open');
  });

  test('T04 a secret community’s channel is readable by members only', async () => {
    if (!reachable) return;
    const { doc, getDoc } = fsMod;
    await rulesUnit.assertFails(getDoc(doc(as(ALICE), 'communities', 'c_secret', 'channels', 'ch1', 'messages', 'm1')));
    await rulesUnit.assertSucceeds(getDoc(doc(as(CAROL), 'communities', 'c_secret', 'channels', 'ch1', 'messages', 'm1')));
  });

  test('T05 an event RSVP is attendee/organizer-readable and self-authored', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc, serverTimestamp } = fsMod;
    await rulesUnit.assertSucceeds(setDoc(doc(as(ALICE), 'events', 'e1', 'attendees', ALICE), {
      userId: ALICE, status: 'going', createdAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'events', 'e1', 'attendees', DAVE), {
      userId: DAVE, status: 'going', createdAt: serverTimestamp(),
    }));
    await rulesUnit.assertSucceeds(getDoc(doc(as(BOB), 'events', 'e1', 'attendees', ALICE)));
    await rulesUnit.assertFails(getDoc(doc(as(DAVE), 'events', 'e1', 'attendees', ALICE)));
  });

  test('T06 a group thread is readable and writable by its members only', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc, serverTimestamp } = fsMod;
    await rulesUnit.assertSucceeds(setDoc(doc(as(CAROL), 'conversations', 'g1', 'messages', 'gm1'), {
      senderId: CAROL, text: 'group hello', createdAt: serverTimestamp(), isDeleted: false,
    }));
    await rulesUnit.assertSucceeds(getDoc(doc(as(ALICE), 'conversations', 'g1', 'messages', 'gm1')));
    await rulesUnit.assertFails(getDoc(doc(as(DAVE), 'conversations', 'g1', 'messages', 'gm1')));
    await rulesUnit.assertFails(setDoc(doc(as(DAVE), 'conversations', 'g1', 'messages', 'gm2'), {
      senderId: DAVE, text: 'intrusion', createdAt: serverTimestamp(), isDeleted: false,
    }));
  });

  test('T07 a blocked pair cannot open a new direct conversation', async () => {
    if (!reachable) return;
    const { doc, setDoc, serverTimestamp } = fsMod;
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'blocks', `${BOB}_${ALICE}`), {
        blockerId: BOB, blockedId: ALICE, createdAt: serverTimestamp(),
      });
    });
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'conversations', 'direct_alice_uid_bob_uid'), {
      participants: [ALICE, BOB], type: 'direct', createdAt: serverTimestamp(),
    }));
  });

  test('T08/T09 only the sender (or a moderator) may edit or delete a message', async () => {
    if (!reachable) return;
    const { doc, setDoc, updateDoc, deleteDoc, serverTimestamp } = fsMod;
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'conversations', 'c1'), {
        participants: [ALICE, BOB], type: 'direct', createdAt: serverTimestamp(),
      });
      await setDoc(doc(ctx.firestore(), 'conversations', 'c1', 'messages', 'm1'), {
        senderId: ALICE, text: 'mine', createdAt: serverTimestamp(), isDeleted: false,
      });
    });
    await rulesUnit.assertFails(updateDoc(doc(as(BOB), 'conversations', 'c1', 'messages', 'm1'), { text: 'tampered' }));
    await rulesUnit.assertFails(deleteDoc(doc(as(BOB), 'conversations', 'c1', 'messages', 'm1')));
    await rulesUnit.assertSucceeds(updateDoc(doc(as(ALICE), 'conversations', 'c1', 'messages', 'm1'), { text: 'edited' }));
    await rulesUnit.assertSucceeds(deleteDoc(doc(as(ALICE), 'conversations', 'c1', 'messages', 'm1')));
  });

  test('T10 unread counters are keyed to their owner', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc, serverTimestamp } = fsMod;
    await rulesUnit.assertSucceeds(setDoc(doc(as(BOB), 'unread_counters', `unread_c1_${BOB}`), {
      conversationId: 'c1', userId: BOB, count: 3, updatedAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'unread_counters', `unread_c1_${BOB}`), {
      conversationId: 'c1', userId: BOB, count: 0, updatedAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(getDoc(doc(as(ALICE), 'unread_counters', `unread_c1_${BOB}`)));
    await rulesUnit.assertSucceeds(getDoc(doc(as(BOB), 'unread_counters', `unread_c1_${BOB}`)));
  });

  test('T11 saved videos and liked posts are owner-only documents', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc, serverTimestamp } = fsMod;
    await rulesUnit.assertSucceeds(setDoc(doc(as(ALICE), 'users', ALICE, 'saved_videos', 'v1'), {
      videoId: 'v1', savedAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(setDoc(doc(as(BOB), 'users', ALICE, 'saved_videos', 'v2'), {
      videoId: 'v2', savedAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(getDoc(doc(as(BOB), 'users', ALICE, 'saved_videos', 'v1')));
    await rulesUnit.assertSucceeds(setDoc(doc(as(ALICE), 'users', ALICE, 'liked_posts', 'p1'), {
      postId: 'p1', likedAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(getDoc(doc(as(BOB), 'users', ALICE, 'liked_posts', 'p1')));
  });

  test('T12 a private target is reachable only through a pinned follow request', async () => {
    if (!reachable) return;
    const { doc, setDoc, serverTimestamp } = fsMod;
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', CAROL), {
        displayName: 'Carol', isPrivate: true, accountStatus: 'active',
      });
    });
    await rulesUnit.assertSucceeds(setDoc(doc(as(ALICE), 'follow_requests', `${ALICE}_${CAROL}`), {
      fromUserId: ALICE, toUserId: CAROL, status: 'pending', createdAt: serverTimestamp(),
    }));
    // A request filed at an arbitrary id (or in someone else's name) is refused.
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'follow_requests', `${BOB}_${CAROL}`), {
      fromUserId: BOB, toUserId: CAROL, status: 'pending', createdAt: serverTimestamp(),
    }));
    // The follow edge itself is not the requester's to write.
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'follows', `${ALICE}_${CAROL}`), {
      followerId: ALICE, followingId: CAROL, createdAt: serverTimestamp(),
    }));
  });

  test('T13 the private owner’s approval is what creates the follow edge', async () => {
    if (!reachable) return;
    const { doc, setDoc, serverTimestamp } = fsMod;
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', CAROL), { displayName: 'Carol', isPrivate: true, accountStatus: 'active' });
      await setDoc(doc(ctx.firestore(), 'follow_requests', `${ALICE}_${CAROL}`), {
        fromUserId: ALICE, toUserId: CAROL, status: 'pending', createdAt: serverTimestamp(),
      });
    });
    // Carol (the target) writes the requester's edge on approval.
    await rulesUnit.assertSucceeds(setDoc(doc(as(CAROL), 'follows', `${ALICE}_${CAROL}`), {
      followerId: ALICE, followingId: CAROL, createdAt: serverTimestamp(),
    }));
  });

  test('T14 notification read-state is owner-only', async () => {
    if (!reachable) return;
    const { doc, setDoc, updateDoc, serverTimestamp } = fsMod;
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'notifications', 'n1'), {
        userId: BOB, type: 'post_like', body: 'x', read: false, createdAt: serverTimestamp(),
      });
    });
    await rulesUnit.assertFails(updateDoc(doc(as(ALICE), 'notifications', 'n1'), { read: true }));
    await rulesUnit.assertSucceeds(updateDoc(doc(as(BOB), 'notifications', 'n1'), { read: true }));
  });

  test('T15 the admin grant is not client-readable or client-writable', async () => {
    if (!reachable) return;
    const { doc, getDoc, setDoc } = fsMod;
    await rulesUnit.assertFails(getDoc(doc(as(ALICE), 'admins', ALICE)));
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'admins', ALICE), { grantedBy: ALICE }));
  });

  test('T16 platform feature-flag overrides are admin-only writes', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc } = fsMod;
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'feature_flags', 'sparks_v2'), { enabled: true });
    });
    await rulesUnit.assertSucceeds(getDoc(doc(as(ALICE), 'feature_flags', 'sparks_v2')));
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'feature_flags', 'sparks_v2'), { enabled: false }));
  });

  test('T18 the username registries are point-readable but not enumerable', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc, collection, getDocs } = fsMod;
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'usernames', 'alice'), { userId: ALICE });
      await setDoc(doc(ctx.firestore(), 'previous_usernames', 'alice_old'), { userId: ALICE });
    });
    await rulesUnit.assertSucceeds(getDoc(doc(as(BOB), 'usernames', 'alice')));
    await rulesUnit.assertSucceeds(getDoc(doc(as(BOB), 'previous_usernames', 'alice_old')));
    await rulesUnit.assertFails(getDocs(collection(as(BOB), 'usernames')));
    await rulesUnit.assertFails(getDocs(collection(as(BOB), 'previous_usernames')));
  });

  test('T19 a username reservation cannot be stolen or reassigned', async () => {
    if (!reachable) return;
    const { doc, setDoc, updateDoc } = fsMod;
    await rulesUnit.assertSucceeds(setDoc(doc(as(ALICE), 'usernames', 'alice'), { userId: ALICE }));
    await rulesUnit.assertFails(setDoc(doc(as(BOB), 'usernames', 'alice'), { userId: BOB }));
    await rulesUnit.assertFails(updateDoc(doc(as(ALICE), 'usernames', 'alice'), { userId: BOB }));
  });

  test('T20/T21 the XP idempotency ledger and the coin ledger are server-only', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc, serverTimestamp } = fsMod;
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'idempotency_ledger', 'xp_alice_1'), {
      userId: ALICE, amount: 500, createdAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(getDoc(doc(as(ALICE), 'idempotency_ledger', 'xp_alice_1')));
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'ledger_entries', 'e1_debit'), {
      userId: ALICE, amount: 1000, createdAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'coin_transactions', 'c1'), {
      userId: ALICE, amount: 1000, createdAt: serverTimestamp(),
    }));
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'system', 'coin_supply'), { total: 1e12 }));
  });

  test('T22 a withdrawal request is server-created and owner-cancellable', async () => {
    if (!reachable) return;
    const { doc, setDoc, updateDoc, serverTimestamp } = fsMod;
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'withdrawal_requests', 'w1'), {
      userId: ALICE, amountCoins: 50000, status: 'pending', createdAt: serverTimestamp(),
    }));
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'withdrawal_requests', 'w1'), {
        userId: ALICE, amountCoins: 50000, status: 'pending', createdAt: serverTimestamp(),
      });
    });
    // The owner may cancel, but never move the request to approved/paid.
    await rulesUnit.assertFails(updateDoc(doc(as(ALICE), 'withdrawal_requests', 'w1'), { status: 'paid' }));
    await rulesUnit.assertFails(updateDoc(doc(as(BOB), 'withdrawal_requests', 'w1'), { status: 'cancelled' }));
  });

  test('the public users doc refuses the scoped identity fields (N640 phase 2)', async () => {
    if (!reachable) return;
    const { doc, setDoc, updateDoc } = fsMod;
    // A new owner cannot seed a world-readable bio on users/{uid}.
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'users', 'new_uid'), {
      displayName: 'New', isPrivate: false, accountStatus: 'active', bio: 'public bio',
    }));
    // An existing owner cannot move/copy a bio/website/location onto it either.
    await rulesUnit.assertFails(updateDoc(doc(as(BOB), 'users', BOB), { bio: 'leaked bio' }));
    await rulesUnit.assertFails(updateDoc(doc(as(BOB), 'users', BOB), { website: 'https://leak.example' }));
    await rulesUnit.assertFails(updateDoc(doc(as(BOB), 'users', BOB), { links: [] }));
    await rulesUnit.assertFails(updateDoc(doc(as(BOB), 'users', BOB), { creatorCategory: 'music' }));
    await rulesUnit.assertFails(updateDoc(doc(as(BOB), 'users', BOB), { inquiriesEmail: 'bob@example.com' }));
    // Non-identity profile edits still work.
    await rulesUnit.assertSucceeds(updateDoc(doc(as(BOB), 'users', BOB), { displayName: 'Bobby' }));
  });

  test('the creator suite is its own scoped boundary (N640)', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc, serverTimestamp } = fsMod;
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', BOB), {
        displayName: 'Bob', isPrivate: false, accountStatus: 'active',
        privacy: { creatorInfo: 'FOLLOWERS' },
      });
      await setDoc(doc(ctx.firestore(), 'users', BOB, 'profile_info', 'creator'), {
        creatorCategory: 'music', inquiriesEmail: 'bob@example.com', updatedAt: serverTimestamp(),
      });
    });
    await rulesUnit.assertFails(getDoc(doc(as(ALICE), 'users', BOB, 'profile_info', 'creator')));
    await rulesUnit.assertSucceeds(getDoc(doc(as(BOB), 'users', BOB, 'profile_info', 'creator')));
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'follows', `${ALICE}_${BOB}`), {
        followerId: ALICE, followingId: BOB, createdAt: serverTimestamp(),
      });
    });
    const followerView = await rulesUnit.assertSucceeds(getDoc(doc(as(ALICE), 'users', BOB, 'profile_info', 'creator')));
    expect(followerView.data().inquiriesEmail).toBe('bob@example.com');
  });

  test('the scoped identity card is a real boundary (N640 phase 1)', async () => {
    if (!reachable) return;
    const { doc, setDoc, getDoc, updateDoc, serverTimestamp } = fsMod;
    // Bob publishes a FOLLOWERS-only identity card.
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', BOB), {
        displayName: 'Bob', isPrivate: false, accountStatus: 'active',
        privacy: { profileInfo: 'FOLLOWERS' },
      });
      await setDoc(doc(ctx.firestore(), 'users', BOB, 'profile_info', 'details'), {
        bio: 'private bio', website: 'https://bob.example', updatedAt: serverTimestamp(),
      });
    });
    // A stranger is denied the scoped copy …
    await rulesUnit.assertFails(getDoc(doc(as(ALICE), 'users', BOB, 'profile_info', 'details')));
    // … the owner reads it …
    await rulesUnit.assertSucceeds(getDoc(doc(as(BOB), 'users', BOB, 'profile_info', 'details')));
    // … and an approved follower reads it.
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'follows', `${ALICE}_${BOB}`), {
        followerId: ALICE, followingId: BOB, createdAt: serverTimestamp(),
      });
    });
    const followerView = await rulesUnit.assertSucceeds(getDoc(doc(as(ALICE), 'users', BOB, 'profile_info', 'details')));
    expect(followerView.data().bio).toBe('private bio');
    // Nobody but the owner may write it.
    await rulesUnit.assertFails(setDoc(doc(as(ALICE), 'users', BOB, 'profile_info', 'details'), { bio: 'hijacked' }));
    // An EVERYONE scope opens the copy to any signed-in viewer.
    await env.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'users', BOB), { 'privacy.profileInfo': 'EVERYONE' });
    });
    await rulesUnit.assertSucceeds(getDoc(doc(as(DAVE), 'users', BOB, 'profile_info', 'details')));
  });
});
