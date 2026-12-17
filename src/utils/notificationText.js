/**
 * src/utils/notificationText.js
 *
 * Composes aggregated notification strings from the stored actor list
 * (`actors`, `actorCount`, `lastActorName`) so multi-actor notifications
 * ("Alice and 3 others liked your post") stay accurate even as more people
 * interact with the same item.
 */

const AGGREGATED_ACTION_BY_TYPE = {
  post_like: 'liked your post',
  like: 'liked your post',
  post_reaction: 'reacted to your post',
  reaction: 'reacted to your post',
  comment: 'commented on your post',
  post_comment: 'commented on your post',
  reply: 'replied to your comment',
  comment_reply: 'replied to your comment',
  follow: 'started following you',
  follow_request: 'requested to follow you',
  vibe_reaction: 'reacted to your vibe',
  story_reply: 'replied to your vibe',
  vibe_reply: 'replied to your vibe',
  repost: 'shared your post',
  share: 'shared your post',
  coin_gift: 'sent you a gift',
  mention: 'mentioned you',
};

export function formatNotificationActors(notification) {
  if (!notification || typeof notification !== 'object') return '';
  const actors = Array.isArray(notification.actors)
    ? notification.actors.filter((a) => a && (a.name || a.displayName || a.username))
    : [];
  const totalCount = Math.max(Number(notification.actorCount) || 0, actors.length);
  if (totalCount <= 1) return '';

  const latestActor = actors.length > 0 ? actors[actors.length - 1] : null;
  const leadName =
    notification.lastActorName ||
    latestActor?.name ||
    latestActor?.displayName ||
    latestActor?.username ||
    notification.senderName ||
    notification.metadata?.senderName ||
    'Someone';

  const type = String(notification.type || '').toLowerCase();
  const verb = AGGREGATED_ACTION_BY_TYPE[type] || '';
  const othersCount = totalCount - 1;
  const othersText = othersCount === 1 ? '1 other' : `${othersCount.toLocaleString()} others`;

  if (othersCount === 1 && actors.length >= 2) {
    const prevName = actors[actors.length - 2]?.name || actors[actors.length - 2]?.displayName;
    if (prevName && prevName !== leadName) {
      return verb ? `${leadName} and ${prevName} ${verb}` : `${leadName} and ${prevName}`;
    }
  }

  return verb ? `${leadName} and ${othersText} ${verb}` : `${leadName} and ${othersText}`;
}

export default formatNotificationActors;
