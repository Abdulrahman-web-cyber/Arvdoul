// src/services/callableService.js
//
// Canonical entry point for invoking Firebase Cloud Functions callables from client.
// Ensures consistent error handling, app instance binding, and admin status retrieval.

import { logIgnored } from '../utils/logIgnored.js';
import { getFunctionsInstance } from '../firebase/firebase.js';
import { logger } from '../utils/Logger.js';
import {
  invokeSupabaseEdgeRpc,
  isSupabaseEdgeRoutingEnabled,
  resolveEdgeRoute,
} from './supabaseEdgeClient.js';

export function isCallableUnavailableError(error) {
  const code = String(error?.code || '').toLowerCase();
  const msg = String(error?.message || '').toLowerCase().trim();
  return (
    code === 'functions/internal' ||
    code === 'functions/unavailable' ||
    code === 'functions/not-found' ||
    code === 'functions/unimplemented' ||
    code === 'functions/deadline-exceeded' ||
    code === 'internal' ||
    code === 'unavailable' ||
    code === 'not-found' ||
    code === 'unimplemented' ||
    code === 'deadline-exceeded' ||
    /^internal\b/.test(msg) ||
    /^unavailable\b/.test(msg) ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('load failed') ||
    msg.includes('timed out') ||
    msg.includes('cors') ||
    msg.includes('access-control-allow-origin')
  );
}

/**
 * Normalize raw Firebase Functions errors so bare strings like "internal" or
 * "unavailable" are never surfaced verbatim to users while preserving the
 * original code/details for callers that branch on error codes.
 */
