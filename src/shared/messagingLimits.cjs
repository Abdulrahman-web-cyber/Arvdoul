/**
 * src/shared/messagingLimits.cjs
 *
 * Canonical messaging group & fan-out bounds shared between the React client
 * (`src/services/messagesService.js`) and Firebase Cloud Functions
 * (`functions/messaging.js`). Synced to `functions/messagingLimits.cjs` via
 * `node scripts/sync-shared-config.mjs`.
 */

const GROUP_MAX_PARTICIPANTS = 250;
const DIRECT_MAX_PARTICIPANTS = 2;
const GROUP_INVITE_BATCH_MAX = 50;
const MAX_PENDING_JOIN_REQUESTS = 100;
const UNREAD_INCREMENT_MAX_PARTICIPANTS = GROUP_MAX_PARTICIPANTS;

module.exports = {
  GROUP_MAX_PARTICIPANTS,
  DIRECT_MAX_PARTICIPANTS,
  GROUP_INVITE_BATCH_MAX,
  MAX_PENDING_JOIN_REQUESTS,
  UNREAD_INCREMENT_MAX_PARTICIPANTS,
};
