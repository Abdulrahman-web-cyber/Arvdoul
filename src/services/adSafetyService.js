// src/services/adSafetyService.js
//
// Brand & policy safety gate preventing Google AdSense / sponsored slots from
// appearing alongside flagged, deleted, archived, NSFW, minor, or private DM content.

const BLOCKED_MODERATION_STATES = new Set([
  'flagged',
  'rejected',
  'removed',
  'quarantined',
  'suspended',
  'under_review',
  'pending_moderation',
  'pending_review',
]);

function isFlaggedItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.isDeleted === true || item.deleted === true || item.archived === true) return true;
  if (item.isNsfw === true || item.nsfw === true || item.isSensitive === true || item.sensitive === true) return true;
  if (item.ageRestricted === true || item.minorSafetyBlock === true) return true;
  const modStatus = String(item.moderationStatus || item.status || '').toLowerCase();
  if (BLOCKED_MODERATION_STATES.has(modStatus)) return true;
  if (Number(item.reportCount || 0) >= 1) return true;
  return false;
}

export function evaluateAdSafety({
  placement = 'home',
  subjectItem = null,
  authorProfile = null,
  community = null,
  neighbors = [],
} = {}) {
  const cleanPlacement = String(placement || '').trim().toLowerCase();
  if (cleanPlacement === 'messages' || cleanPlacement === 'chat' || cleanPlacement === 'calls') {
    return { safe: false, reason: 'private_messaging_surface' };
  }

  if (isFlaggedItem(subjectItem)) {
    return { safe: false, reason: 'unsafe_subject_item' };
  }

  if (authorProfile && typeof authorProfile === 'object') {
    const accountStatus = String(authorProfile.accountStatus || '').toLowerCase();
    if (
      authorProfile.isSuspended === true ||
      authorProfile.isBanned === true ||
      authorProfile.isDeleted === true ||
      ['banned', 'suspended', 'deleted', 'restricted'].includes(accountStatus)
    ) {
      return { safe: false, reason: 'restricted_author' };
    }
    if (authorProfile.isMinor === true || authorProfile.underAge === true) {
      return { safe: false, reason: 'minor_author_context' };
    }
  }

  if (community && typeof community === 'object') {
    if (community.isNsfw === true || community.nsfw === true || community.ageRestricted === true || community.isDeleted === true) {
      return { safe: false, reason: 'unsafe_community' };
    }
  }

  if (Array.isArray(neighbors) && neighbors.some((n) => isFlaggedItem(n))) {
    return { safe: false, reason: 'unsafe_neighbor_item' };
  }

  return { safe: true, reason: 'safe' };
}

export default evaluateAdSafety;
