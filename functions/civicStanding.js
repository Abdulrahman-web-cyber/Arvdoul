'use strict';

// Server-only derivation of the civic standing dimensions shown on the
// passport, reputation screen and profile cards. These fields are in the
// server-authoritative denylist, so a client can never mint them; before this
// module existed nothing wrote `reputation`/`influence`/`contribution` at all,
// so every surface reported "unavailable" forever.
//
// The inputs are real aggregates: level/XP from `awardXp`, active days from
// `recordActiveDay`, and the bounded metrics from `computeUserMetrics`. A
// missing metric is treated as zero for that dimension only; the level and
// active-day terms still produce a real, earned score.

const { getReputationBand, getInfluenceBand, getContributionBand } = require('./levelConfig.cjs');

const clamp = (value) => Math.max(0, Math.min(100, Math.round(value)));

function number(...values) {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function computeCivicStanding(userData = {}, metrics = {}) {
  const level = Math.max(1, number(userData.level));
  const activeDays = Math.max(0, number(userData.activeDaysCount, userData.activeDays));
  const achievements = Math.max(0, number(userData.achievementsCount));
  const followers = Math.max(0, number(userData.followerCount));
  const likes = Math.max(0, number(metrics.likesCount, userData.likesCount));
  const comments = Math.max(0, number(metrics.commentsCount, userData.commentsCount));
  const posts = Math.max(0, number(metrics.postsCount, userData.postCount));
  const stories = Math.max(0, number(metrics.storiesCount, userData.storiesCount));
  const pollVotes = Math.max(0, number(metrics.pollVotesCount, userData.pollVotesCount));
  const giftsSent = Math.max(0, number(metrics.giftsSentCount, userData.giftsSentCount));
  const hostedLive = metrics.hostedLive === true || userData.hostedLive === true;
  const verified = userData.isVerified === true || userData.verified === true;
  const strikes = Math.max(0, number(userData.moderationStrikes, userData.strikes));

  const reputation = clamp(
    Math.min(40, Math.max(0, level - 1) * 2) +
    Math.min(20, activeDays * 0.5) +
    Math.min(15, achievements * 3) +
    Math.min(10, followers * 0.1) +
    Math.min(10, likes * 0.05) +
    (verified ? 5 : 0) -
    Math.min(30, strikes * 10)
  );

  const influence = clamp(
    Math.min(40, followers * 0.5) +
    Math.min(20, likes * 0.1) +
    Math.min(15, comments * 0.2) +
    (hostedLive ? 5 : 0) +
    Math.min(20, Math.max(0, level - 1) * 1)
  );

  const contribution = clamp(
    Math.min(30, posts * 1) +
    Math.min(20, comments * 0.5) +
    Math.min(15, pollVotes * 1) +
    Math.min(10, giftsSent * 0.5) +
    Math.min(10, stories * 0.5) +
    Math.min(10, activeDays * 0.25) +
    Math.min(5, Math.max(0, level - 1) * 0.5)
  );

  return {
    reputation,
    reputationScore: reputation,
    reputationTier: getReputationBand(reputation).label,
    influence,
    influenceScore: influence,
    contribution,
    contributionScore: contribution,
  };
}

module.exports = { computeCivicStanding };