export function normalizeCallableError(error, functionName = '') {
  if (!error) return error;
  const rawCode = String(error?.code || '');
  const normCode = rawCode.toLowerCase().replace(/^functions\//, '');
  const rawMsg = String(error?.message || '').trim();
  const lowerMsg = rawMsg.toLowerCase();
  const isGenericInternalMsg =
    !rawMsg ||
    lowerMsg === 'internal' ||
    lowerMsg === 'functions/internal' ||
    lowerMsg === 'internal error' ||
    lowerMsg === 'internal server error' ||
    lowerMsg === 'unavailable' ||
    lowerMsg === 'functions/unavailable' ||
    lowerMsg === 'unknown' ||
    lowerMsg === 'not-found' ||
    lowerMsg === 'functions/not-found' ||
    lowerMsg === 'unimplemented' ||
    lowerMsg === 'functions/unimplemented' ||
    lowerMsg === 'deadline-exceeded' ||
    lowerMsg.includes('failed to fetch') ||
    lowerMsg.includes('networkerror') ||
    lowerMsg.includes('load failed') ||
    lowerMsg.includes('cors') ||
    lowerMsg.includes('access-control-allow-origin');

  if (!isGenericInternalMsg) {
    return error;
  }

  let friendly = 'This service is temporarily unavailable. Please try again in a moment.';
  if (normCode === 'deadline-exceeded') {
    friendly = 'The request took too long. Please check your connection and try again.';
  } else if (normCode === 'unauthenticated') {
    friendly = 'Please sign in again to continue.';
  } else if (normCode === 'permission-denied') {
    friendly = 'You do not have permission to perform this action.';
  } else if (normCode === 'resource-exhausted') {
    friendly = 'Too many requests. Please wait a moment and try again.';
  } else if (normCode === 'not-found' || normCode === 'unimplemented') {
    friendly = 'This service is currently unavailable. Please try again shortly.';
  }

  const normalized = new Error(friendly);
  normalized.code = rawCode || 'functions/unavailable';
  normalized.originalCode = rawCode || null;
  normalized.originalMessage = rawMsg || null;
  normalized.details = error?.details ?? null;
  normalized.originalError = error;
  normalized.functionName = functionName || null;
  normalized.isUnavailable = isCallableUnavailableError(error);
  return normalized;
}

const FINANCIAL_FUNCTIONS = new Set([
  'purchaseCoins',
  'confirmCoinPurchaseIntent',
  'fundAdAccount',
  'createSubscription',
  'changeSubscriptionTier',
  'cancelSubscription',
  'sendGift',
  'sendCreatorTip',
  'sendMessageGift',
  'sendVibeGift',
  'sendLiveGift',
  'sendLiveTip',
  'sendTip',
  'boostPost',
  'payPerView',
  'purchaseMarketplaceItem',
  'requestCreatorPayout',
  'approveCreatorPayout',
  'rejectCreatorPayout',
  'addCoins',
  'transferCoins',
  'requestWithdrawal',
  'recordAdDeliveryEvent',
  'trackAdConversion',
  'requestAdRefundOrDispute',
  'watchAd',
  'purchaseVideoAccess',
  'adminResolveAdDispute',
  'reviewAdCampaign',
  'refundEventTicket',
  'cancelEventAndRefundTickets',
  'fundCollaborationMilestone',
  'releaseCollaborationMilestone',
  'updateCreatorTaxProfile',
  'adminAdjustCoinBalance',
]);

/**
 * Read-only callables may safely fall back to Firebase when the Edge route is
 * unavailable: repeating a read cannot duplicate a mutation. Anything not in
 * this set is treated as a mutation with a single execution authority — the
 * Edge gateway — so an ambiguous failure is surfaced, never replayed against a
 * second backend.
 */
const READ_ONLY_FUNCTIONS = new Set([
  'getAdminStatus',
  'listAdmins',
  'listUsers',
  'getEconomySummary',
  'getMyCommunities',
  'getPendingCommunityPosts',
  'getCommunityChannels',
  'getChannelMessages',
  'getEventAttendees',
  'getUserEventRegistrations',
  'getFeatureFlagOverrides',
  'getMutualFriends',
  'generateFriendRecommendations',
  'getMyPollVotes',
  'getUserNotifications',
  'getNotificationStats',
  'getCallHistory',
  'getVideoRecommendations',
  'getPersonalizedVibes',
  'getVibeInsights',
  'getPersonalizedFeedML',
  'searchGlobalUsers',
  'getCreatorCashBalance',
  'getCreatorPayouts',
  'getSponsoredSearchResult',
  'getAd',
  'getSubscriptionStatus',
  'getPayoutSettings',
  'listAdCampaigns',
  'listAdModerationQueue',
  'getAdCampaignAnalytics',
  'getAdBillingLedger',
  'getEligibleFeedAds',
  'listBrandPartnerships',
  'listAdAuthorizations',
  'getPartnershipAnalytics',
  'getPostSeparatedAnalytics',
  'getCreatorEarningsLedger',
  'listCreatorAffiliateAssets',
  'getFinancialHealthReport',
  'adminListFinancialReconciliations',
  'adminQueryFinancialLedger',
  'getUserBillingHistory',
  'listAdInvoices',
  'adminReportSummary',
  'adminListSupportTickets',
  'adminListModerationReports',
  'adminListCommunities',
  'getMuxPlaybackUrl',
  'scrapeLink',
  'predictPostPerformance',
]);

export function canFallbackAfterEdgeFailure(functionName) {
  return READ_ONLY_FUNCTIONS.has(String(functionName || ''));
}

export function isSingleAuthorityMutation(functionName) {
  return !canFallbackAfterEdgeFailure(functionName);
}

export const FUNCTIONS = {
  GET_ADMIN_STATUS: 'getAdminStatus',
  GENERATE_AI_CONTENT: 'generateAIContent',
  MIGRATE_MESSAGE_SHARDS: 'migrateMessageShards',
  BOOTSTRAP_OWNER: 'bootstrapOwner',
  GRANT_ADMIN: 'grantAdmin',
  REVOKE_ADMIN: 'revokeAdmin',
  LIST_ADMINS: 'listAdmins',
  LIST_USERS: 'listUsers',
  APPLY_USER_ADMIN_ACTION: 'applyUserAdminAction',
  RESOLVE_USER_REPORT: 'resolveUserReport',
  DELETE_USER_DATA: 'deleteUserData',
  AWARD_EXPERIENCE: 'awardExperience',
  RECORD_ACTIVE_DAY: 'recordActiveDay',
  EVALUATE_ACHIEVEMENTS: 'evaluateAchievements',
  CLAIM_TITLE: 'claimTitle',
  SET_ACTIVE_TITLE: 'setActiveTitle',
  APPLY_FOR_CREATOR: 'applyForCreator',
  APPLY_VERIFICATION_DECISION: 'applyVerificationDecision',
  GET_ECONOMY_SUMMARY: 'getEconomySummary',
  ADMIN_DECIDE_WITHDRAWAL: 'adminDecideWithdrawal',
  ADMIN_CLEAR_PAYOUT_HOLD: 'adminClearPayoutHold',
  ADMIN_LIST_COMMUNITIES: 'adminListCommunities',
  ADMIN_SET_COMMUNITY_VERIFIED: 'adminSetCommunityVerified',
  ADMIN_ISSUE_COMMUNITY_STRIKE: 'adminIssueCommunityStrike',

  // Communities (server-authoritative mutations; see functions/communities.js)
  CREATE_COMMUNITY: 'createCommunity',
  UPDATE_COMMUNITY_SETTINGS: 'updateCommunitySettings',
  DELETE_COMMUNITY: 'deleteCommunity',
  JOIN_COMMUNITY: 'joinCommunity',
  LEAVE_COMMUNITY: 'leaveCommunity',
  REQUEST_TO_JOIN: 'requestToJoin',
  APPROVE_JOIN_REQUEST: 'approveJoinRequest',
  REJECT_JOIN_REQUEST: 'rejectJoinRequest',
  ASSIGN_COMMUNITY_ROLE: 'assignCommunityRole',
  UPDATE_MEMBER_PERMISSIONS: 'updateMemberPermissions',
  ADD_COMMUNITY_SPACE: 'addCommunitySpace',
  REMOVE_COMMUNITY_SPACE: 'removeCommunitySpace',
  COMMUNITY_MODERATE: 'communityModerate',
  CREATE_COMMUNITY_POST: 'createCommunityPost',
  GET_PENDING_COMMUNITY_POSTS: 'getPendingCommunityPosts',
  MODERATE_COMMUNITY_POST: 'moderateCommunityPost',
  GET_MY_COMMUNITIES: 'getMyCommunities',
  GET_COMMUNITY_CHANNELS: 'getCommunityChannels',
  CREATE_COMMUNITY_CHANNEL: 'createCommunityChannel',
  UPDATE_COMMUNITY_CHANNEL: 'updateCommunityChannel',
  DELETE_COMMUNITY_CHANNEL: 'deleteCommunityChannel',
  GET_CHANNEL_MESSAGES: 'getChannelMessages',
  SEND_CHANNEL_MESSAGE: 'sendChannelMessage',
  MODERATE_CHANNEL_MESSAGE: 'moderateChannelMessage',
  // Events (server-authoritative participation; see functions/events.js)
  REGISTER_FOR_EVENT: 'registerForEvent',
  CANCEL_EVENT_REGISTRATION: 'cancelEventRegistration',
  CHECK_IN_EVENT_ATTENDEE: 'checkInEventAttendee',
  PROMOTE_EVENT_WAITLIST: 'promoteEventWaitlist',
  SUBMIT_EVENT_FEEDBACK: 'submitEventFeedback',
  GET_EVENT_ATTENDEES: 'getEventAttendees',
  GET_USER_EVENT_REGISTRATIONS: 'getUserEventRegistrations',
  // Collaboration projects (server-authoritative; see functions/collaboration.js)
  CREATE_COLLAB_PROJECT: 'createCollaborationProject',
  UPDATE_COLLAB_PROJECT: 'updateCollaborationProject',
  DELETE_COLLAB_PROJECT: 'deleteCollaborationProject',
  ADD_COLLAB_TEAM_MEMBER: 'addCollaborationTeamMember',
  UPDATE_COLLAB_MEMBER_ROLE: 'updateCollaborationMemberRole',
  REMOVE_COLLAB_TEAM_MEMBER: 'removeCollaborationTeamMember',
  CREATE_COLLAB_INVITE: 'createCollaborationInvite',
  ACCEPT_COLLAB_INVITE: 'acceptCollaborationInvite',
  DECLINE_COLLAB_INVITE: 'declineCollaborationInvite',
  CREATE_COLLAB_CONTENT: 'createCollaborationContent',
  SUBMIT_COLLAB_CONTENT: 'submitCollaborationContentForReview',
  REVIEW_COLLAB_CONTENT: 'reviewCollaborationContent',
  PUBLISH_COLLAB_CONTENT: 'publishCollaborationContent',
  ADMIN_MODERATE_CONTENT: 'adminModerateContent',
  ADMIN_LIST_MODERATION_REPORTS: 'adminListModerationReports',
  ADMIN_REPORT_SUMMARY: 'adminReportSummary',
  ADMIN_LIST_SUPPORT_TICKETS: 'adminListSupportTickets',
  ADMIN_RESOLVE_SUPPORT_TICKET: 'adminResolveSupportTicket',
  GET_FEATURE_FLAG_OVERRIDES: 'getFeatureFlagOverrides',
  SET_FEATURE_FLAG_OVERRIDE: 'setFeatureFlagOverride',
  TRACK_PROFILE_VIEW: 'trackProfileView',
  RECORD_POST_VIEW: 'recordPostView',
  EXPORT_USER_DATA: 'exportUserData',
  REPORT_COMMENT: 'reportComment',
  REPORT_POST: 'reportPost',
  REPORT_GROUP: 'reportGroup',
  REPORT_COMMUNITY: 'reportCommunity',
  REPORT_CHANNEL: 'reportChannel',
  REPORT_CALL: 'reportCall',
  GET_MUX_PLAYBACK_URL: 'getMuxPlaybackUrl',
  MODERATE_POST: 'moderatePost',
  PREDICT_POST_PERFORMANCE: 'predictPostPerformance',
  SCRAPE_LINK: 'scrapeLink',

  // Social graph & multi-device sessions
  GET_MUTUAL_FRIENDS: 'getMutualFriends',
  GENERATE_FRIEND_RECOMMENDATIONS: 'generateFriendRecommendations',
  REGISTER_DEVICE_SESSION: 'registerDeviceSession',
  LIST_DEVICE_SESSIONS: 'listDeviceSessions',
  REVOKE_DEVICE_SESSION: 'revokeDeviceSession',
  REVOKE_ALL_SESSIONS: 'revokeAllSessions',

  // Privacy: rewrite the denormalised posts.authorIsPrivate flag when the
  // owner toggles privacy (and one-off backfill for legacy posts).
  PROPAGATE_POST_PRIVACY: 'propagatePostPrivacy',
  BACKFILL_POST_PRIVACY: 'backfillPostPrivacy',

  // Moderation / reporting
  REPORT_USER: 'reportUser',

  // Polls
  VOTE_POLL: 'votePoll',
  VOTE_POST_POLL: 'votePostPoll',
  GET_MY_POLL_VOTES: 'getMyPollVotes',

  // Q&A (post-embedded questions)
  ADD_ANSWER: 'addAnswer',
  EDIT_ANSWER: 'editAnswer',
  DELETE_ANSWER: 'deleteAnswer',
  CAST_ANSWER_VOTE: 'castAnswerVote',
  ACCEPT_ANSWER: 'acceptAnswer',

  // Marketplace
  PURCHASE_MARKETPLACE_ITEM: 'purchaseMarketplaceItem',

  // Notifications
  SEND_NOTIFICATION: 'sendNotification',
  MARK_NOTIFICATION_READ: 'markNotificationRead',
  MARK_ALL_NOTIFICATIONS_READ: 'markAllNotificationsRead',
  DELETE_NOTIFICATION: 'deleteNotification',
  GET_USER_NOTIFICATIONS: 'getUserNotifications',
  GET_NOTIFICATION_STATS: 'getNotificationStats',
  CREATE_BULK_NOTIFICATION_JOB: 'createBulkNotificationJob',

  // Messaging
  SEARCH_MESSAGES: 'searchMessages',
  JOIN_GROUP_VIA_INVITE: 'joinGroupViaInvite',
  CREATE_GROUP_CONVERSATION: 'createGroupConversation',
  MANAGE_GROUP_MEMBER: 'manageGroupMember',
  UPDATE_GROUP_SETTINGS: 'updateGroupSettings',
  CREATE_GROUP_INVITE: 'createGroupInvite',
  REVOKE_GROUP_INVITE: 'revokeGroupInvite',
  REQUEST_GROUP_JOIN: 'requestGroupJoin',
  RESPOND_GROUP_JOIN_REQUEST: 'respondGroupJoinRequest',
  NOTIFY_EVENT_ATTENDEES: 'notifyEventAttendees',
  SEND_MENTION_NOTIFICATIONS: 'sendMentionNotifications',

  // Voice & video calls (see functions/calls.js)
  INITIATE_CALL: 'initiateCall',
  RESPOND_TO_CALL: 'respondToCall',
  UPDATE_CALL_SESSION_STATE: 'updateCallSessionState',
  GET_CALL_HISTORY: 'getCallHistory',

  // Video
  CREATE_MUX_UPLOAD: 'createMuxUpload',
  LIKE_VIDEO: 'likeVideo',
  SHARE_VIDEO: 'shareVideo',
  TOGGLE_VIDEO_SAVE: 'toggleVideoSave',
  RECORD_VIDEO_VIEW: 'recordVideoView',
  PAY_PER_VIEW: 'payPerView',
  SEND_TIP: 'sendTip',
  SET_VIDEO_CHAPTERS: 'setVideoChapters',
  CREATE_DUET: 'createDuet',
  CREATE_STITCH: 'createStitch',
  REPORT_VIDEO: 'reportVideo',
  REPORT_MESSAGE: 'reportMessage',
  GET_VIDEO_RECOMMENDATIONS: 'getVideoRecommendations',
  PROCESS_VIDEO_EVENT: 'processVideoEvent',
  WATERMARK_VIDEO: 'watermarkVideo',
  MODERATE_VIDEO: 'moderateVideo',
  DELETE_VIDEO: 'deleteVideo',
  MIGRATE_LEGACY_VIDEOS_TO_POSTS: 'migrateLegacyVideosToPosts',
  ROLLBACK_LEGACY_VIDEO_MIGRATION: 'rollbackLegacyVideoMigration',

  // Stories / Vibes
  GET_PERSONALIZED_VIBES: 'personalizeFeed',
  GENERATE_CAPTION_FOR_IMAGE: 'generateCaptionForImage',
  PUBLISH_VIBE: 'publishVibe',
  DELETE_VIBE: 'deleteVibe',
  REACT_TO_VIBE: 'reactToVibe',
  REPLY_TO_VIBE: 'replyToVibe',
  SHARE_VIBE: 'shareVibe',
  RECORD_VIBE_ENGAGEMENT: 'recordVibeEngagement',
  GET_VIBE_INSIGHTS: 'getVibeInsights',
  REORDER_HIGHLIGHTS: 'reorderHighlights',
  REPORT_STORY: 'reportStory',
  REPORT_VIBE_REPLY: 'reportVibeReply',

  // Feed & Global Search
  GET_PERSONALIZED_FEED_ML: 'getPersonalizedFeedML',
  SEARCH_GLOBAL_USERS: 'searchGlobalUsers',

  // Monetization / ads / wallet
  ADD_COINS: 'addCoins',
  SPEND_COINS: 'spendCoins',
  TRANSFER_COINS: 'transferCoins',
  SEND_GIFT: 'sendGift',
  SEND_CREATOR_TIP: 'sendCreatorTip',
  SEND_MESSAGE_GIFT: 'sendMessageGift',
  SEND_VIBE_GIFT: 'sendVibeGift',
  SEND_LIVE_GIFT: 'sendLiveGift',
  SEND_LIVE_TIP: 'sendLiveTip',
  BOOST_POST: 'boostPost',
  REQUEST_WITHDRAWAL: 'requestWithdrawal',
  GET_CREATOR_CASH_BALANCE: 'getCreatorCashBalance',
  REQUEST_CREATOR_PAYOUT: 'requestCreatorPayout',
  GET_CREATOR_PAYOUTS: 'getCreatorPayouts',
  APPROVE_CREATOR_PAYOUT: 'approveCreatorPayout',
  REJECT_CREATOR_PAYOUT: 'rejectCreatorPayout',
  ADMIN_LIST_CREATOR_PAYOUTS: 'adminListCreatorPayouts',
  RECORD_AD_IMPRESSION: 'recordAdImpression',
  GET_SPONSORED_SEARCH_RESULT: 'getSponsoredSearchResult',
  GET_AD: 'getAd',
  WATCH_AD: 'watchAd',
  REPORT_AD: 'reportAd',
  PURCHASE_COINS: 'purchaseCoins',
  CONFIRM_COIN_PURCHASE_INTENT: 'confirmCoinPurchaseIntent',
  GET_SUBSCRIPTION_STATUS: 'getSubscriptionStatus',
  CREATE_SUBSCRIPTION: 'createSubscription',
  CHANGE_SUBSCRIPTION_TIER: 'changeSubscriptionTier',
  CANCEL_SUBSCRIPTION: 'cancelSubscription',
  GET_PAYOUT_SETTINGS: 'getPayoutSettings',
  CREATE_PAYOUT_ACCOUNT: 'createPayoutAccount',

  // Advertising Center (functions/advertising.js)
  GET_OR_CREATE_AD_ACCOUNT: 'getOrCreateAdAccount',
  FUND_AD_ACCOUNT: 'fundAdAccount',
  CREATE_AD_CAMPAIGN: 'createAdCampaign',
  UPDATE_AD_CAMPAIGN: 'updateAdCampaign',
  SET_AD_CAMPAIGN_STATUS: 'setAdCampaignStatus',
  LIST_AD_CAMPAIGNS: 'listAdCampaigns',
  SUBMIT_AD_CAMPAIGN_FOR_REVIEW: 'submitAdCampaignForReview',
  REVIEW_AD_CAMPAIGN: 'reviewAdCampaign',
  LIST_AD_MODERATION_QUEUE: 'listAdModerationQueue',
  GET_AD_CAMPAIGN_ANALYTICS: 'getAdCampaignAnalytics',
  GET_AD_BILLING_LEDGER: 'getAdBillingLedger',
  REQUEST_AD_REFUND_OR_DISPUTE: 'requestAdRefundOrDispute',
  ADMIN_RESOLVE_AD_DISPUTE: 'adminResolveAdDispute',
  RECORD_AD_DELIVERY_EVENT: 'recordAdDeliveryEvent',
  TRACK_AD_CONVERSION: 'trackAdConversion',
  GET_ELIGIBLE_FEED_ADS: 'getEligibleFeedAds',

  // Brand Partnerships & Ad Authorizations (functions/collaboration.js)
  CREATE_BRAND_PARTNERSHIP: 'createBrandPartnership',
  RESPOND_BRAND_PARTNERSHIP: 'respondBrandPartnership',
  UPDATE_PARTNERSHIP_DELIVERABLE: 'updatePartnershipDeliverable',
  LIST_BRAND_PARTNERSHIPS: 'listBrandPartnerships',
  GRANT_AD_AUTHORIZATION: 'grantAdAuthorization',
  REVOKE_AD_AUTHORIZATION: 'revokeAdAuthorization',
  LIST_AD_AUTHORIZATIONS: 'listAdAuthorizations',
  GET_PARTNERSHIP_ANALYTICS: 'getPartnershipAnalytics',

  // Post Separated Analytics & Creator Earnings / Affiliates (functions/analytics.js, functions/monetization.js)
  GET_POST_SEPARATED_ANALYTICS: 'getPostSeparatedAnalytics',
  GET_CREATOR_EARNINGS_LEDGER: 'getCreatorEarningsLedger',
  CREATE_AFFILIATE_LINK: 'createAffiliateLink',
  CREATE_PROMO_CODE: 'createPromoCode',
  LIST_CREATOR_AFFILIATE_ASSETS: 'listCreatorAffiliateAssets',
  TRACK_AFFILIATE_CONVERSION: 'trackAffiliateConversion',

  // Financial Sustainability & Reconciliation Engine (functions/financialEngine.js)
  GET_FINANCIAL_HEALTH_REPORT: 'getFinancialHealthReport',
  ADMIN_RUN_FINANCIAL_RECONCILIATION: 'adminRunFinancialReconciliation',
  ADMIN_LIST_FINANCIAL_RECONCILIATIONS: 'adminListFinancialReconciliations',
  ADMIN_ADVANCE_HISTORICAL_PNL_ROLLUP: 'adminAdvanceHistoricalPnlRollup',
  ADMIN_UPDATE_RECONCILIATION_FINDING: 'adminUpdateReconciliationFinding',
  ADMIN_INSPECT_USER_FINANCE: 'adminInspectUserFinance',
  ADMIN_ADJUST_COIN_BALANCE: 'adminAdjustCoinBalance',
  ADMIN_QUERY_FINANCIAL_LEDGER: 'adminQueryFinancialLedger',

  // User Billing History & Creator Tax Profiles (functions/creatorFinance.js)
  GET_USER_BILLING_HISTORY: 'getUserBillingHistory',
  UPDATE_CREATOR_TAX_PROFILE: 'updateCreatorTaxProfile',

  // Paid Event Ticketing (functions/events.js)
  REFUND_EVENT_TICKET: 'refundEventTicket',
  CANCEL_EVENT_AND_REFUND_TICKETS: 'cancelEventAndRefundTickets',

  // Brand Collaboration Milestones (functions/collaboration.js)
  CREATE_COLLAB_MILESTONE: 'createCollaborationMilestone',
  FUND_COLLAB_MILESTONE: 'fundCollaborationMilestone',
  RELEASE_COLLAB_MILESTONE: 'releaseCollaborationMilestone',

  // Advertiser Billing Invoices (functions/advertising.js)
  LIST_AD_INVOICES: 'listAdInvoices',
};

const _unavailableCircuit = new Map();
const CALLABLE_CIRCUIT_STORAGE_KEY = 'arvdoul_callable_circuit_v1';
const HARD_UNAVAILABLE_TTL_MS = 600_000;
const SOFT_UNAVAILABLE_TTL_MS = 240_000;
const FIREBASE_CALLABLE_TIMEOUT_MS = 4_500;
const SOFT_CIRCUIT_FUNCTIONS = new Set([
  'getEligibleFeedAds',
  'getUserNotifications',
  'getNotificationStats',
  'getCallHistory',
  'searchGlobalUsers',
  'getAdminStatus',
  'personalizeFeed',
  'getPersonalizedVibes',
  'getPersonalizedFeedML',
  'getVideoRecommendations',
  'scrapeLink',
  'trackProfileView',
  'recordPostView',
  'getMutualFriends',
  'getMyPollVotes',
]);

async function invokeFirebaseCallableWithTimeout(callable, payload, isTestEnv) {
  if (isTestEnv) return callable(payload);
  let timerId = null;
  try {
    return await Promise.race([
      callable(payload),
      new Promise((_, reject) => {
        timerId = setTimeout(() => {
          const timeoutErr = new Error('Callable request timed out.');
          timeoutErr.code = 'functions/deadline-exceeded';
          reject(timeoutErr);
        }, FIREBASE_CALLABLE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timerId) clearTimeout(timerId);
  }
}

function _syncCircuitStorage(map) {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    if (map.size === 0) {
      window.sessionStorage.removeItem(CALLABLE_CIRCUIT_STORAGE_KEY);
      return;
    }
    const now = Date.now();
    const obj = {};
    for (const [fn, entry] of map.entries()) {
      if (entry && entry.expiresAt > now) obj[fn] = entry;
    }
    window.sessionStorage.setItem(CALLABLE_CIRCUIT_STORAGE_KEY, JSON.stringify(obj));
  } catch (error) { logIgnored('src/services/callableService.js:415')(error); /* ignore storage limits */ }
}

function _readCircuitEntry(functionName) {
  const mem = _unavailableCircuit.get(functionName);
  if (mem) return mem;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const raw = window.sessionStorage.getItem(CALLABLE_CIRCUIT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const entry = parsed?.[functionName];
        if (entry && Number(entry.expiresAt) > Date.now()) {
          _unavailableCircuit.set(functionName, entry);
          return entry;
        }
      }
    }
  } catch (error) { logIgnored('src/services/callableService.js:433')(error); /* ignore */ }
  return null;
}

export function resetCallableCircuitBreaker(functionName = null) {
  if (functionName) _unavailableCircuit.delete(functionName);
  else _unavailableCircuit.clear();
  _syncCircuitStorage(_unavailableCircuit);
}

export function isCallableCircuitOpen(functionName) {
  const entry = _readCircuitEntry(functionName);
  if (!entry) return false;
  if (Date.now() >= entry.expiresAt) {
    _unavailableCircuit.delete(functionName);
    _syncCircuitStorage(_unavailableCircuit);
    return false;
  }
  return true;
}

/**
 * Invoke a Firebase callable function by name
 * @param {string} functionName
 * @param {object} [data={}]
 * @returns {Promise<any>} the callable's `data` payload
 */
export async function callFunction(functionName, data = {}) {
  const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  const isTestEnv = typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
  if (!isTestEnv && isOnline && isCallableCircuitOpen(functionName)) {
    const entry = _readCircuitEntry(functionName);
    const cachedErr = new Error('This service is currently unavailable. Please try again shortly.');
    cachedErr.code = entry?.code || 'functions/not-found';
    cachedErr.isUnavailable = true;
    cachedErr.circuitOpen = true;
    cachedErr.functionName = functionName;
    throw cachedErr;
  }

  const shouldTryEdge = isSupabaseEdgeRoutingEnabled() && Boolean(resolveEdgeRoute(functionName));
  if (shouldTryEdge) {
    try {
      const edgeRes = await invokeSupabaseEdgeRpc(functionName, data);
      if (_unavailableCircuit.has(functionName)) {
        _unavailableCircuit.delete(functionName);
        _syncCircuitStorage(_unavailableCircuit);
      }
      return edgeRes;
    } catch (edgeErr) {
      const edgeCode = String(edgeErr?.code || '').toLowerCase();
      const edgeStatus = Number(edgeErr?.status || 0);
      const isEdgeHardFail =
        edgeCode === 'functions/unauthenticated' ||
        edgeCode === 'functions/permission-denied' ||
        edgeCode === 'functions/invalid-argument' ||
        edgeCode === 'functions/resource-exhausted' ||
        edgeCode === 'functions/failed-precondition' ||
        edgeCode === 'functions/already-exists' ||
        edgeCode === 'functions/out-of-range' ||
        [400, 401, 403, 409, 422, 429].includes(edgeStatus) ||
        // A 500 from the edge handler means it may have committed a financial
        // write before failing. Replaying the same operation on Firebase could
        // charge or credit twice, so money callables surface the error instead.
        (edgeStatus === 500 && FINANCIAL_FUNCTIONS.has(functionName));
      // Authoritative business/auth rejections MUST surface immediately rather
      // than falling through to another backend.
      if (isEdgeHardFail) {
        throw normalizeCallableError(edgeErr, functionName);
      }
      // Mutations have exactly one execution authority. Once an Edge request
      // has been sent we cannot know whether it committed, so replaying the
      // same operation on Firebase could double-charge or double-write. Only
      // read-only callables may fall back.
      if (!canFallbackAfterEdgeFailure(functionName)) {
        const terminal = normalizeCallableError(edgeErr, functionName);
        terminal.edgeAttempted = true;
        terminal.edgeSingleAuthority = true;
        logger.warn('[callableService] Edge mutation failed; no Firebase fallback', {
          functionName,
          code: edgeErr?.code || null,
          status: edgeErr?.status || null,
        });
        throw terminal;
      }
      logger.debug(`[callableService] Edge read ${functionName} unavailable; falling back`, {
        code: edgeErr?.code || null,
        status: edgeErr?.status || null,
      });
    }
  }

  try {
    const { httpsCallable } = await import('firebase/functions');
    const functions = await getFunctionsInstance();
    const callable = httpsCallable(functions, functionName);
    try {
      const result = await invokeFirebaseCallableWithTimeout(callable, data, isTestEnv);
      if (_unavailableCircuit.has(functionName)) {
        _unavailableCircuit.delete(functionName);
        _syncCircuitStorage(_unavailableCircuit);
      }
      return result?.data;
    } catch (firstErr) {
      const code = String(firstErr?.code || '').toLowerCase();
      if (code === 'functions/unauthenticated' || code === 'unauthenticated') {
        try {
          const { getAuthInstance } = await import('../firebase/firebase.js');
          const auth = await getAuthInstance().catch(() => null);
          if (auth?.currentUser?.getIdToken) {
            await auth.currentUser.getIdToken(true);
            const retryResult = await invokeFirebaseCallableWithTimeout(callable, data, isTestEnv);
            if (_unavailableCircuit.has(functionName)) {
              _unavailableCircuit.delete(functionName);
              _syncCircuitStorage(_unavailableCircuit);
            }
            return retryResult?.data;
          }
        } catch (error) { logIgnored('src/services/callableService.js:529')(error); /* fall through and surface the failure */ }
      }
      throw firstErr;
    }
  } catch (error) {
    if (!isTestEnv && isOnline && isCallableUnavailableError(error)) {
      const code = String(error?.code || '').toLowerCase();
      const isHardMissing =
        code === 'functions/not-found' ||
        code === 'functions/unimplemented' ||
        code === 'not-found' ||
        code === 'unimplemented';
      const ttl = isHardMissing ? HARD_UNAVAILABLE_TTL_MS : SOFT_UNAVAILABLE_TTL_MS;
      const reasonCode = error?.code || (isHardMissing ? 'functions/not-found' : 'functions/unavailable');
      if (isHardMissing || SOFT_CIRCUIT_FUNCTIONS.has(functionName) || !resolveEdgeRoute(functionName) || code === 'functions/unavailable' || code === 'functions/internal' || code === 'functions/deadline-exceeded') {
        _unavailableCircuit.set(functionName, {
          expiresAt: Date.now() + ttl,
          code: reasonCode,
        });
        _syncCircuitStorage(_unavailableCircuit);
      }
    }
    if (functionName === FUNCTIONS.SCRAPE_LINK && isCallableUnavailableError(error) && data?.url) {
      try {
        const { getAuthInstance } = await import('../firebase/firebase.js');
        const auth = await getAuthInstance().catch(() => null);
        const token = await auth?.currentUser?.getIdToken?.().catch(() => null);
        if (token && typeof fetch === 'function') {
          const resp = await fetch('/api/link-preview', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ url: data.url }),
          });
          if (resp.ok) {
            return await resp.json();
          }
        }
      } catch (fallbackErr) {
        logger.debug('[callableService] /api/link-preview fallback failed', { error: fallbackErr?.message });
      }
    }
    const normalizedError = normalizeCallableError(error, functionName);
    if (isCallableUnavailableError(error)) {
      logger.warn(`[callableService] Function ${functionName} unavailable`, {
        code: error?.code || null,
        error: error?.message,
      });
    } else {
      logger.error(`[callableService] Error calling ${functionName}`, { error: error?.message });
    }
    throw normalizedError;
  }
}

