// functions/polls.js – ARVDOUL POLLS (server-authoritative)
// Voting is a Cloud Function because firestore.rules only allow the
// creator/admin to update a poll — a voter writing vote counters directly
// would be denied (or worse, allowed to tamper with option text if the rules
// were loosened). Prediction-market wagering is intentionally not implemented:
// it was a coin value sink with no settlement engine (see votePoll below).
const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const admin = require('firebase-admin');
const { checkRateLimit } = require('./rateLimit');
const { getUserIdFromContext } = require('./auth');
const { awardXpSafe } = require('./xpAward');
const { logger } = require('./logger');
const { createPostAccess } = require('./postAccess');

const db = admin.firestore();
const postAccess = createPostAccess({ db });

exports.votePoll = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'votePoll', 30, 60000);
    const { pollId, optionId, wagerCoins = 0 } = data || {};
    const hasOptionId = optionId !== undefined && optionId !== null && String(optionId).trim() !== '';
    if (!pollId || !hasOptionId) {
      throw new functions.https.HttpsError('invalid-argument', 'pollId and optionId required');
    }
    const rawOptionKey = String(optionId).trim();
    const normalizedOptionSuffix = (typeof optionId === 'string' && optionId.startsWith('opt_'))
      ? optionId.slice(4).trim()
      : rawOptionKey.replace(/^opt[-_]/, '');
    const wager = Number(wagerCoins) || 0;

    const pollRef = db.collection('polls').doc(pollId);
    const voteRef = db.collection('poll_votes').doc(`${uid}_${pollId}`);

    const result = await db.runTransaction(async (t) => {
      const pollSnap = await t.get(pollRef);
      if (!pollSnap.exists) throw new functions.https.HttpsError('not-found', 'Poll not found');
      const poll = pollSnap.data();
      if (poll.isDeleted === true) throw new functions.https.HttpsError('not-found', 'Poll not found');
      const creatorId = String(poll.creatorId || poll.authorId || '');
      if (creatorId && creatorId !== uid) {
        // Actor-field queries, not canonical ids: legacy block rows can carry
        // an arbitrary document id (N842).
        const [blocked, blockedBy, muted] = await Promise.all([
          t.get(db.collection('blocks').where('blockerId', '==', uid).where('blockedId', '==', creatorId).limit(1)),
          t.get(db.collection('blocks').where('blockerId', '==', creatorId).where('blockedId', '==', uid).limit(1)),
          t.get(db.collection('mutes').where('muterId', '==', uid).where('mutedId', '==', creatorId).limit(1)),
        ]);
        if (!blocked.empty || !blockedBy.empty || !muted.empty) {
          throw new functions.https.HttpsError('permission-denied', 'This poll is not available to you');
        }
      }
      if (poll.status === 'closed') {
        throw new functions.https.HttpsError('failed-precondition', 'This poll has closed');
      }
      const rawEnd = poll.endsAt || poll.closesAt;
      if (rawEnd) {
        const endDate = rawEnd.toDate ? rawEnd.toDate() : new Date(rawEnd);
        if (!Number.isNaN(endDate.getTime()) && endDate.getTime() < Date.now()) {
          throw new functions.https.HttpsError('failed-precondition', 'This poll has closed');
        }
      }
      const options = Array.isArray(poll.options)
        ? poll.options.map((o, idx) => {
            if (typeof o === 'string') {
              return { id: `opt-${idx}`, text: o, votes: 0 };
            }
            const safeObj = o && typeof o === 'object' ? o : {};
            return {
              ...safeObj,
              id: safeObj.id ?? `opt-${idx}`,
              text: safeObj.text ?? safeObj.label ?? '',
              votes: Number.isFinite(Number(safeObj.votes)) ? Number(safeObj.votes) : 0,
            };
          })
        : [];
      const targetIndex = options.findIndex((o, idx) => {
        const oid = String(o?.id ?? `opt-${idx}`);
        return (
          oid === rawOptionKey ||
          oid === normalizedOptionSuffix ||
          oid.replace(/^opt[-_]/, '') === normalizedOptionSuffix
        );
      });
      const target = targetIndex >= 0 ? options[targetIndex] : null;
      if (!target) throw new functions.https.HttpsError('invalid-argument', 'Option not found');
      const matchedOptionId = String(target.id);

      const voteSnap = await t.get(voteRef);
      if (voteSnap.exists) {
        throw new functions.https.HttpsError('already-exists', 'You have already voted on this poll');
      }

      // Prediction-market wagers were a value sink: `votePoll` debited the
      // wager through the double-entry ledger and burned it from
      // `system/coin_supply`, but NO settlement path exists anywhere in the
      // repo — nothing resolves a poll, credits a winner, refunds a loser or
      // releases the pool on expiry. Every wager therefore destroyed the
      // creator's coins permanently while the UI promised "payout will trigger
      // upon close". A parimutuel/fixed-odds payout, a resolver, a tie/refund
      // policy and a house cut are product decisions (charter §5.1, §7.15), so
      // rather than invent one this path now refuses to move money at all.
      // Re-enable only alongside a real settlement engine.
      if (wager > 0) {
        throw new functions.https.HttpsError(
          'failed-precondition',
          'Prediction wagers are not available: there is no settlement engine to pay out or refund a pool.'
        );
      }

      // Vote counters.
      const baseTotal = Number.isFinite(Number(poll.totalVotes))
        ? Number(poll.totalVotes)
        : options.reduce((sum, o) => sum + (Number(o.votes) || 0), 0);
      target.votes = (Number(target.votes) || 0) + 1;
      const newTotal = baseTotal + 1;
      options.forEach((o) => {
        o.percentage = newTotal > 0 ? Math.round(((Number(o.votes) || 0) / newTotal) * 100) : 0;
      });

      t.update(pollRef, { options, totalVotes: newTotal });

      t.set(voteRef, {
        pollId,
        optionId: matchedOptionId,
        optionIndex: targetIndex,
        userId: uid,
        votedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      return {
        id: pollId,
        ...poll,
        options,
        totalVotes: newTotal,
        hasVoted: matchedOptionId,
      };
    });

    // Casting a civic vote grants XP. The vote is already committed, so the
    // award is best-effort; `pollId` makes it idempotent (one vote per poll).
    await awardXpSafe(uid, 'civic_vote_cast', { source: pollId });

    return { success: true, poll: result };
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    logger.error('[polls] votePoll unexpected failure', { error: err?.message || String(err) });
    throw new functions.https.HttpsError('internal', err?.message || 'Failed to record poll vote');
  }
});

