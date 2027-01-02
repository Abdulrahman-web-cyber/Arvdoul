import { adaptiveTimeoutMs } from '../utils/networkQuality.js';
// src/services/supabaseEdgeClient.js
//
// Single source of truth for invoking Arvdoul's Supabase Edge Functions from
// the browser with verified Firebase Auth RS256 ID tokens and Firebase App Check attestation.
//
// Preserves full compatibility with `callableService.js`:
//   - Never hardcodes localhost or privileged keys.
//   - Never trusts browser-supplied UIDs or roles.
//   - Maps every migrated Firebase Cloud Function name to its authoritative
//     Supabase Edge Function gateway (`notify-gateway`, `social-gateway`,
//     `commerce-gateway`).
//   - Fails cleanly with normalized Firebase-style error codes so existing
//     the single Supabase authority and circuit breakers work consistently.

import { logIgnored } from '../utils/logIgnored.js';
import { logger } from '../utils/Logger.js';
import { trackLoadSpan } from '../utils/devLoadDiagnostics.js';

export const SUPABASE_EDGE_ROUTES = Object.freeze({
  // Notifications & FCM device lifecycle (`notify-gateway`)
  sendNotification: { fn: 'notify-gateway', path: '/rpc/sendNotification' },
  sendMentionNotifications: { fn: 'notify-gateway', path: '/rpc/sendMentionNotifications' },
  getUserNotifications: { fn: 'notify-gateway', path: '/rpc/getUserNotifications' },
  getNotificationStats: { fn: 'notify-gateway', path: '/rpc/getNotificationStats' },
  markNotificationRead: { fn: 'notify-gateway', path: '/rpc/markNotificationRead' },
  markAllNotificationsRead: { fn: 'notify-gateway', path: '/rpc/markAllNotificationsRead' },
  deleteNotification: { fn: 'notify-gateway', path: '/rpc/deleteNotification' },
  sendTestPush: { fn: 'notify-gateway', path: '/rpc/push/test' },

  // Social, Calls, Vibes/Stories, Messaging & Utilities (`social-gateway`)
  getAdminStatus: { fn: 'social-gateway', path: '/rpc/getAdminStatus' },
  scrapeLink: { fn: 'social-gateway', path: '/rpc/scrapeLink' },
  initiateCall: { fn: 'social-gateway', path: '/rpc/initiateCall' },
  respondToCall: { fn: 'social-gateway', path: '/rpc/respondToCall' },
  updateCallSessionState: { fn: 'social-gateway', path: '/rpc/updateCallSessionState' },
  getCallHistory: { fn: 'social-gateway', path: '/rpc/getCallHistory' },
  getRoomIceConfiguration: { fn: 'social-gateway', path: '/rpc/getRoomIceConfiguration' },
  startLiveStream: { fn: 'social-gateway', path: '/rpc/startLiveStream' },
  endLiveStream: { fn: 'social-gateway', path: '/rpc/endLiveStream' },
  joinLiveStream: { fn: 'social-gateway', path: '/rpc/joinLiveStream' },
  leaveLiveStream: { fn: 'social-gateway', path: '/rpc/leaveLiveStream' },
  sendLiveComment: { fn: 'social-gateway', path: '/rpc/sendLiveComment' },
  reactToVibe: { fn: 'social-gateway', path: '/rpc/reactToVibe' },
  replyToVibe: { fn: 'social-gateway', path: '/rpc/replyToVibe' },
  shareVibe: { fn: 'social-gateway', path: '/rpc/shareVibe' },
  recordVibeEngagement: { fn: 'social-gateway', path: '/rpc/recordVibeEngagement' },
  getVibeInsights: { fn: 'social-gateway', path: '/rpc/getVibeInsights' },
  getQuiz: { fn: 'social-gateway', path: '/rpc/getQuiz' },
  answerQuiz: { fn: 'social-gateway', path: '/rpc/answerQuiz' },
  createGroupConversation: { fn: 'social-gateway', path: '/rpc/createGroupConversation' },
  manageGroupMember: { fn: 'social-gateway', path: '/rpc/manageGroupMember' },
  updateGroupSettings: { fn: 'social-gateway', path: '/rpc/updateGroupSettings' },
  createGroupInvite: { fn: 'social-gateway', path: '/rpc/createGroupInvite' },
  revokeGroupInvite: { fn: 'social-gateway', path: '/rpc/revokeGroupInvite' },
  requestGroupJoin: { fn: 'social-gateway', path: '/rpc/requestGroupJoin' },
  respondGroupJoinRequest: { fn: 'social-gateway', path: '/rpc/respondGroupJoinRequest' },
  joinGroupViaInvite: { fn: 'social-gateway', path: '/rpc/joinGroupViaInvite' },
  deleteVibe: { fn: 'social-gateway', path: '/rpc/deleteVibe' },
  reorderHighlights: { fn: 'social-gateway', path: '/rpc/reorderHighlights' },
  getMutualFriends: { fn: 'social-gateway', path: '/rpc/getMutualFriends' },
  propagatePostPrivacy: { fn: 'social-gateway', path: '/rpc/propagatePostPrivacy' },

  // Interactive Polls & Q&A (`social-gateway`)
  votePoll: { fn: 'social-gateway', path: '/rpc/votePoll' },
  votePostPoll: { fn: 'social-gateway', path: '/rpc/votePostPoll' },
  getMyPollVotes: { fn: 'social-gateway', path: '/rpc/getMyPollVotes' },
  addAnswer: { fn: 'social-gateway', path: '/rpc/addAnswer' },
  editAnswer: { fn: 'social-gateway', path: '/rpc/editAnswer' },
  deleteAnswer: { fn: 'social-gateway', path: '/rpc/deleteAnswer' },
  castAnswerVote: { fn: 'social-gateway', path: '/rpc/castAnswerVote' },
  acceptAnswer: { fn: 'social-gateway', path: '/rpc/acceptAnswer' },

  // Progression, XP, Levels, Achievements, Titles, Creator Onboarding & Profile Views (`social-gateway`)
  awardExperience: { fn: 'social-gateway', path: '/rpc/awardExperience' },
  recordActiveDay: { fn: 'social-gateway', path: '/rpc/recordActiveDay' },
  evaluateAchievements: { fn: 'social-gateway', path: '/rpc/evaluateAchievements' },
  claimTitle: { fn: 'social-gateway', path: '/rpc/claimTitle' },
  setActiveTitle: { fn: 'social-gateway', path: '/rpc/setActiveTitle' },
  applyForCreator: { fn: 'social-gateway', path: '/rpc/applyForCreator' },
  trackProfileView: { fn: 'social-gateway', path: '/rpc/trackProfileView' },

  // Multi-Device Security Sessions & GDPR Data Export (`social-gateway`)
  registerDeviceSession: { fn: 'social-gateway', path: '/rpc/registerDeviceSession' },
  listDeviceSessions: { fn: 'social-gateway', path: '/rpc/listDeviceSessions' },
  revokeDeviceSession: { fn: 'social-gateway', path: '/rpc/revokeDeviceSession' },
  revokeAllSessions: { fn: 'social-gateway', path: '/rpc/revokeAllSessions' },
  exportUserData: { fn: 'social-gateway', path: '/rpc/exportUserData' },

  // Post View Dedupe & Safety Reports (`social-gateway`)
  recordPostView: { fn: 'social-gateway', path: '/rpc/recordPostView' },
  reportPost: { fn: 'social-gateway', path: '/rpc/reportPost' },
  reportComment: { fn: 'social-gateway', path: '/rpc/reportComment' },
  reportUser: { fn: 'social-gateway', path: '/rpc/reportUser' },
  reportVideo: { fn: 'social-gateway', path: '/rpc/reportVideo' },
  reportStory: { fn: 'social-gateway', path: '/rpc/reportStory' },
  reportVibeReply: { fn: 'social-gateway', path: '/rpc/reportVibeReply' },
  reportMessage: { fn: 'social-gateway', path: '/rpc/reportMessage' },
  reportGroup: { fn: 'social-gateway', path: '/rpc/reportGroup' },
  reportCommunity: { fn: 'social-gateway', path: '/rpc/reportCommunity' },
  reportChannel: { fn: 'social-gateway', path: '/rpc/reportChannel' },
  reportCall: { fn: 'social-gateway', path: '/rpc/reportCall' },

  // Events & Communities (`community-events-gateway`)
  registerForEvent: { fn: 'community-events-gateway', path: '/rpc/registerForEvent' },
  cancelEventRegistration: { fn: 'community-events-gateway', path: '/rpc/cancelEventRegistration' },
  getUserEventRegistrations: { fn: 'community-events-gateway', path: '/rpc/getUserEventRegistrations' },
  checkInEventAttendee: { fn: 'community-events-gateway', path: '/rpc/checkInEventAttendee' },
  promoteEventWaitlist: { fn: 'community-events-gateway', path: '/rpc/promoteEventWaitlist' },
  submitEventFeedback: { fn: 'community-events-gateway', path: '/rpc/submitEventFeedback' },
  getEventAttendees: { fn: 'community-events-gateway', path: '/rpc/getEventAttendees' },
  notifyEventAttendees: { fn: 'community-events-gateway', path: '/rpc/notifyEventAttendees' },
  createCommunity: { fn: 'community-events-gateway', path: '/rpc/createCommunity' },
  updateCommunitySettings: { fn: 'community-events-gateway', path: '/rpc/updateCommunitySettings' },
  deleteCommunity: { fn: 'community-events-gateway', path: '/rpc/deleteCommunity' },
  joinCommunity: { fn: 'community-events-gateway', path: '/rpc/joinCommunity' },
  leaveCommunity: { fn: 'community-events-gateway', path: '/rpc/leaveCommunity' },
  requestToJoin: { fn: 'community-events-gateway', path: '/rpc/requestToJoin' },
  approveJoinRequest: { fn: 'community-events-gateway', path: '/rpc/approveJoinRequest' },
  rejectJoinRequest: { fn: 'community-events-gateway', path: '/rpc/rejectJoinRequest' },
  assignCommunityRole: { fn: 'community-events-gateway', path: '/rpc/assignCommunityRole' },
  communityModerate: { fn: 'community-events-gateway', path: '/rpc/communityModerate' },
  getMyCommunities: { fn: 'community-events-gateway', path: '/rpc/getMyCommunities' },

  // Financial Ledger, Stripe Payments, Subscriptions, Payouts, Tax, Affiliates & Ads (`commerce-gateway`)
  addCoins: { fn: 'commerce-gateway', path: '/rpc/addCoins' },
  transferCoins: { fn: 'commerce-gateway', path: '/rpc/transferCoins' },
  requestWithdrawal: { fn: 'commerce-gateway', path: '/rpc/requestWithdrawal' },
  purchaseCoins: { fn: 'commerce-gateway', path: '/rpc/purchaseCoins' },
  confirmCoinPurchaseIntent: { fn: 'commerce-gateway', path: '/rpc/confirmCoinPurchaseIntent' },
  initializePaystackPurchase: { fn: 'commerce-gateway', path: '/rpc/initializePaystackPurchase' },
  verifyPaystackPurchase: { fn: 'commerce-gateway', path: '/rpc/verifyPaystackPurchase' },
  fundAdAccount: { fn: 'commerce-gateway', path: '/rpc/fundAdAccount' },
  getSubscriptionStatus: { fn: 'commerce-gateway', path: '/rpc/getSubscriptionStatus' },
  createSubscription: { fn: 'commerce-gateway', path: '/rpc/createSubscription' },
  changeSubscriptionTier: { fn: 'commerce-gateway', path: '/rpc/changeSubscriptionTier' },
  cancelSubscription: { fn: 'commerce-gateway', path: '/rpc/cancelSubscription' },
  sendGift: { fn: 'commerce-gateway', path: '/rpc/sendGift' },
  sendCreatorTip: { fn: 'commerce-gateway', path: '/rpc/sendCreatorTip' },
  sendMessageGift: { fn: 'commerce-gateway', path: '/rpc/sendMessageGift' },
  sendVibeGift: { fn: 'commerce-gateway', path: '/rpc/sendVibeGift' },
  sendLiveGift: { fn: 'commerce-gateway', path: '/rpc/sendLiveGift' },
  sendLiveTip: { fn: 'commerce-gateway', path: '/rpc/sendLiveTip' },
  boostPost: { fn: 'commerce-gateway', path: '/rpc/boostPost' },
  payPerView: { fn: 'commerce-gateway', path: '/rpc/payPerView' },
  sendTip: { fn: 'commerce-gateway', path: '/rpc/sendTip' },
  purchaseMarketplaceItem: { fn: 'commerce-gateway', path: '/rpc/purchaseMarketplaceItem' },
  getCreatorCashBalance: { fn: 'commerce-gateway', path: '/rpc/getCreatorCashBalance' },
  getPayoutSettings: { fn: 'commerce-gateway', path: '/rpc/getPayoutSettings' },
  createPayoutAccount: { fn: 'commerce-gateway', path: '/rpc/createPayoutAccount' },
  requestCreatorPayout: { fn: 'commerce-gateway', path: '/rpc/requestCreatorPayout' },
  getCreatorPayouts: { fn: 'commerce-gateway', path: '/rpc/getCreatorPayouts' },
  adminListCreatorPayouts: { fn: 'commerce-gateway', path: '/rpc/adminListCreatorPayouts' },
  approveCreatorPayout: { fn: 'commerce-gateway', path: '/rpc/approveCreatorPayout' },
  rejectCreatorPayout: { fn: 'commerce-gateway', path: '/rpc/rejectCreatorPayout' },
  updateCreatorTaxProfile: { fn: 'commerce-gateway', path: '/rpc/updateCreatorTaxProfile' },
  getCreatorEarningsLedger: { fn: 'commerce-gateway', path: '/rpc/getCreatorEarningsLedger' },
  getUserBillingHistory: { fn: 'commerce-gateway', path: '/rpc/getUserBillingHistory' },
  createAffiliateLink: { fn: 'commerce-gateway', path: '/rpc/createAffiliateLink' },
  createPromoCode: { fn: 'commerce-gateway', path: '/rpc/createPromoCode' },
  listCreatorAffiliateAssets: { fn: 'commerce-gateway', path: '/rpc/listCreatorAffiliateAssets' },
  trackAffiliateConversion: { fn: 'commerce-gateway', path: '/rpc/trackAffiliateConversion' },
  getAd: { fn: 'commerce-gateway', path: '/rpc/getAd' },
  watchAd: { fn: 'commerce-gateway', path: '/rpc/watchAd' },
  recordAdImpression: { fn: 'commerce-gateway', path: '/rpc/recordAdImpression' },
  reportAd: { fn: 'commerce-gateway', path: '/rpc/reportAd' },
  getSponsoredSearchResult: { fn: 'commerce-gateway', path: '/rpc/getSponsoredSearchResult' },
  getOrCreateAdAccount: { fn: 'commerce-gateway', path: '/rpc/getOrCreateAdAccount' },
  createAdCampaign: { fn: 'commerce-gateway', path: '/rpc/createAdCampaign' },
  updateAdCampaign: { fn: 'commerce-gateway', path: '/rpc/updateAdCampaign' },
  setAdCampaignStatus: { fn: 'commerce-gateway', path: '/rpc/setAdCampaignStatus' },
  submitAdCampaignForReview: { fn: 'commerce-gateway', path: '/rpc/submitAdCampaignForReview' },
  listAdCampaigns: { fn: 'commerce-gateway', path: '/rpc/listAdCampaigns' },
  getEligibleFeedAds: { fn: 'commerce-gateway', path: '/rpc/getEligibleFeedAds' },
  getAdCampaignAnalytics: { fn: 'commerce-gateway', path: '/rpc/getAdCampaignAnalytics' },
  recordAdDeliveryEvent: { fn: 'commerce-gateway', path: '/rpc/recordAdDeliveryEvent' },
  trackAdConversion: { fn: 'commerce-gateway', path: '/rpc/trackAdConversion' },
  getAdBillingLedger: { fn: 'commerce-gateway', path: '/rpc/getAdBillingLedger' },
  listAdInvoices: { fn: 'commerce-gateway', path: '/rpc/listAdInvoices' },
  requestAdRefundOrDispute: { fn: 'commerce-gateway', path: '/rpc/requestAdRefundOrDispute' },
  listAdModerationQueue: { fn: 'commerce-gateway', path: '/rpc/listAdModerationQueue' },
  reviewAdCampaign: { fn: 'commerce-gateway', path: '/rpc/reviewAdCampaign' },
  adminResolveAdDispute: { fn: 'commerce-gateway', path: '/rpc/adminResolveAdDispute' },
  getFinancialHealthReport: { fn: 'commerce-gateway', path: '/rpc/getFinancialHealthReport' },

  // Migrated dispatch-backed operations previously falling through to Firebase.
  adminAdjustCoinBalance: { fn: 'commerce-gateway', path: '/rpc/adminAdjustCoinBalance' },
  adminAdvanceHistoricalPnlRollup: { fn: 'commerce-gateway', path: '/rpc/adminAdvanceHistoricalPnlRollup' },
  adminClearPayoutHold: { fn: 'commerce-gateway', path: '/rpc/adminClearPayoutHold' },
  adminDecideWithdrawal: { fn: 'commerce-gateway', path: '/rpc/adminDecideWithdrawal' },
  adminInspectUserFinance: { fn: 'commerce-gateway', path: '/rpc/adminInspectUserFinance' },
  adminListFinancialReconciliations: { fn: 'commerce-gateway', path: '/rpc/adminListFinancialReconciliations' },
  adminQueryFinancialLedger: { fn: 'commerce-gateway', path: '/rpc/adminQueryFinancialLedger' },
  adminRunFinancialReconciliation: { fn: 'commerce-gateway', path: '/rpc/adminRunFinancialReconciliation' },
  adminUpdateReconciliationFinding: { fn: 'commerce-gateway', path: '/rpc/adminUpdateReconciliationFinding' },
  getEconomySummary: { fn: 'commerce-gateway', path: '/rpc/getEconomySummary' },
  spendCoins: { fn: 'commerce-gateway', path: '/rpc/spendCoins' },
  createCollaborationProject: { fn: 'social-gateway', path: '/rpc/createCollaborationProject' },
  updateCollaborationProject: { fn: 'social-gateway', path: '/rpc/updateCollaborationProject' },
  deleteCollaborationProject: { fn: 'social-gateway', path: '/rpc/deleteCollaborationProject' },
  addCollaborationTeamMember: { fn: 'social-gateway', path: '/rpc/addCollaborationTeamMember' },
  updateCollaborationMemberRole: { fn: 'social-gateway', path: '/rpc/updateCollaborationMemberRole' },
  removeCollaborationTeamMember: { fn: 'social-gateway', path: '/rpc/removeCollaborationTeamMember' },
  createCollaborationInvite: { fn: 'social-gateway', path: '/rpc/createCollaborationInvite' },
  acceptCollaborationInvite: { fn: 'social-gateway', path: '/rpc/acceptCollaborationInvite' },
  declineCollaborationInvite: { fn: 'social-gateway', path: '/rpc/declineCollaborationInvite' },
  createCollaborationContent: { fn: 'social-gateway', path: '/rpc/createCollaborationContent' },
  submitCollaborationContentForReview: { fn: 'social-gateway', path: '/rpc/submitCollaborationContentForReview' },
  reviewCollaborationContent: { fn: 'social-gateway', path: '/rpc/reviewCollaborationContent' },
  publishCollaborationContent: { fn: 'social-gateway', path: '/rpc/publishCollaborationContent' },
  createBrandPartnership: { fn: 'social-gateway', path: '/rpc/createBrandPartnership' },
  respondBrandPartnership: { fn: 'social-gateway', path: '/rpc/respondBrandPartnership' },
  updatePartnershipDeliverable: { fn: 'social-gateway', path: '/rpc/updatePartnershipDeliverable' },
  listBrandPartnerships: { fn: 'social-gateway', path: '/rpc/listBrandPartnerships' },
  grantAdAuthorization: { fn: 'social-gateway', path: '/rpc/grantAdAuthorization' },
  revokeAdAuthorization: { fn: 'social-gateway', path: '/rpc/revokeAdAuthorization' },
  listAdAuthorizations: { fn: 'social-gateway', path: '/rpc/listAdAuthorizations' },
  getPartnershipAnalytics: { fn: 'social-gateway', path: '/rpc/getPartnershipAnalytics' },
  createCollaborationMilestone: { fn: 'social-gateway', path: '/rpc/createCollaborationMilestone' },
  fundCollaborationMilestone: { fn: 'social-gateway', path: '/rpc/fundCollaborationMilestone' },
  releaseCollaborationMilestone: { fn: 'social-gateway', path: '/rpc/releaseCollaborationMilestone' },
  createMuxUpload: { fn: 'social-gateway', path: '/rpc/createMuxUpload' },
  getMuxPlaybackUrl: { fn: 'social-gateway', path: '/rpc/getMuxPlaybackUrl' },
  likeVideo: { fn: 'social-gateway', path: '/rpc/likeVideo' },
  shareVideo: { fn: 'social-gateway', path: '/rpc/shareVideo' },
  toggleVideoSave: { fn: 'social-gateway', path: '/rpc/toggleVideoSave' },
  recordVideoView: { fn: 'social-gateway', path: '/rpc/recordVideoView' },
  setVideoChapters: { fn: 'social-gateway', path: '/rpc/setVideoChapters' },
  createDuet: { fn: 'social-gateway', path: '/rpc/createDuet' },
  createStitch: { fn: 'social-gateway', path: '/rpc/createStitch' },
  getVideoRecommendations: { fn: 'social-gateway', path: '/rpc/getVideoRecommendations' },
  processVideoEvent: { fn: 'social-gateway', path: '/rpc/processVideoEvent' },
  watermarkVideo: { fn: 'social-gateway', path: '/rpc/watermarkVideo' },
  moderateVideo: { fn: 'social-gateway', path: '/rpc/moderateVideo' },
  deleteVideo: { fn: 'social-gateway', path: '/rpc/deleteVideo' },
  migrateLegacyVideosToPosts: { fn: 'social-gateway', path: '/rpc/migrateLegacyVideosToPosts' },
  rollbackLegacyVideoMigration: { fn: 'social-gateway', path: '/rpc/rollbackLegacyVideoMigration' },
  bootstrapOwner: { fn: 'social-gateway', path: '/rpc/bootstrapOwner' },
  grantAdmin: { fn: 'social-gateway', path: '/rpc/grantAdmin' },
  revokeAdmin: { fn: 'social-gateway', path: '/rpc/revokeAdmin' },
  listAdmins: { fn: 'social-gateway', path: '/rpc/listAdmins' },
  listUsers: { fn: 'social-gateway', path: '/rpc/listUsers' },
  applyUserAdminAction: { fn: 'social-gateway', path: '/rpc/applyUserAdminAction' },
  applyVerificationDecision: { fn: 'social-gateway', path: '/rpc/applyVerificationDecision' },
  resolveUserReport: { fn: 'social-gateway', path: '/rpc/resolveUserReport' },
  adminModerateContent: { fn: 'social-gateway', path: '/rpc/adminModerateContent' },
  adminListModerationReports: { fn: 'social-gateway', path: '/rpc/adminListModerationReports' },
  adminReportSummary: { fn: 'social-gateway', path: '/rpc/adminReportSummary' },
  adminListSupportTickets: { fn: 'social-gateway', path: '/rpc/adminListSupportTickets' },
  adminResolveSupportTicket: { fn: 'social-gateway', path: '/rpc/adminResolveSupportTicket' },
  adminListCommunities: { fn: 'social-gateway', path: '/rpc/adminListCommunities' },
  adminSetCommunityVerified: { fn: 'social-gateway', path: '/rpc/adminSetCommunityVerified' },
  adminIssueCommunityStrike: { fn: 'social-gateway', path: '/rpc/adminIssueCommunityStrike' },
  getFeatureFlagOverrides: { fn: 'social-gateway', path: '/rpc/getFeatureFlagOverrides' },
  setFeatureFlagOverride: { fn: 'social-gateway', path: '/rpc/setFeatureFlagOverride' },
  moderatePost: { fn: 'social-gateway', path: '/rpc/moderatePost' },
  backfillPostPrivacy: { fn: 'social-gateway', path: '/rpc/backfillPostPrivacy' },
  deleteUserData: { fn: 'social-gateway', path: '/rpc/deleteUserData' },
  personalizeFeed: { fn: 'social-gateway', path: '/rpc/personalizeFeed' },
  recordReferral: { fn: 'social-gateway', path: '/rpc/recordReferral' },
  getReferralCode: { fn: 'social-gateway', path: '/rpc/getReferralCode' },
  getReferralSummary: { fn: 'social-gateway', path: '/rpc/getReferralSummary' },
  recordProductEvent: { fn: 'social-gateway', path: '/rpc/recordProductEvent' },
  getGrowthReport: { fn: 'social-gateway', path: '/rpc/getGrowthReport' },
  getConversationUnreadCounts: { fn: 'social-gateway', path: '/rpc/getConversationUnreadCounts' },
  publishVibe: { fn: 'social-gateway', path: '/rpc/publishVibe' },
  getPersonalizedFeedML: { fn: 'social-gateway', path: '/rpc/getPersonalizedFeedML' },
  generateFriendRecommendations: { fn: 'social-gateway', path: '/rpc/generateFriendRecommendations' },
  generateCaptionForImage: { fn: 'social-gateway', path: '/rpc/generateCaptionForImage' },
  generateAIContent: { fn: 'social-gateway', path: '/rpc/generateAIContent' },
  predictPostPerformance: { fn: 'social-gateway', path: '/rpc/predictPostPerformance' },
  getPostSeparatedAnalytics: { fn: 'social-gateway', path: '/rpc/getPostSeparatedAnalytics' },
  searchGlobalUsers: { fn: 'social-gateway', path: '/rpc/searchGlobalUsers' },
  searchMessages: { fn: 'social-gateway', path: '/rpc/searchMessages' },
  getRelationshipList: { fn: 'social-gateway', path: '/rpc/getRelationshipList' },
  resolveProfileIdentity: { fn: 'social-gateway', path: '/rpc/resolveProfileIdentity' },
  migrateMessageShards: { fn: 'social-gateway', path: '/rpc/migrateMessageShards' },
  addCommunitySpace: { fn: 'community-events-gateway', path: '/rpc/addCommunitySpace' },
  removeCommunitySpace: { fn: 'community-events-gateway', path: '/rpc/removeCommunitySpace' },
  updateMemberPermissions: { fn: 'community-events-gateway', path: '/rpc/updateMemberPermissions' },
  createCommunityPost: { fn: 'community-events-gateway', path: '/rpc/createCommunityPost' },
  getPendingCommunityPosts: { fn: 'community-events-gateway', path: '/rpc/getPendingCommunityPosts' },
  moderateCommunityPost: { fn: 'community-events-gateway', path: '/rpc/moderateCommunityPost' },
  getCommunityChannels: { fn: 'community-events-gateway', path: '/rpc/getCommunityChannels' },
  createCommunityChannel: { fn: 'community-events-gateway', path: '/rpc/createCommunityChannel' },
  updateCommunityChannel: { fn: 'community-events-gateway', path: '/rpc/updateCommunityChannel' },
  deleteCommunityChannel: { fn: 'community-events-gateway', path: '/rpc/deleteCommunityChannel' },
  getChannelMessages: { fn: 'community-events-gateway', path: '/rpc/getChannelMessages' },
  sendChannelMessage: { fn: 'community-events-gateway', path: '/rpc/sendChannelMessage' },
  moderateChannelMessage: { fn: 'community-events-gateway', path: '/rpc/moderateChannelMessage' },
  refundEventTicket: { fn: 'community-events-gateway', path: '/rpc/refundEventTicket' },
  cancelEventAndRefundTickets: { fn: 'community-events-gateway', path: '/rpc/cancelEventAndRefundTickets' },
  createBulkNotificationJob: { fn: 'notify-gateway', path: '/rpc/createBulkNotificationJob' },
});

