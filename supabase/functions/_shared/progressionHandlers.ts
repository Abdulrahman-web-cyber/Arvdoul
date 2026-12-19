// supabase/functions/_shared/progressionHandlers.ts
//
// Server-authoritative Progression, XP, Levels, Active Days, Achievements,
// Titles, Creator Onboarding, and Profile View Analytics running on Supabase
// Edge Functions (Firebase Spark compatible — zero Cloud Functions).
//
// Single-source-of-truth parity with:
//   - src/shared/levelConfig.cjs (curve, XP_RULES, LEVEL_GATES, catalogs)
//   - functions/xpAward.js (daily caps, idempotency, atomic progression)
//   - functions/civicStanding.js (reputation, influence, contribution)
//   - functions/levelSystem.js (recordActiveDay, achievements, titles, creator)
//   - functions/analytics.js (trackProfileView + counter_shards layout)

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  FIREBASE_SCOPES,
  encodeFirestoreFields,
  firestoreBatchGetDocs,
  firestoreCommitWrites,
  firestoreDocBaseUrl,
  firestoreGetDoc,
  firestorePatchDoc,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  getGoogleAccessToken,
  isFirestoreConflictError,
} from './firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification } from './notificationPipeline.ts';
import {
  GatewayHttpError,
  checkBlockedPairServer,
  enforceRateLimit,
  type AuthenticatedCaller,
} from './supabaseClient.ts';

const MAX_CAS_RETRIES = 3;
const COUNTER_SHARDS_COLLECTION = 'counter_shards';
const COUNTER_SHARDS = 10;

export const LEVEL_GATES = Object.freeze({
  publicFollowers: 1,
  creatorProfile: 5,
  liveStreaming: 1,
  withdrawals: 1,
  civicVanguard: 1,
  verifiedPriority: 15,
  diplomaticEnvoy: 1,
  sovereign: 1,
});

export const LEVELS = Array.from({ length: 100 }, (_, i) => {
  const level = i + 1;
  return { level, xpRequired: 50 * level * (level - 1), coinReward: 0 };
});

export const RANK_TITLES = [
  { minLevel: 1, title: 'Arrival' },
  { minLevel: 5, title: 'Resident' },
  { minLevel: 10, title: 'Established' },
  { minLevel: 20, title: 'Builder' },
  { minLevel: 30, title: 'Rising' },
  { minLevel: 40, title: 'Advanced' },
  { minLevel: 50, title: 'Elite' },
  { minLevel: 60, title: 'Vanguard' },
  { minLevel: 70, title: 'Sovereign' },
  { minLevel: 80, title: 'Apex' },
  { minLevel: 90, title: 'Legendary' },
  { minLevel: 100, title: 'Ascendant' },
];

export const REPUTATION_BANDS = [
  { minScore: 90, label: 'Exceptional' },
  { minScore: 75, label: 'Highly Trusted' },
  { minScore: 60, label: 'Trusted' },
  { minScore: 40, label: 'Established' },
  { minScore: 20, label: 'Developing' },
  { minScore: 0, label: 'Unestablished' },
];

// Byte-for-byte parity with src/shared/levelConfig.cjs XP_RULES
export const XP_RULES: Readonly<Record<string, { xp: number; dailyCap: number }>> = Object.freeze({
  post_created: { xp: 10, dailyCap: 100 },
  story_created: { xp: 15, dailyCap: 45 },
  audio_track_created: { xp: 25, dailyCap: 50 },
  comment_created: { xp: 5, dailyCap: 50 },
  answer_created: { xp: 10, dailyCap: 50 },
  answer_accepted: { xp: 25, dailyCap: 50 },
  like_received: { xp: 1, dailyCap: 50 },
  follow_received: { xp: 15, dailyCap: 150 },
  daily_login: { xp: 20, dailyCap: 20 },
  gift_received: { xp: 2, dailyCap: 100 },
  gift_sent: { xp: 10, dailyCap: 100 },
  post_shared: { xp: 5, dailyCap: 25 },
  story_viewed: { xp: 1, dailyCap: 20 },
  vibe_reaction_sent: { xp: 2, dailyCap: 20 },
  vibe_reply_sent: { xp: 4, dailyCap: 24 },
  vibe_shared: { xp: 3, dailyCap: 15 },
  vibe_milestone_reached: { xp: 25, dailyCap: 50 },
  civic_vote_cast: { xp: 15, dailyCap: 30 },
  streak_milestone: { xp: 50, dailyCap: 50 },
  live_minute: { xp: 1, dailyCap: 60 },
  video_watched: { xp: 1, dailyCap: 50 },
  event_rsvp: { xp: 10, dailyCap: 30 },
  community_channel_contribution: { xp: 5, dailyCap: 25 },
});

const RECIPIENT_XP_ACTIONS = new Set(['like_received', 'follow_received', 'gift_received']);

export const ROYAL_ELIGIBILITY: Readonly<Record<string, {
  minLevel: number;
  minActiveDays: number;
  minReputation: number;
  minContribution: number;
  minInfluence: number;
  minAchievements: number;
  requiresGoodStanding: boolean;
}>> = Object.freeze({
  duke: Object.freeze({
    minLevel: 70,
    minActiveDays: 180,
    minReputation: 85,
    minContribution: 80,
    minInfluence: 70,
    minAchievements: 10,
    requiresGoodStanding: true,
  }),
  king: Object.freeze({
    minLevel: 90,
    minActiveDays: 365,
    minReputation: 95,
    minContribution: 90,
    minInfluence: 90,
    minAchievements: 25,
    requiresGoodStanding: true,
  }),
});

interface AchievementDef {
  id: string;
  category: string;
  title: string;
  description: string;
  icon: string;
  points: number;
  rarity: string;
  criteriaVersion: number;
  criteria: Record<string, number | boolean>;
}

