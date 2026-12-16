'use strict';
/**
 * Canonical messaging bounds.
 *
 * The client, the Cloud Functions and `firestore.rules` all enforce a group
 * size, and they used to disagree (50 / 200 / 250, with only the first one
 * actually enforced). A conversation document carries `participants` and a
 * `lastRead` map keyed by uid, so an uncapped group grows the document toward
 * the 1 MiB limit and multiplies the per-message unread fan-out. This file is
 * the only place the numbers live; `scripts/sync-shared-config.mjs` copies it
 * into `functions/` and `sharedConfigSync.test.js` fails if the copy drifts.
 *
 * CommonJS with zero dependencies so Vite and the Node 22 function runtime can
 * both load it.
 */

/** A 1:1 conversation. Groups always go through `createGroupConversation`. */
const DIRECT_MAX_PARTICIPANTS = 2;

/** Hard ceiling for a group/channel conversation, enforced by rules + callables. */
const GROUP_MAX_PARTICIPANTS = 250;

/** How many invitees one create/add request may name (a batch, not the cap). */
const GROUP_INVITE_BATCH_MAX = 50;

/**
 * Pending join requests live in a `joinRequests` map on the conversation
 * document. The map is only cleared when a reviewer decides, so without a cap a
 * popular group with an unattended queue grows its document toward 1 MiB.
 */
const MAX_PENDING_JOIN_REQUESTS = 200;

/**
 * `onMessageCreated` increments one shard per recipient. Keep the fan-out
 * bound identical to the group ceiling so every legal group gets a real badge
 * instead of silently losing unread counts above the old 200 threshold.
 */
const UNREAD_INCREMENT_MAX_PARTICIPANTS = GROUP_MAX_PARTICIPANTS;

module.exports = {
  DIRECT_MAX_PARTICIPANTS,
  GROUP_MAX_PARTICIPANTS,
  GROUP_INVITE_BATCH_MAX,
  MAX_PENDING_JOIN_REQUESTS,
  UNREAD_INCREMENT_MAX_PARTICIPANTS,
};