export function getSupabaseFunctionsBaseUrl() {
  try {
    const explicit = String(import.meta.env?.VITE_SUPABASE_FUNCTIONS_BASE_URL || '').trim().replace(/\/+$/, '');
    if (explicit) return explicit;
    const supabaseUrl = String(import.meta.env?.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
    return supabaseUrl ? `${supabaseUrl}/functions/v1` : '';
  } catch {
    return '';
  }
}

export function resolveEdgeRoute(functionName) {
  return SUPABASE_EDGE_ROUTES[functionName] || null;
}

export function isEdgeReadOnlyRpc(functionName) {
  return READ_ONLY_EDGE_RPCS.has(functionName);
}

export function isSupabaseEdgeRoutingEnabled() {
  try {
    if (typeof process !== 'undefined' && process.env?.NODE_ENV === 'test') {
      return Boolean(process.env?.ENABLE_SUPABASE_EDGE_IN_TEST);
    }
    return Boolean(getSupabaseFunctionsBaseUrl());
  } catch {
    return false;
  }
}

async function getCallerFirebaseIdToken(forceRefresh = false) {
  try {
    const { getAuthInstance } = await import('../firebase/firebase.js');
    const auth = await getAuthInstance().catch(() => null);
    if (!auth?.currentUser?.getIdToken) return null;
    return await auth.currentUser.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

async function getCallerFirebaseAppCheckToken(forceRefresh = false) {
  try {
    const { getAppCheckInstance, appCheckEnabled } = await import('../firebase/firebase.js');
    if (!appCheckEnabled) return null;
    const appCheck = await getAppCheckInstance();
    if (!appCheck) return null;
    const { getToken } = await import('firebase/app-check');
    const result = await getToken(appCheck, forceRefresh);
    return result?.token || null;
  } catch (error) {
    logger.debug('[supabaseEdgeClient] App Check token unavailable', { error: error?.message });
    return null;
  }
}

function buildEdgeError(status, payload, functionName) {
  const rawCode = payload?.error?.code || payload?.code || '';
  let code = rawCode;
  if (!code) {
    if (status === 401) code = 'functions/unauthenticated';
    else if (status === 403) code = 'functions/permission-denied';
    else if (status === 404) code = 'functions/not-found';
    else if (status === 409) code = 'functions/failed-precondition';
    else if (status === 429) code = 'functions/resource-exhausted';
    else if (status === 503) code = 'functions/unavailable';
    else code = 'functions/internal';
  }
  const msg = payload?.error?.message || payload?.error || payload?.message || `Edge function ${functionName} failed (${status})`;
  const err = new Error(String(msg));
  err.code = code;
  err.status = status;
  err.functionName = functionName;
  err.viaSupabaseEdge = true;
  return err;
}

const EDGE_GATEWAY_CIRCUIT_KEY = 'arvdoul_edge_gateway_circuit_v1';
const EDGE_GATEWAY_CIRCUIT_TTL_MS = 45_000;
const EDGE_GATEWAY_FAILURE_THRESHOLD = 2;
const _edgeGatewayCircuit = new Map();
const _transientFailureCounts = new Map();

function edgeCircuitKey(fnName, functionName) {
  // One failing RPC must not open the whole gateway. The old key was only the
  // gateway name, so two timeouts on exportUserData disabled every social RPC.
  return `${fnName}::${functionName || 'unknown'}`;
}

function readGatewayCircuit(fnName) {
  const mem = _edgeGatewayCircuit.get(fnName);
  if (mem && Date.now() < mem.expiresAt) return mem;
  if (mem) _edgeGatewayCircuit.delete(fnName);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const raw = window.sessionStorage.getItem(EDGE_GATEWAY_CIRCUIT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const entry = parsed?.[fnName];
        if (entry && Date.now() < Number(entry.expiresAt || 0)) {
          _edgeGatewayCircuit.set(fnName, entry);
          return entry;
        }
      }
    }
  } catch (error) { logIgnored('src/services/supabaseEdgeClient.js:253')(error); /* ignore storage restrictions */ }
  return null;
}

function recordTransientFailure(fnName, status = 503) {
  const isTestEnv = typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
  if (isTestEnv || !fnName) return;
  const nextCount = (_transientFailureCounts.get(fnName) || 0) + 1;
  _transientFailureCounts.set(fnName, nextCount);
  if (nextCount < EDGE_GATEWAY_FAILURE_THRESHOLD) return;
  const entry = { expiresAt: Date.now() + EDGE_GATEWAY_CIRCUIT_TTL_MS, status };
  _edgeGatewayCircuit.set(fnName, entry);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const raw = window.sessionStorage.getItem(EDGE_GATEWAY_CIRCUIT_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      parsed[fnName] = entry;
      window.sessionStorage.setItem(EDGE_GATEWAY_CIRCUIT_KEY, JSON.stringify(parsed));
    }
  } catch (error) { logIgnored('src/services/supabaseEdgeClient.js:272')(error); /* ignore storage restrictions */ }
}