const ACHIEVEMENTS_CATALOG: readonly AchievementDef[] = Object.freeze([
  { id: 'arrival_complete', category: 'progression', title: 'Arrival Complete', description: 'Advance from Arrival to Resident standing (Level 5).', icon: '🌱', points: 50, rarity: 'Common', criteriaVersion: 1, criteria: { minLevel: 5 } },
  { id: 'established_citizen', category: 'progression', title: 'Established Citizen', description: 'Reach Level 10 and unlock creator withdrawals.', icon: '🏛️', points: 100, rarity: 'Uncommon', criteriaVersion: 1, criteria: { minLevel: 10 } },
  { id: 'builder_rank', category: 'progression', title: 'Master Builder', description: 'Reach Level 20 and unlock community creation.', icon: '🏗️', points: 250, rarity: 'Rare', criteriaVersion: 1, criteria: { minLevel: 20 } },
  { id: 'century_ascendant', category: 'progression', title: 'Ascendant Century', description: 'Reach the pinnacle Level 100 and attain Ascendant citizenship.', icon: '⭐', points: 1000, rarity: 'Mythic', criteriaVersion: 1, criteria: { minLevel: 100 } },
  { id: 'active_week', category: 'progression', title: 'Weekly Dedication', description: 'Maintain a verified 7-day active participation streak.', icon: '🔥', points: 75, rarity: 'Common', criteriaVersion: 1, criteria: { minStreak: 7 } },
  { id: 'active_month', category: 'progression', title: 'Monthly Constancy', description: 'Maintain a verified 30-day active participation streak.', icon: '⚡', points: 300, rarity: 'Rare', criteriaVersion: 1, criteria: { minStreak: 30 } },
  { id: 'century_streak', category: 'progression', title: 'Centurion Streak', description: 'Reach 100 consecutive active calendar days in Arvdoul.', icon: '👑', points: 1000, rarity: 'Legendary', criteriaVersion: 1, criteria: { minStreak: 100 } },
  { id: 'first_broadcast', category: 'creation', title: 'First Signal', description: 'Publish your first verified post or spark to the nation.', icon: '📡', points: 25, rarity: 'Common', criteriaVersion: 1, criteria: { minPosts: 1 } },
  { id: 'prolific_creator', category: 'creation', title: 'Prolific Voice', description: 'Publish 50 original creations across posts, sparks, and stories.', icon: '📜', points: 200, rarity: 'Uncommon', criteriaVersion: 1, criteria: { minPosts: 50 } },
  { id: 'viral_moment', category: 'creation', title: 'National Resonance', description: 'Achieve 1,000 genuine likes across your creations.', icon: '💫', points: 350, rarity: 'Rare', criteriaVersion: 1, criteria: { minLikes: 1000 } },
  { id: 'first_vibe', category: 'creation', title: 'First Vibe', description: 'Publish your first ephemeral Vibe story.', icon: '✨', points: 30, rarity: 'Common', criteriaVersion: 1, criteria: { minStories: 1 } },
  { id: 'vibe_milestone_creator', category: 'creator', title: 'Rising Signal', description: 'Reach 100 genuine views on one of your Vibes.', icon: '📈', points: 150, rarity: 'Rare', criteriaVersion: 1, criteria: { minVibeViews: 100 } },
  { id: 'vibe_reactor', category: 'social', title: 'Spark Responder', description: 'React to 10 Vibes across the community.', icon: '🔥', points: 40, rarity: 'Common', criteriaVersion: 1, criteria: { minVibeReactions: 10 } },
  { id: 'vibe_conversationalist', category: 'social', title: 'Vibe Conversationalist', description: 'Send 5 direct Vibe replies to start conversations.', icon: '💬', points: 60, rarity: 'Uncommon', criteriaVersion: 1, criteria: { minVibeReplies: 5 } },
  { id: 'vibe_supporter', category: 'economy', title: 'Vibe Patron', description: 'Send a coin gift to support a Vibe creator.', icon: '🎁', points: 75, rarity: 'Uncommon', criteriaVersion: 1, criteria: { minVibeGiftsSent: 1 } },
  { id: 'creator_status', category: 'creator', title: 'Accredited Creator', description: 'Complete creator onboarding and obtain verified Creator status.', icon: '🎨', points: 150, rarity: 'Uncommon', criteriaVersion: 1, criteria: { isCreator: true } },
  { id: 'first_live_stream', category: 'creator', title: 'Live Broadcaster', description: 'Host your first live broadcast session.', icon: '🔴', points: 100, rarity: 'Uncommon', criteriaVersion: 1, criteria: { hostedLive: true } },
  { id: 'civic_voter', category: 'community', title: 'Civic Participant', description: 'Participate and cast votes in 5 community proposals or polls.', icon: '🗳️', points: 100, rarity: 'Common', criteriaVersion: 1, criteria: { pollVotes: 5 } },
  { id: 'helpful_citizen', category: 'community', title: 'Guardian of Peace', description: 'Provide 25 constructive and verified community comments.', icon: '🤝', points: 150, rarity: 'Uncommon', criteriaVersion: 1, criteria: { commentsCount: 25 } },
  { id: 'nation_explorer', category: 'exploration', title: 'Nation Explorer', description: 'Discover and inspect 20 distinct citizen profiles.', icon: '🧭', points: 50, rarity: 'Common', criteriaVersion: 1, criteria: { profilesVisited: 20 } },
  { id: 'social_architect', category: 'social', title: 'Social Architect', description: 'Establish 20 mutual connections in the social graph.', icon: '🌐', points: 200, rarity: 'Rare', criteriaVersion: 1, criteria: { friendsCount: 20 } },
  { id: 'first_patron', category: 'economy', title: 'Generous Patron', description: 'Support a creator by sending your first coin gift.', icon: '🎁', points: 50, rarity: 'Common', criteriaVersion: 1, criteria: { giftsSent: 1 } },
  { id: 'coin_magnate', category: 'economy', title: 'Sovereign Reserve', description: 'Accumulate a verified total of 2,500 coins earned through creation.', icon: '🪙', points: 500, rarity: 'Rare', criteriaVersion: 1, criteria: { lifetimeCoinsEarned: 2500 } },
  { id: 'passport_holder', category: 'citizenship', title: 'Passport Holder', description: 'Establish your official Arvdoul Digital Passport.', icon: '📘', points: 100, rarity: 'Common', criteriaVersion: 1, criteria: { hasPassport: true } },
  { id: 'state_noble', category: 'citizenship', title: 'Crown Recognized', description: 'Qualify for and attain the civic rank of Duke or King/Queen.', icon: '👑', points: 1000, rarity: 'Mythic', criteriaVersion: 1, criteria: { isRoyal: true } },
  { id: 'founding_pioneer', category: 'historical', title: 'Pioneer Citizen', description: 'One of the founding members of the Arvdoul Digital Nation.', icon: '🛡️', points: 250, rarity: 'Legendary', criteriaVersion: 1, criteria: { isPioneer: true } },
]);

interface TitleDef {
  id: string;
  domain: string;
  name: string;
  icon: string;
  description: string;
  minLevel: number;
  criteria: Record<string, number | boolean>;
}

const TITLES_CATALOG: Readonly<Record<string, TitleDef>> = Object.freeze({
  creator: { id: 'creator', domain: 'creation', name: 'Creator', icon: '🎨', description: 'Recognized creator producing original works in Arvdoul.', minLevel: 1, criteria: { isCreator: true } },
  visionary: { id: 'visionary', domain: 'creation', name: 'Visionary', icon: '🔮', description: 'Forward-thinking creator shaping cultural movements.', minLevel: 1, criteria: { minLevel: 1, minCreations: 50 } },
  builder: { id: 'builder', domain: 'creation', name: 'Builder', icon: '🏗️', description: 'Active platform contributor building tools and communities.', minLevel: 1, criteria: { minLevel: 1 } },
  helper: { id: 'helper', domain: 'community', name: 'Helper', icon: '🤝', description: 'Trusted citizen supporting newcomers and answering questions.', minLevel: 1, criteria: { minContribution: 20 } },
  mentor: { id: 'mentor', domain: 'community', name: 'Mentor', icon: '📜', description: 'Guiding light providing educational and community leadership.', minLevel: 1, criteria: { minContribution: 60, minReputation: 60 } },
  community_leader: { id: 'community_leader', domain: 'community', name: 'Community Leader', icon: '🏛️', description: 'Elected or recognized head of an active Arvdoul community.', minLevel: 1, criteria: { minContribution: 80, minInfluence: 60 } },
  resident: { id: 'resident', domain: 'civic', name: 'Resident', icon: '🌱', description: 'Registered platform resident of Arvdoul.', minLevel: 1, criteria: { minLevel: 1 } },
  citizen: { id: 'citizen', domain: 'civic', name: 'Citizen', icon: '🏛️', description: 'Full voting citizen of the digital nation.', minLevel: 1, criteria: { minLevel: 1, minActiveDays: 7 } },
  statesperson: { id: 'statesperson', domain: 'civic', name: 'Statesperson', icon: '📜', description: 'Established civic pillar and trusted community contributor.', minLevel: 1, criteria: { minLevel: 1, minActiveDays: 30 } },
  senator: { id: 'senator', domain: 'civic', name: 'Senator', icon: '⚖️', description: 'Platform legislative voter and constitutional policy proposer.', minLevel: 1, criteria: { minLevel: 1, minActiveDays: 90 } },
  chancellor: { id: 'chancellor', domain: 'civic', name: 'Chancellor', icon: '👑', description: 'High governing council member of the nation.', minLevel: 1, criteria: { minLevel: 1, minActiveDays: 180 } },
  duke: { id: 'duke', domain: 'civic', name: 'Duke', icon: '⚜️', description: 'Noble rank requiring proven reputation, high contribution, and sustained active days.', minLevel: 70, criteria: { ...ROYAL_ELIGIBILITY.duke } },
  king: { id: 'king', domain: 'civic', name: 'King / Queen', icon: '👑', description: 'Highest ceremonial sovereign rank. Demands apex trust, exceptional civic contribution, and years of standing.', minLevel: 90, criteria: { ...ROYAL_ELIGIBILITY.king } },
  founder: { id: 'founder', domain: 'historical', name: 'Founding Citizen', icon: '⭐', description: 'Pioneer citizen present during Arvdoul genesis.', minLevel: 1, criteria: { isFounder: true } },
  pioneer: { id: 'pioneer', domain: 'historical', name: 'Pioneer', icon: '🛡️', description: 'Early adopter who shaped the early network.', minLevel: 1, criteria: { isPioneer: true } },
});

function requireFirebaseAdmin(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'Server database credentials are not configured yet (FIREBASE_SERVICE_ACCOUNT_JSON).',
    );
  }
}

