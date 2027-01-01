// supabase/functions/_shared/profileIdentityHandlers.ts
//
// Server-side resolution for QR identity codes and profile deep links. A QR
// payload is only an address, never a credential: this handler re-resolves the
// stable uid/handle against Firestore with Admin credentials, checks both block
// directions and the target's privacy state, and returns only the public
// identity card. The client still performs the ordinary profile read after it
// navigates, so profile_info/creator scopes remain enforced by their own rules.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { firestoreGetDoc, firestoreRunQuery, getFirebaseAdminAvailability } from './firebaseAdminRest.ts';
import {
  GatewayHttpError,
  checkBlockedPairServer,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';

const ID_RE = /^[A-Za-z0-9_.-]{2,128}$/;

function cleanTarget(raw: unknown): string {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/^ARV-/i, '')
    .slice(0, 128);
}

function requireAdminCreds(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'Server database credentials are not configured yet (FIREBASE_SERVICE_ACCOUNT_JSON).',
    );
  }
}

async function resolveUid(target: string): Promise<string | null> {
  const direct = await firestoreGetDoc(`users/${target}`, { useAdmin: true }).catch(() => null);
  if (direct) return target;
  const handle = target.toLowerCase();
  for (const collection of ['usernames', 'previous_usernames']) {
    const row = await firestoreGetDoc(`${collection}/${handle}`, { useAdmin: true }).catch(() => null);
    const uid = row?.userId ? String(row.userId) : '';
    if (uid && ID_RE.test(uid)) return uid;
  }
  return null;
}

export async function handleResolveProfileIdentity(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const target = cleanTarget(body.target || body.handle || body.uid);
  if (!target || !ID_RE.test(target)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid profile target is required.');
  }
  requireAdminCreds();
  await enforceRateLimit(supabase, `profile_identity:${caller.uid}`, 90, 60);

  const uid = await resolveUid(target);
  if (!uid) {
    throw new GatewayHttpError(404, 'functions/not-found', 'Profile not found.');
  }

  const profile = await firestoreGetDoc(`users/${uid}`, { useAdmin: true });
  if (!profile) {
    throw new GatewayHttpError(404, 'functions/not-found', 'Profile not found.');
  }
  if (profile.accountStatus === 'banned' || profile.accountStatus === 'suspended' || profile.isDeleted === true) {
    return { success: true, available: false, reason: 'unavailable' };
  }

  if (uid !== caller.uid && await checkBlockedPairServer(caller.uid, uid)) {
    return { success: true, available: false, reason: 'blocked' };
  }

  let isFollowing = false;
  if (uid !== caller.uid) {
    // Follow edges are normally the canonical `{follower}_{following}` id, but
    // pre-migration edges may carry an arbitrary id. Resolve both shapes; a
    // failed lookup fails closed to "not following", never to "visible".
    isFollowing = Boolean(await firestoreGetDoc(`follows/${caller.uid}_${uid}`, { useAdmin: true }).catch(() => null));
    if (!isFollowing) {
      try {
        const rows = await firestoreRunQuery('', {
          from: [{ collectionId: 'follows' }],
          where: {
            compositeFilter: {
              op: 'AND',
              filters: [
                { fieldFilter: { field: { fieldPath: 'followerId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
                { fieldFilter: { field: { fieldPath: 'followingId' }, op: 'EQUAL', value: { stringValue: uid } } },
              ],
            },
          },
          limit: 1,
        }, { useAdmin: true });
        isFollowing = rows.length > 0;
      } catch {
        isFollowing = false;
      }
    }
  }
  if (profile.isPrivate === true && uid !== caller.uid && !isFollowing) {
    return { success: true, available: false, reason: 'private' };
  }

  return {
    success: true,
    available: true,
    id: uid,
    uid,
    username: String(profile.username || ''),
    displayName: String(profile.displayName || profile.username || ''),
    photoURL: profile.photoURL ? String(profile.photoURL) : null,
    isPrivate: profile.isPrivate === true,
    isFollowing,
  };
}
