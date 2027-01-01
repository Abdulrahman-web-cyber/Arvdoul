/**
 * shared/levelConfig.cjs — SINGLE SOURCE OF TRUTH for the Arvdoul level system.
 *
 * Consumed by BOTH:
 *   - the client  (src/services/levelSystemService.js, ESM import of a .cjs file)
 *   - Cloud Functions (functions/levelSystem.js, CommonJS require)
 *
 * It is deliberately written as CommonJS with zero runtime dependencies so the
 * same bytes execute in the browser bundle and in the Node 22 function runtime.
 * Previously the level curve, XP rules and reward tables were duplicated in both
 * trees and had already drifted; never reintroduce a second copy.
 */

/* Level curve — 100 levels scaling progressively with mathematical consistency. */
const LEVELS = Array.from({ length: 100 }, (_, i) => {
  const level = i + 1;
  const xpRequired = 50 * level * (level - 1);
  // Coins are purchased-only spending credits. Levels keep their XP curve,
  // titles, achievements and perks, but never mint a cash-redeemable balance.
  const coinReward = 0;
  return { level, xpRequired, coinReward };
});

/* Rank bands across all 100 levels - the blueprint's normative table. */
const RANK_TITLES = [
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

/* Digital Citizenship tiers for platform governance and nation standing. */
const CITIZEN_TIERS = [
  { minLevel: 1, minDays: 0, tier: 'Resident', icon: '🌱', description: 'Registered Arvdoul platform resident' },
  { minLevel: 5, minDays: 7, tier: 'Citizen', icon: '🏛️', description: 'Full democratic voting and community participant' },
  { minLevel: 15, minDays: 30, tier: 'Statesperson', icon: '📜', description: 'Established community pillar and trusted contributor' },
  { minLevel: 30, minDays: 90, tier: 'Senator', icon: '⚖️', description: 'Platform legislative voter and policy proposer' },
  { minLevel: 60, minDays: 180, tier: 'Chancellor', icon: '👑', description: 'High governing council member' },
  { minLevel: 100, minDays: 365, tier: 'Founder', icon: '⭐', description: 'Permanent Founding Citizen of Arvdoul' },
];

/* Feature perks unlocked by level, aligned with the blueprint's unlock
 * framework (section 22). Profile-presentation unlocks and functional gates
 * share this one table so the UI can never advertise a perk that the server
 * does not honour. */
const LEVEL_PERKS = [
  { minLevel: 1, icon: '✏️', title: 'Profile Status', description: 'Set a status and add extra identity customization.' },
  { minLevel: 1, icon: '📄', title: 'Shareable Profile Card', description: 'Share your profile and achievement card.' },
  { minLevel: 1, icon: '🔴', title: 'Live Streaming', description: 'Go live to your followers with viewer chat.' },
  { minLevel: 1, icon: '📌', title: 'Highlights', description: 'Pin content and create profile highlights.' },
  { minLevel: 1, icon: '🎁', title: 'Gift & Tip Identity', description: 'Send and receive virtual gifts with your identity shown on the gift.' },
  { minLevel: 1, icon: '💸', title: 'Creator Withdrawals', description: 'Request a cash payout from available creator earnings (verified account or approved creator tier required).' },
  { minLevel: 1, icon: '📊', title: 'Basic Personal Analytics', description: 'See your own audience and engagement analytics.' },
  { minLevel: 15, icon: '✅', title: 'Verified Priority', description: 'Top Creator standing and verification review.' },
  { minLevel: 20, icon: '🏗️', title: 'Builder Rank', description: 'The Builder rank title and community participation standing.' },
  { minLevel: 1, icon: '🪙', title: 'Coin Store Access', description: 'Buy coin packs from the store (credited at the exact pack value — no bonus).' },
  { minLevel: 100, icon: '⭐', title: 'Ascendant Rank', description: 'The permanent Ascendant rank presentation.' },
];

/* XP award rules (per unit of the action). `dailyCap` prevents farming. */
const XP_RULES = Object.freeze({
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

/**
 * Level thresholds at which privileged features unlock. Every gate in the app
 * (client UI and server enforcement) must read from this object so a perk can
 * never be displayed at one level and enforced at another.
 */
const LEVEL_GATES = Object.freeze({
  publicFollowers: 1,
  creatorProfile: 5,
  liveStreaming: 1,
  withdrawals: 1,
  civicVanguard: 1,
  verifiedPriority: 15,
  diplomaticEnvoy: 1,
  sovereign: 1,
});

/** Concurrent live-viewer ceiling by broadcaster level. */
const LIVE_VIEWER_LIMITS = Object.freeze({
  5: 50,
  10: 100,
  20: 200,
  30: 500,
  50: 1000,
});

function getLiveViewerLimit(level = 1) {
  const numeric = Number(level);
  if (!Number.isFinite(numeric)) return LIVE_VIEWER_LIMITS[5];
  const thresholds = Object.keys(LIVE_VIEWER_LIMITS).map(Number).sort((a, b) => a - b);
  let limit = LIVE_VIEWER_LIMITS[thresholds[0]];
  for (const threshold of thresholds) {
    if (numeric >= threshold) limit = LIVE_VIEWER_LIMITS[threshold];
  }
  return limit;
}

/**
 * Passport visa-stamp thresholds. Kept here with the other gates so the
 * passport service never restates a gate number in a description string.
 */
const PASSPORT_STAMP_GATES = Object.freeze({
  civicStreak: 7,
  honorsAchievements: 3,
  honorsTitles: 1,
});

/**
 * Multidimensional eligibility for civic/royal titles (blueprint 31-32).
 * Level alone is deliberately insufficient: reputation, contribution,
 * influence and sustained active days are all required. Use these rules
 * instead of hard-coding thresholds into UI.
 */
const ROYAL_ELIGIBILITY = Object.freeze({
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

const MAX_LEVEL = LEVELS[LEVELS.length - 1].level;

/**
 * Pure: evaluate eligibility for a civic/royal title.
 * `stats` carries the independently-tracked dimensions; a missing dimension
 * fails its requirement (no silent pass-through).
 *
 * @returns {{eligible: boolean, title: string, missing: string[]}}
 */
function getRoyalEligibility(titleName, stats = {}) {
  const rule = ROYAL_ELIGIBILITY[titleName];
  if (!rule) return { eligible: false, title: titleName, missing: ['unknown title'] };

  const level = Number(stats.level) || 0;
  const activeDays = Number(stats.activeDaysCount !== undefined ? stats.activeDaysCount : stats.activeDays) || 0;
  const reputation = Number(stats.reputationScore !== undefined ? stats.reputationScore : stats.reputation) || 0;
  const contribution = Number(stats.contributionScore !== undefined ? stats.contributionScore : stats.contribution) || 0;
  const influence = Number(stats.influenceScore !== undefined ? stats.influenceScore : stats.influence) || 0;
  const achievements = Number(
    stats.achievementsCount !== undefined
      ? stats.achievementsCount
      : (Array.isArray(stats.achievements) ? stats.achievements.length : stats.achievements)
  ) || 0;
  const standingRaw = stats.policyStanding || stats.accountStanding || stats.accountStatus;
  const standing = typeof standingRaw === 'string' ? standingRaw.toLowerCase() : standingRaw;

  const missing = [];
  if (level < rule.minLevel) missing.push('level');
  if (activeDays < rule.minActiveDays) missing.push('activeDays');
  if (reputation < rule.minReputation) missing.push('reputation');
  if (contribution < rule.minContribution) missing.push('contribution');
  if (influence < rule.minInfluence) missing.push('influence');
  if (achievements < rule.minAchievements) missing.push('achievements');
  // Fail closed: a royal title requires a standing that is *affirmatively* good.
  // The account vocabulary (`accountStatus`) says 'active'; the policy
  // vocabulary (`policyStanding`) says 'good'. An absent signal is NOT good
  // standing — the previous `standing !== undefined && ...` check let a caller
  // that forgot to pass a standing silently grant the title.
  const GOOD_STANDING = ['good', 'active'];
  if (rule.requiresGoodStanding && !GOOD_STANDING.includes(standing)) {
    missing.push('policyStanding');
  }

  return { eligible: missing.length === 0, title: titleName, missing };
}

/** Pure: rank title for a level. */
function getRankTitle(level) {
  let title = RANK_TITLES[0].title;
  for (const rank of RANK_TITLES) {
    if (level >= rank.minLevel) title = rank.title;
  }
  return title;
}

/** Pure: perks unlocked at a level. */
function getPerksForLevel(level) {
  return LEVEL_PERKS.filter((p) => level >= p.minLevel);
}

/** Pure: compute level info from total XP. */
function getLevelInfo(experience) {
  const xp = Math.max(0, Number(experience) || 0);
  let level = LEVELS[0].level;
  let current = LEVELS[0];
  let next = LEVELS[1] || null;

  for (let i = 0; i < LEVELS.length; i++) {
    if (xp >= LEVELS[i].xpRequired) {
      current = LEVELS[i];
      level = current.level;
      next = LEVELS[i + 1] || null;
    } else {
      break;
    }
  }

  const isMaxLevel = !next;
  const xpIntoLevel = xp - current.xpRequired;
  const xpToNext = next ? Math.max(0, next.xpRequired - xp) : 0;
  const span = next ? next.xpRequired - current.xpRequired : 1;
  const progress = next ? Math.min(100, Math.max(0, (xpIntoLevel / span) * 100)) : 100;

  return {
    level,
    title: getRankTitle(level),
    currentLevelXp: current.xpRequired,
    nextLevelXp: next ? next.xpRequired : null,
    xpIntoLevel,
    xpToNext,
    progress: Math.round(progress * 10) / 10,
    isMaxLevel,
  };
}

/** Pure: total coin rewards across all reached levels (for display). */
function getLifetimeRewards(level) {
  return LEVELS.filter((l) => l.level <= level).reduce((sum, l) => sum + l.coinReward, 0);
}

/** Pure: coin reward granted when advancing from `beforeLevel` to `afterLevel`. */
function getLevelUpReward(beforeLevel, afterLevel) {
  if (afterLevel <= beforeLevel) return 0;
  return LEVELS.filter((l) => l.level > beforeLevel && l.level <= afterLevel).reduce(
    (sum, l) => sum + l.coinReward,
    0
  );
}

/**
 * Pure: highest citizen tier the account has reached.
 * A tier requires BOTH the level and the number of active days; meeting only
 * one of the two is not enough (otherwise a brand-new level-1 account would
 * reach Founder purely through elapsed days).
 */
function getCitizenTier(level = 1, activeDaysCount = 0) {
  const lvl = Math.max(1, Number(level) || 1);
  const days = Math.max(0, Number(activeDaysCount) || 0);
  let matched = CITIZEN_TIERS[0];
  for (const c of CITIZEN_TIERS) {
    if (lvl >= c.minLevel && days >= c.minDays) {
      matched = c;
    }
  }
  return matched;
}

/**
 * Pure: creator capabilities, decoupled from raw XP grinding so approved
 * creators can stream/monetize without hitting a raw level threshold.
 */
function getCreatorCapabilities(profile) {
  if (!profile) {
    return {
      isCreator: false,
      creatorTier: 'standard',
      canStream: false,
      canStreamLive: false,
      canMonetize: false,
      canReceiveTips: false,
      canWithdraw: false,
      canCreateShop: false,
      canSellMerch: false,
      hasPrioritySupport: false,
      payoutCommissionRate: 0.15,
    };
  }

  const rawTier = (profile.creatorTier || '').toLowerCase();
  const isNoneOrStandard = !rawTier || rawTier === 'none' || rawTier === 'standard';
  const isCreator = Boolean(
    profile.isCreator ||
    (!isNoneOrStandard) ||
    profile.creatorStatus === 'approved'
  );
  const tier = isCreator ? (rawTier || 'creator') : 'standard';
  const tierMeta = CREATOR_TIERS[tier] || CREATOR_TIERS.standard;
  const parsedLevel = profile.level === undefined || profile.level === null
    ? 1
    : Number(profile.level);
  const level = Number.isFinite(parsedLevel) ? parsedLevel : 0;
  const followers = Number(profile.followerCount) || 0;
  const isVerified = Boolean(profile.isVerified || profile.verified || profile.verificationBadge);
  const isPartnerOrElite = tier === 'partner' || tier === 'elite';

  return {
    isCreator,
    creatorTier: tier,
    canStream: isCreator || level >= LEVEL_GATES.liveStreaming,
    canStreamLive: isCreator || level >= LEVEL_GATES.liveStreaming,
    canMonetize: isCreator || level >= LEVEL_GATES.withdrawals,
    canReceiveTips: isCreator || followers >= 10 || level >= 1,
    canCreateShop: isCreator || level >= 1,
    canSellMerch: isCreator || level >= 1,
    canWithdraw: isVerified || isPartnerOrElite || level >= LEVEL_GATES.withdrawals,
    hasPrioritySupport: isPartnerOrElite || isVerified,
    // Falls back to the canonical platform fee, never a second literal: every
    // tier charges 20%, so a missing tier must not display 15%.
    payoutCommissionRate: tierMeta ? tierMeta.commissionRate : GIFT_PLATFORM_FEE_RATE,
  };
}

/** Pure: does a given capability gate pass? Reads LEVEL_GATES. */
function meetsLevelGate(gateName, level) {
  const required = LEVEL_GATES[gateName];
  if (required === undefined) return false;
  const parsed = level === undefined || level === null ? 1 : Number(level);
  return Number.isFinite(parsed) && parsed >= required;
}

/**
 * The single definition of the profile identity badge. A creator badge
 * outranks the civic one; the civic label comes from the canonical citizen
 * tiers so a profile can never claim a standing its level has not reached.
 */
function getIdentityBadge(level, options = {}) {
  const lvl = Math.max(1, Number(level) || 1);
  const { isCreator = false, activeDaysCount = 0 } = options;

  if (isCreator || lvl >= LEVEL_GATES.creatorProfile) {
    return {
      kind: 'creator',
      label: lvl >= LEVEL_GATES.verifiedPriority ? 'Top Creator' : 'Creator',
      tone: 'amber',
    };
  }

  return {
    kind: 'citizen',
    label: getCitizenTier(lvl, activeDaysCount).tier,
    tone: lvl >= LEVEL_GATES.publicFollowers ? 'emerald' : 'slate',
  };
}

/** Level-band gradient token for a level badge, keyed off the canonical ranks. */
function getLevelBandColor(level) {
  const lvl = Math.max(1, Number(level) || 1);
  if (lvl >= 75) return 'from-fuchsia-400 via-purple-500 to-indigo-600';
  if (lvl >= 50) return 'from-yellow-400 via-amber-500 to-orange-500';
  if (lvl >= 30) return 'from-red-400 via-rose-500 to-pink-600';
  if (lvl >= 20) return 'from-purple-400 via-pink-500 to-rose-500';
  if (lvl >= 10) return 'from-blue-400 via-cyan-500 to-teal-500';
  if (lvl >= 5) return 'from-green-400 via-emerald-500 to-teal-500';
  return 'from-gray-400 via-gray-500 to-gray-600';
}

/**
 * Part 2: Categorized Canonical Achievements Catalog.
 * Server-validated, versioned, auditable, and idempotent.
 */
const ACHIEVEMENTS_CATALOG = Object.freeze([
  // Progression
  {
    id: 'arrival_complete',
    category: 'progression',
    title: 'Arrival Complete',
    description: 'Advance from Arrival to Resident standing (Level 5).',
    icon: '🌱',
    points: 50,
    rarity: 'Common',
    criteriaVersion: 1,
    criteria: { minLevel: 5 },
  },
  {
    id: 'established_citizen',
    category: 'progression',
    title: 'Established Citizen',
    description: 'Reach Level 10.',
    icon: '🏛️',
    points: 100,
    rarity: 'Uncommon',
    criteriaVersion: 1,
    criteria: { minLevel: 10 },
  },
  {
    id: 'builder_rank',
    category: 'progression',
    title: 'Master Builder',
    description: 'Reach Level 20.',
    icon: '🏗️',
    points: 250,
    rarity: 'Rare',
    criteriaVersion: 1,
    criteria: { minLevel: 20 },
  },
  {
    id: 'century_ascendant',
    category: 'progression',
    title: 'Ascendant Century',
    description: 'Reach the pinnacle Level 100 and attain Ascendant citizenship.',
    icon: '⭐',
    points: 1000,
    rarity: 'Mythic',
    criteriaVersion: 1,
    criteria: { minLevel: 100 },
  },
  {
    id: 'active_week',
    category: 'progression',
    title: 'Weekly Dedication',
    description: 'Maintain a verified 7-day active participation streak.',
    icon: '🔥',
    points: 75,
    rarity: 'Common',
    criteriaVersion: 1,
    criteria: { minStreak: 7 },
  },
  {
    id: 'active_month',
    category: 'progression',
    title: 'Monthly Constancy',
    description: 'Maintain a verified 30-day active participation streak.',
    icon: '⚡',
    points: 300,
    rarity: 'Rare',
    criteriaVersion: 1,
    criteria: { minStreak: 30 },
  },
  {
    id: 'century_streak',
    category: 'progression',
    title: 'Centurion Streak',
    description: 'Reach 100 consecutive active calendar days in Arvdoul.',
    icon: '👑',
    points: 1000,
    rarity: 'Legendary',
    criteriaVersion: 1,
    criteria: { minStreak: 100 },
  },

  // Creation
  {
    id: 'first_broadcast',
    category: 'creation',
    title: 'First Signal',
    description: 'Publish your first verified post or spark to the nation.',
    icon: '📡',
    points: 25,
    rarity: 'Common',
    criteriaVersion: 1,
    criteria: { minPosts: 1 },
  },
  {
    id: 'prolific_creator',
    category: 'creation',
    title: 'Prolific Voice',
    description: 'Publish 50 original creations across posts, sparks, and stories.',
    icon: '📜',
    points: 200,
    rarity: 'Uncommon',
    criteriaVersion: 1,
    criteria: { minPosts: 50 },
  },
  {
    id: 'viral_moment',
    category: 'creation',
    title: 'National Resonance',
    description: 'Achieve 1,000 genuine likes across your creations.',
    icon: '💫',
    points: 350,
    rarity: 'Rare',
    criteriaVersion: 1,
    criteria: { minLikes: 1000 },
  },
  {
    id: 'first_vibe',
    category: 'creation',
    title: 'First Vibe',
    description: 'Publish your first Vibe.',
    icon: '✨',
    points: 30,
    rarity: 'Common',
    criteriaVersion: 1,
    criteria: { minStories: 1 },
  },
  {
    id: 'vibe_milestone_creator',
    category: 'creator',
    title: 'Rising Signal',
    description: 'Reach 100 genuine views on one of your Vibes.',
    icon: '📈',
    points: 150,
    rarity: 'Rare',
    criteriaVersion: 1,
    criteria: { minVibeViews: 100 },
  },
  {
    id: 'vibe_reactor',
    category: 'social',
    title: 'Spark Responder',
    description: 'React to 10 Vibes across the community.',
    icon: '🔥',
    points: 40,
    rarity: 'Common',
    criteriaVersion: 1,
    criteria: { minVibeReactions: 10 },
  },
  {
    id: 'vibe_conversationalist',
    category: 'social',
    title: 'Vibe Conversationalist',
    description: 'Send 5 direct Vibe replies to start conversations.',
    icon: '💬',
    points: 60,
    rarity: 'Uncommon',
    criteriaVersion: 1,
    criteria: { minVibeReplies: 5 },
  },
  {
    id: 'vibe_supporter',
    category: 'economy',
    title: 'Vibe Patron',
    description: 'Send a coin gift to support a Vibe creator.',
    icon: '🎁',
    points: 75,
    rarity: 'Uncommon',
    criteriaVersion: 1,
    criteria: { minVibeGiftsSent: 1 },
  },

  // Creator
  {
    id: 'creator_status',
    category: 'creator',
    title: 'Accredited Creator',
    description: 'Complete creator onboarding and obtain verified Creator status.',
    icon: '🎨',
    points: 150,
    rarity: 'Uncommon',
    criteriaVersion: 1,
    criteria: { isCreator: true },
  },
  {
    id: 'first_live_stream',
    category: 'creator',
    title: 'Live Broadcaster',
    description: 'Host your first live broadcast session.',
    icon: '🔴',
    points: 100,
    rarity: 'Uncommon',
    criteriaVersion: 1,
    criteria: { hostedLive: true },
  },

  // Community
  {
    id: 'civic_voter',
    category: 'community',
    title: 'Civic Participant',
    description: 'Participate and cast votes in 5 community proposals or polls.',
    icon: '🗳️',
    points: 100,
    rarity: 'Common',
    criteriaVersion: 1,
    criteria: { pollVotes: 5 },
  },
  {
    id: 'helpful_citizen',
    category: 'community',
    title: 'Guardian of Peace',
    description: 'Provide 25 constructive and verified community comments.',
    icon: '🤝',
    points: 150,
    rarity: 'Uncommon',
    criteriaVersion: 1,
    criteria: { commentsCount: 25 },
  },

  // Exploration & Social
  {
    id: 'nation_explorer',
    category: 'exploration',
    title: 'Nation Explorer',
    description: 'Discover and inspect 20 distinct citizen profiles.',
    icon: '🧭',
    points: 50,
    rarity: 'Common',
    criteriaVersion: 1,
    criteria: { profilesVisited: 20 },
  },
  {
    id: 'social_architect',
    category: 'social',
    title: 'Social Architect',
    description: 'Establish 20 mutual connections in the social graph.',
    icon: '🌐',
    points: 200,
    rarity: 'Rare',
    criteriaVersion: 1,
    criteria: { friendsCount: 20 },
  },

  // Economy
  {
    id: 'first_patron',
    category: 'economy',
    title: 'Generous Patron',
    description: 'Support a creator by sending your first coin gift.',
    icon: '🎁',
    points: 50,
    rarity: 'Common',
    criteriaVersion: 1,
    criteria: { giftsSent: 1 },
  },
  {
    id: 'coin_magnate',
    category: 'economy',
    title: 'Sovereign Reserve',
    description: 'Accumulate a verified total of 2,500 coins earned through creation.',
    icon: '🪙',
    points: 500,
    rarity: 'Rare',
    criteriaVersion: 1,
    criteria: { lifetimeCoinsEarned: 2500 },
  },

  // Citizenship & Historical
  {
    id: 'passport_holder',
    category: 'citizenship',
    title: 'Passport Holder',
    description: 'Establish your official Arvdoul Digital Passport.',
    icon: '📘',
    points: 100,
    rarity: 'Common',
    criteriaVersion: 1,
    criteria: { hasPassport: true },
  },
  {
    id: 'state_noble',
    category: 'citizenship',
    title: 'Crown Recognized',
    description: 'Qualify for and attain the civic rank of Duke or King/Queen.',
    icon: '👑',
    points: 1000,
    rarity: 'Mythic',
    criteriaVersion: 1,
    criteria: { isRoyal: true },
  },
  {
    id: 'founding_pioneer',
    category: 'historical',
    title: 'Pioneer Citizen',
    description: 'One of the founding members of the Arvdoul Digital Nation.',
    icon: '🛡️',
    points: 250,
    rarity: 'Legendary',
    criteriaVersion: 1,
    criteria: { isPioneer: true },
  },
]);

/**
 * Part 2: Standardized Titles Catalog by Domain.
 * Represents recognized civic, creator, community, economic, and historical standing.
 * Strictly non-purchasable with zero pay-to-legitimacy.
 */
const TITLES_CATALOG = Object.freeze({
  // Creation Domain
  creator: {
    id: 'creator',
    domain: 'creation',
    name: 'Creator',
    icon: '🎨',
    description: 'Recognized creator producing original works in Arvdoul.',
    minLevel: 1,
    criteria: { isCreator: true },
  },
  visionary: {
    id: 'visionary',
    domain: 'creation',
    name: 'Visionary',
    icon: '🔮',
    description: 'Forward-thinking creator shaping cultural movements.',
    minLevel: 1,
    criteria: { minLevel: 1, minCreations: 50 },
  },
  builder: {
    id: 'builder',
    domain: 'creation',
    name: 'Builder',
    icon: '🏗️',
    description: 'Active platform contributor building tools and communities.',
    minLevel: 1,
    criteria: { minLevel: 1 },
  },

  // Community Domain
  helper: {
    id: 'helper',
    domain: 'community',
    name: 'Helper',
    icon: '🤝',
    description: 'Trusted citizen supporting newcomers and answering questions.',
    minLevel: 1,
    criteria: { minContribution: 20 },
  },
  mentor: {
    id: 'mentor',
    domain: 'community',
    name: 'Mentor',
    icon: '📜',
    description: 'Guiding light providing educational and community leadership.',
    minLevel: 1,
    criteria: { minContribution: 60, minReputation: 60 },
  },
  community_leader: {
    id: 'community_leader',
    domain: 'community',
    name: 'Community Leader',
    icon: '🏛️',
    description: 'Elected or recognized head of an active Arvdoul community.',
    minLevel: 1,
    criteria: { minContribution: 80, minInfluence: 60 },
  },

  // Civic / Ceremonial Domain (strictly governed by multidimensional criteria)
  resident: {
    id: 'resident',
    domain: 'civic',
    name: 'Resident',
    icon: '🌱',
    description: 'Registered platform resident of Arvdoul.',
    minLevel: 1,
    criteria: { minLevel: 1 },
  },
  citizen: {
    id: 'citizen',
    domain: 'civic',
    name: 'Citizen',
    icon: '🏛️',
    description: 'Full voting citizen of the digital nation.',
    minLevel: 1,
    criteria: { minLevel: 1, minActiveDays: 7 },
  },
  statesperson: {
    id: 'statesperson',
    domain: 'civic',
    name: 'Statesperson',
    icon: '📜',
    description: 'Established civic pillar and trusted community contributor.',
    minLevel: 1,
    criteria: { minLevel: 1, minActiveDays: 30 },
  },
  senator: {
    id: 'senator',
    domain: 'civic',
    name: 'Senator',
    icon: '⚖️',
    description: 'Platform legislative voter and constitutional policy proposer.',
    minLevel: 1,
    criteria: { minLevel: 1, minActiveDays: 90 },
  },
  chancellor: {
    id: 'chancellor',
    domain: 'civic',
    name: 'Chancellor',
    icon: '👑',
    description: 'High governing council member of the nation.',
    minLevel: 1,
    criteria: { minLevel: 1, minActiveDays: 180 },
  },
  duke: {
    id: 'duke',
    domain: 'civic',
    name: 'Duke',
    icon: '⚜️',
    description: 'Noble rank requiring proven reputation, high contribution, and sustained active days.',
    minLevel: 70,
    criteria: ROYAL_ELIGIBILITY.duke,
  },
  king: {
    id: 'king',
    domain: 'civic',
    name: 'King / Queen',
    icon: '👑',
    description: 'Highest ceremonial sovereign rank. Demands apex trust, exceptional civic contribution, and years of standing.',
    minLevel: 90,
    criteria: ROYAL_ELIGIBILITY.king,
  },

  // Historical Domain
  founder: {
    id: 'founder',
    domain: 'historical',
    name: 'Founding Citizen',
    icon: '⭐',
    description: 'Pioneer citizen present during Arvdoul genesis.',
    minLevel: 1,
    criteria: { isFounder: true },
  },
  pioneer: {
    id: 'pioneer',
    domain: 'historical',
    name: 'Pioneer',
    icon: '🛡️',
    description: 'Early adopter who shaped the early network.',
    minLevel: 1,
    criteria: { isPioneer: true },
  },
});

/**
 * Public Reputation Standing Bands.
 * Measures trust, integrity, conduct, and reliability.
 * Internal security and risk formulas remain unexposed.
 */
const REPUTATION_BANDS = Object.freeze([
  { minScore: 90, label: 'Exceptional', color: 'emerald', description: 'Impeccable conduct, verified authenticity, trusted community pillar.' },
  { minScore: 75, label: 'Highly Trusted', color: 'blue', description: 'Consistently positive track record and high integrity.' },
  { minScore: 60, label: 'Trusted', color: 'cyan', description: 'Established positive platform history and good standing.' },
  { minScore: 40, label: 'Established', color: 'indigo', description: 'Active citizen with verified account integrity.' },
  { minScore: 20, label: 'Developing', color: 'amber', description: 'Building trust and community participation.' },
  { minScore: 0,  label: 'Unestablished', color: 'slate', description: 'New account or unverified conduct record.' },
]);

function getReputationBand(score = 0) {
  const num = Math.max(0, Math.min(100, Number(score) || 0));
  for (const band of REPUTATION_BANDS) {
    if (num >= band.minScore) return band;
  }
  return REPUTATION_BANDS[REPUTATION_BANDS.length - 1];
}

/**
 * Influence Bands: Genuine reach and impact (not raw followers).
 */
const INFLUENCE_BANDS = Object.freeze([
  { minScore: 85, label: 'National Reach', color: 'fuchsia' },
  { minScore: 70, label: 'Community Beacon', color: 'purple' },
  { minScore: 50, label: 'Resonant Voice', color: 'blue' },
  { minScore: 25, label: 'Growing Presence', color: 'cyan' },
  { minScore: 0,  label: 'Emerging', color: 'slate' },
]);

function getInfluenceBand(score = 0) {
  const num = Math.max(0, Math.min(100, Number(score) || 0));
  for (const band of INFLUENCE_BANDS) {
    if (num >= band.minScore) return band;
  }
  return INFLUENCE_BANDS[INFLUENCE_BANDS.length - 1];
}

/**
 * Contribution Bands: Ecosystem value (not money spent).
 */
const CONTRIBUTION_BANDS = Object.freeze([
  { minScore: 85, label: 'Pillar of Arvdoul', color: 'emerald' },
  { minScore: 70, label: 'Distinguished Contributor', color: 'teal' },
  { minScore: 50, label: 'Active Helper', color: 'green' },
  { minScore: 25, label: 'Community Contributor', color: 'cyan' },
  { minScore: 0,  label: 'Participant', color: 'slate' },
]);

function getContributionBand(score = 0) {
  const num = Math.max(0, Math.min(100, Number(score) || 0));
  for (const band of CONTRIBUTION_BANDS) {
    if (num >= band.minScore) return band;
  }
  return CONTRIBUTION_BANDS[CONTRIBUTION_BANDS.length - 1];
}

/**
 * Creator Tiers & Classification.
 */
// Creator tiers describe presentation and product access. The initial
// commercial revenue share is the same 80/20 policy for every tier so a tier
// change can never silently rewrite an already-earned transaction. Any future
// per-tier rate must be a versioned rate record stored on each earning.
const CREATOR_TIERS = Object.freeze({
  standard: { id: 'standard', name: 'Standard Citizen', commissionRate: 0.20 },
  creator: { id: 'creator', name: 'Accredited Creator', commissionRate: 0.20 },
  advanced: { id: 'advanced', name: 'Advanced Creator', commissionRate: 0.20 },
  professional: { id: 'professional', name: 'Professional Creator', commissionRate: 0.20 },
  elite: { id: 'elite', name: 'Elite Creator', commissionRate: 0.20 },
  partner: { id: 'partner', name: 'Partner Creator', commissionRate: 0.20 },
});

/**
 * Financial Ledger Transaction States (Blueprint §39).
 */
const TRANSACTION_STATES = Object.freeze({
  INITIATED: 'INITIATED',
  PENDING: 'PENDING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  REFUNDED: 'REFUNDED',
  DISPUTED: 'DISPUTED',
  HELD: 'HELD',
});

/**
 * LEGACY display-only coin reference rate.
 *
 * Coins are not a cash balance and are not convertible to money. This constant
 * is retained only for old read models and historical analytics; no payout,
 * withdrawal or creator earning may be derived from it. New creator earnings
 * come from the verified purchase allocation that funded the spend.
 */
const COINS_PER_DOLLAR = 200;

/**
 * Maximum coin amount a single client-initiated money operation may move.
 * Shared so the marketplace cannot advertise a listing the purchase callable
 * will permanently reject.
 */
const MAX_COIN_OPERATION = 10000;

/**
 * Minimum coin amount a withdrawal request may specify — SINGLE SOURCE OF TRUTH.
 *
 * The payout server (functions/monetization.js requestWithdrawal) rejects any
 * request below this, and the wallet UIs read it for their min/validation so the
 * client can never advertise a lower threshold than the server enforces.
 */
// Legacy coin-era threshold, kept only so old read models can identify the
// retired value. Creator cash payouts use MIN_CREATOR_PAYOUT_MINOR below.
const MIN_WITHDRAWAL_COINS = 5000;

/**
 * Virtual gift catalog — SINGLE SOURCE OF TRUTH.
 *
 * The server (functions/monetization.js sendGift) prices a gift from
 * DEFAULT_GIFT_TYPES; every client picker must show the same types and amounts
 * or it will render a button whose cost (or even existence) the server rejects.
 * `type` is the wire id, `id` the picker key, `coins` the price.
 */
const GIFT_CATALOG = Object.freeze([
  Object.freeze({ type: 'rose',    id: 'rose',    name: 'Rose',    emoji: '🌹', coins: 5 }),
  Object.freeze({ type: 'heart',   id: 'heart',   name: 'Heart',   emoji: '💖', coins: 10 }),
  Object.freeze({ type: 'star',    id: 'star',    name: 'Star',    emoji: '⭐', coins: 25 }),
  Object.freeze({ type: 'crown',   id: 'crown',   name: 'Crown',   emoji: '👑', coins: 50 }),
  Object.freeze({ type: 'diamond', id: 'diamond', name: 'Diamond', emoji: '💎', coins: 100 }),
  Object.freeze({ type: 'rocket',  id: 'rocket',  name: 'Rocket',  emoji: '🚀', coins: 500 }),
  Object.freeze({ type: 'galaxy',  id: 'galaxy',  name: 'Galaxy',  emoji: '🌌', coins: 1000 }),
]);

/** Gift prices keyed by type, for the server's DEFAULT_GIFT_TYPES shape. */
const GIFT_VALUES = Object.freeze(
  GIFT_CATALOG.reduce((acc, gift) => { acc[gift.type] = gift.coins; return acc; }, {})
);

/**
 * Coin top-up packages — SINGLE SOURCE OF TRUTH.
 * The server credits `coins` for `priceUsdCents`; every store surface reads this
 * so the client can never advertise a package the server cannot price (or a
 * different price). Ids are the wire ids accepted by purchaseCoins.
 */
const COIN_PACKAGES = Object.freeze([
  Object.freeze({ id: 'coins_100',  coins: 100,  priceUsdCents: 99 }),
  Object.freeze({ id: 'coins_500',  coins: 500,  priceUsdCents: 479 }),
  Object.freeze({ id: 'coins_1200', coins: 1200, priceUsdCents: 999 }),
  Object.freeze({ id: 'coins_2500', coins: 2500, priceUsdCents: 1999 }),
  Object.freeze({ id: 'coins_5000', coins: 5000, priceUsdCents: 3999 }),
]);

/** Coin packages keyed by id, for the server's lookup shape. */
const COIN_PACKAGES_BY_ID = Object.freeze(
  COIN_PACKAGES.reduce((acc, pkg) => { acc[pkg.id] = { coins: pkg.coins, priceUsdCents: pkg.priceUsdCents }; return acc; }, {})
);

/**
 * Subscription tiers — SINGLE SOURCE OF TRUTH.
 * `coinsPerMonth` is the monthly grant the server credits; `priceUsdCents` is
 * the Stripe unit amount created at subscribe time.
 */
const SUBSCRIPTION_TIERS = Object.freeze({
  // Grants are deliberately worth less than the cash price at the payout
  // rate (COINS_PER_DOLLAR). Otherwise a subscriber can withdraw more than
  // they paid, which is an unbounded arbitrage rather than revenue.
  basic: Object.freeze({ priceUsdCents: 499, coinsPerMonth: 400 }),
  pro: Object.freeze({ priceUsdCents: 999, coinsPerMonth: 1200 }),
  premium: Object.freeze({ priceUsdCents: 1999, coinsPerMonth: 3000 }),
});

/** Grace period window (72 hours) for past_due renewals before revoking subscription benefits. */
const SUBSCRIPTION_GRACE_PERIOD_MS = 72 * 3600 * 1000;

function toEpochMsSafe(value) {
  if (value == null) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value._seconds === 'number') return value._seconds * 1000;
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Resolve deterministic subscription entitlement including 72-hour past_due grace window.
 */
function resolveSubscriptionEntitlement(sub, nowMs = Date.now()) {
  if (!sub || typeof sub !== 'object') {
    return {
      active: false,
      status: 'none',
      tier: null,
      inGracePeriod: false,
      gracePeriodEndsAtMs: null,
    };
  }
  const status = String(sub.status || 'none').toLowerCase();
  const tier = sub.tier || null;
  const periodEndMs = toEpochMsSafe(sub.currentPeriodEnd);

  if (status === 'active' || status === 'trialing') {
    const active = periodEndMs === 0 || periodEndMs > nowMs;
    return {
      active,
      status,
      tier: active ? tier : null,
      inGracePeriod: false,
      gracePeriodEndsAtMs: null,
    };
  }

  if (status === 'past_due') {
    const explicitGraceMs = toEpochMsSafe(sub.gracePeriodEndsAt);
    const failedAtMs = toEpochMsSafe(sub.lastPaymentFailedAt);
    const gracePeriodEndsAtMs = explicitGraceMs > 0
      ? explicitGraceMs
      : (failedAtMs > 0 ? failedAtMs + SUBSCRIPTION_GRACE_PERIOD_MS : 0);
    const inGracePeriod = gracePeriodEndsAtMs > nowMs;
    return {
      active: inGracePeriod,
      status,
      tier: inGracePeriod ? tier : null,
      inGracePeriod,
      gracePeriodEndsAtMs: gracePeriodEndsAtMs || null,
    };
  }

  return {
    active: false,
    status,
    tier: null,
    inGracePeriod: false,
    gracePeriodEndsAtMs: null,
  };
}

/**
 * Platform commission retained from each virtual gift. The creator receives
 * `gross - floor(gross * rate)`; the remainder is recorded in
 * `platform_revenue` and the ledger. 20% keeps gifts sustainable without
 * making the creator experience feel punitive.
 */
const GIFT_PLATFORM_FEE_RATE = 0.2;

/** Creator share of the eligible net monetary value of a purchased-coin gift. */
const CREATOR_SHARE_RATE = 0.8;
const CREATOR_SHARE_RATE_VERSION = 1;
const COMMISSION_POLICY_VERSION = 1;
const MAX_CREATOR_COMMISSION_RATE = 0.85;

/** Creator cash payouts: supported currency and minimum payout in minor units. */
const CREATOR_PAYOUT_CURRENCIES = Object.freeze(['USD']);
const MIN_CREATOR_PAYOUT_MINOR = 1000; // USD $10.00
const MAX_CREATOR_PAYOUT_MINOR = 500000; // USD $5,000.00 per request
const CREATOR_PAYOUT_HOLD_DAYS = 7;
const EXTENDED_CREATOR_HOLD_DAYS = 14;
const HIGH_VALUE_CREATOR_TX_MINOR = 25000; // $250.00 USD triggers extended reserve hold
const COIN_ALLOCATION_METHOD = 'fifo';

const buildCoinBackedPolicy = (category) => Object.freeze({
  category,
  creatorRate: CREATOR_SHARE_RATE,
  platformRate: Number((1 - CREATOR_SHARE_RATE).toFixed(4)),
  calculationBase: 'eligible_net_settlement',
  processingCostResponsibility: 'platform_deducted_before_coin_backing',
  refundResponsibility: 'clawback_against_unspent_coins_or_creator_hold',
  defaultHoldDays: CREATOR_PAYOUT_HOLD_DAYS,
  minPayoutMinor: MIN_CREATOR_PAYOUT_MINOR,
  currency: 'USD',
  policyVersion: COMMISSION_POLICY_VERSION,
});

/**
 * Authoritative versioned commission policies keyed by transaction category.
 * Every settlement snapshots its resolved policy onto the ledger so historical
 * transactions remain invariant across future policy updates.
 */
const COMMISSION_POLICIES = Object.freeze({
  post_gift: buildCoinBackedPolicy('post_gift'),
  gift: buildCoinBackedPolicy('gift'),
  message_gift: buildCoinBackedPolicy('message_gift'),
  vibe_gift: buildCoinBackedPolicy('vibe_gift'),
  live_gift: buildCoinBackedPolicy('live_gift'),
  live_tip: buildCoinBackedPolicy('live_tip'),
  tip: buildCoinBackedPolicy('tip'),
  creator_tip: buildCoinBackedPolicy('creator_tip'),
  pay_per_view: buildCoinBackedPolicy('pay_per_view'),
  marketplace_sale: buildCoinBackedPolicy('marketplace_sale'),
  event_ticket: buildCoinBackedPolicy('event_ticket'),
  brand_collab: buildCoinBackedPolicy('brand_collab'),
  ad_share: Object.freeze({
    category: 'ad_share',
    creatorRate: 0.35,
    platformRate: 0.65,
    calculationBase: 'ad_gross_with_platform_floor',
    processingCostResponsibility: 'platform_floor_deducted_first',
    refundResponsibility: 'platform_dispute_reserve_and_hold',
    defaultHoldDays: CREATOR_PAYOUT_HOLD_DAYS,
    minPayoutMinor: MIN_CREATOR_PAYOUT_MINOR,
    currency: 'USD',
    policyVersion: COMMISSION_POLICY_VERSION,
  }),
  default: buildCoinBackedPolicy('default'),
});

/**
 * Resolve a transaction category's commission policy with bounded safety validation.
 */
const resolveCommissionPolicy = (sourceType, override = null) => {
  const key = String(sourceType || 'default').trim().toLowerCase();
  const base = COMMISSION_POLICIES[key] || COMMISSION_POLICIES.default;
  if (!override || typeof override !== 'object') {
    return base;
  }
  const rawRate = Number(override.creatorRate);
  const safeCreatorRate = Number.isFinite(rawRate)
    ? Math.max(0, Math.min(rawRate, MAX_CREATOR_COMMISSION_RATE))
    : base.creatorRate;
  const rawHoldDays = Number(override.defaultHoldDays);
  const safeHoldDays = Number.isFinite(rawHoldDays)
    ? Math.max(1, Math.min(Math.round(rawHoldDays), 45))
    : base.defaultHoldDays;
  return Object.freeze({
    ...base,
    creatorRate: safeCreatorRate,
    platformRate: Number((1 - safeCreatorRate).toFixed(4)),
    defaultHoldDays: safeHoldDays,
    policyVersion: Number(override.policyVersion) || base.policyVersion,
  });
};

/**
 * Deterministic risk-based reserve hold window for newly accrued creator earnings.
 */
const computeRiskAdjustedHoldDays = ({
  defaultHoldDays = CREATOR_PAYOUT_HOLD_DAYS,
  hasPayoutHold = false,
  hasRecentDispute = false,
  amountMinor = 0,
} = {}) => {
  const baseDays = Math.max(1, Math.round(Number(defaultHoldDays) || CREATOR_PAYOUT_HOLD_DAYS));
  if (hasPayoutHold || hasRecentDispute) {
    return {
      holdDays: Math.max(baseDays, EXTENDED_CREATOR_HOLD_DAYS),
      reserveReason: hasPayoutHold ? 'active_payout_hold' : 'recent_dispute_history',
    };
  }
  if ((Number(amountMinor) || 0) >= HIGH_VALUE_CREATOR_TX_MINOR) {
    return {
      holdDays: Math.max(baseDays, EXTENDED_CREATOR_HOLD_DAYS),
      reserveReason: 'high_value_transaction',
    };
  }
  return {
    holdDays: baseDays,
    reserveReason: 'standard_settlement_window',
  };
};

/** Coins credited for watching a 30s rewarded ad. Rewarded ads are non-cash. */
const AD_REWARD_COINS = 0;

/**
 * Coins charged per day of a paid post promotion (`boostPost`). The server
 * debits this rate inside the `boostPost` transaction and the client reads the
 * same value only to preview the total, so the two can never disagree.
 */
const BOOST_DAILY_RATE_COINS = 10;

/**
 * Maximum rewarded ads a single account may claim per UTC day. Enforced
 * server-side in `functions/monetization.js#watchAd` (via the `fraud_limits`
 * `adTotal` daily counter) so a client cannot mint coins by looping the
 * rewarded-ad callable. The client reads the same value only for display.
 */
const MAX_ADS_PER_USER_PER_DAY = 10;

/**
 * Coin -> USD conversion. Integer coins are the only unit that is ever stored or
 * transferred; USD is a display-only projection, so every surface must use this
 * single rounding policy instead of dividing by COINS_PER_DOLLAR by hand.
 */
const coinsToUsd = (coins) => Number(coins) / COINS_PER_DOLLAR;

/** Whole-cent USD value of an integer coin balance at COINS_PER_DOLLAR. */
const coinsToUsdCents = (coins) => Math.round(((Number(coins) || 0) * 100) / COINS_PER_DOLLAR);

/** Integer coins equivalent to a USD cent amount (used for chargeback clawbacks). */
const usdCentsToCoins = (usdCents) => Math.max(0, Math.round(((Number(usdCents) || 0) * COINS_PER_DOLLAR) / 100));

/**
 * Payment processing, risk reserve, and ad-delivery profitability floors — SINGLE SOURCE OF TRUTH.
 * Every cash inflow and paid ad event deducts Stripe processing (2.9% + $0.30) and a 6%
 * reserve/tax/infra buffer so net platform profit is audited truthfully.
 */
const STRIPE_PERCENT_BPS = 290;
const STRIPE_FIXED_FEE_CENTS = 30;
const STRIPE_DISPUTE_FEE_CENTS = 1500;
const PLATFORM_RESERVE_BPS = 600;
const MIN_AD_BID_CAP_CENTS = 50;
// At 3c minimum impression billing, 1c processing + 1c reserve leaves >=1c net profit.
const MIN_AD_IMPRESSION_CENTS = 3;
const MIN_AD_CLICK_CENTS = 15;
const CREATOR_AD_SHARE_BPS = 3500;

/**
 * Modeled variable infrastructure unit-cost assumptions (in micro-cents or cents).
 * Explicitly marked as engineering cost models (not direct Stripe/GCP invoices) so P&L
 * dashboards distinguish measured ledger flows from modeled variable serving expenses.
 */
const MODELED_INFRA_UNIT_COSTS_CENTS = Object.freeze({
  adEventPer1kCents: 2,          // ~$0.02 / 1,000 ad delivery events
  firestoreWritePer100kCents: 18, // Blaze standard $0.18 / 100k writes
  firestoreReadPer100kCents: 6,   // Blaze standard $0.06 / 100k reads
  cloudFunctionPer100kCents: 4,   // Invocations + baseline compute attribution
  searchQueryPer1kCents: 10,      // Hybrid Algolia/Firestore search serving estimate
});

const estimateModeledInfraCostCents = ({
  adEvents = 0,
  monetizationOps = 0,
  searchQueries = 0,
} = {}) => {
  const safeAds = Math.max(0, Number(adEvents) || 0);
  const safeOps = Math.max(0, Number(monetizationOps) || 0);
  const safeSearches = Math.max(0, Number(searchQueries) || 0);
  // Each monetization op typically triggers ~4 writes + ~6 reads + 1 Cloud Function invocation.
  const writeCost = ((safeOps * 4) / 100000) * MODELED_INFRA_UNIT_COSTS_CENTS.firestoreWritePer100kCents;
  const readCost = ((safeOps * 6) / 100000) * MODELED_INFRA_UNIT_COSTS_CENTS.firestoreReadPer100kCents;
  const fnCost = ((safeOps + safeAds) / 100000) * MODELED_INFRA_UNIT_COSTS_CENTS.cloudFunctionPer100kCents;
  const adCost = (safeAds / 1000) * MODELED_INFRA_UNIT_COSTS_CENTS.adEventPer1kCents;
  const searchCost = (safeSearches / 1000) * MODELED_INFRA_UNIT_COSTS_CENTS.searchQueryPer1kCents;
  return Math.ceil(writeCost + readCost + fnCost + adCost + searchCost);
};

/** Estimate Stripe card-present/online processing fee in integer USD cents. */
const estimateStripeFeeCents = (grossUsdCents) => {
  const gross = Math.max(0, Math.round(Number(grossUsdCents) || 0));
  if (gross <= 0) return 0;
  return Math.ceil((gross * STRIPE_PERCENT_BPS) / 10000) + STRIPE_FIXED_FEE_CENTS;
};

/**
 * Compute authoritative unit economics for a cash transaction in USD cents.
 * Deducts Stripe processing fees, operational/chargeback reserve, coin payout liability,
 * and any extra direct cost to verify positive net profit.
 */
const computeCashEconomics = ({
  grossUsdCents,
  coinsLiabilityCents = 0,
  extraCostCents = 0,
  feeCentsOverride = null,
} = {}) => {
  const gross = Math.max(0, Math.round(Number(grossUsdCents) || 0));
  const stripeFeeCents = feeCentsOverride != null
    ? Math.max(0, Math.round(Number(feeCentsOverride) || 0))
    : estimateStripeFeeCents(gross);
  const reserveCents = gross > 0 ? Math.ceil((gross * PLATFORM_RESERVE_BPS) / 10000) : 0;
  const coinLiability = Math.max(0, Math.round(Number(coinsLiabilityCents) || 0));
  const directExtra = Math.max(0, Math.round(Number(extraCostCents) || 0));
  const netRevenueCents = gross - stripeFeeCents;
  const netProfitCents = netRevenueCents - reserveCents - coinLiability - directExtra;
  const marginBps = gross > 0 ? Math.round((netProfitCents * 10000) / gross) : 0;
  return {
    grossUsdCents: gross,
    stripeFeeCents,
    reserveCents,
    coinsLiabilityCents: coinLiability,
    extraCostCents: directExtra,
    netRevenueCents,
    netProfitCents,
    marginBps,
  };
};

/**
 * Eligible net value backing purchased or subscription coin allocations after
 * Stripe processing and operational reserve deductions.
 */
const computeAllocationEligibleNetMinor = (grossUsdCents) => {
  const econ = computeCashEconomics({ grossUsdCents, coinsLiabilityCents: 0 });
  return Math.max(0, econ.grossUsdCents - econ.stripeFeeCents - econ.reserveCents);
};

/**
 * Compute authoritative unit economics for a single billed ad delivery event.
 * Guarantees at least 1 cent net contribution margin on valid USD events >= MIN_AD_IMPRESSION_CENTS
 * even when creator ad-share is active.
 */
const computeAdEventEconomics = ({
  grossCents,
  hasCreatorShare = false,
  creatorShareBps = CREATOR_AD_SHARE_BPS,
  currency = 'USD',
} = {}) => {
  const gross = Math.max(0, Math.round(Number(grossCents) || 0));
  if (gross <= 0) {
    return {
      grossCents: 0,
      amortizedProcessingCents: 0,
      servingReserveCents: 0,
      creatorShareCents: 0,
      netPlatformCents: 0,
      netProfitCents: 0,
    };
  }
  const amortizedProcessingCents = Math.max(1, Math.ceil(gross * 0.03));
  const servingReserveCents = Math.max(1, Math.ceil(gross * 0.06));
  const minimumPlatformRetain = amortizedProcessingCents + servingReserveCents + (gross >= MIN_AD_IMPRESSION_CENTS ? 1 : 0);
  const creatorShareCap = Math.max(0, gross - minimumPlatformRetain);
  const isUsd = String(currency || 'USD').toUpperCase() === 'USD';
  const creatorShareCents = hasCreatorShare && isUsd
    ? Math.min(Math.floor((gross * creatorShareBps) / 10000), creatorShareCap)
    : 0;
  const netPlatformCents = gross - creatorShareCents;
  const netProfitCents = netPlatformCents - amortizedProcessingCents - servingReserveCents;
  return {
    grossCents: gross,
    amortizedProcessingCents,
    servingReserveCents,
    creatorShareCents,
    netPlatformCents,
    netProfitCents,
  };
};

/**
 * Format an integer coin amount as USD, e.g. 1000 -> "$5.00".
 *
 * A non-finite input (NaN, Infinity, a non-numeric string) renders as the
 * placeholder: a money surface must never print "$NaN". A negative balance
 * keeps the sign outside the symbol ("-$0.50"), which is the only form
 * `Intl.NumberFormat` and every payment UI accept.
 */
const formatCoinsAsUsd = (coins, { placeholder = '—' } = {}) => {
  if (coins == null || coins === '') return placeholder;
  const value = coinsToUsd(coins);
  if (!Number.isFinite(value)) return placeholder;
  const sign = value < 0 ? '-' : '';
  return `${sign}$${Math.abs(value).toFixed(2)}`;
};

/**
 * Initial economy/status values for a brand-new account — SINGLE SOURCE OF TRUTH.
 *
 * The client writes these once when it creates users/{uid}; firestore.rules pins
 * the create to exactly these values so a client cannot mint itself coins, XP,
 * a level, a verification flag or a privileged role at signup. Keep the rules
 * block and this object in step (guarded by sharedConfigSync.test.js).
 */
const NEW_USER_DEFAULTS = Object.freeze({
  // Purchased-only economy: a new account has no spending credits until it
  // completes a verified purchase.
  coins: 0,
  level: 1,
  experience: 0,
  experienceToNextLevel: 100,
  // `totalEarned` is intentionally NOT seeded: no server path increments a
  // lifetime-earnings counter yet, so a seeded 0 would render as a *measured*
  // "0 earned" on the wallet/creator surfaces (the N320 class). The readers
  // treat an absent value as unknown ("—"), not as zero.
  reputation: 0,
  isVerified: false,
  isCreator: false,
  accountStatus: 'active',
});

/**
 * Prestige info beyond Level 100.
 */
function getPrestigeInfo(level = 1) {
  const lvl = Math.max(1, Number(level) || 1);
  if (lvl <= 100) return { isPrestige: false, prestigeRank: 0, prestigeRoman: null };
  const prestigeRank = Math.floor((lvl - 100) / 10) + 1;
  const roman = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][prestigeRank - 1] || `${prestigeRank}`;
  return { isPrestige: true, prestigeRank, prestigeRoman: roman };
}

module.exports = {
  LEVELS,
  RANK_TITLES,
  CITIZEN_TIERS,
  LEVEL_PERKS,
  XP_RULES,
  LEVEL_GATES,
  LIVE_VIEWER_LIMITS,
  getLiveViewerLimit,
  ROYAL_ELIGIBILITY,
  PASSPORT_STAMP_GATES,
  MAX_LEVEL,
  ACHIEVEMENTS_CATALOG,
  TITLES_CATALOG,
  REPUTATION_BANDS,
  INFLUENCE_BANDS,
  CONTRIBUTION_BANDS,
  CREATOR_TIERS,
  TRANSACTION_STATES,
  COINS_PER_DOLLAR,
  MAX_COIN_OPERATION,
  MIN_WITHDRAWAL_COINS,
  NEW_USER_DEFAULTS,
  GIFT_CATALOG,
  GIFT_VALUES,
  COIN_PACKAGES,
  COIN_PACKAGES_BY_ID,
  SUBSCRIPTION_TIERS,
  SUBSCRIPTION_GRACE_PERIOD_MS,
  resolveSubscriptionEntitlement,
  AD_REWARD_COINS,
  GIFT_PLATFORM_FEE_RATE,
  CREATOR_SHARE_RATE,
  CREATOR_SHARE_RATE_VERSION,
  COMMISSION_POLICY_VERSION,
  MAX_CREATOR_COMMISSION_RATE,
  COMMISSION_POLICIES,
  CREATOR_PAYOUT_CURRENCIES,
  MIN_CREATOR_PAYOUT_MINOR,
  MAX_CREATOR_PAYOUT_MINOR,
  CREATOR_PAYOUT_HOLD_DAYS,
  EXTENDED_CREATOR_HOLD_DAYS,
  HIGH_VALUE_CREATOR_TX_MINOR,
  COIN_ALLOCATION_METHOD,
  resolveCommissionPolicy,
  computeRiskAdjustedHoldDays,
  BOOST_DAILY_RATE_COINS,
  MAX_ADS_PER_USER_PER_DAY,
  STRIPE_PERCENT_BPS,
  STRIPE_FIXED_FEE_CENTS,
  STRIPE_DISPUTE_FEE_CENTS,
  PLATFORM_RESERVE_BPS,
  MIN_AD_BID_CAP_CENTS,
  MIN_AD_IMPRESSION_CENTS,
  MIN_AD_CLICK_CENTS,
  CREATOR_AD_SHARE_BPS,
  MODELED_INFRA_UNIT_COSTS_CENTS,
  coinsToUsd,
  coinsToUsdCents,
  usdCentsToCoins,
  estimateStripeFeeCents,
  estimateModeledInfraCostCents,
  computeCashEconomics,
  computeAllocationEligibleNetMinor,
  computeAdEventEconomics,
  formatCoinsAsUsd,
  getRankTitle,
  getPerksForLevel,
  getLevelInfo,
  getLifetimeRewards,
  getLevelUpReward,
  getCitizenTier,
  getCreatorCapabilities,
  meetsLevelGate,
  getRoyalEligibility,
  getIdentityBadge,
  getLevelBandColor,
  getReputationBand,
  getInfluenceBand,
  getContributionBand,
  getPrestigeInfo,
};
