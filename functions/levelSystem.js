/**
 * functions/levelSystem.js - ARVDOUL LEVEL SYSTEM (server-authoritative)
 *
 * Server-side XP awarding so XP cannot be farmed by editing client code.
 * The client levelSystemService calls this callable and has no local fallback:
 * if it is unreachable the award is refused rather than applied client-side.
 *
 * The curve, reward tables, XP rules and gating thresholds are NOT defined
 * here: they are required from ./levelConfig.cjs, a byte-identical copy of the
 * canonical src/shared/levelConfig.cjs that the client imports. Firebase only
 * uploads the functions/ directory, so scripts/sync-shared-config.mjs (wired to
 * `npm run sync:shared` and the `predeploy` hook) keeps the copy in step, and
 * src/__tests__/sharedConfigSync.test.js fails CI if they ever diverge.
 *
 * Atomic transaction: XP +=, level recompute, coin reward into coin_transactions
 * + supply counter, idempotency by action+source+date, per-action daily caps.
 */

const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { checkRateLimit } = require('./rateLimit');
const { awardXp, awardXpSafe } = require('./xpAward');
const { computeUserMetrics } = require('./userMetrics');
const {
  LEVELS,
  XP_RULES,
  LEVEL_GATES,
  ACHIEVEMENTS_CATALOG,
  TITLES_CATALOG,
  ROYAL_ELIGIBILITY,
  getLevelInfo: computeLevelInfo,
  getLevelUpReward,
  getRoyalEligibility,
  getCreatorCapabilities,
} = require('./levelConfig.cjs');

const db = admin.firestore();

// XP actions whose credit belongs to a *different* user than the caller. The
// client cannot name an arbitrary beneficiary: the server proves the real
// relationship (a like edge, a follow edge) and credits the recipient. Before
// this, the callable credited `context.auth.uid` unconditionally, so
// `like_received`/`follow_received`/`gift_received` all paid the *actor* — the
// exact opposite of the action's name.
const RECIPIENT_XP_ACTIONS = new Set(['like_received', 'follow_received', 'gift_received']);

/**
 * Resolve the real beneficiary of a received-XP action, verified against the
 * edge that the action created. Returns `{ uid, source }` (source is the
 * idempotency key so a repeat cannot re-pay) or `null` when the relationship
 * does not exist (fail closed — no award).
 */
async function resolveRecipientXp(action, actorUid, source, hintUserId) {
  if (action === 'like_received') {
    // `source` is the liked post; the caller's own like edge must exist.
    if (!source) return null;
    let targetId = source;
    let postSnap = await db.doc(`posts/${targetId}`).get();
    if (!postSnap.exists) {
      const migSnap = await db.doc(`video_migration_map/${source}`).get().catch(() => null);
      if (migSnap?.exists && migSnap.data()?.postId) {
        targetId = migSnap.data().postId;
        postSnap = await db.doc(`posts/${targetId}`).get();
      }
    }
    if (!postSnap.exists) return null;
    const authorId = postSnap.data().authorId || postSnap.data().userId;
    if (!authorId || authorId === actorUid) return null;
    const likeSnap = await db.doc(`posts/${targetId}/likes/${actorUid}`).get();
    if (!likeSnap.exists) return null;
    return { uid: authorId, source: `${targetId}_${actorUid}` };
  }
  if (action === 'follow_received') {
    // `source` is the follower, `hintUserId` the followed user. The edge is
    // verified, so this works from either session (the follower's follow, or
    // the owner's acceptance of a request) and cannot be forged.
    const follower = source;
    const following = hintUserId;
    if (!follower || !following || follower === following) return null;
    const edge = await db.doc(`follows/${follower}_${following}`).get();
    if (!edge.exists) return null;
    return { uid: following, source: `${follower}_${following}` };
  }
  // gift_received is credited by `sendGift`, which holds the gift transaction
  // id; a bare client call cannot prove a gift happened.
  return null;
}

