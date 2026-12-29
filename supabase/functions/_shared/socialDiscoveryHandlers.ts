// supabase/functions/_shared/socialDiscoveryHandlers.ts
//
// Social discovery, Vibes feed/publish, friend recommendations, global user
// search, message search, AI generation helpers, and GDPR account deletion.
// Executed inside `social-gateway` with Firebase RS256 authentication.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  FIREBASE_SCOPES,
  encodeFirestoreFields,
  firestoreBatchGetDocs,
  firestoreCommitWrites,
  firestoreDeleteDoc,
  firestoreGetDoc,
  firestorePatchDoc,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  getFirebaseProjectId,
  getGoogleAccessToken,
  revokeFirebaseRefreshTokens,
} from './firebaseAdminRest.ts';
import {
  GatewayHttpError,
  checkBlockedPairServer,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';

function requireAdminCreds(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'Server database credentials are not configured yet (FIREBASE_SERVICE_ACCOUNT_JSON).',
    );
  }
}

function cleanText(raw: unknown, maxLen: number): string {
  return String(raw || '').replace(/<[^>]*>/g, '').trim().slice(0, maxLen);
}

function safeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href.slice(0, 2048) : null;
  } catch {
    return null;
  }
}

function toMs(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (val instanceof Date) {
    const ms = val.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof val === 'string') {
    const ms = Date.parse(val);
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof val === 'object' && val !== null) {
    const rec = val as { toMillis?: () => number; seconds?: unknown; _seconds?: unknown };
    if (typeof rec.toMillis === 'function') {
      const ms = rec.toMillis();
      return Number.isFinite(ms) ? ms : 0;
    }
    const rawSec = rec.seconds ?? rec._seconds;
    if (rawSec != null) {
      const s = Number(rawSec);
      return Number.isFinite(s) ? s * 1000 : 0;
    }
  }
  return 0;
}

async function resolveHiddenAuthorSet(uid: string): Promise<Set<string>> {
  const [outBlocks, inBlocks, mutes] = await Promise.all([
    firestoreRunQuery('', {
      from: [{ collectionId: 'blocks' }],
      where: { fieldFilter: { field: { fieldPath: 'blockerId' }, op: 'EQUAL', value: { stringValue: uid } } },
      limit: 500,
    }, { useAdmin: true }),
    firestoreRunQuery('', {
      from: [{ collectionId: 'blocks' }],
      where: { fieldFilter: { field: { fieldPath: 'blockedId' }, op: 'EQUAL', value: { stringValue: uid } } },
      limit: 500,
    }, { useAdmin: true }),
    firestoreRunQuery('', {
      from: [{ collectionId: 'mutes' }],
      where: { fieldFilter: { field: { fieldPath: 'muterId' }, op: 'EQUAL', value: { stringValue: uid } } },
      limit: 500,
    }, { useAdmin: true }),
  ]);
  const hidden = new Set<string>();
  for (const row of outBlocks) {
    if (row.blockedId) hidden.add(String(row.blockedId));
  }
  for (const row of inBlocks) {
    if (row.blockerId) hidden.add(String(row.blockerId));
  }
  for (const row of mutes) {
    if (row.mutedId) hidden.add(String(row.mutedId));
  }
  return hidden;
}

