// src/shared/messagingLimits.cjs
// Canonical messaging scale bounds shared between client services and Cloud Functions.
// Synced to functions/messagingLimits.cjs via scripts/sync-shared-config.mjs.

const DIRECT_MAX_PARTICIPANTS = 2;
const GROUP_MAX_PARTICIPANTS = 250;
const GROUP_INVITE_BATCH_MAX = 50;
const MAX_PENDING_JOIN_REQUESTS = 200;
const UNREAD_INCREMENT_MAX_PARTICIPANTS = GROUP_MAX_PARTICIPANTS;

module.exports = {
  DIRECT_MAX_PARTICIPANTS,
  GROUP_MAX_PARTICIPANTS,
  GROUP_INVITE_BATCH_MAX,
  MAX_PENDING_JOIN_REQUESTS,
  UNREAD_INCREMENT_MAX_PARTICIPANTS,
};