exports.awardExperience = functions
  .runWith({ memory: '256MB', timeoutSeconds: 60 })
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'Sign in required');
    }
    const uid = context.auth.uid;
    await checkRateLimit(uid, 'awardExperience', 60, 60000);

    const action = data && data.action;
    const count = Number((data && data.count) || 1);
    const source = data && data.source ? String(data.source).slice(0, 120) : null;
    const hintUserId = data && data.userId ? String(data.userId).slice(0, 128) : null;

    const rule = XP_RULES[action];
    if (!rule) {
      throw new functions.https.HttpsError('invalid-argument', `Unknown XP action: ${action}`);
    }
    if (!Number.isFinite(count) || count < 1 || count > 100) {
      throw new functions.https.HttpsError('invalid-argument', 'count must be 1-100');
    }

    try {
      if (RECIPIENT_XP_ACTIONS.has(action)) {
        const resolved = await resolveRecipientXp(action, uid, source, hintUserId);
        if (!resolved) {
          // No verified relationship means no award; this is a no-op, not an
          // error the caller must handle.
          return { success: true, xpAwarded: 0, leveledUp: false, noRecipient: true };
        }
        return await awardXp(resolved.uid, action, { count, source: resolved.source });
      }

      // Self-credit actions must not name a different beneficiary.
      if (hintUserId && hintUserId !== uid) {
        throw new functions.https.HttpsError(
          'permission-denied',
          `Cannot award "${action}" XP to another user`
        );
      }
      return await awardXp(uid, action, { count, source });
    } catch (err) {
      if (err instanceof functions.https.HttpsError) throw err;
      functions.logger.error('awardExperience failed', { uid, action, error: err.message });
      throw new functions.https.HttpsError('internal', 'Could not award XP');
    }
  });