async function readFollowingSet(uid: string): Promise<Set<string>> {
  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'follows' }],
    where: { fieldFilter: { field: { fieldPath: 'followerId' }, op: 'EQUAL', value: { stringValue: uid } } },
    limit: 500,
  }, { useAdmin: true }).catch(() => []);
  const out = new Set<string>();
  for (const row of rows) {
    if (row.followingId) out.add(String(row.followingId));
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. publishVibe
// ---------------------------------------------------------------------------
export async function handlePublishVibe(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `publishVibe:${caller.uid}`, 15, 60);

  const mediaUrl = safeHttpUrl(body.mediaUrl);
  const type = cleanText(body.type || 'image', 24).toLowerCase();
  const caption = cleanText(body.caption || body.text || '', 500);
  const privacy = ['public', 'followers', 'friends', 'close_friends', 'private'].includes(String(body.privacy || ''))
    ? String(body.privacy)
    : 'public';

  if (!mediaUrl && !caption && type !== 'text') {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Vibe requires mediaUrl or caption.');
  }

  const userDoc = await firestoreGetDoc(`users/${caller.uid}`, { useAdmin: true }).catch(() => null);
  const now = new Date();
  const durationHours = Math.max(1, Math.min(72, Number(body.durationHours || 24)));
  const expiresAt = new Date(now.getTime() + durationHours * 3600 * 1000);
  const storyId = `vibe_${caller.uid.slice(0, 8)}_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;

  const payload: Record<string, unknown> = {
    id: storyId,
    ownerId: caller.uid,
    userId: caller.uid,
    authorId: caller.uid,
    authorName: cleanText(userDoc?.displayName || userDoc?.username || '', 120) || null,
    authorUsername: cleanText(userDoc?.username || '', 60) || null,
    authorPhoto: safeHttpUrl(userDoc?.photoURL) || null,
    authorIsPrivate: userDoc?.isPrivate === true,
    type: ['image', 'video', 'text', 'audio'].includes(type) ? type : 'image',
    mediaUrl: mediaUrl || null,
    thumbnailUrl: safeHttpUrl(body.thumbnailUrl) || mediaUrl || null,
    caption,
    text: caption,
    privacy,
    background: body.background && typeof body.background === 'object' ? body.background : null,
    music: body.music && typeof body.music === 'object' ? body.music : null,
    stickers: Array.isArray(body.stickers) ? body.stickers.slice(0, 20) : [],
    mentions: Array.isArray(body.mentions) ? body.mentions.slice(0, 20).map(String) : [],
    allowReplies: body.allowReplies !== false,
    allowSharing: body.allowSharing !== false,
    viewCount: 0,
    reactionCount: 0,
    replyCount: 0,
    shareCount: 0,
    status: 'published',
    isDeleted: false,
    createdAt: now,
    updatedAt: now,
    expiresAt,
  };

  await firestorePatchDoc(`stories/${storyId}`, payload, { useAdmin: true });
  return {
    success: true,
    storyId,
    id: storyId,
    expiresAt: expiresAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 2. personalizeFeed (GET_PERSONALIZED_VIBES)
// ---------------------------------------------------------------------------
export async function handlePersonalizeFeed(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `personalizeFeed:${caller.uid}`, 60, 60);

  const limitCount = Math.max(1, Math.min(80, Number(body.limit || 40)));
  const [hiddenAuthors, followingSet, stories] = await Promise.all([
    resolveHiddenAuthorSet(caller.uid),
    readFollowingSet(caller.uid),
    firestoreRunQuery('', {
      from: [{ collectionId: 'stories' }],
      where: { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 160,
    }, { useAdmin: true }),
  ]);

  const nowMs = Date.now();
  const ranked = stories
    .filter((s) => {
      const ownerId = String(s.ownerId || s.userId || s.authorId || '');
      if (!ownerId) return false;
      if (ownerId !== caller.uid && hiddenAuthors.has(ownerId)) return false;
      const exp = toMs(s.expiresAt);
      if (exp > 0 && exp <= nowMs) return false;
      const privacy = String(s.privacy || 'public').toLowerCase();
      if (ownerId !== caller.uid) {
        if (privacy === 'private') return false;
        if ((privacy === 'followers' || privacy === 'friends' || privacy === 'close_friends') && !followingSet.has(ownerId)) {
          return false;
        }
        if (s.authorIsPrivate === true && !followingSet.has(ownerId)) return false;
      }
      return true;
    })
    .map((s) => {
      const ownerId = String(s.ownerId || s.userId || s.authorId || '');
      const ageHours = Math.max(0.1, (nowMs - toMs(s.createdAt)) / 3_600_000);
      const isFollowing = followingSet.has(ownerId);
      const engagement = Number(s.viewCount || 0) * 0.1 + Number(s.reactionCount || 0) * 2 + Number(s.replyCount || 0) * 3;
      const score = (isFollowing ? 100 : 20) + engagement - ageHours * 2.5;
      return { id: s.__id, ...s, _score: score };
    })
    .sort((a, b) => Number(b._score) - Number(a._score))
    .slice(0, limitCount)
    .map(({ _score: _ignored, ...rest }) => rest);

  return {
    success: true,
    vibes: ranked,
    stories: ranked,
  };
}

// ---------------------------------------------------------------------------
// 3. getPersonalizedFeedML
// ---------------------------------------------------------------------------
export async function handleGetPersonalizedFeedML(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `getPersonalizedFeedML:${caller.uid}`, 60, 60);

  const limitCount = Math.max(1, Math.min(50, Number(body.limit || 20)));
  const postTypeFilter = typeof body.type === 'string' && body.type.trim() ? body.type.trim() : null;

  const [hiddenAuthors, followingSet, candidatePosts] = await Promise.all([
    resolveHiddenAuthorSet(caller.uid),
    readFollowingSet(caller.uid),
    firestoreRunQuery('', {
      from: [{ collectionId: 'posts' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'published' } } },
            { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
          ],
        },
      },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 150,
    }, { useAdmin: true }),
  ]);

  const nowMs = Date.now();
  const scored = candidatePosts
    .filter((p) => {
      const authorId = String(p.authorId || '');
      if (!authorId) return false;
      if (authorId !== caller.uid && hiddenAuthors.has(authorId)) return false;
      if (postTypeFilter && p.type !== postTypeFilter) return false;
      const exp = toMs(p.expiresAt);
      if (exp > 0 && exp <= nowMs) return false;
      const vis = String(p.visibility || 'public').toLowerCase();
      if (authorId !== caller.uid) {
        if (vis === 'private') return false;
        if ((vis === 'followers' || vis === 'friends' || vis === 'close_friends') && !followingSet.has(authorId)) return false;
        if (p.authorIsPrivate === true && !followingSet.has(authorId)) return false;
      }
      return true;
    })
    .map((p) => {
      const authorId = String(p.authorId || '');
      const stats = (p.stats && typeof p.stats === 'object') ? p.stats as Record<string, unknown> : {};
      const likes = Number(stats.likes || 0);
      const comments = Number(stats.comments || 0);
      const shares = Number(stats.shares || 0);
      const ageHours = Math.max(0.25, (nowMs - toMs(p.createdAt)) / 3_600_000);
      const followBoost = followingSet.has(authorId) ? 35 : 0;
      const boostBonus = (p.boostData && (p.boostData as { isBoosted?: unknown }).isBoosted) ? 15 : 0;
      const score = ((likes * 2 + comments * 3 + shares * 4) / Math.pow(ageHours + 2, 1.15)) + followBoost + boostBonus;
      return { id: p.__id, ...p, personalizationScore: Number(score.toFixed(3)) };
    })
    .sort((a, b) => Number(b.personalizationScore) - Number(a.personalizationScore))
    .slice(0, limitCount);

  return {
    success: true,
    posts: scored,
    count: scored.length,
  };
}

// ---------------------------------------------------------------------------
// 4. generateFriendRecommendations
// ---------------------------------------------------------------------------
export async function handleGenerateFriendRecommendations(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `generateFriendRecommendations:${caller.uid}`, 30, 60);

  const limitCount = Math.max(1, Math.min(30, Number(body.limit || 15)));
  const [hiddenAuthors, followingSet, viewerDoc, activeUsers] = await Promise.all([
    resolveHiddenAuthorSet(caller.uid),
    readFollowingSet(caller.uid),
    firestoreGetDoc(`users/${caller.uid}`, { useAdmin: true }).catch(() => null),
    firestoreRunQuery('', {
      from: [{ collectionId: 'users' }],
      orderBy: [{ field: { fieldPath: 'followerCount' }, direction: 'DESCENDING' }],
      limit: 120,
    }, { useAdmin: true }),
  ]);

  const viewerInterests = new Set<string>(
    Array.isArray(viewerDoc?.interests) ? viewerDoc.interests.map((x) => String(x).toLowerCase()) : [],
  );

  // Friends-of-friends 2-hop signal from first 12 followed accounts.
  const fofScores = new Map<string, number>();
  const sampleFollows = [...followingSet].slice(0, 12);
  if (sampleFollows.length > 0) {
    const fofLists = await Promise.all(
      sampleFollows.map((fid) =>
        firestoreRunQuery('', {
          from: [{ collectionId: 'follows' }],
          where: { fieldFilter: { field: { fieldPath: 'followerId' }, op: 'EQUAL', value: { stringValue: fid } } },
          limit: 25,
        }, { useAdmin: true }).catch(() => []),
      ),
    );
    for (const rows of fofLists) {
      for (const row of rows) {
        const target = String(row.followingId || '');
        if (!target || target === caller.uid || followingSet.has(target) || hiddenAuthors.has(target)) continue;
        fofScores.set(target, (fofScores.get(target) || 0) + 1);
      }
    }
  }

  const recommendations = activeUsers
    .filter((u) => {
      const id = String(u.__id || '');
      if (!id || id === caller.uid) return false;
      if (followingSet.has(id) || hiddenAuthors.has(id)) return false;
      const st = String(u.accountStatus || 'active').toLowerCase();
      if (st === 'banned' || st === 'suspended' || st === 'deleted') return false;
      return Boolean(u.username || u.displayName);
    })
    .map((u) => {
      const id = String(u.__id || '');
      const mutualScore = (fofScores.get(id) || 0) * 18;
      const uInterests = Array.isArray(u.interests) ? u.interests.map((x) => String(x).toLowerCase()) : [];
      const sharedInterests = uInterests.filter((tag) => viewerInterests.has(tag)).length;
      const popScore = Math.min(25, Math.log10(Math.max(1, Number(u.followerCount || 0)) + 1) * 6);
      const score = mutualScore + sharedInterests * 10 + popScore + (u.isVerified ? 5 : 0);
      return {
        id,
        uid: id,
        displayName: u.displayName || null,
        username: u.username || null,
        photoURL: u.photoURL || null,
        bio: u.bio || '',
        isVerified: u.isVerified === true,
        isCreator: u.isCreator === true,
        followerCount: Number(u.followerCount || 0),
        mutualConnections: fofScores.get(id) || 0,
        reason: (fofScores.get(id) || 0) > 0
          ? `${fofScores.get(id)} mutual connection${fofScores.get(id) === 1 ? '' : 's'}`
          : sharedInterests > 0
          ? 'Shared interests'
          : 'Popular on Arvdoul',
        score: Number(score.toFixed(2)),
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limitCount);

  return {
    success: true,
    recommendations,
    users: recommendations,
  };
}

// ---------------------------------------------------------------------------
// 5. searchGlobalUsers
// ---------------------------------------------------------------------------
export async function handleSearchGlobalUsers(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `searchGlobalUsers:${caller.uid}`, 60, 60);

  const rawQuery = cleanText(body.query || body.q || '', 100);
  const cleanQ = rawQuery.toLowerCase().replace(/^@+/, '');
  const limitCount = Math.max(1, Math.min(50, Number(body.limit || 20)));
  const verifiedOnly = body.verifiedOnly === true;
  const sortBy = cleanText(body.sortBy || 'relevance', 24);
  const tokens = cleanQ.split(/\s+/).filter(Boolean).slice(0, 6);

  const [hiddenAuthors, tokenMatches, prefixMatches] = await Promise.all([
    resolveHiddenAuthorSet(caller.uid),
    tokens.length > 0
      ? firestoreRunQuery('', {
          from: [{ collectionId: 'users' }],
          where: { fieldFilter: { field: { fieldPath: 'searchTokens' }, op: 'ARRAY_CONTAINS', value: { stringValue: tokens[0] } } },
          limit: Math.max(30, limitCount * 2),
        }, { useAdmin: true }).catch(() => [])
      : Promise.resolve([]),
    tokens.length > 0 && tokens[0].length >= 1
      ? firestoreRunQuery('', {
          from: [{ collectionId: 'users' }],
          where: {
            compositeFilter: {
              op: 'AND',
              filters: [
                { fieldFilter: { field: { fieldPath: 'usernameLower' }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: tokens[0] } } },
                { fieldFilter: { field: { fieldPath: 'usernameLower' }, op: 'LESS_THAN_OR_EQUAL', value: { stringValue: `${tokens[0]}\uf8ff` } } },
              ],
            },
          },
          orderBy: [{ field: { fieldPath: 'usernameLower' }, direction: 'ASCENDING' }],
          limit: Math.max(20, limitCount),
        }, { useAdmin: true }).catch(() => [])
      : Promise.resolve([]),
  ]);

  const primaryRows = [...tokenMatches, ...prefixMatches];
  let recentUsers: Array<Record<string, unknown>> = [];
  if (tokens.length === 0 || primaryRows.length < limitCount) {
    const scanLimit = tokens.length === 0 ? Math.max(30, Math.min(60, limitCount * 2)) : 60;
    recentUsers = await firestoreRunQuery('', {
      from: [{ collectionId: 'users' }],
      orderBy: [{ field: { fieldPath: sortBy === 'newest' ? 'createdAt' : 'followerCount' }, direction: 'DESCENDING' }],
      limit: scanLimit,
    }, { useAdmin: true }).catch(() => []);
  }

  const candidates = new Map<string, Record<string, unknown>>();
  for (const row of [...primaryRows, ...recentUsers]) {
    const id = String(row.__id || '');
    if (!id || (id !== caller.uid && hiddenAuthors.has(id))) continue;
    const status = String(row.accountStatus || 'active').toLowerCase();
    if (status === 'banned' || status === 'suspended' || status === 'deleted') continue;
    if (verifiedOnly && row.isVerified !== true) continue;
    candidates.set(id, row);
  }

  const scored: Array<{ user: Record<string, unknown>; score: number }> = [];
  for (const [id, u] of candidates.entries()) {
    const username = String(u.username || '').toLowerCase();
    const displayName = String(u.displayName || '').toLowerCase();
    const infoScope = String((u.privacy as Record<string, unknown> | undefined)?.profileInfo || 'EVERYONE').toLowerCase();
    const canShowInfo = id === caller.uid || infoScope === 'everyone' || infoScope === 'public';
    const bio = canShowInfo ? String(u.bio || '') : '';
    const haystack = `${username} ${displayName} ${bio.toLowerCase()}`;

    let score = 0;
    if (!cleanQ) {
      score = Number(u.followerCount || 0) + 1;
    } else {
      if (username === cleanQ) score += 200;
      else if (username.startsWith(cleanQ)) score += 120;
      else if (username.includes(cleanQ)) score += 60;
      if (displayName === cleanQ) score += 160;
      else if (displayName.startsWith(cleanQ)) score += 90;
      else if (displayName.includes(cleanQ)) score += 45;
      for (const t of tokens) {
        if (haystack.includes(t)) score += 20;
      }
      if (score === 0) continue;
    }

    scored.push({
      score,
      user: {
        id,
        uid: id,
        username: u.username || '',
        displayName: u.displayName || '',
        bio,
        photoURL: u.photoURL || null,
        followerCount: Number(u.followerCount || 0),
        isVerified: u.isVerified === true,
        isCreator: u.isCreator === true,
        isPrivate: u.isPrivate === true,
      },
    });
  }

  scored.sort((a, b) =>
    sortBy === 'followers_desc' || sortBy === 'popular'
      ? Number(b.user.followerCount || 0) - Number(a.user.followerCount || 0) || b.score - a.score
      : b.score - a.score || Number(b.user.followerCount || 0) - Number(a.user.followerCount || 0)
  );

  return {
    success: true,
    users: scored.slice(0, limitCount).map((s) => s.user),
    hasMore: false,
    nextCursor: null,
  };
}

// ---------------------------------------------------------------------------
// 6. searchMessages
// ---------------------------------------------------------------------------
export async function handleSearchMessages(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `searchMessages:${caller.uid}`, 45, 60);

  const query = cleanText(body.query || '', 120).toLowerCase();
  if (!query || query.length < 2) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Search query must be at least 2 characters.');
  }
  const conversationId = typeof body.conversationId === 'string' && body.conversationId.trim()
    ? body.conversationId.trim()
    : null;
  const limitCount = Math.max(1, Math.min(50, Number(body.limit || 25)));

  let convIds: string[] = [];
  if (conversationId) {
    const conv = await firestoreGetDoc(`conversations/${conversationId}`, { useAdmin: true });
    if (!conv || !Array.isArray(conv.participants) || !conv.participants.includes(caller.uid)) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'You do not have access to this conversation.');
    }
    if (conv.type === 'direct') {
      const other = conv.participants.map(String).find((p) => p !== caller.uid);
      if (other && (await checkBlockedPairServer(caller.uid, other, caller.token))) {
        return { success: true, results: [] };
      }
    }
    convIds = [conversationId];
  } else {
    const convs = await firestoreRunQuery('', {
      from: [{ collectionId: 'conversations' }],
      where: { fieldFilter: { field: { fieldPath: 'participants' }, op: 'ARRAY_CONTAINS', value: { stringValue: caller.uid } } },
      limit: 20,
    }, { useAdmin: true });
    convIds = convs.map((c) => String(c.__id || '')).filter(Boolean);
  }

  const hiddenAuthors = await resolveHiddenAuthorSet(caller.uid);
  const results: Array<Record<string, unknown>> = [];

  for (const cid of convIds) {
    if (results.length >= limitCount) break;
    const msgs = await firestoreRunQuery(`conversations/${cid}`, {
      from: [{ collectionId: 'messages' }],
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 50,
    }, { useAdmin: true }).catch(() => []);
    for (const m of msgs) {
      if (m.isDeleted === true || m.deleted === true) continue;
      const senderId = String(m.senderId || '');
      if (senderId && senderId !== caller.uid && hiddenAuthors.has(senderId)) continue;
      const text = String(m.content || m.text || '');
      if (text.toLowerCase().includes(query)) {
        results.push({
          id: m.__id,
          conversationId: cid,
          senderId,
          content: text,
          createdAt: m.createdAt || null,
        });
        if (results.length >= limitCount) break;
      }
    }
  }

  return { success: true, results };
}

// ---------------------------------------------------------------------------
// 7. deleteUserData (GDPR / Account Deletion — preserves Identity Toolkit cleanup)
// ---------------------------------------------------------------------------
export async function handleDeleteUserData(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  _body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `deleteUserData:${caller.uid}`, 3, 300);

  const uid = caller.uid;
  const now = new Date();
  const cleanupWarnings: string[] = [];

  const existingProfile = await firestoreGetDoc(`users/${uid}`, { useAdmin: true }).catch((err) => {
    cleanupWarnings.push(`profileRead:${err instanceof Error ? err.message : 'failed'}`);
    return null;
  });
  const oldUsername = typeof existingProfile?.username === 'string'
    ? existingProfile.username.toLowerCase().trim()
    : '';

  const tombstone = {
    accountStatus: 'deleted',
    isDeleted: true,
    deletedAt: now,
    updatedAt: now,
    displayName: 'Deleted User',
    username: `deleted_${uid.slice(0, 8)}`,
    usernameLower: `deleted_${uid.slice(0, 8)}`,
    displayNameLower: 'deleted user',
    bio: '',
    photoURL: null,
    email: null,
    phoneNumber: null,
    searchTokens: [],
  };

  await firestorePatchDoc(`users/${uid}`, tombstone, { useAdmin: true }).catch((err) => {
    cleanupWarnings.push(`usersTombstone:${err instanceof Error ? err.message : 'failed'}`);
    return null;
  });
  await Promise.all([
    firestoreDeleteDoc(`users_private/${uid}`).catch((err) => {
      cleanupWarnings.push(`usersPrivate:${err instanceof Error ? err.message : 'failed'}`);
    }),
    firestoreDeleteDoc(`user_settings/${uid}`).catch((err) => {
      cleanupWarnings.push(`userSettings:${err instanceof Error ? err.message : 'failed'}`);
    }),
    firestoreDeleteDoc(`user_presence/${uid}`).catch((err) => {
      cleanupWarnings.push(`userPresence:${err instanceof Error ? err.message : 'failed'}`);
    }),
  ]);

  if (oldUsername && !oldUsername.startsWith('deleted_')) {
    const handleDoc = await firestoreGetDoc(`usernames/${oldUsername}`, { useAdmin: true }).catch(() => null);
    if (handleDoc?.userId === uid) {
      await firestoreDeleteDoc(`usernames/${oldUsername}`).catch((err) => {
        cleanupWarnings.push(`usernameRelease:${err instanceof Error ? err.message : 'failed'}`);
      });
    }
  }

  // Soft-delete owned posts, stories (both ownerId & userId shapes), and active FCM tokens across bounded pages.
  const collectActiveOwnedDocs = async (collectionId: string, fieldPath: string, limitPerPage: number, maxPages: number) => {
    const allIds = new Set<string>();
    for (let page = 0; page < maxPages; page += 1) {
      const batch = await firestoreRunQuery('', {
        from: [{ collectionId }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              { fieldFilter: { field: { fieldPath }, op: 'EQUAL', value: { stringValue: uid } } },
              { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
            ],
          },
        },
        limit: limitPerPage,
      }, { useAdmin: true }).catch(() => null);

      const rows = batch ?? await firestoreRunQuery('', {
        from: [{ collectionId }],
        where: { fieldFilter: { field: { fieldPath }, op: 'EQUAL', value: { stringValue: uid } } },
        limit: limitPerPage,
      }, { useAdmin: true }).catch(() => []);

      const newIds: string[] = [];
      for (const row of rows) {
        if (row.__id && row.isDeleted !== true && !allIds.has(String(row.__id))) {
          allIds.add(String(row.__id));
          newIds.push(String(row.__id));
        }
      }
      if (newIds.length > 0) {
        const pageWrites = newIds.map((docId) => ({
          update: {
            name: fullFirestoreDocResourceName(`${collectionId}/${docId}`),
            fields: encodeFirestoreFields({ isDeleted: true, status: 'deleted', deletedAt: now, updatedAt: now }),
          },
          updateMask: { fieldPaths: ['isDeleted', 'status', 'deletedAt', 'updatedAt'] },
        }));
        for (let i = 0; i < pageWrites.length; i += 200) {
          await firestoreCommitWrites(pageWrites.slice(i, i + 200)).catch((err) => {
            cleanupWarnings.push(`${collectionId}Commit:${err instanceof Error ? err.message : 'failed'}`);
          });
        }
      }
      if (rows.length < limitPerPage || newIds.length === 0) break;
    }
  };

  await Promise.all([
    collectActiveOwnedDocs('posts', 'authorId', 200, 10),
    collectActiveOwnedDocs('stories', 'ownerId', 100, 10),
    collectActiveOwnedDocs('stories', 'userId', 100, 10),
  ]);

  const userTokens = await firestoreRunQuery(`users/${uid}`, {
    from: [{ collectionId: 'fcm_tokens' }],
    limit: 200,
  }, { useAdmin: true }).catch(() => []);

  const tokenDeletes = userTokens
    .filter((tok) => Boolean(tok.__id))
    .map((tok) => ({
      delete: fullFirestoreDocResourceName(`users/${uid}/fcm_tokens/${String(tok.__id)}`),
    }));
  for (let i = 0; i < tokenDeletes.length; i += 200) {
    await firestoreCommitWrites(tokenDeletes.slice(i, i + 200)).catch((err) => {
      cleanupWarnings.push(`fcmTokensCommit:${err instanceof Error ? err.message : 'failed'}`);
    });
  }

  // Deactivate/purge Supabase push tokens in the canonical `push_device_tokens` table.
  const { error: tokenDelErr } = await supabase
    .from('push_device_tokens')
    .delete()
    .eq('firebase_uid', uid);
  if (tokenDelErr) {
    cleanupWarnings.push(`pushDeviceTokens:${tokenDelErr.message}`);
  }

  // Enqueue durable async Supabase Storage & media_assets erasure via outbox-worker.
  const lifecycleIdemKey = `account_delete:${uid}`;
  const { error: lifecycleErr } = await supabase
    .from('account_lifecycle_jobs')
    .upsert(
      {
        idempotency_key: lifecycleIdemKey,
        firebase_uid: uid,
        job_type: 'delete',
        status: 'queued',
        firebase_cleaned: cleanupWarnings.length === 0,
        supabase_media_cleaned: false,
        last_error: cleanupWarnings.length ? cleanupWarnings.join('; ').slice(0, 500) : null,
      },
      { onConflict: 'idempotency_key' },
    );
  if (lifecycleErr) {
    cleanupWarnings.push(`accountLifecycleJob:${lifecycleErr.message}`);
  }

  // Revoke refresh tokens and delete the Firebase Auth account via Identity Toolkit.
  await revokeFirebaseRefreshTokens(uid).catch((err) => {
    cleanupWarnings.push(`revokeTokens:${err instanceof Error ? err.message : 'failed'}`);
  });
  const projectId = getFirebaseProjectId();
  const idToken = await getGoogleAccessToken([FIREBASE_SCOPES.IDENTITY]);
  const delRes = await fetch(
    `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:delete`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ localId: uid }),
    },
  );
  if (!delRes.ok) {
    const errText = await delRes.text().catch(() => '');
    throw new GatewayHttpError(503, 'functions/unavailable', `Identity Toolkit delete failed (${delRes.status}): ${errText.slice(0, 120)}`);
  }

  return {
    success: true,
    uid,
    deleted: true,
    authUserDeleted: true,
    status: lifecycleErr ? 'completely_deleted' : 'partial_async_queued',
    lifecycleJobQueued: !lifecycleErr,
    cleanupWarnings,
  };
}

// ---------------------------------------------------------------------------
// 8 & 9. AI Caption & AI Content Generation (fails closed when unconfigured)
// ---------------------------------------------------------------------------
function getOpenAiKey(): string {
  return String(Deno.env.get('AI_OPENAI_API_KEY') || Deno.env.get('OPENAI_API_KEY') || '').trim();
}

export async function handleGenerateCaptionForImage(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await enforceRateLimit(supabase, `generateCaptionForImage:${caller.uid}`, 20, 60);
  const apiKey = getOpenAiKey();
  if (!apiKey) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'AI captioning provider is not configured on the server.');
  }

  const imageUrl = safeHttpUrl(body.imageUrl);
  const contextText = cleanText(body.context || body.tone || 'social post', 200);
  if (!imageUrl) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid imageUrl is required.');
  }

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      max_tokens: 180,
      messages: [
        { role: 'system', content: 'Generate one concise, engaging social media caption and up to 4 relevant hashtags.' },
        {
          role: 'user',
          content: [
            { type: 'text', text: `Context/tone: ${contextText}` },
            { type: 'image_url', image_url: { url: imageUrl } },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new GatewayHttpError(503, 'functions/unavailable', `AI caption service failed (${res.status}).`);
  }
  const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const caption = String(json?.choices?.[0]?.message?.content || '').trim();
  if (!caption) {
    throw new GatewayHttpError(503, 'functions/unavailable', 'AI caption provider returned an empty response.');
  }
  return { success: true, caption };
}

export async function handleGenerateAIContent(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await enforceRateLimit(supabase, `generateAIContent:${caller.uid}`, 20, 60);
  const apiKey = getOpenAiKey();
  if (!apiKey) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'AI Studio provider is not configured on the server.');
  }

  const prompt = cleanText(body.prompt || body.topic || '', 1200);
  const mode = cleanText(body.mode || 'post', 40);
  if (!prompt) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'prompt is required.');
  }

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      max_tokens: 450,
      messages: [
        { role: 'system', content: `You help creators draft concise ${mode} content for Arvdoul. Return plain text ready for editing.` },
        { role: 'user', content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new GatewayHttpError(503, 'functions/unavailable', `AI content provider failed (${res.status}).`);
  }
  const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const content = String(json?.choices?.[0]?.message?.content || '').trim();
  if (!content) {
    throw new GatewayHttpError(503, 'functions/unavailable', 'AI content provider returned an empty response.');
  }
  return { success: true, content, mode };
}

export { firestoreBatchGetDocs };