function clearGatewayCircuit(fnName) {
  _transientFailureCounts.delete(fnName);
  _edgeGatewayCircuit.delete(fnName);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const raw = window.sessionStorage.getItem(EDGE_GATEWAY_CIRCUIT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && fnName in parsed) {
          delete parsed[fnName];
          window.sessionStorage.setItem(EDGE_GATEWAY_CIRCUIT_KEY, JSON.stringify(parsed));
        }
      }
    }
  } catch (error) { logIgnored('src/services/supabaseEdgeClient.js:289')(error); /* ignore */ }
}

const LONG_TIMEOUT_RPCS = new Set([
  'purchaseCoins',
  'confirmCoinPurchaseIntent',
  'initializePaystackPurchase',
  'verifyPaystackPurchase',
  'createSubscription',
  'changeSubscriptionTier',
  'cancelSubscription',
  'fundAdAccount',
  'requestCreatorPayout',
  'approveCreatorPayout',
  'rejectCreatorPayout',
  'requestWithdrawal',
  'adminDecideWithdrawal',
  'adminRunFinancialReconciliation',
  'adminAdvanceHistoricalPnlRollup',
  'payPerView',
  'purchaseMarketplaceItem',
  'boostPost',
  'publishVibe',
  'deleteUserData',
  'exportUserData',
  'propagatePostPrivacy',
  'backfillPostPrivacy',
  'createMuxUpload',
  'cancelEventAndRefundTickets',
  'refundEventTicket',
  'createBulkNotificationJob',
]);

