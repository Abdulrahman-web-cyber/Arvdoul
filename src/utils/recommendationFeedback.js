export const FEEDBACK_POST_LIMIT = 200;
export const FEEDBACK_SIGNAL_LIMIT = 200;

const TERMINAL_REASONS = new Set(['not_interested', 'hide']);

export function isDemotionFeedback(data) {
  if (!data) return false;
  return data.type === 'demote' || TERMINAL_REASONS.has(data.reason);
}

export function normalizeFeedbackSignal(value) {
  return String(value || '').trim().replace(/^#/, '').toLowerCase();
}

export function consumeFeedbackDocument(data, postIds, signals) {
  if (!isDemotionFeedback(data)) return;
  if (typeof data.postId === 'string' && data.postId && postIds.size < FEEDBACK_POST_LIMIT) {
    postIds.add(data.postId);
  }
  const fields = [
    ['topics', 'topic'],
    ['tags', 'tag'],
    ['hashtags', 'tag'],
  ];
  for (const [field, prefix] of fields) {
    const values = data[field];
    if (!Array.isArray(values)) continue;
    for (const raw of values.slice(0, 20)) {
      if (signals.size >= FEEDBACK_SIGNAL_LIMIT) return;
      const value = normalizeFeedbackSignal(raw);
      if (value) signals.add(`${prefix}_${value}`);
    }
  }
  if (typeof data.authorId === 'string' && data.authorId && signals.size < FEEDBACK_SIGNAL_LIMIT) {
    signals.add(`creator_${data.authorId}`);
  }
}

export function readFeedbackSnapshots(snap) {
  const postIds = new Set();
  const signals = new Set();
  snap?.forEach?.((doc) => consumeFeedbackDocument(doc.data() || {}, postIds, signals));
  return { postIds, signals };
}
