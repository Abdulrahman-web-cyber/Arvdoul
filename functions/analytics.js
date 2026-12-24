// functions/analytics.js — server-authoritative profile view analytics.
//
// Before this module existed the client wrote `profile_views` and
// `profile_analytics` directly. The rules permitted any signed-in user to
// create/increment another creator's daily stats and to mint arbitrary view
// documents (audit N010/N019), so a single account could inflate a profile's
// reach without bound. Views are now counted here:
//   * the daily marker and the owner's daily stats are claimed in ONE
//     transaction, so concurrent tabs cannot double-count a viewer;
//   * the per-viewer rate limit is enforced server-side;
//   * blocked viewers are not counted;
//   * totals are written to the same `counter_shards` layout the client's
//     CountersManager reads, so `getUserAnalytics` needs no change.
const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const admin = require('firebase-admin');
const { getUserIdFromContext } = require('./auth');
const { createPostAccess } = require('./postAccess');
const { checkRateLimit } = require('./rateLimit');

const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;
const COUNTER_SHARDS_COLLECTION = 'counter_shards';
const COUNTER_SHARDS = 10;
const MAX_VIEWS_PER_MINUTE = 120;

// Must stay byte-identical to hashString() in src/utils/CountersManager.js:
// both sides derive the shard document id from the logical doc path.
function hashString(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

function shardRef(docPath, field, shardIndex) {
  return db.collection(COUNTER_SHARDS_COLLECTION)
    .doc(`${hashString(docPath)}__${field}__${shardIndex}`);
}

async function incrementShardedCounter(docPath, field, amount = 1, transaction = null) {
  const shardIndex = Math.floor(Math.random() * COUNTER_SHARDS);
  const ref = shardRef(docPath, field, shardIndex);
  const payload = { value: FieldValue.increment(amount) };
  if (transaction) {
    transaction.set(ref, payload, { merge: true });
    return;
  }
  await ref.set(payload, { merge: true });
}
exports.incrementShardedCounter = incrementShardedCounter;

exports.trackProfileView = functions.https.onCall(callableOptions(), async (data, context) => {
  const viewerId = getUserIdFromContext(context);
  const { profileOwnerId } = data || {};
  if (!profileOwnerId || typeof profileOwnerId !== 'string') {
    throw new functions.https.HttpsError('invalid-argument', 'profileOwnerId is required.');
  }
  // Self-views are never counted.
  if (profileOwnerId === viewerId) return { success: true, counted: false };

  await checkRateLimit(viewerId, 'trackProfileView', MAX_VIEWS_PER_MINUTE, 60000);

  // A block is mutual and absolute: a blocked viewer's visit is not analytics.
  // Resolve by actor fields: legacy edges can have an arbitrary id (N842).
  const [blockedOutgoing, blockedIncoming] = await Promise.all([
    db.collection('blocks').where('blockerId', '==', viewerId).where('blockedId', '==', profileOwnerId).limit(1).get(),
    db.collection('blocks').where('blockerId', '==', profileOwnerId).where('blockedId', '==', viewerId).limit(1).get(),
  ]);
  if (!blockedOutgoing.empty || !blockedIncoming.empty) return { success: true, counted: false };

  const today = new Date().toISOString().slice(0, 10);
  const viewId = `${viewerId}_${profileOwnerId}_${today}`;
  const viewRef = db.collection('profile_views').doc(viewId);
  // Reach is distinct viewers, views are per viewer per day. Without this claim
  // document a returning viewer incremented `totalReach` every day, so "reach"
  // was just another view counter.
  const reachRef = db.collection('profile_viewers').doc(`${viewerId}_${profileOwnerId}`);
  const analyticsRef = db.collection('profile_analytics').doc(profileOwnerId);

  const counted = await db.runTransaction(async (transaction) => {
    const [viewSnap, reachSnap] = await Promise.all([
      transaction.get(viewRef),
      transaction.get(reachRef),
    ]);
    if (viewSnap.exists) return false;

    // Firestore requires every read before the first write; the previous order
    // read `analyticsRef` AFTER `transaction.set(viewRef, …)`, so the SDK threw
    // ("transactions require all reads before all writes") and profile views
    // were never counted.
    const analyticsSnap = await transaction.get(analyticsRef);
    const isNewReach = !reachSnap.exists;

    transaction.set(viewRef, {
      viewerId,
      profileOwnerId,
      date: today,
      viewedAt: FieldValue.serverTimestamp(),
    });
    if (isNewReach) {
      transaction.set(reachRef, {
        viewerId,
        profileOwnerId,
        firstViewedAt: FieldValue.serverTimestamp(),
      });
    }

    if (!analyticsSnap.exists) {
      transaction.set(analyticsRef, {
        dailyStats: { [today]: { views: 1, reach: isNewReach ? 1 : 0 } },
        topPosts: [],
        demographics: { ageGroups: {}, gender: {}, locations: {}, interests: {} },
        lastUpdated: FieldValue.serverTimestamp(),
      });
    } else {
      const existing = analyticsSnap.data();
      const dailyStats = existing.dailyStats || {};
      const todayStats = dailyStats[today] || { views: 0, reach: 0 };
      transaction.update(analyticsRef, {
        [`dailyStats.${today}`]: {
          views: (todayStats.views || 0) + 1,
          reach: (todayStats.reach || 0) + (isNewReach ? 1 : 0),
        },
        lastUpdated: FieldValue.serverTimestamp(),
      });
    }

    const docPath = `profile_analytics/${profileOwnerId}`;
    await incrementShardedCounter(docPath, 'totalViews', 1, transaction);
    if (isNewReach) {
      await incrementShardedCounter(docPath, 'totalReach', 1, transaction);
    }
    return true;
  });

  return { success: true, counted };
});

  // ---------------------------------------------------------------------
  // Post view analytics — server-authoritative, mirroring trackProfileView.
  //
  // `posts/{postId}/view_shards`, `/view_aggregate` and `/daily_stats` are not
  // writable by clients (the posts `{subcollection}` rule binds every child id
  // to the caller's uid), so a client `recordPostView` was always denied and
  // the author analytics panel could only ever read 0 views. Counting lives
  // here instead:
  //   * one view per (post, viewer) per day, claimed in a transaction;
  //   * the author's own views are never counted;
  //   * blocked viewers are not counted;
  //   * the total is written to the same `counter_shards` layout the client's
  //     CountersManager reads, so `getPostAnalytics` needs no change.
  const MAX_POST_VIEWS_PER_MINUTE = 240;

  exports.recordPostView = functions.https.onCall(callableOptions(), async (data, context) => {
    const viewerId = getUserIdFromContext(context);
    const { postId } = data || {};
    if (!postId || typeof postId !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'postId is required.');
    }

    await checkRateLimit(viewerId, 'recordPostView', MAX_POST_VIEWS_PER_MINUTE, 60000);

    const postRef = db.collection('posts').doc(postId);
    const postSnap = await postRef.get();
    if (!postSnap.exists) return { success: true, counted: false };

    const postData = postSnap.data();
    const authorId = postData.authorId;
    // Self-views are never counted.
    if (authorId && authorId === viewerId) return { success: true, counted: false };

    // A block is mutual and absolute: a blocked viewer's visit is not analytics.
    if (authorId) {
      const [blockedOutgoing, blockedIncoming] = await Promise.all([
        db.collection('blocks').where('blockerId', '==', viewerId).where('blockedId', '==', authorId).limit(1).get(),
        db.collection('blocks').where('blockerId', '==', authorId).where('blockedId', '==', viewerId).limit(1).get(),
      ]);
      if (!blockedOutgoing.empty || !blockedIncoming.empty) return { success: true, counted: false };
    }

    // A view of a post the viewer may not read is not analytics either: a
    // private/followers/friends/community/deleted post must not be inflated by
    // anyone who merely knows its id. Blocks were already checked above.
    try {
      await createPostAccess({ db }).assertVisible(
        { get: (ref) => ref.get() },
        postData,
        viewerId,
        { skipBlocks: true }
      );
    } catch (err) {
      if (err?.code === 'permission-denied' || err?.code === 'not-found') {
        return { success: true, counted: false };
      }
      throw err;
    }

    const today = new Date().toISOString().slice(0, 10);
    const viewerRef = postRef.collection('viewers').doc(viewerId);
    const dailyStatRef = postRef.collection('daily_stats').doc(today);

    const counted = await db.runTransaction(async (transaction) => {
      const viewerSnap = await transaction.get(viewerRef);
      // One view per viewer per day. The old check was `viewerSnap.exists`, so a
      // returning viewer was never counted again and `daily_stats` only ever
      // recorded the first visit.
      if (viewerSnap.exists && viewerSnap.data()?.lastViewedDate === today) return false;

      // All reads before all writes (see trackProfileView above): the daily-stat
      // read must precede the `viewerRef` set or the SDK throws and post views
      // are never counted.
      const dailySnap = await transaction.get(dailyStatRef);

      transaction.set(viewerRef, {
        userId: viewerId,
        lastViewedDate: today,
        viewedAt: FieldValue.serverTimestamp(),
      });

      if (!dailySnap.exists) {
        transaction.set(dailyStatRef, {
          date: today,
          views: 1,
          likes: 0,
          comments: 0,
          shares: 0,
          createdAt: FieldValue.serverTimestamp(),
        });
      } else {
        transaction.update(dailyStatRef, { views: FieldValue.increment(1) });
      }
      await incrementShardedCounter(`posts/${postId}`, 'views', 1, transaction);
      return true;
    });

    return { success: true, counted };
  });

  exports.getPostSeparatedAnalytics = functions.https.onCall(callableOptions(), async (data, context) => {
    const uid = getUserIdFromContext(context);
    const { postId } = data || {};
    if (!postId || typeof postId !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'postId is required.');
    }

    await checkRateLimit(uid, 'getPostSeparatedAnalytics', 60, 60000);

    const postSnap = await db.collection('posts').doc(postId).get();
    if (!postSnap.exists) {
      throw new functions.https.HttpsError('not-found', 'Post not found.');
    }
    const post = postSnap.data();

    const [campaignsSnap, earningsSnap] = await Promise.all([
      db.collection('ad_campaigns').where('sourcePostId', '==', postId).limit(20).get(),
      // Filter by the post itself. Reading the creator's latest 50 rows and
      // filtering client-side omitted this post's earnings once the creator had
      // 50 newer rows from other posts.
      db.collection('creator_earnings_ledger').where('postId', '==', postId).limit(100).get(),
    ]);

    const linkedCampaigns = campaignsSnap.docs
      .filter((d) => {
        const c = d.data();
        return c.advertiserId === uid || c.partnerCreatorId === uid || post.authorId === uid;
      })
      .map((d) => {
        const c = d.data();
        return {
          id: d.id,
          title: c.title,
          status: c.status,
          objective: c.objective,
          budgetCents: c.budgetCents || 0,
          spentCents: c.spentCents || 0,
          currency: c.currency || 'USD',
          metrics: c.metrics || { impressions: 0, reach: 0, clicks: 0, conversions: 0, spendCents: 0 },
        };
      });

    if (post.authorId !== uid && linkedCampaigns.length === 0) {
      throw new functions.https.HttpsError('permission-denied', 'Separated post analytics are restricted to the author or authorized campaign partner.');
    }

    const paidAggregate = linkedCampaigns.reduce(
      (acc, c) => {
        acc.impressions += Number(c.metrics?.impressions || 0);
        acc.reach += Number(c.metrics?.reach || 0);
        acc.clicks += Number(c.metrics?.clicks || 0);
        acc.conversions += Number(c.metrics?.conversions || 0);
        acc.spendCents += Number(c.spentCents || c.metrics?.spendCents || 0);
        return acc;
      },
      { impressions: 0, reach: 0, clicks: 0, conversions: 0, spendCents: 0 }
    );

    const postEarnings = earningsSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((e) => e.postId === postId);

    const { readPostCounterShards } = require('./postCounters');
    // Gift counts/values are sharded too (`sendGift` never writes the numeric
    // `stats` fields), so they must be read from the shards like every other
    // post counter instead of the seeded `stats.gifts`/`stats.giftValue` zero.
    const liveShards = await readPostCounterShards(postId, [
      'likes', 'comments', 'shares', 'saves', 'views', 'gifts', 'giftValue',
    ]).catch(() => ({}));
    const resolveMetric = (field) => {
      if (liveShards?.[field]?.found > 0) return liveShards[field].value;
      return typeof post.stats?.[field] === 'number' ? post.stats[field] : 0;
    };

    const giftCoins = resolveMetric('giftValue');
    const organicStats = {
      views: resolveMetric('views'),
      likes: resolveMetric('likes'),
      comments: resolveMetric('comments'),
      shares: resolveMetric('shares'),
      saves: resolveMetric('saves'),
      gifts: resolveMetric('gifts'),
      giftValueCoins: giftCoins,
    };

    return {
      success: true,
      postId,
      organic: organicStats,
      paid: {
        ...paidAggregate,
        ctr: paidAggregate.impressions > 0 ? Number(((paidAggregate.clicks / paidAggregate.impressions) * 100).toFixed(2)) : 0,
        cpcCents: paidAggregate.clicks > 0 ? Math.round(paidAggregate.spendCents / paidAggregate.clicks) : 0,
        cpmCents: paidAggregate.impressions > 0 ? Math.round((paidAggregate.spendCents / paidAggregate.impressions) * 1000) : 0,
        campaigns: linkedCampaigns,
        hasActiveBoost: Boolean(post.boostData?.isBoosted && (!post.boostData.boostExpiresAt || post.boostData.boostExpiresAt > Date.now())),
      },
      creatorAttribution: {
        giftValueCoins: giftCoins,
        ledgerEntries: postEarnings,
      },
    };
  });

  exports.getCreatorEarningsLedger = functions.https.onCall(callableOptions(), async (data, context) => {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'getCreatorEarningsLedger', 60, 60000);

    const limitCount = Math.min(Math.max(Number(data?.limit) || 50, 1), 100);
    const [ledgerSnap, giftsSnap, giftTotalSnap, cashTotalSnap, payoutTotalSnap, balanceSnap] = await Promise.all([
      db.collection('creator_earnings_ledger')
        .where('creatorId', '==', uid)
        .orderBy('createdAt', 'desc')
        .limit(limitCount)
        .get(),
      db.collection('gift_transactions')
        .where('receiverId', '==', uid)
        .orderBy('createdAt', 'desc')
        .limit(limitCount)
        .get(),
      // Totals must be aggregates, not the sum of the page above: a 50-row
      // sample rendered as "total earned" undercounts every established creator.
      db.collection('gift_transactions')
        .where('receiverId', '==', uid)
        .aggregate({ total: admin.firestore.AggregateField.sum('value') })
        .get(),
      db.collection('creator_earnings_ledger')
        .where('creatorId', '==', uid)
        .aggregate({ total: admin.firestore.AggregateField.sum('amountCents') })
        .get(),
      db.collection('creator_payouts')
        .where('creatorId', '==', uid)
        .where('status', '==', 'paid')
        .aggregate({ total: admin.firestore.AggregateField.sum('amountMinor') })
        .get(),
      db.collection('creator_balances').doc(uid).get(),
    ]);

    const entries = ledgerSnap.docs.map((d) => {
      const row = d.data();
      return {
        id: d.id,
        ...row,
        amountMinor: Number(row.amountMinor ?? row.amountCents ?? 0),
        amountCents: Number(row.amountMinor ?? row.amountCents ?? 0),
        createdAt: row.createdAt?.toDate ? row.createdAt.toDate().toISOString() : null,
      };
    });

    const giftEntries = giftsSnap.docs.map((d) => {
      const g = d.data();
      return {
        id: `gift_${d.id}`,
        sourceType: 'gift',
        postId: g.postId || null,
        coinsEquivalent: Number(g.value || 0),
        amountMinor: Number(g.creatorEarningsMinor || 0),
        amountCents: Number(g.creatorEarningsMinor || 0),
        currency: g.currency || 'USD',
        status: g.financialStatus || 'settled',
        createdAt: g.createdAt?.toDate ? g.createdAt.toDate().toISOString() : null,
      };
    });

    const totalGiftCoins = Number(giftTotalSnap.data()?.total) || 0;
    const totalCashCents = Number(cashTotalSnap.data()?.total) || 0;
    const totalPaidCents = Number(payoutTotalSnap.data()?.total) || 0;
    const balance = balanceSnap.exists ? balanceSnap.data() : {};

    return {
      success: true,
      summary: {
        totalGiftCoins,
        totalCashCents,
        totalPaidCents,
        pendingMinor: Math.max(0, Number(balance.pendingMinor) || 0),
        availableMinor: Math.max(0, Number(balance.availableMinor) || 0),
        heldMinor: Math.max(0, Number(balance.heldMinor) || 0),
        lifetimeEarnedMinor: Math.max(0, Number(balance.lifetimeEarnedMinor) || 0),
        currency: balance.currency || 'USD',
      },
      entries: [...entries, ...giftEntries].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, limitCount),
    };
  });