// ---------------------------------------------------------------------------
// Post-embedded poll voting.
//
// A poll attached to a post lives on `posts/{postId}.poll` (composer shape:
// `{ options: string[]|{id,text,votes}[], allowMultiple, closesAt }`),
// not in the top-level `polls` collection. The client used to mutate the poll
// counters directly inside `firestoreService.voteOnPoll`'s transaction — but the
// posts update rule lets ANY signed-in user change `poll`, so vote counts were
// forgeable, there was no server-side expiry check, and the `isMultiple` branch
// incremented the option count without recording a vote (double-vote / re-tap
// inflation). Voting is now a callable: eligibility, expiry, option validation
// and one-vote-per-viewer dedupe all happen server-side.
exports.votePostPoll = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'votePostPoll', 30, 60000);

    const { postId, optionId } = data || {};
    const hasOptionId = optionId !== undefined && optionId !== null && String(optionId).trim() !== '';
    if (!postId || !hasOptionId) {
      throw new functions.https.HttpsError('invalid-argument', 'postId and optionId required');
    }
    const rawOptionKey = String(optionId).trim();
    const normalizedOptionSuffix = (typeof optionId === 'string' && optionId.startsWith('opt_'))
      ? optionId.slice(4).trim()
      : rawOptionKey.replace(/^opt[-_]/, '');

    const postRef = db.collection('posts').doc(postId);

    const result = await db.runTransaction(async (t) => {
      const postSnap = await t.get(postRef);
      if (!postSnap.exists) throw new functions.https.HttpsError('not-found', 'Post not found');
      const post = postSnap.data();
      // Callables bypass firestore.rules, so the post's own visibility, expiry,
      // block state and author privacy are re-checked here before any vote is
      // recorded or any option result is returned.
      await postAccess.assertVisible(t, post, uid);
      const poll = post.poll;
      if (!poll || !Array.isArray(poll.options) || poll.options.length === 0) {
        throw new functions.https.HttpsError('failed-precondition', 'This post has no poll');
      }

      // Expiry: `closesAt` is stored as a Date or an ISO string.
      if (poll.closesAt) {
        const closesAt = poll.closesAt.toDate ? poll.closesAt.toDate() : new Date(poll.closesAt);
        if (!Number.isNaN(closesAt.getTime()) && closesAt.getTime() < Date.now()) {
          throw new functions.https.HttpsError('failed-precondition', 'This poll has closed');
        }
      }

      // Normalise the composer's string options to `{ id, text, votes }` so the
      // vote is keyed on a stable id (the old code keyed on the raw index and
      // silently incremented nothing when options were plain strings).
      const options = poll.options.map((o, idx) => {
        if (typeof o === 'string') {
          return { id: `opt_${idx}`, text: o, votes: 0 };
        }
        const safeObj = o && typeof o === 'object' ? o : {};
        return {
          ...safeObj,
          id: safeObj.id ?? `opt_${idx}`,
          text: safeObj.text ?? safeObj.label ?? '',
          votes: Number.isFinite(Number(safeObj.votes)) ? Number(safeObj.votes) : 0,
        };
      });
      const targetIndex = options.findIndex((o) => {
        const oid = String(o.id);
        return (
          oid === rawOptionKey ||
          oid === normalizedOptionSuffix ||
          oid.replace(/^opt[-_]/, '') === normalizedOptionSuffix
        );
      });
      const target = targetIndex >= 0 ? options[targetIndex] : null;
      if (!target) throw new functions.https.HttpsError('invalid-argument', 'Option not found');
      const matchedOptionId = String(target.id);

      // One vote per (viewer, option). A single-choice poll keys on the viewer
      // alone (a second choice is a duplicate); a multi-choice poll keys on
      // (viewer, option), so a viewer may pick several distinct options but not
      // the same one twice.
      const allowMultiple = poll.allowMultiple === true;
      // Option ids are client-authored on create; a slash would turn the vote
      // id into a subcollection path and make `doc()` throw.
      const safeOptionKey = matchedOptionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60);
      const voteId = allowMultiple ? `${uid}_${safeOptionKey}` : uid;
      const voteRef = postRef.collection('poll_votes').doc(voteId);
      const voteSnap = await t.get(voteRef);
      if (voteSnap.exists) {
        throw new functions.https.HttpsError('already-exists', 'You have already voted on this poll');
      }

      const baseTotal = Number.isFinite(Number(poll.totalVotes))
        ? Number(poll.totalVotes)
        : options.reduce((sum, o) => sum + (Number(o.votes) || 0), 0);
      target.votes = (Number(target.votes) || 0) + 1;
      const totalVotes = baseTotal + 1;
      options.forEach((o) => {
        o.percentage = totalVotes > 0 ? Math.round(((Number(o.votes) || 0) / totalVotes) * 100) : 0;
      });

      const postUpdate = {
        'poll.options': options,
        'poll.totalVotes': totalVotes,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      if (post.stats !== undefined && (post.stats === null || typeof post.stats !== 'object' || Array.isArray(post.stats))) {
        postUpdate.stats = { pollVotes: 1 };
      } else {
        postUpdate['stats.pollVotes'] = admin.firestore.FieldValue.increment(1);
      }
      t.update(postRef, postUpdate);
      t.set(voteRef, {
        pollId: postId,
        userId: uid,
        optionId: matchedOptionId,
        optionIndex: targetIndex,
        votedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      // One marker per (viewer, post) regardless of how many options a
      // multi-choice poll records; the achievement metric counts polls voted,
      // not option taps.
      t.set(
        db.collection('users').doc(uid).collection('post_poll_votes').doc(postId),
        { pollId: postId, votedAt: admin.firestore.FieldValue.serverTimestamp() },
        { merge: true },
      );

      return { options, totalVotes };
    });

    // NOTE: post-poll voter rewards were removed. The composer let the author
    // name `rewardCoins` client-side and this function minted that many coins to
    // each first-time voter, incrementing `coin_supply` while debiting nobody —
    // an unbounded faucet (a creator could set 1000/voter and mint unlimited
    // coins). Funding a reward from the author's balance needs an escrow model
    // (reserve at publish, refund the unused pool) that does not exist, so no
    // reward is credited until that is designed. Charter §5.1 / §7.15.

    // Casting a vote grants XP; already committed, so the award is best-effort.
    await awardXpSafe(uid, 'civic_vote_cast', { source: postId });

    return { success: true, options: result.options, totalVotes: result.totalVotes };
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    logger.error('[polls] votePostPoll unexpected failure', { error: err?.message || String(err) });
    throw new functions.https.HttpsError('internal', err?.message || 'Failed to record poll vote');
  }
});

// Returns only the authenticated caller's own vote receipts from the
// server-only `poll_votes` collection (`${uid}_${pollId}`).
exports.getMyPollVotes = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'getMyPollVotes', 60, 60000);
    const rawIds = Array.isArray(data?.pollIds) ? data.pollIds : [];
    const pollIds = [...new Set(
      rawIds.filter((id) => typeof id === 'string' && id.trim().length > 0 && !id.includes('/'))
    )].slice(0, 50);

    if (pollIds.length === 0) {
      return { success: true, votes: {} };
    }

    const refs = pollIds.map((pollId) => db.collection('poll_votes').doc(`${uid}_${pollId}`));
    const snaps = typeof db.getAll === 'function'
      ? await db.getAll(...refs)
      : await Promise.all(refs.map((ref) => ref.get()));

    const votes = {};
    snaps.forEach((snap, idx) => {
      if (snap?.exists) {
        const optionId = snap.data()?.optionId || null;
        if (optionId) votes[pollIds[idx]] = optionId;
      }
    });

    return { success: true, votes };
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    throw new functions.https.HttpsError('internal', err.message);
  }
});