const MUTATION_TIMEOUT_RPCS = new Set([
  'sendGift',
  'sendCreatorTip',
  'sendMessageGift',
  'sendVibeGift',
  'sendLiveGift',
  'sendLiveTip',
  'sendTip',
  'transferCoins',
  'addCoins',
  'spendCoins',
  'createPayoutAccount',
  'updateCreatorTaxProfile',
  'createAdCampaign',
  'updateAdCampaign',
  'submitAdCampaignForReview',
  'reviewAdCampaign',
  'requestAdRefundOrDispute',
  'adminResolveAdDispute',
  'generateCaptionForImage',
  'generateAIContent',
  'getPersonalizedFeedML',
  'scrapeLink',
]);

const READ_ONLY_EDGE_RPCS = new Set([
  'getAdminStatus',
  'getConversationUnreadCounts',
  'getUserNotifications',
  'getNotificationStats',
  'getEconomySummary',
  'getSubscriptionStatus',
  'getCreatorCashBalance',
  'getPayoutSettings',
  'getFeatureFlagOverrides',
  'getCallHistory',
  'getUserEventRegistrations',
  'getMyCommunities',
  'getMyPollVotes',
  'listAdmins',
  'listDeviceSessions',
  'listAdCampaigns',
  'getEligibleFeedAds',
  'adminReportSummary',
  'getMutualFriends',
  'searchGlobalUsers',
  'personalizeFeed',
  'getGrowthReport',
  'getReferralSummary',
  'getFeedAdInsights',
  'getVibeInsights',
]);

