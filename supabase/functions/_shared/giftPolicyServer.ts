import { firestoreGetDoc, firestoreRunQuery } from './firebaseAdminRest.ts';
import { GatewayHttpError, checkBlockedPairServer } from './supabaseClient.ts';

async function followEdgeExists(fromUid: string, toUid: string, callerToken: string): Promise<boolean> {
  const rows = await firestoreRunQuery(
    '',
    {
      from: [{ collectionId: 'follows' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'followerId' }, op: 'EQUAL', value: { stringValue: fromUid } } },
            { fieldFilter: { field: { fieldPath: 'followingId' }, op: 'EQUAL', value: { stringValue: toUid } } },
          ],
        },
      },
      limit: 1,
    },
    { callerToken },
  ).catch(() => []);
  return rows.length > 0;
}

// The recipient's settings are owner-readable only. Read them with server
// credentials; if that read fails we cannot know the policy, so fail closed
// instead of silently defaulting a `none` recipient to `everyone`.
export async function assertRecipientGiftPolicy(recipientUid: string, senderUid: string, callerToken: string) {
  if (await checkBlockedPairServer(senderUid, recipientUid, callerToken)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Transactions are blocked between these accounts.');
  }
  let settings: Record<string, unknown> | null;
  let recipientProfile: Record<string, unknown> | null;
  try {
    [settings, recipientProfile] = await Promise.all([
      firestoreGetDoc(`user_settings/${recipientUid}`, { useAdmin: true }),
      firestoreGetDoc(`users/${recipientUid}`, { useAdmin: true }),
    ]);
  } catch (err) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      `Gift policy could not be verified: ${err instanceof Error ? err.message : 'Firestore read failed'}`,
    );
  }
  // The Settings screen writes `users/{uid}.settings.privacy` (the legacy
  // server reads it) and mirrors notification preferences to `user_settings`.
  // Read both so a recipient's "nobody" choice is enforced on the Edge path
  // too, instead of defaulting to `everyone` when only one copy exists.
  const settingsPrivacy = settings?.privacy as Record<string, unknown> | undefined;
  const profilePrivacy = (recipientProfile?.settings as Record<string, unknown> | undefined)?.privacy as Record<string, unknown> | undefined;
  // `users/{uid}.settings.privacy` is the current copy written by the Settings
  // screen; `user_settings.privacy` is legacy. Merge with the current copy last
  // so a stale legacy default cannot reopen gifts the recipient disabled.
  const privacy: Record<string, unknown> = { ...(settingsPrivacy || {}), ...(profilePrivacy || {}) };
  const policy = String(privacy?.whoCanSendGifts || 'everyone').toLowerCase();
  if (policy === 'none' || policy === 'nobody') {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'This creator is not accepting gifts or tips.');
  }
  if (policy === 'friends' || policy === 'connections' || policy === 'followers') {
    // Resolve by actor fields, not a deterministic id: legacy follow rows can
    // have an arbitrary id, and a missing point read would falsely deny a real
    // follower.
    const forward = await followEdgeExists(senderUid, recipientUid, callerToken);
    if (!forward) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'Recipient limits gifts to followers/connections.');
    }
    if (policy === 'friends' || policy === 'connections') {
      const reverse = await followEdgeExists(recipientUid, senderUid, callerToken);
      if (!reverse) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Recipient limits gifts to mutual friends.');
      }
    }
  }
}

// A gift is a read of the post plus a transfer to its author. A private,
// followers-only or friends-only post must not be giftable just because the
// sender knows its id; mirror `postDataReadable` / functions/postAccess.js.
export async function assertPostVisibleForGift(
  post: Record<string, unknown>,
  senderUid: string,
  callerToken: string,
) {
  const authorId = String(post.authorId || '');
  if (!authorId) throw new GatewayHttpError(500, 'functions/internal', 'Post has no author.');
  if (post.isDeleted === true) throw new GatewayHttpError(404, 'functions/not-found', 'Post not found.');
  if (post.status !== 'published') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This post is not available for gifts.');
  }
  if (post.moderationStatus === 'removed' || post.moderationStatus === 'rejected') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This post is not available for gifts.');
  }
  const visibility = String(post.visibility || 'public');
  if (visibility === 'community') {
    const communityId = String(post.communityId || '');
    if (!communityId) throw new GatewayHttpError(404, 'functions/not-found', 'Community post has no community.');
    const community = await firestoreGetDoc(`communities/${communityId}`, { callerToken }).catch(() => null);
    if (!community) throw new GatewayHttpError(403, 'functions/permission-denied', 'This post is not available to you.');
    const members = (community.members && typeof community.members === 'object')
      ? community.members as Record<string, unknown>
      : {};
    if (String(community.privacy || 'public') !== 'public' && !members[senderUid]) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'This post is not available to you.');
    }
    return;
  }
  if (visibility !== 'public' && visibility !== 'followers' && visibility !== 'friends') {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'This post is not available to you.');
  }
  const needsFollow = visibility === 'followers' || visibility === 'friends' || post.authorIsPrivate !== false;
  if (needsFollow) {
    const follow = await firestoreGetDoc(`follows/${senderUid}_${authorId}`, { callerToken }).catch(() => null);
    if (!follow) throw new GatewayHttpError(403, 'functions/permission-denied', 'This post is not available to you.');
  }
  if (visibility === 'friends') {
    const reverse = await firestoreGetDoc(`follows/${authorId}_${senderUid}`, { callerToken }).catch(() => null);
    if (!reverse) throw new GatewayHttpError(403, 'functions/permission-denied', 'This post is not available to you.');
  }
}
