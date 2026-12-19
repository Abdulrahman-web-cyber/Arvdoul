// src/lib/followCountSync.js
//
// Idempotent follow-transition follower-count synchronization utilities shared by
// Explore and Search screens so optimistic toggles, cross-screen
// `arvdoul:follow-changed` events, rollbacks, and private follow requests
// (`requested`) never drift or fabricate follower counts.

const USER_RESULT_TYPES = new Set(['user', 'users', 'people', 'citizen', 'profile']);

export function normalizeFollowStateValue(state) {
  if (state === 'following' || state === 'requested' || state === 'follow_back' || state === 'none') {
    return state;
  }
  return 'none';
}

export function computeFollowFollowerDelta(prevState, nextState) {
  const wasFollowing = normalizeFollowStateValue(prevState) === 'following';
  const nowFollowing = normalizeFollowStateValue(nextState) === 'following';
  if (wasFollowing === nowFollowing) return 0;
  return nowFollowing ? 1 : -1;
}

export function readFollowerCount(record) {
  if (!record || typeof record !== 'object') return 0;
  const rawObj = record.raw && typeof record.raw === 'object' ? record.raw : null;
  const candidate =
    record.followerCount ??
    record.followers ??
    record.followersCount ??
    rawObj?.followerCount ??
    rawObj?.followers ??
    rawObj?.followersCount ??
    0;
  const parsed = Number(candidate);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

function applyCountValue(obj, nextCount) {
  if (!obj || typeof obj !== 'object') return obj;
  const updated = { ...obj, followerCount: nextCount };
  if ('followers' in obj || !('followerCount' in obj)) {
    updated.followers = nextCount;
  }
  if ('followersCount' in obj) {
    updated.followersCount = nextCount;
  }
  return updated;
}

export function bumpUserFollowerRecord(record, delta) {
  if (!record || typeof record !== 'object' || !delta) return record;
  const nextCount = Math.max(0, readFollowerCount(record) + delta);
  const updated = applyCountValue(record, nextCount);
  if (record.raw && typeof record.raw === 'object') {
    updated.raw = applyCountValue(record.raw, nextCount);
  }
  return updated;
}

export function getRecordUserId(record) {
  if (!record || typeof record !== 'object') return null;
  return record.id || record.uid || record.raw?.id || record.raw?.uid || record.raw?.objectID || record.objectID || null;
}

export function applyFollowerDeltaToSearchResults(results, targetUserId, delta) {
  if (!Array.isArray(results) || !targetUserId || !delta) return results;
  let changed = false;
  const next = results.map((item) => {
    const rawType = String(item?.type || item?.raw?.type || '').toLowerCase();
    if (!USER_RESULT_TYPES.has(rawType)) return item;
    if (getRecordUserId(item) !== targetUserId) return item;
    changed = true;
    return bumpUserFollowerRecord(item, delta);
  });
  return changed ? next : results;
}