exports.recordActiveDay = functions
  .runWith({ memory: '256MB', timeoutSeconds: 60 })
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'Sign in required');
    }
    const uid = context.auth.uid;
    await checkRateLimit(uid, 'recordActiveDay', 30, 60000);

    const today = new Date().toISOString().slice(0, 10);
    const yesterdayDate = new Date(Date.now() - 86400000);
    const yesterday = yesterdayDate.toISOString().slice(0, 10);

    const userRef = db.doc(`users/${uid}`);
    const privateRef = db.doc(`users_private/${uid}`);
    const ledgerRef = db.doc(`active_days_ledger/${uid}_${today}`);

    try {
      let result = null;
      let needsDailyLoginXp = false;
      let needsStreakMilestoneXp = false;
      await db.runTransaction(async (tx) => {
        const [userSnap, privateSnap] = await Promise.all([
          tx.get(userRef),
          tx.get(privateRef),
        ]);
        const userData = userSnap.exists ? (userSnap.data() || {}) : {};
        const privateData = privateSnap.exists ? (privateSnap.data() || {}) : {};
        const lastActiveDay = userData.lastActiveDay || null;
        const currentXp = Number(userData.experience ?? userData.xp) || 0;
        const computedLvl = computeLevelInfo(currentXp).level;
        const storedLvl = Number(userData.level);
        const currentLevel = Math.max(Number.isFinite(storedLvl) ? storedLvl : 0, computedLvl);
        const recentAwards = privateData.xpAwards || userData.xpAwards || {};
        const dailyAwardedToday = recentAwards[`daily_login:${today}`] === today;

        if (lastActiveDay === today) {
          const activeStreak = Number(userData.activeStreak) || 1;
          needsDailyLoginXp = !dailyAwardedToday;
          needsStreakMilestoneXp = activeStreak > 0 && activeStreak % 7 === 0 && recentAwards[`streak_milestone:${activeStreak}_${today}`] !== today;
          result = {
            success: true,
            activeStreak,
            activeDaysCount: Number(userData.activeDaysCount) || 1,
            alreadyRecordedToday: true,
            lastActiveDay: today,
            experience: currentXp,
            newLevel: currentLevel,
            xpAwarded: 0,
            leveledUp: false,
            coinReward: 0,
          };
          return;
        }

        let newStreak = 1;
        if (lastActiveDay === yesterday) {
          newStreak = (Number(userData.activeStreak) || 0) + 1;
        } else {
          newStreak = 1;
        }

        const newDaysCount = (Number(userData.activeDaysCount) || 0) + 1;

        tx.set(ledgerRef, {
          uid,
          userId: uid,
          date: today,
          streak: newStreak,
          totalDays: newDaysCount,
          status: 'verified',
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });

        const baseProgression = {};
        if (userData.experience === undefined && userData.xp === undefined) {
          baseProgression.experience = 0;
        }
        if (userData.level === undefined) {
          baseProgression.level = 1;
        }

        tx.set(userRef, {
          ...(userSnap.exists ? {} : { uid }),
          ...baseProgression,
          lastActiveDay: today,
          activeStreak: newStreak,
          activeDaysCount: newDaysCount,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });

        // Live presence is scope-gated in its own document (N321); the
        // world-readable users/{uid} doc must not carry isOnline/lastActive.
        tx.set(admin.firestore().doc(`user_presence/${uid}`), {
          isOnline: true,
          lastActive: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });

        needsDailyLoginXp = !dailyAwardedToday;
        needsStreakMilestoneXp = newStreak > 0 && newStreak % 7 === 0;
        result = {
          success: true,
          activeStreak: newStreak,
          activeDaysCount: newDaysCount,
          alreadyRecordedToday: false,
          lastActiveDay: today,
          experience: currentXp,
          newLevel: currentLevel,
          xpAwarded: 0,
          leveledUp: false,
          coinReward: 0,
        };
      });

      // The first active day counts as the daily login and grants its XP. The
      // award is keyed on the date + idempotency_ledger, so retrying after an
      // earlier transient failure works safely without ever double-paying.
      if (result && (needsDailyLoginXp || needsStreakMilestoneXp)) {
        const dailyAward = needsDailyLoginXp
          ? await awardXpSafe(uid, 'daily_login', { source: today })
          : null;
        const streakAward = needsStreakMilestoneXp
          ? await awardXpSafe(uid, 'streak_milestone', { source: `${result.activeStreak}_${today}` })
          : null;
        const totalXpAwarded = (dailyAward?.xpAwarded || 0) + (streakAward?.xpAwarded || 0);
        const finalAward = streakAward?.experience != null ? streakAward : dailyAward;
        result.xpAwarded = totalXpAwarded;
        result.leveledUp = Boolean(dailyAward?.leveledUp || streakAward?.leveledUp);
        if (finalAward?.newLevel != null) result.newLevel = finalAward.newLevel;
        if (finalAward?.experience != null) result.experience = finalAward.experience;
        if (finalAward?.standing) result.standing = finalAward.standing;
        result.coinReward = (dailyAward?.coinReward || 0) + (streakAward?.coinReward || 0);

        if (!result.alreadyRecordedToday && (result.activeDaysCount === 1 || (result.activeStreak > 0 && result.activeStreak % 7 === 0))) {
          await evaluateAchievementsForUser(uid).catch((e) =>
            functions.logger.warn('active-day achievement evaluation failed', { uid, error: e.message })
          );
        }
      }

      return result;
    } catch (err) {
      if (err instanceof functions.https.HttpsError) throw err;
      functions.logger.error('recordActiveDay failed', { uid, error: err.message });
      throw new functions.https.HttpsError('internal', 'Could not record active day');
    }
  });