function getRankTitle(level: number): string {
  let title = RANK_TITLES[0].title;
  for (const r of RANK_TITLES) {
    if (level >= r.minLevel) title = r.title;
  }
  return title;
}

function getReputationBandLabel(score: number): string {
  const num = Math.max(0, Math.min(100, Number(score) || 0));
  for (const b of REPUTATION_BANDS) {
    if (num >= b.minScore) return b.label;
  }
  return 'Unestablished';
}

export function computeLevelInfo(experience: number) {
  const xp = Math.max(0, Number(experience) || 0);
  let current = LEVELS[0];
  let next: (typeof LEVELS)[number] | null = LEVELS[1] || null;
  for (let i = 0; i < LEVELS.length; i += 1) {
    if (xp >= LEVELS[i].xpRequired) {
      current = LEVELS[i];
      next = LEVELS[i + 1] || null;
    } else {
      break;
    }
  }
  const xpIntoLevel = xp - current.xpRequired;
  const xpToNext = next ? Math.max(0, next.xpRequired - xp) : 0;
  const span = next ? next.xpRequired - current.xpRequired : 1;
  const progress = next ? Math.min(100, Math.max(0, (xpIntoLevel / span) * 100)) : 100;
  return {
    level: current.level,
    title: getRankTitle(current.level),
    currentLevelXp: current.xpRequired,
    nextLevelXp: next ? next.xpRequired : null,
    xpIntoLevel,
    xpToNext,
    progress: Math.round(progress * 10) / 10,
    isMaxLevel: !next,
  };
}

function num(...values: unknown[]): number {
  for (const v of values) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

const clamp100 = (value: number) => Math.max(0, Math.min(100, Math.round(value)));

export function computeCivicStanding(userData: Record<string, unknown> = {}, metrics: Record<string, unknown> = {}) {
  const level = Math.max(1, num(userData.level));
  const activeDays = Math.max(0, num(userData.activeDaysCount, userData.activeDays));
  const achievements = Math.max(0, num(userData.achievementsCount));
  const followers = Math.max(0, num(userData.followerCount));
  const likes = Math.max(0, num(metrics.likesCount, userData.likesCount));
  const comments = Math.max(0, num(metrics.commentsCount, userData.commentsCount));
  const posts = Math.max(0, num(metrics.postsCount, userData.postCount));
  const stories = Math.max(0, num(metrics.storiesCount, userData.storiesCount));
  const pollVotes = Math.max(0, num(metrics.pollVotesCount, userData.pollVotesCount));
  const giftsSent = Math.max(0, num(metrics.giftsSentCount, userData.giftsSentCount));
  const hostedLive = metrics.hostedLive === true || userData.hostedLive === true;
  const verified = userData.isVerified === true || userData.verified === true;
  const strikes = Math.max(0, num(userData.moderationStrikes, userData.strikes));

  const reputation = clamp100(
    Math.min(40, Math.max(0, level - 1) * 2) +
    Math.min(20, activeDays * 0.5) +
    Math.min(15, achievements * 3) +
    Math.min(10, followers * 0.1) +
    Math.min(10, likes * 0.05) +
    (verified ? 5 : 0) -
    Math.min(30, strikes * 10),
  );
  const influence = clamp100(
    Math.min(40, followers * 0.5) +
    Math.min(20, likes * 0.1) +
    Math.min(15, comments * 0.2) +
    (hostedLive ? 5 : 0) +
    Math.min(20, Math.max(0, level - 1) * 1),
  );
  const contribution = clamp100(
    Math.min(30, posts * 1) +
    Math.min(20, comments * 0.5) +
    Math.min(15, pollVotes * 1) +
    Math.min(10, giftsSent * 0.5) +
    Math.min(10, stories * 0.5) +
    Math.min(10, activeDays * 0.25) +
    Math.min(5, Math.max(0, level - 1) * 0.5),
  );

  return {
    reputation,
    reputationScore: reputation,
    reputationTier: getReputationBandLabel(reputation),
    influence,
    influenceScore: influence,
    contribution,
    contributionScore: contribution,
  };
}

function getRoyalEligibility(titleName: string, stats: Record<string, unknown>) {
  const rule = ROYAL_ELIGIBILITY[titleName];
  if (!rule) return { eligible: false, missing: ['unknown title'] };
  const level = Number(stats.level) || 0;
  const activeDays = Number(stats.activeDaysCount !== undefined ? stats.activeDaysCount : stats.activeDays) || 0;
  const reputation = Number(stats.reputationScore !== undefined ? stats.reputationScore : stats.reputation) || 0;
  const contribution = Number(stats.contributionScore !== undefined ? stats.contributionScore : stats.contribution) || 0;
  const influence = Number(stats.influenceScore !== undefined ? stats.influenceScore : stats.influence) || 0;
  const achievements = Number(
    stats.achievementsCount !== undefined
      ? stats.achievementsCount
      : (Array.isArray(stats.achievements) ? stats.achievements.length : stats.achievements),
  ) || 0;
  const standingRaw = stats.policyStanding || stats.accountStanding || stats.accountStatus;
  const standing = typeof standingRaw === 'string' ? standingRaw.toLowerCase() : '';

  const missing: string[] = [];
  if (level < rule.minLevel) missing.push('level');
  if (activeDays < rule.minActiveDays) missing.push('activeDays');
  if (reputation < rule.minReputation) missing.push('reputation');
  if (contribution < rule.minContribution) missing.push('contribution');
  if (influence < rule.minInfluence) missing.push('influence');
  if (achievements < rule.minAchievements) missing.push('achievements');
  if (rule.requiresGoodStanding && !['good', 'active'].includes(standing)) {
    missing.push('policyStanding');
  }
  return { eligible: missing.length === 0, missing };
}

// Byte-identical hashString to src/utils/CountersManager.js & functions/analytics.js
export function hashString(str: string): string {
  let h = 5381;
  for (let i = 0; i < str.length; i += 1) {
    h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

function shardDocPath(docPath: string, field: string, shardIndex: number): string {
  return `${COUNTER_SHARDS_COLLECTION}/${hashString(docPath)}__${field}__${shardIndex}`;
}

async function withCasRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (isFirestoreConflictError(err) && attempt < MAX_CAS_RETRIES - 1) {
        lastErr = err;
        continue;
      }
      throw err;
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new GatewayHttpError(409, 'functions/aborted', 'Concurrent update conflict. Please try again.');
}

async function runAggregationCount(structuredQuery: Record<string, unknown>): Promise<number | undefined> {
  try {
    const token = await getGoogleAccessToken([FIREBASE_SCOPES.FIRESTORE]);
    const url = `${firestoreDocBaseUrl()}:runAggregationQuery`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        structuredAggregationQuery: {
          structuredQuery,
          aggregations: [{ alias: 'total', count: {} }],
        },
      }),
    });
    if (!res.ok) return undefined;
    const rows = (await res.json()) as Array<{ result?: { aggregateFields?: { total?: { integerValue?: string } } } }>;
    const raw = rows?.[0]?.result?.aggregateFields?.total?.integerValue;
    return raw !== undefined ? Number(raw) : undefined;
  } catch {
    return undefined;
  }
}

async function runAggregationSum(structuredQuery: Record<string, unknown>, fieldPath: string): Promise<number | undefined> {
  try {
    const token = await getGoogleAccessToken([FIREBASE_SCOPES.FIRESTORE]);
    const url = `${firestoreDocBaseUrl()}:runAggregationQuery`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        structuredAggregationQuery: {
          structuredQuery,
          aggregations: [{ alias: 'total', sum: { field: { fieldPath } } }],
        },
      }),
    });
    if (!res.ok) return undefined;
    const rows = (await res.json()) as Array<{
      result?: { aggregateFields?: { total?: { integerValue?: string; doubleValue?: number } } };
    }>;
    const field = rows?.[0]?.result?.aggregateFields?.total;
    if (!field) return undefined;
    if (field.integerValue !== undefined) return Number(field.integerValue);
    if (field.doubleValue !== undefined) return Number(field.doubleValue);
    return undefined;
  } catch {
    return undefined;
  }
}

function fieldFilter(fieldPath: string, op: string, value: Record<string, unknown>) {
  return { fieldFilter: { field: { fieldPath }, op, value } };
}