// Route aliases survive a gateway/client deploy skew where the client bundle is
// newer than the deployed handler name. They resolve to the same handler.
const EDGE_ROUTE_FALLBACKS = {
  // Only aliases the social gateway explicitly maps are safe fallbacks. The
  // `/rpc/personalizedFeed` path was not in older deployments and produced a
  // second 404 that masked the real contract error. Keep the legacy alias that
  // the gateway has supported since the first migration.
  personalizeFeed: ['/rpc/getPersonalizedVibes'],
};
const _inflightReadRpcs = new Map();
const _inflightReadRpcStarts = new Map();

function stableRpcKey(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableRpcKey).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableRpcKey(value[k])}`).join(',')}}`;
}

function resolveEdgeTimeoutMs(functionName, explicitTimeoutMs) {
  const explicit = Number(explicitTimeoutMs);
  if (Number.isFinite(explicit) && explicit > 0) {
    return adaptiveTimeoutMs(Math.max(2000, explicit));
  }
  if (LONG_TIMEOUT_RPCS.has(functionName)) return adaptiveTimeoutMs(25_000);
  if (MUTATION_TIMEOUT_RPCS.has(functionName)) return adaptiveTimeoutMs(12_000);
  return adaptiveTimeoutMs(8_000);
}

export async function invokeSupabaseEdgeRpc(functionName, data = {}, options = {}) {
  const route = resolveEdgeRoute(functionName);
  const baseUrl = getSupabaseFunctionsBaseUrl();
  if (!route || !baseUrl) {
    const err = new Error(`No Supabase Edge route configured for ${functionName}`);
    err.code = 'functions/unimplemented';
    err.viaSupabaseEdge = true;
    throw err;
  }

  const circuitKey = edgeCircuitKey(route.fn, functionName);
  const openCircuit = readGatewayCircuit(circuitKey);
  if (openCircuit) {
    const err = new Error(`Edge gateway ${route.fn} temporarily bypassed`);
    err.code = 'functions/unavailable';
    err.status = openCircuit.status || 503;
    err.viaSupabaseEdge = true;
    err.circuitOpen = true;
    throw err;
  }

  const canCoalesce = READ_ONLY_EDGE_RPCS.has(functionName) && !options.skipDedupe && !options.token;
  // Coalescing must be account-scoped. Two viewers can issue the same RPC
  // payload (for example a shared profile lookup) while one account switch is
  // in flight; an unscoped key would hand the first viewer's private response
  // to the second. The uid is part of the key, so a stale promise cannot be
  // replayed to a different signed-in account.
  const dedupeUid = (typeof window !== 'undefined' && window._arvdoul_auth?.currentUser?.uid)
    ? String(window._arvdoul_auth.currentUser.uid)
    : null;
  // Do not coalesce an authenticated RPC under an 'anonymous' bucket: during
  // early boot the Firebase auth binding can lag the token read, and two
  // accounts must never share one response. Without a known uid, skip dedupe.
  const dedupeKey = canCoalesce && dedupeUid
    ? `${functionName}:${dedupeUid}:${stableRpcKey(data || {})}`
    : null;

  if (dedupeKey && _inflightReadRpcs.has(dedupeKey)) {
    const originalStart = _inflightReadRpcStarts.get(dedupeKey);
    return trackLoadSpan(
      {
        category: 'edge',
        label: `Edge: ${functionName}`,
        detail: `${route.fn}${route.path} (coalesced)`,
        startedAtPerf: originalStart?.startedAtPerf,
      },
      (span) => {
        span?.setOutcome?.('coalesced');
        return _inflightReadRpcs.get(dedupeKey);
      }
    );
  }

  const executeRpc = () =>
    trackLoadSpan(
      {
        category: 'edge',
        label: `Edge: ${functionName}`,
        detail: `${route.fn}${route.path}`,
      },
      async () => {
        let activePath = route.path;
        const endpointFor = (pathValue) => `${baseUrl}/${route.fn}${pathValue}`;
        const [token, initialAppCheck] = await Promise.all([
          options.token ? Promise.resolve(options.token) : getCallerFirebaseIdToken(false),
          getCallerFirebaseAppCheckToken(false),
        ]);
        if (!token) {
          const err = new Error('Please sign in again to continue.');
          err.code = 'functions/unauthenticated';
          err.viaSupabaseEdge = true;
          throw err;
        }

        let appCheckToken = initialAppCheck;
        const timeoutMs = resolveEdgeTimeoutMs(functionName, options.timeoutMs);
        const perform = async (bearer, attestation = appCheckToken) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);
          try {
            const headers = {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${bearer}`,
            };
            if (attestation) headers['X-Firebase-AppCheck'] = attestation;
            const res = await fetch(endpointFor(activePath), {
              method: 'POST',
              headers,
              body: JSON.stringify(data || {}),
              signal: controller.signal,
            });
            const ct = String(res.headers.get('content-type') || '').toLowerCase();
            const payload = ct.includes('application/json')
              ? await res.json().catch(() => null)
              : null;
            return { res, payload };
          } finally {
            clearTimeout(timer);
          }
        };

        let res;
        let payload;
        try {
          ({ res, payload } = await perform(token));
          if (res.status === 401 && !options.token) {
            const [refreshed, refreshedAppCheck] = await Promise.all([
              getCallerFirebaseIdToken(true),
              getCallerFirebaseAppCheckToken(true),
            ]);
            if (refreshed) {
              appCheckToken = refreshedAppCheck;
              ({ res, payload } = await perform(refreshed, refreshedAppCheck));
            }
          }
          const aliases = EDGE_ROUTE_FALLBACKS[functionName] || [];
          for (const aliasPath of aliases) {
            if (res.status !== 404) break;
            activePath = aliasPath;
            ({ res, payload } = await perform(token, appCheckToken));
          }
        } catch (netErr) {
          const isAbortTimeout = netErr?.name === 'AbortError' || netErr?.name === 'TimeoutError';
          if (!isAbortTimeout && !LONG_TIMEOUT_RPCS.has(functionName)) {
            recordTransientFailure(circuitKey, 503);
          }
          const err = new Error(
            isAbortTimeout
              ? `Request for ${functionName} timed out after ${Math.round(timeoutMs / 1000)}s.`
              : (netErr?.message || `Edge gateway ${route.fn} unreachable`)
          );
          err.code = isAbortTimeout ? 'functions/deadline-exceeded' : 'functions/unavailable';
          err.status = isAbortTimeout ? 504 : 503;
          err.viaSupabaseEdge = true;
          throw err;
        }

        if (!res.ok) {
          if (res.status === 502 || res.status === 503 || res.status === 504) {
            recordTransientFailure(circuitKey, res.status);
          } else {
            clearGatewayCircuit(circuitKey);
          }
          const edgeErr = buildEdgeError(res.status, payload, functionName);
          // Preserve the exact deployed endpoint in the error. A 404 here is
          // usually a client/gateway version mismatch, not a missing local
          // route; without the endpoint a trace cannot distinguish them.
          edgeErr.endpoint = endpointFor(activePath);
          edgeErr.gatewayFunction = route.fn;
          edgeErr.contractMismatch = res.status === 404;
          throw edgeErr;
        }
        clearGatewayCircuit(circuitKey);
        return payload;
      }
    );

  if (!dedupeKey) {
    return executeRpc();
  }

  const startedAtPerf = typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
  const rpcPromise = executeRpc().finally(() => {
    if (_inflightReadRpcs.get(dedupeKey) === rpcPromise) {
      _inflightReadRpcs.delete(dedupeKey);
      _inflightReadRpcStarts.delete(dedupeKey);
    }
  });
  _inflightReadRpcs.set(dedupeKey, rpcPromise);
  _inflightReadRpcStarts.set(dedupeKey, { startedAtPerf });
  return rpcPromise;
}

export async function syncPushDeviceToSupabase({ deviceId, token, platform = 'web', action = 'register' }) {
  const baseUrl = getSupabaseFunctionsBaseUrl();
  if (!baseUrl || !deviceId) return { synced: false, reason: 'unconfigured' };
  const idToken = await getCallerFirebaseIdToken(false);
  if (!idToken) return { synced: false, reason: 'unauthenticated' };
  const appCheckToken = await getCallerFirebaseAppCheckToken(false);
  const subpath = action === 'unregister' ? '/devices/unregister' : '/devices/register';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`${baseUrl}/notify-gateway${subpath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
        ...(appCheckToken ? { 'X-Firebase-AppCheck': appCheckToken } : {}),
      },
      body: JSON.stringify(action === 'unregister' ? { deviceId } : { deviceId, token, platform }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return { synced: false, status: res.status };
    }
    return { synced: true, status: res.status };
  } catch (err) {
    logger.debug('[supabaseEdgeClient] push device sync skipped', { error: err?.message });
    return { synced: false, reason: 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export default {
  SUPABASE_EDGE_ROUTES,
  getSupabaseFunctionsBaseUrl,
  resolveEdgeRoute,
  isSupabaseEdgeRoutingEnabled,
  invokeSupabaseEdgeRpc,
  syncPushDeviceToSupabase,
};
