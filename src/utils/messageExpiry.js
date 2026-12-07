/**
 * Disappearing-message expiry is a read-time contract shared by every path that
 * can surface a message: Firestore reads, live subscriptions, warm/IndexedDB
 * cache hydration and the chat view. Keeping it in one helper prevents an
 * expired message from reappearing through a path that forgot to filter.
 */

export function toMillis(value) {
  if (value == null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (typeof value?.toDate === 'function') return value.toDate().getTime();
  if (typeof value?.seconds === 'number') return value.seconds * 1000;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function isMessageExpired(message, now = Date.now()) {
  const expiresAt = toMillis(message?.ttlExpiresAt);
  return expiresAt != null && expiresAt <= now;
}

export function filterLiveMessages(messages, now = Date.now()) {
  if (!Array.isArray(messages)) return [];
  return messages.filter((message) => !isMessageExpired(message, now));
}