function compositeAnd(filters: Array<Record<string, unknown>>) {
  return { compositeFilter: { op: 'AND', filters } };
}

async function computeFriendsCount(uid: string, userDoc: Record<string, unknown>): Promise<number | undefined> {
  if (typeof userDoc.friendCount === 'number' && Number.isFinite(userDoc.friendCount)) {
    return Math.max(0, userDoc.friendCount);
  }
  const pairCount = await runAggregationCount({
    from: [{ collectionId: 'friend_pairs' }],
    where: fieldFilter('participants', 'ARRAY_CONTAINS', { stringValue: uid }),
  });
  if (typeof pairCount === 'number' && pairCount > 0) return pairCount;
  try {
    const outgoing = await firestoreRunQuery('', {
      from: [{ collectionId: 'follows' }],
      where: fieldFilter('followerId', 'EQUAL', { stringValue: uid }),
      limit: 100,
    }, { useAdmin: true });
    if (outgoing.length === 0) return 0;
    const reversePaths = outgoing
      .map((d) => String(d.followingId || ''))
      .filter((tid) => tid && tid !== uid)
      .map((tid) => `follows/${tid}_${uid}`);
    if (reversePaths.length === 0) return 0;
    const revMap = await firestoreBatchGetDocs(reversePaths, { useAdmin: true });
    return Object.values(revMap).filter(Boolean).length;
  } catch {
    return undefined;
  }
}

async function computeUserMetrics(uid: string, userDoc: Record<string, unknown>): Promise<Record<string, number | boolean>> {
  const [
    commentsCount,
    pollVotesCount,
    profilesVisitedCount,
    giftsSentCount,
    postsCount,
    likesCount,
    storiesCount,
    vibeReactionsCount,
    vibeRepliesCount,
    vibeGiftsSentCount,
    vibeStories100Views,
    totalCredits,
    totalPurchases,
    friendsCount,
    liveDocs,
  ] = await Promise.all([
    runAggregationCount({ from: [{ collectionId: 'comments' }], where: fieldFilter('userId', 'EQUAL', { stringValue: uid }) }),
    runAggregationCount({ from: [{ collectionId: 'poll_votes' }], where: fieldFilter('userId', 'EQUAL', { stringValue: uid }) }),
    runAggregationCount({ from: [{ collectionId: 'profile_views' }], where: fieldFilter('viewerId', 'EQUAL', { stringValue: uid }) }),
    runAggregationCount({ from: [{ collectionId: 'gift_transactions' }], where: fieldFilter('senderId', 'EQUAL', { stringValue: uid }) }),
    runAggregationCount({ from: [{ collectionId: 'posts' }], where: fieldFilter('authorId', 'EQUAL', { stringValue: uid }) }),
    runAggregationSum({ from: [{ collectionId: 'posts' }], where: fieldFilter('authorId', 'EQUAL', { stringValue: uid }) }, 'stats.likes'),
    runAggregationCount({ from: [{ collectionId: 'stories' }], where: fieldFilter('userId', 'EQUAL', { stringValue: uid }) }),
    runAggregationCount({
      from: [{ collectionId: 'reactions', allDescendants: true }],
      where: compositeAnd([
        fieldFilter('userId', 'EQUAL', { stringValue: uid }),
        fieldFilter('targetType', 'EQUAL', { stringValue: 'vibe' }),
      ]),
    }),
    runAggregationCount({ from: [{ collectionId: 'story_replies' }], where: fieldFilter('userId', 'EQUAL', { stringValue: uid }) }),
    runAggregationCount({
      from: [{ collectionId: 'gift_transactions' }],
      where: compositeAnd([
        fieldFilter('senderId', 'EQUAL', { stringValue: uid }),
        fieldFilter('giftContext', 'EQUAL', { stringValue: 'vibe' }),
      ]),
    }),
    runAggregationCount({
      from: [{ collectionId: 'stories' }],
      where: compositeAnd([
        fieldFilter('userId', 'EQUAL', { stringValue: uid }),
        fieldFilter('stats.views', 'GREATER_THAN_OR_EQUAL', { integerValue: '100' }),
      ]),
    }),
    runAggregationSum({
      from: [{ collectionId: 'coin_transactions' }],
      where: compositeAnd([
        fieldFilter('userId', 'EQUAL', { stringValue: uid }),
        fieldFilter('type', 'EQUAL', { stringValue: 'credit' }),
      ]),
    }, 'amount'),
    runAggregationSum({
      from: [{ collectionId: 'coin_transactions' }],
      where: compositeAnd([
        fieldFilter('userId', 'EQUAL', { stringValue: uid }),
        fieldFilter('reason', 'EQUAL', { stringValue: 'purchase' }),
      ]),
    }, 'amount'),
    computeFriendsCount(uid, userDoc),
    firestoreRunQuery('', {
      from: [{ collectionId: 'live_streams' }],
      where: fieldFilter('userId', 'EQUAL', { stringValue: uid }),
      limit: 1,
    }, { useAdmin: true }).catch(() => null),
  ]);

  const metrics: Record<string, number | boolean> = {};
  if (commentsCount !== undefined) metrics.commentsCount = commentsCount;
  if (pollVotesCount !== undefined) metrics.pollVotesCount = pollVotesCount;
  if (profilesVisitedCount !== undefined) metrics.profilesVisitedCount = profilesVisitedCount;
  if (giftsSentCount !== undefined) metrics.giftsSentCount = giftsSentCount;
  if (postsCount !== undefined) metrics.postsCount = postsCount;
  if (likesCount !== undefined) metrics.likesCount = likesCount;
  if (storiesCount !== undefined) metrics.storiesCount = storiesCount;
  if (vibeReactionsCount !== undefined) metrics.vibeReactionsCount = vibeReactionsCount;
  if (vibeRepliesCount !== undefined) metrics.vibeRepliesCount = vibeRepliesCount;
  if (vibeGiftsSentCount !== undefined) metrics.vibeGiftsSentCount = vibeGiftsSentCount;
  if (vibeStories100Views !== undefined) metrics.vibeViewsMax = vibeStories100Views > 0 ? 100 : 0;
  if (friendsCount !== undefined) metrics.friendsCount = friendsCount;
  if (totalCredits !== undefined && totalPurchases !== undefined) {
    metrics.lifetimeCoinsEarned = Math.max(0, totalCredits - totalPurchases);
  }
  if (Array.isArray(liveDocs)) metrics.hostedLive = liveDocs.length > 0;
  return metrics;
}