/**
 * Build a bound invoker that mirrors the Firebase `httpsCallable` return shape
 * (`{ data }`), so services that destructure `res.data` keep working without
 * importing `firebase/functions` directly.
 * @param {string} functionName
 * @returns {(data?: object) => Promise<{ data: any }>}
 */
export function makeCallable(functionName) {
  return async (data = {}) => ({ data: await callFunction(functionName, data) });
}

const ADMIN_STATUS_CACHE_TTL_MS = 60_000;
let _adminStatusCache = { uid: null, value: false, expiresAt: 0 };
let _adminStatusInFlight = { uid: null, promise: null };

/**
 * Query current user's admin status from the server (deduplicated per uid)
 * @returns {Promise<boolean>}
 */
export async function fetchAdminStatus() {
  const browserAuth = typeof window !== 'undefined' ? window._arvdoul_auth : null;
  if (browserAuth && !browserAuth.currentUser?.uid) return false;
  const uid = browserAuth?.currentUser?.uid || '__default__';

  const now = Date.now();
  if (_adminStatusCache.uid === uid && now < _adminStatusCache.expiresAt) {
    return _adminStatusCache.value;
  }
  if (_adminStatusInFlight.uid === uid && _adminStatusInFlight.promise) {
    return _adminStatusInFlight.promise;
  }

  const promise = (async () => {
    try {
      const res = await callFunction(FUNCTIONS.GET_ADMIN_STATUS);
      const isAdmin = Boolean(res?.isAdmin);
      _adminStatusCache = { uid, value: isAdmin, expiresAt: Date.now() + ADMIN_STATUS_CACHE_TTL_MS };
      return isAdmin;
    } catch (err) {
      // If not configured or unauthenticated, default to false without crashing
      logger.warn('[callableService] fetchAdminStatus fallback: false', { error: err?.message });
      _adminStatusCache = { uid, value: false, expiresAt: Date.now() + 15_000 };
      return false;
    } finally {
      if (_adminStatusInFlight.uid === uid) {
        _adminStatusInFlight = { uid: null, promise: null };
      }
    }
  })();

  _adminStatusInFlight = { uid, promise };
  return promise;
}

