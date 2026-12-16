// src/utils/notificationText.js
//
// Inbox copy for aggregated notifications. The server collapses repeated social
// activity on one target into a single row (`functions/notificationWriter.js`:
// `actors[]`, `actorCount`), so the sentence "Alice and 3 others liked your post"
// is composed here from the stored actor names — never by writing a name into
// the document at fan-out time (names change; a stored sentence goes stale).

const AGGREGATED_ACTIONS = Object.freeze({
  like: 'liked your post',
  post_like: 'liked your post',
  story_like: 'liked your Vibe',
  vibe_like: 'liked your Vibe',
  reaction: 'reacted to your post',
  comment: 'commented on your post',
  post_comment: 'commented on your post',
  mention: 'mentioned you',
  tag: 'tagged you',
  follow: 'started following you',
});

const MAX_NAMED_ACTORS = 2;

/**
 * The action phrase for an aggregatable notification type, or null.
 *
 * @param {string} type
 * @returns {string|null}
 */
export function aggregatedAction(type) {
  return AGGREGATED_ACTIONS[type] || null;
}

/**
 * Compose "Alice and 3 others liked your post" for an aggregated row.
 * Returns null when the row is not aggregated (the server's own `message` is
 * then the correct copy) or when the type has no known verb.
 *
 * @param {object} notification raw notification document
 * @returns {string|null}
 */
export function formatNotificationActors(notification) {
  if (!notification) return null;
  const actorCount = Number(notification.actorCount);
  if (!Number.isFinite(actorCount) || actorCount <= 1) return null;
  const action = aggregatedAction(notification.type);
  if (!action) return null;

  const others = Math.max(1, Math.floor(actorCount) - 1);
  const named = [];
  if (notification.lastActorName) named.push(String(notification.lastActorName).trim());
  const actors = Array.isArray(notification.actors) ? notification.actors : [];
  for (let i = actors.length - 1; i >= 0 && named.length < MAX_NAMED_ACTORS; i -= 1) {
    const name = actors[i]?.name;
    if (typeof name === 'string' && name.trim() && !named.includes(name.trim())) {
      named.push(name.trim());
    }
  }

  const who = named.length > 0 ? named[0] : 'Someone';
  const suffix = others === 1 ? '1 other' : `${others} others`;
  return `${who} and ${suffix} ${action}`;
}