async function evaluateAchievementsForUser(uid) {
  if (!uid) return { success: false, newlyEarnedCount: 0, newlyEarned: [], totalCount: 0 };
  const userRef = db.doc(`users/${uid}`);
  const achievementsCol = db.collection(`achievements/${uid}/items`);

  const [userSnap, existingSnaps] = await Promise.all([
    userRef.get(),
    achievementsCol.get(),
  ]);

  if (!userSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'User not found');
  }

  const userData = userSnap.data() || {};
  const existingIds = new Set(existingSnaps.docs.map((d) => d.id));

  // The catalog criteria read metric fields (`commentsCount`,
  // `pollVotesCount`, `profilesVisitedCount`, `giftsSentCount`,
  // `hostedLive`, …) that no writer populates on `users/{uid}`, so without
  // this the evaluator always saw 0 and those achievements were
  // unearnable (N432). Compute the real values and overlay them on the
  // stored doc; a metric that cannot be resolved stays absent (unmet).
  const computed = await computeUserMetrics(uid);
  const expInfo = computeLevelInfo(Number(userData.experience) || 0);
  // An absent stored level is 0, never a fabricated 1: the level implied by
  // the XP curve is the real value and wins the max.
  const storedLevel = Number(userData.level);
  const effectiveLevel = Math.max(Number.isFinite(storedLevel) ? storedLevel : 0, expInfo.level);
  const stats = { ...userData, ...computed, level: effectiveLevel };

  const newlyEarned = [];
  const batch = db.batch();

  for (const ach of ACHIEVEMENTS_CATALOG) {
    if (existingIds.has(ach.id)) continue;

    let eligible = true;
    const c = ach.criteria;

    if (c.minLevel && (stats.level || 1) < c.minLevel) eligible = false;
    if (c.minStreak && (stats.activeStreak || 0) < c.minStreak) eligible = false;
    if (c.minPosts && (stats.postsCount || stats.postCount || 0) < c.minPosts) eligible = false;
    if (c.minLikes && (stats.likesCount || 0) < c.minLikes) eligible = false;
    if (c.minStories && (stats.storiesCount || 0) < c.minStories) eligible = false;
    if (c.minVibeReactions && (stats.vibeReactionsCount || 0) < c.minVibeReactions) eligible = false;
    if (c.minVibeReplies && (stats.vibeRepliesCount || 0) < c.minVibeReplies) eligible = false;
    if (c.minVibeGiftsSent && (stats.vibeGiftsSentCount || 0) < c.minVibeGiftsSent) eligible = false;
    if (c.minVibeViews && (stats.vibeViewsMax || 0) < c.minVibeViews) eligible = false;
    if (c.isCreator && !stats.isCreator) eligible = false;
    if (c.hostedLive && !stats.hostedLive) eligible = false;
    if (c.pollVotes && (stats.pollVotesCount || 0) < c.pollVotes) eligible = false;
    if (c.commentsCount && (stats.commentsCount || 0) < c.commentsCount) eligible = false;
    if (c.profilesVisited && (stats.profilesVisitedCount || 0) < c.profilesVisited) eligible = false;
    if (c.friendsCount && (stats.friendsCount || stats.mutualConnectionsCount || 0) < c.friendsCount) eligible = false;
    if (c.giftsSent && (stats.giftsSentCount || 0) < c.giftsSent) eligible = false;
    if (c.lifetimeCoinsEarned && (stats.lifetimeCoinsEarned || stats.totalEarned || 0) < c.lifetimeCoinsEarned) eligible = false;
    if (c.hasPassport && !stats.hasPassport && !stats.passportCreated) eligible = false;
    if (
      c.isRoyal &&
      !stats.isRoyal &&
      !['duke', 'king'].includes(String(stats.activeTitle?.id || '').toLowerCase()) &&
      stats.primaryTitle !== 'Duke' &&
      stats.primaryTitle !== 'King / Queen'
    ) {
      eligible = false;
    }
    if (c.isPioneer && !stats.isPioneer) eligible = false;

    if (eligible) {
      const itemRef = achievementsCol.doc(ach.id);
      batch.set(itemRef, {
        id: ach.id,
        category: ach.category,
        title: ach.title,
        description: ach.description,
        icon: ach.icon,
        points: ach.points,
        rarity: ach.rarity,
        criteriaVersion: ach.criteriaVersion,
        earnedAt: admin.firestore.FieldValue.serverTimestamp(),
        source: 'system_evaluation',
      });
      newlyEarned.push(ach);
    }
  }

  // Persist the resolved metrics so the client can read a real aggregate
  // instead of summing a bounded sample of recent posts. Server-write only:
  // `metrics` is in SERVER_AUTHORITATIVE_FIELDS.
  const persistableMetrics = {};
  for (const [key, value] of Object.entries(computed)) {
    if (typeof value === 'number' && Number.isFinite(value)) persistableMetrics[key] = value;
    else if (typeof value === 'boolean') persistableMetrics[key] = value;
  }
  if (Object.keys(persistableMetrics).length > 0) {
    batch.set(userRef, {
      metrics: persistableMetrics,
      metricsUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
  }

  const { computeCivicStanding } = require('./civicStanding');
  const standing = computeCivicStanding(stats, computed);
  batch.set(userRef, {
    ...standing,
    standingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
  }, { merge: true });

  const needsLevelHeal = expInfo.level > (Number(userData.level) || 0) ||
    (userData.experience !== undefined && userData.experienceToNextLevel === undefined);
  if (needsLevelHeal) {
    batch.set(userRef, {
      level: effectiveLevel,
      experienceToNextLevel: expInfo.nextLevelXp === null ? null : Math.max(0, expInfo.nextLevelXp - (Number(userData.experience) || 0)),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
  }

  if (newlyEarned.length > 0) {
    batch.set(userRef, {
      achievementsCount: admin.firestore.FieldValue.increment(newlyEarned.length),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
  }

  if (newlyEarned.length > 0 || Object.keys(persistableMetrics).length > 0 || needsLevelHeal || Object.keys(standing).length > 0) {
    await batch.commit();
  }

  if (newlyEarned.length > 0) {
    try {
      const { writeNotification } = require('./notificationWriter');
      const first = newlyEarned[0];
      await writeNotification(uid, {
        type: 'achievement_unlocked',
        title: newlyEarned.length === 1
          ? `Achievement Unlocked: ${first.title}`
          : `${newlyEarned.length} New Achievements Unlocked!`,
        message: newlyEarned.length === 1
          ? first.description || `You earned +${first.points || 0} pts.`
          : `Unlocked ${newlyEarned.map((a) => a.title).slice(0, 3).join(', ')}.`,
        metadata: {
          achievementIds: newlyEarned.map((a) => a.id),
          count: newlyEarned.length,
          actionUrl: '/achievements',
        },
      });
    } catch (notifErr) {
      functions.logger.warn('achievement notification failed', { uid, error: notifErr.message });
    }
  }

  return {
    success: true,
    newlyEarnedCount: newlyEarned.length,
    newlyEarned: newlyEarned.map((a) => ({ id: a.id, title: a.title, icon: a.icon, points: a.points })),
    totalCount: existingIds.size + newlyEarned.length,
  };
}

/**
 * Server-authoritative achievement evaluation.
 * Validates user stats against ACHIEVEMENTS_CATALOG criteria and grants new achievements idempotently.
 */
exports.evaluateAchievements = functions
  .runWith({ memory: '256MB', timeoutSeconds: 60 })
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'Sign in required');
    }
    const uid = context.auth.uid;
    await checkRateLimit(uid, 'evaluateAchievements', 20, 60000);

    try {
      return await evaluateAchievementsForUser(uid);
    } catch (err) {
      if (err instanceof functions.https.HttpsError) throw err;
      functions.logger.error('evaluateAchievements failed', { uid, error: err.message });
      throw new functions.https.HttpsError('internal', 'Could not evaluate achievements');
    }
  });

exports.evaluateAchievementsForUser = evaluateAchievementsForUser;

/**
 * Claim an eligible title with provenance.
 * Verifies multidimensional criteria — Zero Pay-To-Legitimacy.
 */
exports.claimTitle = functions
  .runWith({ memory: '256MB', timeoutSeconds: 60 })
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'Sign in required');
    }
    const uid = context.auth.uid;
    const titleId = data && data.titleId;
    if (!titleId || typeof titleId !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'Valid titleId required');
    }

    const titleDef = TITLES_CATALOG[titleId];
    if (!titleDef) {
      throw new functions.https.HttpsError('not-found', `Unknown title: ${titleId}`);
    }

    await checkRateLimit(uid, 'claimTitle', 20, 60000);

    const userRef = db.doc(`users/${uid}`);
    const userSnap = await userRef.get();
    if (!userSnap.exists) {
      throw new functions.https.HttpsError('not-found', 'User not found');
    }
    const rawUserData = userSnap.data() || {};
    const needComputedMetrics =
      ((titleId === 'duke' || titleId === 'king') && rawUserData.achievementsCount == null) ||
      (titleDef.criteria?.minCreations && rawUserData.creationsCount == null && rawUserData.postsCount == null && rawUserData.postCount == null);
    const computedMetrics = needComputedMetrics ? await computeUserMetrics(uid).catch(() => ({})) : {};
    const userData = { ...computedMetrics, ...rawUserData };

    // Multidimensional verification
    let eligible = false;
    let missingReasons = [];

    if (titleId === 'duke' || titleId === 'king') {
      const evalRes = getRoyalEligibility(titleId, userData);
      eligible = evalRes.eligible;
      missingReasons = evalRes.missing;
    } else {
      const c = titleDef.criteria || {};
      // Absent standing is 0, never a fabricated Level 1: the previous `|| 1`
      // floor could grant a minLevel-gated title to a user whose level field
      // was missing. The level gate lives on the title (`titleDef.minLevel`);
      // criteria may also declare one — check both, plus minCreations.
      const expLevel = userData.experience != null ? computeLevelInfo(Number(userData.experience) || 0).level : 0;
      const userLevel = Math.max(Number(userData.level) || 0, expLevel);
      const activeDays = Number(userData.activeDaysCount) || 0;
      const contribution = Number(userData.contributionScore || userData.contribution) || 0;
      const reputation = Number(userData.reputationScore || userData.reputation) || 0;
      const influence = Number(userData.influenceScore || userData.influence) || 0;
      const creations = Number(userData.creationsCount ?? userData.creations ?? userData.postsCount ?? userData.postCount) || 0;

      const minLevel = c.minLevel ?? titleDef.minLevel;
      if (minLevel && userLevel < minLevel) missingReasons.push(`Requires Level ${minLevel}`);
      if (c.minCreations && creations < c.minCreations) missingReasons.push(`Requires ${c.minCreations} Creations`);
      if (c.minActiveDays && activeDays < c.minActiveDays) missingReasons.push(`Requires ${c.minActiveDays} Active Days`);
      if (c.minContribution && contribution < c.minContribution) missingReasons.push(`Requires ${c.minContribution} Contribution`);
      if (c.minReputation && reputation < c.minReputation) missingReasons.push(`Requires ${c.minReputation} Reputation`);
      if (c.minInfluence && influence < c.minInfluence) missingReasons.push(`Requires ${c.minInfluence} Influence`);
      if (c.isCreator && !userData.isCreator) missingReasons.push('Requires Creator status');
      if (c.isFounder && !userData.isFounder) missingReasons.push('Requires Founder status');
      if (c.isPioneer && !userData.isPioneer) missingReasons.push('Requires Pioneer status');

      eligible = missingReasons.length === 0;
    }

    if (!eligible) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        `Not eligible for title ${titleDef.name}: ${missingReasons.join(', ')}`
      );
    }

    const titleRef = db.doc(`titles/${uid}/items/${titleId}`);
    await titleRef.set({
      titleId,
      domain: titleDef.domain,
      name: titleDef.name,
      icon: titleDef.icon,
      description: titleDef.description,
      criteriaVersion: 1,
      grantedAt: admin.firestore.FieldValue.serverTimestamp(),
      source: 'system_provenance',
      status: 'active',
    }, { merge: true });

    try {
      const { writeNotification } = require('./notificationWriter');
      await writeNotification(uid, {
        type: 'badge_earned',
        title: `Title Claimed: ${titleDef.name}`,
        message: `You unlocked the "${titleDef.name}" title in ${titleDef.domain}.`,
        metadata: {
          titleId,
          domain: titleDef.domain,
          actionUrl: '/titles',
        },
      });
    } catch (notifErr) {
      functions.logger.warn('title claim notification failed', { uid, titleId, error: notifErr.message });
    }

    return {
      success: true,
      title: {
        id: titleId,
        name: titleDef.name,
        domain: titleDef.domain,
        icon: titleDef.icon,
      },
    };
  });

