// src/utils/notificationText.js
// Composes render-time sentence copy for aggregated social notifications without
// storing mutable actor names inside notification documents.

import { resolveActorName } from '../services/profileReadModel.js';

const ACTION_PHRASES = {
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
};

function getActorLabel(actor) {
  if (!actor) return 'A member';
  if (typeof actor === 'string') return actor.trim() || 'A member';
  return resolveActorName([actor.name, actor.displayName, actor.username], actor.id || '');
}

/**
 * Formats an aggregated notification's actor summary (e.g. "Alice and 3 others liked your post").
 * Returns null for single-actor or non-aggregated notifications so callers fall back to `body`/`message`.
 */
export function formatNotificationActors(notification) {
  if (!notification || typeof notification !== 'object') return null;

  const actors = Array.isArray(notification.actors) ? notification.actors.filter(Boolean) : [];
  const totalCount = Math.max(Number(notification.actorCount) || 0, actors.length);
  if (totalCount <= 1 || actors.length === 0) return null;

  const action = ACTION_PHRASES[notification.type] || 'interacted with your content';
  const latest = actors[actors.length - 1];
  const latestName = getActorLabel(latest);

  if (totalCount === 2 && actors.length >= 2) {
    const previousName = getActorLabel(actors[actors.length - 2]);
    return `${latestName} and ${previousName} ${action}`;
  }

  const othersCount = Math.max(1, totalCount - 1);
  return `${latestName} and ${othersCount} ${othersCount === 1 ? 'other' : 'others'} ${action}`;
}

export default {
  formatNotificationActors,
};
