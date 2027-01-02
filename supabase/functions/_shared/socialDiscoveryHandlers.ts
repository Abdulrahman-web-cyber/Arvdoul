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
  parseTimestampMs,
  revokeFirebaseRefreshTokens,
} from './firebaseAdminRest.ts';
import {
  GatewayHttpError,
  checkBlockedPairServer,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';
import { recordProductEvent } from './productAnalytics.ts';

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

const ALLOWED_VIBE_TYPES = new Set(['image', 'video', 'text', 'audio', 'event']);
const ALLOWED_VIBE_AUDIENCES = new Set(['public', 'followers', 'connections', 'close_circle', 'selected', 'private']);
const ALLOWED_VIBE_POLICIES = new Set(['everyone', 'followers', 'connections', 'close_circle', 'nobody']);

function normalizeVibeAudience(raw: unknown): string {
  const s = String(raw || 'public').toLowerCase().trim();
  if (s === 'friends') return 'connections';
  if (s === 'close_friends') return 'close_circle';
  if (s === 'only_me') return 'private';
  return ALLOWED_VIBE_AUDIENCES.has(s) ? s : 'public';
}

function normalizeVibePolicy(raw: unknown, fallback: unknown, legacyFlag: unknown): string {
  if (legacyFlag === false) return 'nobody';
  if (typeof raw === 'string' && ALLOWED_VIBE_POLICIES.has(raw.toLowerCase())) {
    return raw.toLowerCase();
  }
  if (typeof fallback === 'string' && ALLOWED_VIBE_POLICIES.has(fallback.toLowerCase())) {
    return fallback.toLowerCase();
  }
  return 'everyone';
}

function randomFirestoreLikeId(prefix = ''): string {
  const raw = crypto.randomUUID().replace(/-/g, '');
  return prefix ? `${prefix}${raw.slice(0, 16)}` : raw.slice(0, 20);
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

  const typeRaw = cleanText(body.type || 'image', 24).toLowerCase();
  if (!ALLOWED_VIBE_TYPES.has(typeRaw)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Unsupported Vibe type.');
  }

  let visibility = normalizeVibeAudience(body.visibility ?? body.privacy ?? 'public');
  const selectedUserIds = Array.isArray(body.selectedUserIds)
    ? Array.from(new Set(body.selectedUserIds.map((id) => String(id || '').trim()).filter((id) => id && id !== caller.uid))).slice(0, 100)
    : [];
  if (visibility === 'selected' && selectedUserIds.length === 0) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Select at least one recipient.');
  }

  const content = cleanText(body.content ?? body.caption ?? body.text ?? '', 500);
  if (typeRaw === 'text' && !content) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Text Vibe requires content.');
  }

  // Normalize media payload (supports canonical `body.media` object and legacy `body.mediaUrl`)
  let media: Record<string, unknown> | null = null;
  const rawMedia = body.media && typeof body.media === 'object' ? (body.media as Record<string, unknown>) : null;
  const legacyMediaUrl = safeHttpUrl(body.mediaUrl);
  if (['image', 'video', 'audio'].includes(typeRaw)) {
    const mediaUrl = safeHttpUrl(rawMedia?.url ?? legacyMediaUrl);
    const mediaPath = typeof rawMedia?.path === 'string' ? rawMedia.path.trim() : '';
    if (!mediaUrl) {
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'Uploaded media reference is required.');
    }
    if (mediaPath && !mediaPath.startsWith(`stories/${caller.uid}/`)) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'Media path does not belong to creator.');
    }
    const coverUrl = safeHttpUrl(rawMedia?.coverUrl ?? body.thumbnailUrl);
    const dur = Number(rawMedia?.duration);
    media = {
      url: mediaUrl,
      path: mediaPath,
      size: Number(rawMedia?.size) || 0,
      type: String(rawMedia?.type || ''),
      name: String(rawMedia?.name || '').slice(0, 180),
      ...(coverUrl ? { coverUrl, coverPath: String(rawMedia?.coverPath || '') } : {}),
      ...(Number.isFinite(dur) && dur > 0 ? { duration: Math.min(60, Math.max(1, dur)) } : {}),
    };
  } else if (typeRaw === 'event' && rawMedia && safeHttpUrl(rawMedia.url)) {
    const mediaPath = typeof rawMedia.path === 'string' ? rawMedia.path.trim() : '';
    if (mediaPath && !mediaPath.startsWith(`stories/${caller.uid}/`)) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'Media path does not belong to creator.');
    }
    media = {
      url: safeHttpUrl(rawMedia.url),
      path: mediaPath,
      size: Number(rawMedia.size) || 0,
      type: String(rawMedia.type || 'image/jpeg'),
      name: String(rawMedia.name || '').slice(0, 180),
    };
  }

  let eventData: Record<string, unknown> | null = null;
  if (typeRaw === 'event') {
    const rawEv = body.eventData && typeof body.eventData === 'object' ? (body.eventData as Record<string, unknown>) : {};
    const title = cleanText(rawEv.title || content || '', 120);
    if (!title) {
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'Event Vibe requires a title.');
    }
    const rawCtaUrl = typeof rawEv.ctaUrl === 'string' ? rawEv.ctaUrl.trim() : '';
    const safeCtaUrl = rawCtaUrl ? (rawCtaUrl.startsWith('/') ? rawCtaUrl.slice(0, 500) : safeHttpUrl(rawCtaUrl)) : null;
    if (rawCtaUrl && !safeCtaUrl) {
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'Event CTA URL must use http, https, or /.');
    }
    eventData = {
      title,
      startsAt: typeof rawEv.startsAt === 'string' ? rawEv.startsAt.trim().slice(0, 64) : null,
      location: typeof rawEv.location === 'string' ? rawEv.location.trim().slice(0, 140) : null,
      ctaText: typeof rawEv.ctaText === 'string' && rawEv.ctaText.trim() ? rawEv.ctaText.trim().slice(0, 40) : 'RSVP / Details',
      ctaUrl: safeCtaUrl,
      description: typeof rawEv.description === 'string' ? rawEv.description.trim().slice(0, 300) : null,
    };
  }

  const idempotencyKey = typeof body.idempotencyKey === 'string'
    ? body.idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120)
    : '';
  const requestedStoryId = typeof body.storyId === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(body.storyId)
    ? body.storyId
    : `vibe_${caller.uid.slice(0, 8)}_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;

  if (typeof body.storyId === 'string') {
    const existingStory = await firestoreGetDoc(`stories/${requestedStoryId}`, { useAdmin: true }).catch(() => null);
    if (existingStory && existingStory.userId && existingStory.userId !== caller.uid) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'That story id belongs to another account.');
    }
  }

  if (idempotencyKey) {
    const existingIdem = await firestoreGetDoc(`vibe_idempotency/${caller.uid}_${idempotencyKey}`, { useAdmin: true }).catch(() => null);
    const existingId = typeof existingIdem?.storyId === 'string' ? existingIdem.storyId : '';
    if (existingId) {
      const existingStory = await firestoreGetDoc(`stories/${existingId}`, { useAdmin: true }).catch(() => null);
      if (existingStory) {
        const expMs = toMs(existingStory.expiresAt) || (Date.now() + 24 * 3600000);
        return {
          success: true,
          deduped: true,
          storyId: existingId,
          id: existingId,
          expiresAtMs: expMs,
          expiresAt: new Date(expMs).toISOString(),
          stickersMaterialized: true,
        };
      }
    }
  }

  const userDoc = await firestoreGetDoc(`users/${caller.uid}`, { useAdmin: true }).catch(() => null);
  const userSettings = (userDoc?.settings && typeof userDoc.settings === 'object')
    ? (userDoc.settings as Record<string, unknown>)
    : {};
  const userVibeSettings = (userSettings.vibes && typeof userSettings.vibes === 'object')
    ? (userSettings.vibes as Record<string, unknown>)
    : {};
  const shouldAutoArchive = userVibeSettings.autoArchive !== false;
  const authorIsPrivate = userDoc?.isPrivate === true;

  if (authorIsPrivate && visibility === 'public') visibility = 'followers';

  if (shouldAutoArchive && typeof body.storyId === 'string') {
    const existingArchive = await firestoreGetDoc(`archived_stories/${requestedStoryId}`, { useAdmin: true }).catch(() => null);
    if (existingArchive && existingArchive.userId && existingArchive.userId !== caller.uid) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'That archived story id belongs to another account.');
    }
  }

  const whoCanReact = normalizeVibePolicy(body.whoCanReact, userVibeSettings.whoCanReact, body.allowReactions);
  const whoCanReply = normalizeVibePolicy(body.whoCanReply, userVibeSettings.whoCanReply, body.allowReplies);
  const whoCanShare = normalizeVibePolicy(body.whoCanShare, userVibeSettings.whoCanShare || 'followers', body.allowSharing);
  const whoCanSendGifts = normalizeVibePolicy(body.whoCanSendGifts, userVibeSettings.whoCanSendGifts, body.allowGifts);

  const nowMs = Date.now();
  const durationHours = Math.max(1, Math.min(72, Number(body.durationHours || 24)));
  const expiresAtMs = nowMs + durationHours * 3600 * 1000;
  const now = new Date(nowMs);
  const expiresAt = new Date(expiresAtMs);

  const textOverlays = Array.isArray(body.textOverlays) ? body.textOverlays.slice(0, 10) : [];
  const overlayText = textOverlays
    .map((ov) => (ov && typeof ov === 'object' && typeof (ov as { text?: unknown }).text === 'string' ? (ov as { text: string }).text : ''))
    .join(' ');
  const combinedEntityText = `${content} ${overlayText}`.trim();
  const explicitHashtags = Array.isArray(body.hashtags) ? body.hashtags : [];
  const extractedTagMatches = combinedEntityText.match(/#([a-zA-Z0-9_]{1,50})/g) || [];
  const hashtags = Array.from(new Set(
    [...explicitHashtags, ...extractedTagMatches]
      .map((t) => String(t || '').trim().replace(/^#+/, '').toLowerCase().replace(/[^a-z0-9_]/g, ''))
      .filter((t) => t.length > 0 && t.length <= 50),
  )).slice(0, 30).map((t) => `#${t}`);

  const explicitMentions = Array.isArray(body.mentions) ? body.mentions : [];
  const extractedMentionMatches =
    combinedEntityText.match(/(?:^|[\s([{"'.,!?;:\n\r])@([a-zA-Z0-9_][a-zA-Z0-9_.]*)/g) || [];
  const mentions = Array.from(new Set(
    [...explicitMentions, ...extractedMentionMatches.map((m) => m.replace(/^.*@/, ''))]
      .map((m) => String(m || '').trim().replace(/^@+/, '').replace(/\.+$/, '').toLowerCase())
      .filter((m) => m.length >= 2 && m.length <= 30 && /^[a-z0-9_.]+$/.test(m)),
  )).slice(0, 20);

  const durationNum = Number(body.duration);
  const duration = Number.isFinite(durationNum) && durationNum > 0
    ? Math.min(60, Math.max(1, durationNum))
    : (typeRaw === 'video' || typeRaw === 'audio' ? 15 : typeRaw === 'event' ? 7 : 5);

  const rawLinkUrl = typeof body.linkUrl === 'string' && body.linkUrl.trim()
    ? (body.linkUrl.trim().startsWith('/') ? body.linkUrl.trim().slice(0, 500) : safeHttpUrl(body.linkUrl))
    : (typeof eventData?.ctaUrl === 'string' ? eventData.ctaUrl : null);
  const rawCtaUrl = typeof body.ctaUrl === 'string' && body.ctaUrl.trim()
    ? (body.ctaUrl.trim().startsWith('/') ? body.ctaUrl.trim().slice(0, 500) : safeHttpUrl(body.ctaUrl))
    : rawLinkUrl;

  const storyDoc: Record<string, unknown> = {
    id: requestedStoryId,
    userId: caller.uid,
    ownerId: caller.uid,
    authorId: caller.uid,
    authorName: cleanText(userDoc?.displayName || userDoc?.username || '', 120) || null,
    authorUsername: cleanText(userDoc?.username || '', 60) || null,
    authorPhoto: safeHttpUrl(userDoc?.photoURL) || null,
    authorIsPrivate,
    status: 'published',
    processingState: 'done',
    type: typeRaw,
    content,
    hashtags,
    mentions,
    media,
    mediaEdits: body.mediaEdits && typeof body.mediaEdits === 'object' ? body.mediaEdits : null,
    textOverlays,
    drawingPaths: Array.isArray(body.drawingPaths) ? body.drawingPaths.slice(0, 120) : [],
    textStyle: body.textStyle && typeof body.textStyle === 'object' ? body.textStyle : null,
    duration,
    visibility,
    selectedUserIds,
    whoCanReact,
    whoCanReply,
    whoCanShare,
    whoCanSendGifts,
    allowReactions: whoCanReact !== 'nobody',
    allowReplies: whoCanReply !== 'nobody',
    allowGifts: whoCanSendGifts !== 'nobody',
    allowComments: body.allowComments !== false,
    music: body.music && typeof body.music === 'object' ? body.music : null,
    location: body.location ?? eventData?.location ?? null,
    taggedUsers: Array.isArray(body.taggedUsers) ? body.taggedUsers.slice(0, 20) : [],
    backgroundColor: typeof body.backgroundColor === 'string' ? body.backgroundColor : '#000000',
    textColor: typeof body.textColor === 'string' ? body.textColor : '#FFFFFF',
    font: typeof body.font === 'string' ? body.font : 'display',
    isSponsored: false,
    moderationStatus: 'pending',
    stickers: Array.isArray(body.stickers)
      ? body.stickers.slice(0, 10).map((sticker) => {
        const shape = sticker && typeof sticker === 'object' ? sticker as Record<string, unknown> : {};
        const data = shape.data && typeof shape.data === 'object' ? { ...(shape.data as Record<string, unknown>) } : {};
        // A sticker is a public story field. Never let a client put a quiz
        // answer key there; the private key is written separately below.
        delete data.correctOption;
        return { ...shape, data };
      })
      : null,
    collaborators: Array.isArray(body.collaborators) ? body.collaborators.slice(0, 10) : [],
    linkUrl: rawLinkUrl,
    ctaText: typeof body.ctaText === 'string' ? body.ctaText.slice(0, 40) : (typeof eventData?.ctaText === 'string' ? eventData.ctaText : null),
    ctaUrl: rawCtaUrl,
    eventData,
    templateId: typeof body.templateId === 'string' ? body.templateId : null,
    stats: {
      views: 0,
      uniqueViewers: 0,
      completions: 0,
      replays: 0,
      comments: 0,
      shares: 0,
      replies: 0,
      gifts: 0,
      giftCoins: 0,
      totalReactions: 0,
      reactionBreakdown: {},
      reactions: {},
    },
    createdAt: now,
    publishedAt: now,
    updatedAt: now,
    expiresAt,
    isDeleted: false,
  };

  const writes: Array<Record<string, unknown>> = [
    {
      update: {
        name: fullFirestoreDocResourceName(`stories/${requestedStoryId}`),
        fields: encodeFirestoreFields(storyDoc),
      },
    },
  ];

  const rawPoll = body.pollData && typeof body.pollData === 'object' ? (body.pollData as Record<string, unknown>) : null;
  if (rawPoll && typeof rawPoll.question === 'string' && rawPoll.question.trim() && Array.isArray(rawPoll.options)) {
    const cleanOpts = rawPoll.options.map((o) => String(o || '').trim().slice(0, 80)).filter(Boolean).slice(0, 4);
    if (cleanOpts.length >= 2) {
      const pollId = typeof rawPoll.pollId === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(rawPoll.pollId)
        ? rawPoll.pollId
        : randomFirestoreLikeId('vp_');
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`stories/${requestedStoryId}/polls/${pollId}`),
          fields: encodeFirestoreFields({
            question: rawPoll.question.trim().slice(0, 140),
            options: cleanOpts,
            votes: cleanOpts.map(() => 0),
            userVotes: [],
            userChoices: {},
            createdAt: now,
          }),
        },
      });
    }
  }

  const rawQuiz = body.quizData && typeof body.quizData === 'object' ? (body.quizData as Record<string, unknown>) : null;
  if (rawQuiz && typeof rawQuiz.question === 'string' && rawQuiz.question.trim() && Array.isArray(rawQuiz.options)) {
    const cleanOpts = rawQuiz.options.map((o) => String(o || '').trim().slice(0, 80)).filter(Boolean).slice(0, 4);
    if (cleanOpts.length >= 2) {
      const quizId = typeof rawQuiz.quizId === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(rawQuiz.quizId)
        ? rawQuiz.quizId
        : randomFirestoreLikeId('vq_');
      const correctOption = Math.max(0, Math.min(cleanOpts.length - 1, Math.trunc(Number(rawQuiz.correctOption) || 0)));
      // The public quiz carries questions and aggregates only. The answer key
      // is server-only so a Firestore read cannot reveal the solution.
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`stories/${requestedStoryId}/quizzes/${quizId}`),
          fields: encodeFirestoreFields({
            question: rawQuiz.question.trim().slice(0, 140),
            options: cleanOpts,
            answers: {},
            userAnswers: {},
            coinReward: 0,
            createdAt: now,
          }),
        },
      });
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`quiz_answer_keys/${requestedStoryId}_${quizId}`),
          fields: encodeFirestoreFields({
            storyId: requestedStoryId,
            quizId,
            correctOption,
            ownerId: caller.uid,
            createdAt: now,
          }),
        },
      });
    }
  }

  const rawSlider = body.emojiSliderData && typeof body.emojiSliderData === 'object' ? (body.emojiSliderData as Record<string, unknown>) : null;
  if (rawSlider && typeof rawSlider.prompt === 'string' && rawSlider.prompt.trim()) {
    const sliderId = typeof rawSlider.sliderId === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(rawSlider.sliderId)
      ? rawSlider.sliderId
      : randomFirestoreLikeId('vs_');
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`stories/${requestedStoryId}/emoji_sliders/${sliderId}`),
        fields: encodeFirestoreFields({
          prompt: rawSlider.prompt.trim().slice(0, 120),
          emoji: typeof rawSlider.emoji === 'string' && rawSlider.emoji.trim() ? rawSlider.emoji.trim().slice(0, 8) : '🔥',
          sum: 0,
          count: 0,
          average: 0,
          userVotes: [],
          createdAt: now,
        }),
      },
    });
  }

  const rawCountdown = body.countdownData && typeof body.countdownData === 'object' ? (body.countdownData as Record<string, unknown>) : null;
  if (rawCountdown && Number(rawCountdown.seconds) > 0) {
    const countdownId = typeof rawCountdown.countdownId === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(rawCountdown.countdownId)
      ? rawCountdown.countdownId
      : randomFirestoreLikeId('vc_');
    const secs = Math.max(1, Math.min(86400, Math.round(Number(rawCountdown.seconds))));
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`stories/${requestedStoryId}/countdowns/${countdownId}`),
        fields: encodeFirestoreFields({
          title: typeof rawCountdown.title === 'string' && rawCountdown.title.trim() ? rawCountdown.title.trim().slice(0, 80) : 'Countdown',
          seconds: secs,
          endsAt: Number.isFinite(Number(rawCountdown.endsAt)) ? Number(rawCountdown.endsAt) : nowMs + secs * 1000,
          createdAt: now,
        }),
      },
    });
  }

  if (idempotencyKey) {
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`vibe_idempotency/${caller.uid}_${idempotencyKey}`),
        fields: encodeFirestoreFields({
          userId: caller.uid,
          storyId: requestedStoryId,
          createdAt: now,
          expireAt: new Date(nowMs + 7 * 24 * 3600000),
        }),
      },
    });
  }

  if (shouldAutoArchive) {
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`archived_stories/${requestedStoryId}`),
        fields: encodeFirestoreFields({
          ...storyDoc,
          originalStoryId: requestedStoryId,
          archivedAt: now,
          userId: caller.uid,
        }),
      },
    });
  }

  if (visibility !== 'private') {
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`fanout_tasks/story_${requestedStoryId}`),
        fields: encodeFirestoreFields({
          storyId: requestedStoryId,
          ownerId: caller.uid,
          snapshot: {
            id: requestedStoryId,
            userId: caller.uid,
            type: typeRaw,
            visibility,
            createdAt: now,
            expiresAt,
          },
          status: 'pending',
          retries: 0,
          createdAt: now,
          updatedAt: now,
        }),
      },
    });
  }

  await firestoreCommitWrites(writes);
  await recordProductEvent(supabase, {
    userId: caller.uid,
    eventType: 'vibe_created',
    targetType: 'story',
    targetId: requestedStoryId,
    properties: {
      visibility,
      type: typeRaw,
      hasMedia: media !== null,
    },
  });

  return {
    success: true,
    storyId: requestedStoryId,
    id: requestedStoryId,
    expiresAtMs,
    expiresAt: expiresAt.toISOString(),
    stickersMaterialized: true,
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

  // `pageSize` is the Firebase callable contract the client actually sends;
  // `limit` is kept as a legacy alias. Ignoring pageSize silently served a
  // fixed 40-row page on every request.
  const limitCount = Math.max(1, Math.min(80, Number(body.pageSize ?? body.limit ?? 40)));
  const lastStoryId = typeof body.lastStoryId === 'string' && body.lastStoryId.trim()
    ? body.lastStoryId.trim()
    : null;
  const [hiddenAuthors, followingSet, followerRows, eventRows, stories] = await Promise.all([
    resolveHiddenAuthorSet(caller.uid),
    readFollowingSet(caller.uid),
    firestoreRunQuery('', {
      from: [{ collectionId: 'follows' }],
      where: { fieldFilter: { field: { fieldPath: 'followingId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      limit: 500,
    }, { useAdmin: true }).catch(() => []),
    // Owner-scoped client personalisation signals. They are not business
    // metrics; only the caller's own recent actions are read.
    firestoreRunQuery('', {
      from: [{ collectionId: 'user_events' }],
      where: { fieldFilter: { field: { fieldPath: 'userId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      orderBy: [{ field: { fieldPath: 'timestamp' }, direction: 'DESCENDING' }],
      limit: 60,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'stories' }],
      where: { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 160,
    }, { useAdmin: true }),
  ]);

  const topicWeights = new Map<string, number>();
  const authorAffinity = new Map<string, number>();
  for (const event of eventRows) {
    const topics = Array.isArray(event.topics) ? event.topics : [];
    for (const rawTopic of topics.slice(0, 5)) {
      const topic = String(rawTopic || '').trim().toLowerCase().slice(0, 32);
      if (topic) topicWeights.set(topic, (topicWeights.get(topic) || 0) + 1);
    }
    const authorId = String(event.authorId || '').trim();
    if (authorId && authorId !== caller.uid) {
      authorAffinity.set(authorId, (authorAffinity.get(authorId) || 0) + 1);
    }
  }

  const followersOfCallerSet = new Set<string>();
  for (const row of followerRows) {
    if (row.followerId) followersOfCallerSet.add(String(row.followerId));
  }

  const closeCircleOwners = Array.from(new Set(
    stories
      .filter((s) => String(s.visibility || s.privacy || '').toLowerCase() === 'close_circle')
      .map((s) => String(s.userId || s.ownerId || s.authorId || ''))
      .filter((ownerId) => ownerId && ownerId !== caller.uid),
  ));
  const closeCircleDocs = closeCircleOwners.length > 0
    ? await firestoreBatchGetDocs(
      closeCircleOwners.map((ownerId) => `users/${ownerId}/close_circle/${caller.uid}`),
      { useAdmin: true },
    ).catch(() => ({} as Record<string, Record<string, unknown> | null>))
    : {};

  // Legacy Vibes predate `authorIsPrivate`. The Firestore callable resolves
  // missing authors before deciding visibility; the Edge copy must too, or a
  // private account's public Vibe leaks in the callable path.
  const missingPrivacyOwners = Array.from(new Set(
    stories
      .filter((s) => s.authorIsPrivate === undefined && String(s.userId || s.ownerId || s.authorId || '') !== caller.uid)
      .map((s) => String(s.userId || s.ownerId || s.authorId || ''))
      .filter(Boolean),
  ));
  const authorPrivacyDocs = missingPrivacyOwners.length > 0
    ? await firestoreBatchGetDocs(
      missingPrivacyOwners.map((ownerId) => `users/${ownerId}`),
      { useAdmin: true },
    ).catch(() => ({} as Record<string, Record<string, unknown> | null>))
    : {};
  const isPrivateAuthor = (ownerId: string): boolean => {
    const row = authorPrivacyDocs[`users/${ownerId}`];
    // A missing user document is not proof that the author is public.
    return !row || row.isPrivate === true;
  };

  const nowMs = Date.now();
  const ranked = stories
    .filter((s) => {
      const ownerId = String(s.userId || s.ownerId || s.authorId || '');
      if (!ownerId) return false;
      if (s.status === 'removed' || s.status === 'expired' || s.moderationStatus === 'rejected') return false;
      if (ownerId !== caller.uid && hiddenAuthors.has(ownerId)) return false;
      const exp = toMs(s.expiresAt);
      if (ownerId !== caller.uid && exp > 0 && exp <= nowMs) return false;
      const visibility = normalizeVibeAudience(s.visibility ?? s.privacy ?? 'public');
      if (ownerId !== caller.uid) {
        if (visibility === 'private') return false;
        if (visibility === 'selected') {
          const selected = Array.isArray(s.selectedUserIds) ? s.selectedUserIds.map(String) : [];
          if (!selected.includes(caller.uid)) return false;
        } else if (visibility === 'close_circle') {
          if (!closeCircleDocs[`users/${ownerId}/close_circle/${caller.uid}`]) return false;
        } else if (visibility === 'connections') {
          if (!followingSet.has(ownerId) || !followersOfCallerSet.has(ownerId)) return false;
        } else if (visibility === 'followers' && !followingSet.has(ownerId)) {
          return false;
        }
        const authorIsPrivate = s.authorIsPrivate === true
          || (s.authorIsPrivate === undefined && isPrivateAuthor(ownerId));
        if (authorIsPrivate && !followingSet.has(ownerId)) return false;
      }
      return true;
    })
    .map((s) => {
      const ownerId = String(s.userId || s.ownerId || s.authorId || '');
      const stats = (s.stats && typeof s.stats === 'object') ? (s.stats as Record<string, unknown>) : {};
      const views = Number(stats.views ?? s.viewCount ?? s.viewsCount ?? 0);
      const reactions = Number(stats.totalReactions ?? s.reactionCount ?? s.reactionsCount ?? 0);
      const replies = Number(stats.replies ?? s.replyCount ?? s.repliesCount ?? 0);
      const ageHours = Math.max(0.1, (nowMs - toMs(s.createdAt)) / 3_600_000);
      const isFollowing = followingSet.has(ownerId);
      const engagement = views * 0.1 + reactions * 2 + replies * 3;
      const storyTopics = [
        ...(Array.isArray(s.hashtags) ? s.hashtags : []),
        ...(Array.isArray(s.topics) ? s.topics : []),
        ...(Array.isArray(s.tags) ? s.tags : []),
      ];
      const topicBoost = storyTopics.reduce((sum, rawTopic) => {
        const topic = String(rawTopic || '').trim().toLowerCase().slice(0, 32);
        return sum + (topic ? (topicWeights.get(topic) || 0) : 0);
      }, 0);
      const affinityBoost = authorAffinity.get(ownerId) || 0;
      // Affinity is a bounded additive boost. It never outweighs an explicit
      // follow or turns an unverified/private author into a candidate.
      const score = (isFollowing ? 100 : 20) + engagement - ageHours * 2.5
        + Math.min(affinityBoost, 10) * 1.5 + Math.min(topicBoost, 10) * 1.2;
      return { id: s.__id, ...s, _score: score };
    })
    .sort((a, b) => Number(b._score) - Number(a._score))
    .map(({ _score: _ignored, ...rest }) => rest);

  let startIndex = 0;
  if (lastStoryId) {
    const idx = ranked.findIndex((story) => story.id === lastStoryId);
    if (idx !== -1) startIndex = idx + 1;
  }
  const feed = ranked.slice(startIndex, startIndex + limitCount);
  return {
    success: true,
    // The Firebase callable returns `feed`; the client reads `res.feed`. The
    // old `vibes`/`stories`-only response made this callable look empty.
    feed,
    vibes: feed,
    stories: feed,
    hasMore: startIndex + limitCount < ranked.length,
    generatedAt: new Date().toISOString(),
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
  const lastPostId = typeof body.lastPostId === 'string' && body.lastPostId.trim()
    ? body.lastPostId.trim()
    : null;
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
            { fieldFilter: { field: { fieldPath: 'visibility' }, op: 'EQUAL', value: { stringValue: 'public' } } },
            { fieldFilter: { field: { fieldPath: 'authorIsPrivate' }, op: 'EQUAL', value: { booleanValue: false } } },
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
        if (vis !== 'public') return false;
        if (p.authorIsPrivate !== false) return false;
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
    .sort((a, b) => Number(b.personalizationScore) - Number(a.personalizationScore));

  let startIndex = 0;
  if (lastPostId) {
    const idx = scored.findIndex((post) => post.id === lastPostId);
    if (idx !== -1) startIndex = idx + 1;
  }
  const feed = scored.slice(startIndex, startIndex + limitCount);
  const hasMore = startIndex + limitCount < scored.length;
  return {
    success: true,
    // Mirror the Firebase callable's `{ feed, nextCursor, hasMore }` contract.
    // Returning only `posts` made `_getMLPersonalizedFeed` treat every
    // successful response as empty and fall back to local ranking.
    feed,
    posts: feed,
    count: feed.length,
    nextCursor: hasMore ? feed[feed.length - 1]?.id || null : null,
    hasMore,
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
  // Match the server-side feature-flag contract: an override wins, and a
  // missing record uses the registry default (`ai.studio` is default-off).
  // Without this a direct callable works while the UI flag says the feature is
  // disabled, which is a false kill switch.
  const flagRecord = await firestoreGetDoc('feature_flags/ai.studio', { useAdmin: true }).catch(() => null);
  const aiEnabled = flagRecord?.overridden === true
    ? flagRecord.value === true
    : false;
  if (!aiEnabled) {
    throw new GatewayHttpError(412, 'functions/failed-precondition', 'AI Studio is not enabled for this deployment.');
  }
  await enforceRateLimit(supabase, `generateAIContent:${caller.uid}`, 20, 60);
  // The Firebase gateway had a per-user daily budget; the Edge route is the
  // production transport. Bound the request count per day as well, so a
  // scripted caller cannot turn the per-minute limiter into unbounded spend.
  const dailyRequestCap = Math.max(1, Math.floor(Number(Deno.env.get('AI_DAILY_REQUEST_CAP') || 200)));
  await enforceRateLimit(supabase, `generateAIContentDaily:${caller.uid}`, dailyRequestCap, 86_400);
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

// ---------------------------------------------------------------------------
// 12. Conversation unread counts (batched)
// ---------------------------------------------------------------------------
// Per-conversation inbox badges used to require one Firestore subcollection
// query per row (up to 50 network round trips on a single inbox load). This
// reads the fixed 10 shard documents for every conversation in one :batchGet
// and returns only counters whose conversation the caller participates in.
const CONVERSATION_UNREAD_SHARDS = 10;

export async function handleGetConversationUnreadCounts(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `unread_counts:${caller.uid}`, 120, 60, false);
  const conversationIds = [...new Set(
    (Array.isArray(body.conversationIds) ? body.conversationIds : [])
      .map((id) => String(id || '').trim())
      .filter((id) => id && id.length <= 200),
  )].slice(0, 100);
  if (conversationIds.length === 0) return { success: true, counts: {} };

  const conversationDocs = await firestoreBatchGetDocs(
    conversationIds.map((id) => `conversations/${id}`),
    { useAdmin: true },
  ).catch(() => ({} as Record<string, Record<string, unknown> | null>));
  const allowed = conversationIds.filter((id) => {
    const row = conversationDocs[`conversations/${id}`];
    return Array.isArray(row?.participants) && row.participants.map(String).includes(caller.uid);
  });
  if (allowed.length === 0) return { success: true, counts: {} };

  const shardPaths: string[] = [];
  for (const id of allowed) {
    for (let shard = 0; shard < CONVERSATION_UNREAD_SHARDS; shard += 1) {
      shardPaths.push(`unread_counters/unread_${id}_${caller.uid}/shards/${shard}`);
    }
  }
  const shardDocs = await firestoreBatchGetDocs(shardPaths, { useAdmin: true });
  const counts: Record<string, number> = {};
  for (const id of allowed) {
    let total = 0;
    for (let shard = 0; shard < CONVERSATION_UNREAD_SHARDS; shard += 1) {
      const row = shardDocs[`unread_counters/unread_${id}_${caller.uid}/shards/${shard}`];
      if (row) total += Math.max(0, Number(row.count || 0));
    }
    counts[id] = total;
  }
  return { success: true, counts };
}

export { firestoreBatchGetDocs };

// ---------------------------------------------------------------------------
// recordReferral — one-time, server-verified signup attribution
// ---------------------------------------------------------------------------
export async function handleRecordReferral(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `referral:${caller.uid}`, 20, 3600, false);

  const existing = await firestoreGetDoc(`referrals/${caller.uid}`, { useAdmin: true })
    .catch(() => null);
  if (existing) {
    return { success: true, attributed: false, alreadyAttributed: true };
  }

  // New links carry a stable code. Older distributed links carry the raw uid;
  // both are accepted so an already-shared invite never becomes dead.
  const codeInput = cleanText(body.referralCode || '', 32).toUpperCase();
  const legacyInput = cleanText(body.referrerId || '', 128);
  let referrerId = '';
  let resolvedCode = '';
  if (codeInput) {
    const { data: codeUserId, error: codeError } = await supabase.rpc('arvdoul_resolve_referral_code', {
      p_code: codeInput,
    });
    if (codeError) {
      // Do not clear the invite on a transient/missing migration: the client
      // keeps the captured referral and retries later.
      throw new GatewayHttpError(503, 'functions/unavailable', 'Referral code lookup is unavailable.');
    }
    if (typeof codeUserId === 'string' && codeUserId) {
      referrerId = codeUserId;
      resolvedCode = codeInput;
    }
  }
  if (!referrerId && /^[A-Za-z0-9_-]{1,128}$/.test(legacyInput)) {
    referrerId = legacyInput;
  }
  if (!referrerId || !/^[A-Za-z0-9_-]{1,128}$/.test(referrerId)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid referral code is required.');
  }
  if (referrerId === caller.uid) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Self-referrals are not allowed.');
  }

  const [referrer, newUser] = await Promise.all([
    firestoreGetDoc(`users/${referrerId}`, { useAdmin: true }).catch(() => null),
    firestoreGetDoc(`users/${caller.uid}`, { useAdmin: true }).catch(() => null),
  ]);
  if (!referrer || referrer.isDeleted === true) {
    return { success: false, attributed: false, reason: 'referrer_not_found' };
  }
  if (['banned', 'suspended', 'deleted'].includes(String(referrer.accountStatus || '').toLowerCase())) {
    return { success: false, attributed: false, reason: 'referrer_inactive' };
  }
  const newUserCreatedAt = parseTimestampMs(newUser?.createdAt);
  if (newUserCreatedAt > 0 && Date.now() - newUserCreatedAt > 7 * 24 * 60 * 60 * 1000) {
    return { success: false, attributed: false, reason: 'attribution_window_expired' };
  }

  // A referral cap is a proportional anti-farming control, not a reward cap.
  await enforceRateLimit(supabase, `referral_attributed:${referrerId}`, 200, 24 * 60 * 60);

  const source = cleanText(body.source || 'link', 40) || 'link';
  try {
    await firestorePatchDoc(
      `referrals/${caller.uid}`,
      {
        referrerId,
        referrerCode: resolvedCode || null,
        newUserId: caller.uid,
        source,
        status: 'attributed',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      { useAdmin: true, exists: false },
    );
  } catch (error) {
    const raced = await firestoreGetDoc(`referrals/${caller.uid}`, { useAdmin: true })
      .catch(() => null);
    if (raced) return { success: true, attributed: false, alreadyAttributed: true };
    throw error;
  }

  await Promise.all([
    recordProductEvent(supabase, {
      userId: caller.uid,
      eventType: 'referral_attributed',
      targetType: 'user',
      targetId: referrerId,
      properties: { referrerId, source, code: resolvedCode || null },
    }),
    recordProductEvent(supabase, {
      userId: referrerId,
      eventType: 'referral_received',
      targetType: 'user',
      targetId: caller.uid,
      properties: { source },
    }),
  ]);

  return { success: true, attributed: true };
}