/**
 * Set the user's active primary title displayed across profiles.
 * Verifies that the user actually owns the title.
 */
exports.setActiveTitle = functions
  .runWith({ memory: '256MB', timeoutSeconds: 60 })
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'Sign in required');
    }
    const uid = context.auth.uid;
    const titleId = data && data.titleId;

    await checkRateLimit(uid, 'setActiveTitle', 30, 60000);

    const userRef = db.doc(`users/${uid}`);

    // If clearing title
    if (!titleId) {
      await userRef.set({
        primaryTitle: null,
        activeTitle: null,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
      return { success: true, activeTitle: null };
    }

    // Default 'resident' is always held by any citizen
    let titleData = null;
    if (titleId === 'resident') {
      titleData = TITLES_CATALOG.resident;
    } else {
      const titleSnap = await db.doc(`titles/${uid}/items/${titleId}`).get();
      if (!titleSnap.exists) {
        throw new functions.https.HttpsError('failed-precondition', 'You have not unlocked this title');
      }
      titleData = titleSnap.data();
    }

    const activeTitle = {
      id: titleId,
      name: titleData.name,
      icon: titleData.icon,
      domain: titleData.domain,
    };

    await userRef.set({
      primaryTitle: titleData.name,
      activeTitle,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });

    return {
      success: true,
      activeTitle,
    };
  });