/**
 * Claim ownership bootstrap for configured OWNER_EMAILS
 */
export async function bootstrapOwner() {
  return callFunction(FUNCTIONS.BOOTSTRAP_OWNER);
}

/**
 * Grant admin access to a user
 */
export async function grantAdmin(userId, reason = '') {
  return callFunction(FUNCTIONS.GRANT_ADMIN, { userId, reason });
}

/**
 * Revoke admin access for a user
 */
export async function revokeAdmin(userId) {
  return callFunction(FUNCTIONS.REVOKE_ADMIN, { userId });
}

/**
 * List all current admins
 */
export async function listAdmins() {
  return callFunction(FUNCTIONS.LIST_ADMINS);
}

/**
 * Admin directory: users with contact email merged from users_private.
 */
export async function listUsers(limit = 50, cursor = null) {
  return callFunction(FUNCTIONS.LIST_USERS, { limit, ...(cursor ? { cursor } : {}) });
}

/**
 * Admin moderation: ban / suspend / unban / restore / verify / unverify.
 * Server-authoritative and audit-logged; never a direct Firestore write.
 */
export async function applyUserAdminAction(userId, action) {
  return callFunction(FUNCTIONS.APPLY_USER_ADMIN_ACTION, { userId, action });
}

/**
 * Admin economy: release a payout hold after a dispute/refund shortfall is
 * reviewed. The reason is required and audit-logged server-side.
 */
export async function clearPayoutHold(userId, reason) {
  return callFunction(FUNCTIONS.ADMIN_CLEAR_PAYOUT_HOLD, { userId, reason });
}

/**
 * Admin maintenance: re-sync the denormalised `authorIsPrivate` flag on legacy
 * posts (published before the field existed). Admin-gated and audit-logged
 * server-side; paged/resumable, so it can be re-run until it reports 0 updates.
 */
export async function backfillPostPrivacy(limit = 500) {
  return callFunction(FUNCTIONS.BACKFILL_POST_PRIVACY, { limit });
}

export default {
  FUNCTIONS,
  callFunction,
  makeCallable,
  fetchAdminStatus,
  bootstrapOwner,
  grantAdmin,
  revokeAdmin,
  listAdmins,
  listUsers,
  applyUserAdminAction,
  clearPayoutHold,
  backfillPostPrivacy,
};