// ---------------------------------------------------------------------------
// Core Server-Authoritative XP Engine (`awardXpInternal` / `awardXpSafeInternal`)
// ---------------------------------------------------------------------------
export async function awardXpInternal(
  supabase: SupabaseClient,
  uid: string,
  action: string,
  options: { count?: number; source?: string | null } = {},
): Promise<Record<string, unknown>> {
  const rule = XP_RULES[action];
  if (!rule) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', `Unknown XP action: ${action}`);
  }
  const count = Number(options.count ?? 1);
  if (!Number.isFinite(count) || count < 1 || count > 100) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'count must be 1-100');
  }
  const source = options.source ? String(options.source).slice(0, 120) : null;
  const idempotencyKey = source ? `${action}:${source}` : null;
  const safeLedgerId = idempotencyKey
    ? `xp_${uid}_${idempotencyKey}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 200)
    : null;
  const xpLedgerPath = safeLedgerId ? `idempotency_ledger/${safeLedgerId}` : null;
  const userPath = `users/${uid}`;
  const privatePath = `users_private/${uid}`;

  const outcome = await withCasRetry(async () => {
    const paths = [userPath, privatePath];
    if (xpLedgerPath) paths.push(xpLedgerPath);
    const docs = await firestoreBatchGetDocs(paths, { useAdmin: true });
    const dataDoc = docs[userPath] || {};
    const privateDoc = docs[privatePath] || {};
    const xpLedgerDoc = xpLedgerPath ? docs[xpLedgerPath] : null;

    const today = new Date().toISOString().slice(0, 10);
    const counters = ((privateDoc.xpCounters || dataDoc.xpCounters) as Record<string, Record<string, number>>) || {};
    const todayEntry = counters[today] || {};
    const usedTodayXp = Number(todayEntry[action]) || 0;
    const allowed = Math.max(0, Math.min(Math.floor(count), Math.floor((rule.dailyCap - usedTodayXp) / rule.xp)));
    const currentXp = Number(dataDoc.experience ?? dataDoc.xp) || 0;

    if (allowed <= 0) {
      return {
        success: true,
        xpAwarded: 0,
        leveledUp: false,
        newLevel: dataDoc.level == null ? null : Number(dataDoc.level),
        experience: currentXp,
        coinReward: 0,
        capped: true,
      };
    }

    const recent = ((privateDoc.xpAwards || dataDoc.xpAwards) as Record<string, string>) || {};
    if (xpLedgerDoc || (idempotencyKey && recent[idempotencyKey] === today)) {
      return {
        success: true,
        xpAwarded: 0,
        leveledUp: false,
        newLevel: dataDoc.level == null ? null : Number(dataDoc.level),
        experience: currentXp,
        coinReward: 0,
        duplicate: true,
      };
    }

    const xpAwarded = allowed * rule.xp;
    const experience = currentXp + xpAwarded;
    const before = computeLevelInfo(currentXp);
    const after = computeLevelInfo(experience);
    const leveledUp = after.level > before.level;
    const coinReward = 0;

    const storedLevel = Number(dataDoc.level);
    const newLevel = Math.max(Number.isFinite(storedLevel) ? storedLevel : 0, after.level);
    const standing = computeCivicStanding(
      { ...dataDoc, experience, level: newLevel },
      (dataDoc.metrics as Record<string, unknown>) || {},
    );

    const now = new Date();
    const userPatch: Record<string, unknown> = {
      experience,
      level: newLevel,
      experienceToNextLevel: after.nextLevelXp === null ? null : Math.max(0, after.nextLevelXp - experience),
      updatedAt: now,
      ...standing,
    };
    if (leveledUp) userPatch.lastLevelUpAt = now;

    // Keep only today's keys so maps stay strictly O(today).
    const prunedAwards: Record<string, string> = {};
    for (const [k, day] of Object.entries(recent)) {
      if (day === today) prunedAwards[k] = day;
    }
    if (idempotencyKey) prunedAwards[idempotencyKey] = today;

    const prunedCounters: Record<string, Record<string, number>> = {
      [today]: { ...todayEntry, [action]: usedTodayXp + xpAwarded },
    };

    const resObj: Record<string, unknown> = {
      success: true,
      xpAwarded,
      leveledUp,
      newLevel,
      experience,
      coinReward,
      info: { level: newLevel, title: after.title, progress: after.progress, xpToNext: after.xpToNext },
      standing,
    };

    const userUpdateTime = typeof docs[userPath]?.__updateTime === 'string' ? docs[userPath]!.__updateTime : undefined;
    const privUpdateTime = typeof docs[privatePath]?.__updateTime === 'string' ? docs[privatePath]!.__updateTime : undefined;
    const writes: Array<Record<string, unknown>> = [
      {
        update: {
          name: fullFirestoreDocResourceName(userPath),
          fields: encodeFirestoreFields(userPatch),
        },
        updateMask: { fieldPaths: Object.keys(userPatch) },
        ...(userUpdateTime ? { currentDocument: { updateTime: userUpdateTime } } : {}),
      },
      {
        update: {
          name: fullFirestoreDocResourceName(privatePath),
          fields: encodeFirestoreFields({
            xpAwards: prunedAwards,
            xpCounters: prunedCounters,
            updatedAt: now,
          }),
        },
        updateMask: { fieldPaths: ['xpAwards', 'xpCounters', 'updatedAt'] },
        ...(privUpdateTime ? { currentDocument: { updateTime: privUpdateTime } } : {}),
      },
    ];
    if (xpLedgerPath) {
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(xpLedgerPath),
          fields: encodeFirestoreFields({
            function: 'awardXp',
            userId: uid,
            action,
            source,
            result: resObj,
            processedAt: now,
            expireAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
          }),
        },
        currentDocument: { exists: false },
      });
    }

    try {
      await firestoreCommitWrites(writes);
    } catch (err) {
      if (isFirestoreConflictError(err) && xpLedgerPath) {
        const recheck = await firestoreGetDoc(xpLedgerPath, { useAdmin: true }).catch(() => null);
        if (recheck) {
          return {
            success: true,
            xpAwarded: 0,
            leveledUp: false,
            newLevel: dataDoc.level == null ? null : Number(dataDoc.level),
            experience: currentXp,
            coinReward: 0,
            duplicate: true,
          };
        }
      }
      throw err;
    }

    return resObj;
  });

  if (outcome.leveledUp) {
    const lvl = Number(outcome.newLevel || 1);
    await dispatchAuthoritativeNotification(supabase, {
      recipientId: uid,
      type: 'level_up',
      title: `Level ${lvl} Unlocked!`,
      message: `Congratulations on reaching Level ${lvl} (${getRankTitle(lvl)})!`,
      actionUrl: '/progress',
      metadata: { level: lvl, coinReward: 0, actionUrl: '/progress' },
      idempotencyKey: `level_up_${uid}_${lvl}`,
    }).catch(() => null);

    await evaluateAchievementsInternal(supabase, uid).catch(() => null);
  }

  return outcome;
}

export async function awardXpSafeInternal(
  supabase: SupabaseClient,
  uid: string,
  action: string,
  options: { count?: number; source?: string | null } = {},
): Promise<Record<string, unknown>> {
  if (!uid || !getFirebaseAdminAvailability().configured) {
    return { success: false, xpAwarded: 0 };
  }
  try {
    return await awardXpInternal(supabase, uid, action, options);
  } catch {
    return { success: false, xpAwarded: 0 };
  }
}

async function resolveRecipientXp(
  action: string,
  actorUid: string,
  source: string | null,
  hintUserId: string | null,
): Promise<{ uid: string; source: string } | null> {
  if (action === 'like_received') {
    if (!source) return null;
    let targetId = source;
    let post = await firestoreGetDoc(`posts/${targetId}`, { useAdmin: true });
    if (!post) {
      const mig = await firestoreGetDoc(`video_migration_map/${source}`, { useAdmin: true }).catch(() => null);
      if (mig?.postId) {
        targetId = String(mig.postId);
        post = await firestoreGetDoc(`posts/${targetId}`, { useAdmin: true });
      }
    }
    if (!post) return null;
    const authorId = String(post.authorId || post.userId || '');
    if (!authorId || authorId === actorUid) return null;
    const like = await firestoreGetDoc(`posts/${targetId}/likes/${actorUid}`, { useAdmin: true });
    if (!like) return null;
    return { uid: authorId, source: `${targetId}_${actorUid}` };
  }
  if (action === 'follow_received') {
    const follower = source;
    const following = hintUserId;
    if (!follower || !following || follower === following) return null;
    const edge = await firestoreGetDoc(`follows/${follower}_${following}`, { useAdmin: true });
    if (!edge) return null;
    return { uid: following, source: `${follower}_${following}` };
  }
  // gift_received is credited strictly server-side by sendGift.
  return null;
}

// ---------------------------------------------------------------------------
// Public RPC Handlers
// ---------------------------------------------------------------------------
export async function handleAwardExperience(
  supabase: SupabaseClient,
  caller: AuthenticatedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `award_xp:${caller.uid}`, 60, 60);

  const action = String(body.action || '').trim();
  const count = Number(body.count ?? 1);
  const source = body.source ? String(body.source).slice(0, 120) : null;
  const hintUserId = body.userId ? String(body.userId).slice(0, 128) : null;

  if (!XP_RULES[action]) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', `Unknown XP action: ${action}`);
  }
  if (!Number.isFinite(count) || count < 1 || count > 100) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'count must be 1-100');
  }

  if (RECIPIENT_XP_ACTIONS.has(action)) {
    const resolved = await resolveRecipientXp(action, caller.uid, source, hintUserId);
    if (!resolved) {
      return { success: true, xpAwarded: 0, leveledUp: false, noRecipient: true };
    }
    return awardXpInternal(supabase, resolved.uid, action, { count, source: resolved.source });
  }

  if (hintUserId && hintUserId !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', `Cannot award "${action}" XP to another user`);
  }
  return awardXpInternal(supabase, caller.uid, action, { count, source });
}

export async function handleRecordActiveDay(
  supabase: SupabaseClient,
  caller: AuthenticatedCaller,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `active_day:${caller.uid}`, 30, 60);

  const uid = caller.uid;
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const userPath = `users/${uid}`;
  const privatePath = `users_private/${uid}`;
  const ledgerPath = `active_days_ledger/${uid}_${today}`;

  const state = await withCasRetry(async () => {
    const docs = await firestoreBatchGetDocs([userPath, privatePath], { useAdmin: true });
    const userData = docs[userPath] || {};
    const privateData = docs[privatePath] || {};
    const lastActiveDay = typeof userData.lastActiveDay === 'string' ? userData.lastActiveDay : null;
    const currentXp = Number(userData.experience ?? userData.xp) || 0;
    const computedLvl = computeLevelInfo(currentXp).level;
    const storedLvl = Number(userData.level);
    const currentLevel = Math.max(Number.isFinite(storedLvl) ? storedLvl : 0, computedLvl);
    const recentAwards = ((privateData.xpAwards || userData.xpAwards) as Record<string, string>) || {};
    const dailyAwardedToday = recentAwards[`daily_login:${today}`] === today;

    if (lastActiveDay === today) {
      const activeStreak = Number(userData.activeStreak) || 1;
      return {
        result: {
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
        } as Record<string, unknown>,
        needsDailyLoginXp: !dailyAwardedToday,
        needsStreakMilestoneXp:
          activeStreak > 0 && activeStreak % 7 === 0 && recentAwards[`streak_milestone:${activeStreak}_${today}`] !== today,
      };
    }

    const newStreak = lastActiveDay === yesterday ? (Number(userData.activeStreak) || 0) + 1 : 1;
    const newDaysCount = (Number(userData.activeDaysCount) || 0) + 1;
    const now = new Date();

    const userPatch: Record<string, unknown> = {
      ...(docs[userPath] ? {} : { uid }),
      ...(userData.experience === undefined && userData.xp === undefined ? { experience: 0 } : {}),
      ...(userData.level === undefined ? { level: 1 } : {}),
      lastActiveDay: today,
      activeStreak: newStreak,
      activeDaysCount: newDaysCount,
      updatedAt: now,
    };

    const userUpdateTime = typeof docs[userPath]?.__updateTime === 'string' ? docs[userPath]!.__updateTime : undefined;
    await firestoreCommitWrites([
      {
        update: {
          name: fullFirestoreDocResourceName(ledgerPath),
          fields: encodeFirestoreFields({
            uid,
            userId: uid,
            date: today,
            streak: newStreak,
            totalDays: newDaysCount,
            status: 'verified',
            createdAt: now,
          }),
        },
        updateMask: { fieldPaths: ['uid', 'userId', 'date', 'streak', 'totalDays', 'status', 'createdAt'] },
      },
      {
        update: {
          name: fullFirestoreDocResourceName(userPath),
          fields: encodeFirestoreFields(userPatch),
        },
        updateMask: { fieldPaths: Object.keys(userPatch) },
        ...(userUpdateTime ? { currentDocument: { updateTime: userUpdateTime } } : {}),
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`user_presence/${uid}`),
          fields: encodeFirestoreFields({ isOnline: true, lastActive: now, updatedAt: now }),
        },
        updateMask: { fieldPaths: ['isOnline', 'lastActive', 'updatedAt'] },
      },
    ]);

    return {
      result: {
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
      } as Record<string, unknown>,
      needsDailyLoginXp: !dailyAwardedToday,
      needsStreakMilestoneXp: newStreak > 0 && newStreak % 7 === 0,
    };
  });

  if (state.needsDailyLoginXp || state.needsStreakMilestoneXp) {
    const dailyAward = state.needsDailyLoginXp
      ? await awardXpSafeInternal(supabase, uid, 'daily_login', { source: today })
      : null;
    const streakAward = state.needsStreakMilestoneXp
      ? await awardXpSafeInternal(supabase, uid, 'streak_milestone', { source: `${state.result.activeStreak}_${today}` })
      : null;
    const totalXpAwarded = Number(dailyAward?.xpAwarded || 0) + Number(streakAward?.xpAwarded || 0);
    const finalAward = streakAward?.experience != null ? streakAward : dailyAward;
    state.result.xpAwarded = totalXpAwarded;
    state.result.leveledUp = Boolean(dailyAward?.leveledUp || streakAward?.leveledUp);
    if (finalAward?.newLevel != null) state.result.newLevel = finalAward.newLevel;
    if (finalAward?.experience != null) state.result.experience = finalAward.experience;
    if (finalAward?.standing) state.result.standing = finalAward.standing;
    state.result.coinReward = 0;

    if (!state.result.alreadyRecordedToday && (state.result.activeDaysCount === 1 || Number(state.result.activeStreak) % 7 === 0)) {
      await evaluateAchievementsInternal(supabase, uid).catch(() => null);
    }
  }

  return state.result;
}

export async function evaluateAchievementsInternal(
  supabase: SupabaseClient,
  uid: string,
): Promise<Record<string, unknown>> {
  const userPath = `users/${uid}`;
  const [userDoc, existingDocs] = await Promise.all([
    firestoreGetDoc(userPath, { useAdmin: true }),
    firestoreRunQuery(`achievements/${uid}`, {
      from: [{ collectionId: 'items' }],
      limit: 200,
    }, { useAdmin: true }).catch(() => [] as Array<Record<string, unknown>>),
  ]);
  if (!userDoc) throw new GatewayHttpError(404, 'functions/not-found', 'User not found.');

  const existingIds = new Set(existingDocs.map((d) => String(d.__id || d.id || '')).filter(Boolean));
  const computed = await computeUserMetrics(uid, userDoc);
  const expInfo = computeLevelInfo(Number(userDoc.experience ?? userDoc.xp) || 0);
  const storedLevel = Number(userDoc.level);
  const effectiveLevel = Math.max(Number.isFinite(storedLevel) ? storedLevel : 0, expInfo.level);
  const stats: Record<string, unknown> = { ...userDoc, ...computed, level: effectiveLevel };

  const newlyEarned: AchievementDef[] = [];
  const now = new Date();
  const writes: Array<Record<string, unknown>> = [];

  for (const ach of ACHIEVEMENTS_CATALOG) {
    if (existingIds.has(ach.id)) continue;
    const c = ach.criteria;
    let eligible = true;
    if (c.minLevel && Number(stats.level || 0) < Number(c.minLevel)) eligible = false;
    if (c.minStreak && Number(stats.activeStreak || 0) < Number(c.minStreak)) eligible = false;
    if (c.minPosts && Number(stats.postsCount ?? stats.postCount ?? 0) < Number(c.minPosts)) eligible = false;
    if (c.minLikes && Number(stats.likesCount || 0) < Number(c.minLikes)) eligible = false;
    if (c.minStories && Number(stats.storiesCount || 0) < Number(c.minStories)) eligible = false;
    if (c.minVibeReactions && Number(stats.vibeReactionsCount || 0) < Number(c.minVibeReactions)) eligible = false;
    if (c.minVibeReplies && Number(stats.vibeRepliesCount || 0) < Number(c.minVibeReplies)) eligible = false;
    if (c.minVibeGiftsSent && Number(stats.vibeGiftsSentCount || 0) < Number(c.minVibeGiftsSent)) eligible = false;
    if (c.minVibeViews && Number(stats.vibeViewsMax || 0) < Number(c.minVibeViews)) eligible = false;
    if (c.isCreator && !stats.isCreator) eligible = false;
    if (c.hostedLive && !stats.hostedLive) eligible = false;
    if (c.pollVotes && Number(stats.pollVotesCount || 0) < Number(c.pollVotes)) eligible = false;
    if (c.commentsCount && Number(stats.commentsCount || 0) < Number(c.commentsCount)) eligible = false;
    if (c.profilesVisited && Number(stats.profilesVisitedCount || 0) < Number(c.profilesVisited)) eligible = false;
    if (c.friendsCount && Number(stats.friendsCount ?? stats.mutualConnectionsCount ?? 0) < Number(c.friendsCount)) eligible = false;
    if (c.giftsSent && Number(stats.giftsSentCount || 0) < Number(c.giftsSent)) eligible = false;
    if (c.lifetimeCoinsEarned && Number(stats.lifetimeCoinsEarned ?? stats.totalEarned ?? 0) < Number(c.lifetimeCoinsEarned)) eligible = false;
    if (c.hasPassport && !stats.hasPassport && !stats.passportCreated) eligible = false;
    if (
      c.isRoyal &&
      !stats.isRoyal &&
      !['duke', 'king'].includes(String((stats.activeTitle as Record<string, unknown> | undefined)?.id || '').toLowerCase()) &&
      stats.primaryTitle !== 'Duke' &&
      stats.primaryTitle !== 'King / Queen'
    ) {
      eligible = false;
    }
    if (c.isPioneer && !stats.isPioneer) eligible = false;

    if (eligible) {
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`achievements/${uid}/items/${ach.id}`),
          fields: encodeFirestoreFields({
            id: ach.id,
            category: ach.category,
            title: ach.title,
            description: ach.description,
            icon: ach.icon,
            points: ach.points,
            rarity: ach.rarity,
            criteriaVersion: ach.criteriaVersion,
            earnedAt: now,
            source: 'system_evaluation',
          }),
        },
        currentDocument: { exists: false },
      });
      newlyEarned.push(ach);
    }
  }

  const standing = computeCivicStanding(
    { ...stats, achievementsCount: existingIds.size + newlyEarned.length },
    computed,
  );
  const userPatch: Record<string, unknown> = {
    ...standing,
    standingUpdatedAt: now,
    updatedAt: now,
  };
  if (Object.keys(computed).length > 0) {
    userPatch.metrics = computed;
    userPatch.metricsUpdatedAt = now;
  }
  const needsLevelHeal = expInfo.level > (Number(userDoc.level) || 0) ||
    (userDoc.experience !== undefined && userDoc.experienceToNextLevel === undefined);
  if (needsLevelHeal) {
    userPatch.level = effectiveLevel;
    userPatch.experienceToNextLevel = expInfo.nextLevelXp === null
      ? null
      : Math.max(0, expInfo.nextLevelXp - (Number(userDoc.experience ?? userDoc.xp) || 0));
  }

  const userWrite: Record<string, unknown> = {
    update: {
      name: fullFirestoreDocResourceName(userPath),
      fields: encodeFirestoreFields(userPatch),
    },
    updateMask: { fieldPaths: Object.keys(userPatch) },
  };
  if (newlyEarned.length > 0) {
    userWrite.updateTransforms = [
      { fieldPath: 'achievementsCount', increment: { integerValue: String(newlyEarned.length) } },
    ];
  }
  writes.push(userWrite);

  await firestoreCommitWrites(writes).catch(async (err) => {
    // If a concurrent achievement write caused ALREADY_EXISTS, re-commit just the user summary safely.
    if (isFirestoreConflictError(err)) {
      await firestorePatchDoc(userPath, userPatch, { useAdmin: true, fieldPaths: Object.keys(userPatch) });
      return;
    }
    throw err;
  });

  if (newlyEarned.length > 0) {
    const first = newlyEarned[0];
    await dispatchAuthoritativeNotification(supabase, {
      recipientId: uid,
      type: 'achievement_unlocked',
      title: newlyEarned.length === 1
        ? `Achievement Unlocked: ${first.title}`
        : `${newlyEarned.length} New Achievements Unlocked!`,
      message: newlyEarned.length === 1
        ? first.description
        : `Unlocked ${newlyEarned.map((a) => a.title).slice(0, 3).join(', ')}.`,
      actionUrl: '/achievements',
      metadata: {
        achievementIds: newlyEarned.map((a) => a.id),
        count: newlyEarned.length,
        actionUrl: '/achievements',
      },
      idempotencyKey: `ach_unlock_${uid}_${newlyEarned.map((a) => a.id).sort().join('_').slice(0, 80)}`,
    }).catch(() => null);
  }

  return {
    success: true,
    newlyEarnedCount: newlyEarned.length,
    newlyEarned: newlyEarned.map((a) => ({ id: a.id, title: a.title, icon: a.icon, points: a.points })),
    totalCount: existingIds.size + newlyEarned.length,
    metrics: computed,
    standing,
  };
}

export async function handleEvaluateAchievements(
  supabase: SupabaseClient,
  caller: AuthenticatedCaller,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `eval_ach:${caller.uid}`, 20, 60);
  return evaluateAchievementsInternal(supabase, caller.uid);
}

export async function handleClaimTitle(
  supabase: SupabaseClient,
  caller: AuthenticatedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `claim_title:${caller.uid}`, 20, 60);

  const titleId = typeof body.titleId === 'string' ? body.titleId.trim() : '';
  if (!titleId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid titleId required.');
  const titleDef = TITLES_CATALOG[titleId];
  if (!titleDef) throw new GatewayHttpError(404, 'functions/not-found', `Unknown title: ${titleId}`);

  const rawUserData = await firestoreGetDoc(`users/${caller.uid}`, { useAdmin: true });
  if (!rawUserData) throw new GatewayHttpError(404, 'functions/not-found', 'User not found.');
  const needMetrics =
    ((titleId === 'duke' || titleId === 'king') && rawUserData.achievementsCount == null) ||
    (Boolean(titleDef.criteria.minCreations) && rawUserData.creationsCount == null && rawUserData.postsCount == null && rawUserData.postCount == null);
  const computed = needMetrics ? await computeUserMetrics(caller.uid, rawUserData).catch(() => ({})) : {};
  const userData: Record<string, unknown> = { ...computed, ...rawUserData };

  let eligible = false;
  let missingReasons: string[] = [];
  if (titleId === 'duke' || titleId === 'king') {
    const evalRes = getRoyalEligibility(titleId, userData);
    eligible = evalRes.eligible;
    missingReasons = evalRes.missing;
  } else {
    const c = titleDef.criteria;
    const expLevel = userData.experience != null ? computeLevelInfo(Number(userData.experience) || 0).level : 0;
    const userLevel = Math.max(Number(userData.level) || 0, expLevel);
    const activeDays = Number(userData.activeDaysCount) || 0;
    const contribution = Number(userData.contributionScore ?? userData.contribution) || 0;
    const reputation = Number(userData.reputationScore ?? userData.reputation) || 0;
    const influence = Number(userData.influenceScore ?? userData.influence) || 0;
    const creations = Number(userData.creationsCount ?? userData.creations ?? userData.postsCount ?? userData.postCount) || 0;

    const minLevel = Number(c.minLevel ?? titleDef.minLevel) || 0;
    if (minLevel && userLevel < minLevel) missingReasons.push(`Requires Level ${minLevel}`);
    if (c.minCreations && creations < Number(c.minCreations)) missingReasons.push(`Requires ${c.minCreations} Creations`);
    if (c.minActiveDays && activeDays < Number(c.minActiveDays)) missingReasons.push(`Requires ${c.minActiveDays} Active Days`);
    if (c.minContribution && contribution < Number(c.minContribution)) missingReasons.push(`Requires ${c.minContribution} Contribution`);
    if (c.minReputation && reputation < Number(c.minReputation)) missingReasons.push(`Requires ${c.minReputation} Reputation`);
    if (c.minInfluence && influence < Number(c.minInfluence)) missingReasons.push(`Requires ${c.minInfluence} Influence`);
    if (c.isCreator && !userData.isCreator) missingReasons.push('Requires Creator status');
    if (c.isFounder && !userData.isFounder) missingReasons.push('Requires Founder status');
    if (c.isPioneer && !userData.isPioneer) missingReasons.push('Requires Pioneer status');
    eligible = missingReasons.length === 0;
  }

  if (!eligible) {
    throw new GatewayHttpError(
      409,
      'functions/failed-precondition',
      `Not eligible for title ${titleDef.name}: ${missingReasons.join(', ')}`,
    );
  }

  await firestorePatchDoc(
    `titles/${caller.uid}/items/${titleId}`,
    {
      titleId,
      domain: titleDef.domain,
      name: titleDef.name,
      icon: titleDef.icon,
      description: titleDef.description,
      criteriaVersion: 1,
      grantedAt: new Date(),
      source: 'system_provenance',
      status: 'active',
    },
    { useAdmin: true },
  );

  await dispatchAuthoritativeNotification(supabase, {
    recipientId: caller.uid,
    type: 'badge_earned',
    title: `Title Claimed: ${titleDef.name}`,
    message: `You unlocked the "${titleDef.name}" title in ${titleDef.domain}.`,
    actionUrl: '/titles',
    metadata: { titleId, domain: titleDef.domain, actionUrl: '/titles' },
    idempotencyKey: `title_claim_${caller.uid}_${titleId}`,
  }).catch(() => null);

  return {
    success: true,
    title: { id: titleId, name: titleDef.name, domain: titleDef.domain, icon: titleDef.icon },
  };
}

export async function handleSetActiveTitle(
  supabase: SupabaseClient,
  caller: AuthenticatedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `set_title:${caller.uid}`, 30, 60);

  const titleId = typeof body.titleId === 'string' ? body.titleId.trim() : '';
  const userPath = `users/${caller.uid}`;
  if (!titleId) {
    await firestorePatchDoc(
      userPath,
      { primaryTitle: null, activeTitle: null, updatedAt: new Date() },
      { useAdmin: true, fieldPaths: ['primaryTitle', 'activeTitle', 'updatedAt'] },
    );
    return { success: true, activeTitle: null };
  }

  let titleData: Record<string, unknown> | null = null;
  if (titleId === 'resident') {
    titleData = TITLES_CATALOG.resident as unknown as Record<string, unknown>;
  } else {
    titleData = await firestoreGetDoc(`titles/${caller.uid}/items/${titleId}`, { useAdmin: true });
    if (!titleData) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'You have not unlocked this title.');
    }
  }

  // activeTitle MUST be persisted as an object { id, name, icon, domain } (AGENTS.md invariant).
  const activeTitle = {
    id: titleId,
    name: String(titleData.name || titleId),
    icon: String(titleData.icon || ''),
    domain: String(titleData.domain || 'civic'),
  };
  await firestorePatchDoc(
    userPath,
    { primaryTitle: activeTitle.name, activeTitle, updatedAt: new Date() },
    { useAdmin: true, fieldPaths: ['primaryTitle', 'activeTitle', 'updatedAt'] },
  );
  return { success: true, activeTitle };
}

export async function handleApplyForCreator(
  supabase: SupabaseClient,
  caller: AuthenticatedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `apply_creator:${caller.uid}`, 10, 60);

  const category = String(body.category || 'General').slice(0, 50);
  const bio = String(body.bio || '').slice(0, 300);
  const links = Array.isArray(body.links)
    ? body.links.map((x) => String(x || '').trim()).filter((u) => /^https?:\/\//i.test(u)).slice(0, 5)
    : [];

  const userData = await firestoreGetDoc(`users/${caller.uid}`, { useAdmin: true });
  if (!userData) throw new GatewayHttpError(404, 'functions/not-found', 'User not found.');
  const expLevel = userData.experience != null ? computeLevelInfo(Number(userData.experience) || 0).level : 0;
  const userLevel = Math.max(Number(userData.level) || 0, expLevel);
  if (userLevel < LEVEL_GATES.creatorProfile) {
    throw new GatewayHttpError(
      409,
      'functions/failed-precondition',
      `Creator status requires Level ${LEVEL_GATES.creatorProfile} (Current: Level ${userLevel}).`,
    );
  }
  if (userData.policyStanding && userData.policyStanding !== 'good') {
    throw new GatewayHttpError(
      409,
      'functions/failed-precondition',
      'Your account must be in good policy standing to apply for Creator status.',
    );
  }

  const now = new Date();
  await firestoreCommitWrites([
    {
      update: {
        name: fullFirestoreDocResourceName(`creator_profiles/${caller.uid}`),
        fields: encodeFirestoreFields({
          uid: caller.uid,
          userId: caller.uid,
          category,
          bio,
          links,
          tier: 'creator',
          status: 'approved',
          monetizationEligible: true,
          appliedAt: now,
          approvedAt: now,
          updatedAt: now,
        }),
      },
      updateMask: { fieldPaths: ['uid', 'userId', 'category', 'bio', 'links', 'tier', 'status', 'monetizationEligible', 'appliedAt', 'approvedAt', 'updatedAt'] },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`users/${caller.uid}`),
        fields: encodeFirestoreFields({
          isCreator: true,
          creatorTier: 'creator',
          creatorCategory: category,
          monetizationEligible: true,
          updatedAt: now,
        }),
      },
      updateMask: { fieldPaths: ['isCreator', 'creatorTier', 'creatorCategory', 'monetizationEligible', 'updatedAt'] },
    },
  ]);

  await evaluateAchievementsInternal(supabase, caller.uid).catch(() => null);
  return { success: true, status: 'approved', tier: 'creator', category };
}

// ---------------------------------------------------------------------------
// Server-Authoritative Profile View Analytics (`trackProfileView`)
// ---------------------------------------------------------------------------
export async function handleTrackProfileView(
  supabase: SupabaseClient,
  caller: AuthenticatedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  const profileOwnerId = typeof body.profileOwnerId === 'string' ? body.profileOwnerId.trim() : '';
  if (!profileOwnerId || profileOwnerId.includes('/')) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'profileOwnerId is required.');
  }
  const viewerId = caller.uid;
  if (profileOwnerId === viewerId) return { success: true, counted: false };

  await enforceRateLimit(supabase, `profile_view:${viewerId}`, 120, 60);

  if (await checkBlockedPairServer(viewerId, profileOwnerId, caller.token)) {
    return { success: true, counted: false };
  }

  const today = new Date().toISOString().slice(0, 10);
  const viewPath = `profile_views/${viewerId}_${profileOwnerId}_${today}`;
  const analyticsPath = `profile_analytics/${profileOwnerId}`;
  const shardIndex = Math.floor(Math.random() * COUNTER_SHARDS);
  const now = new Date();

  const counted = await withCasRetry(async () => {
    const [existingView, analyticsDoc] = await Promise.all([
      firestoreGetDoc(viewPath, { useAdmin: true }),
      firestoreGetDoc(analyticsPath, { useAdmin: true }),
    ]);
    if (existingView) return false;

    const existingDaily = ((analyticsDoc?.dailyStats as Record<string, { views?: number; reach?: number }>) || {});
    const todayStats = existingDaily[today] || { views: 0, reach: 0 };
    const nextDaily = {
      ...existingDaily,
      [today]: {
        views: Number(todayStats.views || 0) + 1,
        reach: Number(todayStats.reach || 0) + 1,
      },
    };
    const analyticsUpdateTime = typeof analyticsDoc?.__updateTime === 'string' ? analyticsDoc.__updateTime : undefined;
    const analyticsFields = analyticsDoc
      ? { dailyStats: nextDaily, lastUpdated: now }
      : {
          dailyStats: nextDaily,
          topPosts: [],
          demographics: { ageGroups: {}, gender: {}, locations: {}, interests: {} },
          lastUpdated: now,
        };

    try {
      await firestoreCommitWrites([
        {
          update: {
            name: fullFirestoreDocResourceName(viewPath),
            fields: encodeFirestoreFields({
              viewerId,
              profileOwnerId,
              date: today,
              viewedAt: now,
            }),
          },
          currentDocument: { exists: false },
        },
        {
          update: {
            name: fullFirestoreDocResourceName(analyticsPath),
            fields: encodeFirestoreFields(analyticsFields),
          },
          updateMask: { fieldPaths: Object.keys(analyticsFields) },
          ...(analyticsUpdateTime ? { currentDocument: { updateTime: analyticsUpdateTime } } : {}),
        },
        {
          transform: {
            document: fullFirestoreDocResourceName(shardDocPath(analyticsPath, 'totalViews', shardIndex)),
            fieldTransforms: [{ fieldPath: 'value', increment: { integerValue: '1' } }],
          },
        },
        {
          transform: {
            document: fullFirestoreDocResourceName(shardDocPath(analyticsPath, 'totalReach', shardIndex)),
            fieldTransforms: [{ fieldPath: 'value', increment: { integerValue: '1' } }],
          },
        },
      ]);
      return true;
    } catch (err) {
      if (isFirestoreConflictError(err)) {
        const recheck = await firestoreGetDoc(viewPath, { useAdmin: true }).catch(() => null);
        if (recheck) return false;
      }
      throw err;
    }
  });

  return { success: true, counted };
}