/**
 * Server-authoritative Creator Onboarding & Application.
 * Evaluates minimum eligibility gate before granting creator tier.
 */
exports.applyForCreator = functions
  .runWith({ memory: '256MB', timeoutSeconds: 60 })
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'Sign in required');
    }
    const uid = context.auth.uid;
    await checkRateLimit(uid, 'applyForCreator', 10, 60000);

    const category = String(data?.category || 'General').slice(0, 50);
    const bio = String(data?.bio || '').slice(0, 300);
    const links = Array.isArray(data?.links) ? data.links.slice(0, 5) : [];

    const userRef = db.doc(`users/${uid}`);
    const userSnap = await userRef.get();
    if (!userSnap.exists) {
      throw new functions.https.HttpsError('not-found', 'User not found');
    }

    const userData = userSnap.data() || {};
    // Absent level is 0 (unknown), never a fabricated Level 1.
    const expLevel = userData.experience != null ? computeLevelInfo(Number(userData.experience) || 0).level : 0;
    const userLevel = Math.max(Number(userData.level) || 0, expLevel);

    // Minimum gate: level >= LEVEL_GATES.creatorProfile (Level 5)
    if (userLevel < LEVEL_GATES.creatorProfile) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        `Creator status requires Level ${LEVEL_GATES.creatorProfile} (Current: Level ${userLevel})`
      );
    }

    if (userData.policyStanding && userData.policyStanding !== 'good') {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Your account must be in good policy standing to apply for Creator status.'
      );
    }

    const creatorProfileRef = db.doc(`creator_profiles/${uid}`);
    const now = admin.firestore.FieldValue.serverTimestamp();

    await creatorProfileRef.set({
      uid,
      userId: uid,
      category,
      bio,
      links,
      tier: 'creator',
      status: 'approved',
      monetizationEligible: true,
      appliedAt: now,
      approvedAt: now,
      updatedAt: now,
    }, { merge: true });

    await userRef.set({
      isCreator: true,
      creatorTier: 'creator',
      creatorCategory: category,
      monetizationEligible: true,
      updatedAt: now,
    }, { merge: true });

    await evaluateAchievementsForUser(uid).catch((e) =>
      functions.logger.warn('creator achievement evaluation failed', { uid, error: e.message })
    );

    return {
      success: true,
      status: 'approved',
      tier: 'creator',
      category,
    };
  });

