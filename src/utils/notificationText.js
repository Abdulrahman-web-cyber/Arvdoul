// src/utils/notificationText.js
// Composes render-time sentence copy for aggregated social notifications without
// storing mutable actor names inside notification documents. The caller supplies
// the active translator so the same document can be rendered in any locale.

import { resolveActorName } from '../services/profileReadModel.js';
import { currentLocale, formatCompactNumber } from '../i18n/format.js';

const ACTION_KEYS = {
  like: 'notifications.actions.like',
  post_like: 'notifications.actions.like',
  story_like: 'notifications.actions.vibeReaction',
  vibe_like: 'notifications.actions.vibeReaction',
  reaction: 'notifications.actions.like',
  comment: 'notifications.actions.comment',
  post_comment: 'notifications.actions.comment',
  reply: 'notifications.actions.reply',
  mention: 'notifications.actions.mention',
  tag: 'notifications.actions.mention',
  follow: 'notifications.actions.follow',
};

const ACTION_FALLBACKS = {
  like: 'liked your post',
  storyReply: 'replied to your Vibe',
  vibeReaction: 'reacted to your Vibe',
  comment: 'commented on your post',
  reply: 'replied to your comment',
  mention: 'mentioned you',
  follow: 'started following you',
  default: 'interacted with your content',
};
const ACTION_FALLBACK_KEYS = {
  'notifications.actions.like': ACTION_FALLBACKS.like,
  'notifications.actions.storyReply': ACTION_FALLBACKS.storyReply,
  'notifications.actions.vibeReaction': ACTION_FALLBACKS.vibeReaction,
  'notifications.actions.comment': ACTION_FALLBACKS.comment,
  'notifications.actions.reply': ACTION_FALLBACKS.reply,
  'notifications.actions.mention': ACTION_FALLBACKS.mention,
  'notifications.actions.follow': ACTION_FALLBACKS.follow,
  'notifications.actions.default': ACTION_FALLBACKS.default,
};

const FALLBACK = {
  actorsUnknown: 'A member',
  actorsSingle: '{{name}} {{action}}',
  actorsPair: '{{latest}} and {{previous}} {{action}}',
  actorsOthers: '{{latest}} and {{count}} others {{action}}',
  other: 'other',
  defaultAction: 'interacted with your content',
};

function interpolate(template, options = {}) {
  return String(template).replace(/\{\{(\w+)\}\}/g, (_match, name) =>
    options[name] === undefined ? '' : String(options[name])
  );
}

function translate(t, key, fallback, options) {
  if (typeof t !== 'function') return interpolate(fallback, options);
  try {
    const value = t(key, { ...options, defaultValue: fallback });
    return value || interpolate(fallback, options);
  } catch {
    return interpolate(fallback, options);
  }
}

function getActorLabel(actor, t) {
  if (!actor) return translate(t, 'notifications.actors.unknown', FALLBACK.actorsUnknown);
  if (typeof actor === 'string') {
    return actor.trim() || translate(t, 'notifications.actors.unknown', FALLBACK.actorsUnknown);
  }
  return resolveActorName([actor.name, actor.displayName, actor.username], actor.id || '');
}

/**
 * Compose a single-actor notification from a localized action. Returns null when
 * the caller has no known action; the screen then shows a localized generic or a
 * trusted system body instead of a server-authored English sentence.
 */
export function formatNotificationActionMessage(actionKey, actorName, t) {
  if (!actionKey) return null;
  const action = translate(t, actionKey, ACTION_FALLBACK_KEYS[actionKey] || FALLBACK.defaultAction);
  return translate(t, 'notifications.actors.single', FALLBACK.actorsSingle, {
    name: actorName || translate(t, 'notifications.actors.unknown', FALLBACK.actorsUnknown),
    action,
  });
}

/**
 * Formats an aggregated notification's actor summary (e.g. "Alice and 3 others liked your post").
 * Returns null for single-actor or non-aggregated notifications so callers fall back to `body`/`message`.
 * Pass the active `t` function to localize both the action and the actor sentence.
 */
export function formatNotificationActors(notification, t, { locale = currentLocale() } = {}) {
  if (!notification || typeof notification !== 'object') return null;

  const actors = Array.isArray(notification.actors) ? notification.actors.filter(Boolean) : [];
  const totalCount = Math.max(Number(notification.actorCount) || 0, actors.length);
  if (totalCount <= 1 || actors.length === 0) return null;

  const actionKey = ACTION_KEYS[notification.type] || 'notifications.actions.default';
  const action = translate(t, actionKey, ACTION_FALLBACK_KEYS[actionKey] || FALLBACK.defaultAction);
  const latest = actors[actors.length - 1];
  const latestName = getActorLabel(latest, t);

  if (totalCount === 2 && actors.length >= 2) {
    const previousName = getActorLabel(actors[actors.length - 2], t);
    return translate(t, 'notifications.actors.pair', FALLBACK.actorsPair, {
      latest: latestName,
      previous: previousName,
      action,
    });
  }

  const othersCount = Math.max(1, totalCount - 1);
  const countLabel = totalCount > 999
    ? formatCompactNumber(othersCount, { locale })
    : String(othersCount);
  return translate(t, 'notifications.actors.others', FALLBACK.actorsOthers, {
    latest: latestName,
    count: countLabel,
    action,
  });
}

export default {
  formatNotificationActors,
  formatNotificationActionMessage,
};
