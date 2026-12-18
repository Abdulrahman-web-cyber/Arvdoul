// src/services/adSafetyService.js
//
// Fail-closed Ad Safety & Ad-Adjacency Guard for Arvdoul.
// Ensures advertisements NEVER render on or directly adjacent to NSFW, deleted,
// reported, moderation-rejected/pending, suspended-author, or opt-out items.

import { evaluateContentSafety, isSafeFeedItem } from '../utils/contentSafety.js';

const BLOCKED_MODERATION_STATUSES = new Set([
  'rejected',
  'flagged',
  'under_review',
  'pending',
  'pending_review',
  'quarantined',
  'removed',
  'suspended',
  'deleted',
]);

function normalizeStatus(value) {
  return String(value || '').trim().toLowerCase();
}

export function evaluateItemAdSafety(item) {
  if (!item) return { safe: true, code: 'NO_SUBJECT', reason: null };
  if (typeof item !== 'object') {
    return { safe: false, code: 'INVALID_ITEM', reason: 'Unverified content context.' };
  }

  if (
    item.isDeleted === true ||
    Boolean(item.deletedAt) ||
    item.archived === true ||
    item.isArchived === true
  ) {
    return { safe: false, code: 'ITEM_DELETED_OR_ARCHIVED', reason: 'Ads blocked near deleted or archived content.' };
  }

  if (
    item.adSafetyBlocked === true ||
    item.adsDisabled === true ||
    item.monetizationDisabled === true ||
    normalizeStatus(item.brandSafety) === 'unsafe'
  ) {
    return { safe: false, code: 'ITEM_AD_SAFETY_OPT_OUT', reason: 'Content excluded from ad serving.' };
  }

  const itemStatus = normalizeStatus(item.status);
  if (itemStatus && BLOCKED_MODERATION_STATUSES.has(itemStatus)) {
    return { safe: false, code: 'ITEM_STATUS_UNSAFE', reason: `Item status "${itemStatus}" is ineligible for ads.` };
  }

  const modStatus = normalizeStatus(item.moderationStatus || item.moderation?.status);
  if (modStatus && BLOCKED_MODERATION_STATUSES.has(modStatus)) {
    return { safe: false, code: 'MODERATION_STATUS_UNSAFE', reason: `Moderation state "${modStatus}" is ineligible for ads.` };
  }

  const reportCount = Number(item.reportCount ?? item.reportsCount ?? 0);
  if ((Number.isFinite(reportCount) && reportCount > 0) || item.reportedByViewer === true) {
    return { safe: false, code: 'REPORTED_CONTENT', reason: 'Ads suppressed near reported content.' };
  }

  if (
    item.nsfw === true ||
    item.isNsfw === true ||
    item.explicit === true ||
    item.isExplicit === true ||
    item.sensitive === true ||
    item.isSensitive === true
  ) {
    return { safe: false, code: 'ITEM_EXPLICIT_OR_NSFW', reason: 'Ads suppressed on explicit or sensitive content.' };
  }

  if (!isSafeFeedItem(item)) {
    return { safe: false, code: 'CONTENT_SAFETY_BLOCKED', reason: 'Content failed safety rules.' };
  }

  const safetyCheck = evaluateContentSafety({
    title: item.title,
    content: item.content,
    caption: item.caption,
    description: item.description,
    tags: item.tags,
    hashtags: item.hashtags,
  });
  if (!safetyCheck.allowed) {
    return { safe: false, code: 'EXPLICIT_CONTENT_DETECTED', reason: safetyCheck.reason };
  }

  return { safe: true, code: 'SAFE', reason: null };
}

export function evaluateActorAdSafety(actor) {
  if (!actor || typeof actor !== 'object') {
    return { safe: true, code: 'NO_ACTOR', reason: null };
  }
  const status = normalizeStatus(actor.accountStatus || actor.status);
  if (
    actor.isBanned === true ||
    actor.banned === true ||
    actor.isSuspended === true ||
    actor.suspended === true ||
    actor.isDeactivated === true ||
    actor.isDeleted === true ||
    status === 'suspended' ||
    status === 'banned' ||
    status === 'deleted' ||
    status === 'deactivated'
  ) {
    return { safe: false, code: 'ACTOR_SANCTIONED', reason: 'Ads suppressed on sanctioned or inactive accounts.' };
  }

  if (actor.adsDisabled === true || actor.monetizationDisabled === true || actor.adSafetyBlocked === true) {
    return { safe: false, code: 'ACTOR_ADS_DISABLED', reason: 'Author/container opted out of ad serving.' };
  }

  return { safe: true, code: 'SAFE', reason: null };
}

export function evaluateAdSafety({
  placement = 'home',
  subjectItem = null,
  authorProfile = null,
  community = null,
  neighbors = [],
} = {}) {
  const subjectCheck = evaluateItemAdSafety(subjectItem);
  if (!subjectCheck.safe) {
    return { ...subjectCheck, placement };
  }

  const authorCheck = evaluateActorAdSafety(authorProfile);
  if (!authorCheck.safe) {
    return { ...authorCheck, placement };
  }

  const communityCheck = evaluateActorAdSafety(community);
  if (!communityCheck.safe) {
    return { ...communityCheck, placement };
  }
  if (community && (community.isNsfw === true || community.isExplicit === true)) {
    return { safe: false, code: 'COMMUNITY_NSFW', reason: 'Ads suppressed inside NSFW communities.', placement };
  }

  if (Array.isArray(neighbors)) {
    for (const neighbor of neighbors) {
      const nCheck = evaluateItemAdSafety(neighbor);
      if (!nCheck.safe) {
        return {
          safe: false,
          code: `ADJACENT_${nCheck.code}`,
          reason: nCheck.reason || 'Ads suppressed adjacent to flagged or unsafe content.',
          placement,
        };
      }
    }
  }

  return { safe: true, code: 'SAFE', reason: null, placement };
}

export default {
  evaluateItemAdSafety,
  evaluateActorAdSafety,
  evaluateAdSafety,
};
