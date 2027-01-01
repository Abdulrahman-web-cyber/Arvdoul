// supabase/functions/_shared/relationshipHandlers.ts
//
// Server-owned relationship list reads. Firestore list rules cannot safely
// evaluate get() on a field a query does not constrain, so a third party's
// following/followers list is resolved here with Admin credentials after the
// caller, target privacy, block state and relationship are verified.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  encodeFirestoreValue,
  firestoreGetDoc,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
} from './firebaseAdminRest.ts';
import {
  GatewayHttpError,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';

export type RelationshipListKind = 'followers' | 'following' | 'friends';

export interface RelationshipListCursor {
  id: string;
  order: string;
}

export interface RelationshipVisibilityInput {
  isOwner: boolean;
  isPrivate: boolean;
  scope: string;
  isFollower: boolean;
  isConnection: boolean;
}

/**
 * Pure decision used by the handler and its tests. A private target requires
 * a follower/connection relationship regardless of the section scope; a
 * non-public scope narrows access further.
 */
export function canViewRelationshipList(input: RelationshipVisibilityInput): boolean {
  if (input.isOwner) return true;
  if (input.isPrivate && !input.isFollower && !input.isConnection) return false;
  switch (input.scope) {
    case 'EVERYONE':
      return true;
    case 'FOLLOWERS':
      return input.isFollower || input.isConnection;
    case 'CONNECTIONS':
      return input.isConnection;
    default:
      return false;
  }
}

function cleanId(raw: unknown): string {
  return String(raw || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 128);
}

function cleanKind(raw: unknown): RelationshipListKind {
  const kind = String(raw || '');
  if (kind === 'followers' || kind === 'following' || kind === 'friends') return kind;
  throw new GatewayHttpError(400, 'functions/invalid-argument', 'kind must be followers, following or friends.');
}

function readPrivacyScope(user: Record<string, unknown>, section: string): string {
  const privacy = user.privacy && typeof user.privacy === 'object'
    ? user.privacy as Record<string, unknown>
    : {};
  return String(privacy[section] || 'EVERYONE').toUpperCase();
}

function readCursor(raw: unknown): RelationshipListCursor | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const id = cleanId(rec.id);
  const order = String(rec.order || '').slice(0, 256);
  if (!id || !order) return null;
  return { id, order };
}

async function edgeExists(path: string): Promise<boolean> {
  return Boolean(await firestoreGetDoc(path, { useAdmin: true }));
}

export async function handleGetRelationshipList(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const targetUid = cleanId(body.userId || body.targetUid);
  if (!targetUid) throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid userId is required.');
  const kind = cleanKind(body.kind);
  const limit = Math.min(Math.max(1, Number(body.limit) || 50), 100);
  const cursor = readCursor(body.cursor);

  await enforceRateLimit(supabase, `relationship_list:${caller.uid}`, 120, 60);

  const target = await firestoreGetDoc(`users/${targetUid}`, { useAdmin: true });
  if (!target) throw new GatewayHttpError(404, 'functions/not-found', 'Profile not found.');

  const [outBlock, inBlock, viewerFollowsTarget, targetFollowsViewer] = await Promise.all([
    edgeExists(`blocks/${caller.uid}_${targetUid}`),
    edgeExists(`blocks/${targetUid}_${caller.uid}`),
    edgeExists(`follows/${caller.uid}_${targetUid}`),
    edgeExists(`follows/${targetUid}_${caller.uid}`),
  ]);
  if (outBlock || inBlock) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Relationship list is not available.');
  }

  const isOwner = caller.uid === targetUid;
  const section = kind === 'followers' ? 'followersList' : 'followingList';
  const allowed = canViewRelationshipList({
    isOwner,
    isPrivate: target.isPrivate === true,
    scope: readPrivacyScope(target, section),
    isFollower: viewerFollowsTarget,
    isConnection: viewerFollowsTarget && targetFollowsViewer,
  });
  if (!allowed) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Relationship list is not available.');
  }

  const field = kind === 'followers' ? 'followingId' : 'followerId';
  const orderField = kind === 'followers' ? 'followerId' : 'followingId';
  const pickField = orderField;
  const structuredQuery: Record<string, unknown> = {
    from: [{ collectionId: 'follows' }],
    where: {
      fieldFilter: {
        field: { fieldPath: field },
        op: 'EQUAL',
        value: { stringValue: targetUid },
      },
    },
    orderBy: [
      { field: { fieldPath: orderField }, direction: 'ASCENDING' },
      { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
    ],
    limit: limit + 1,
  };
  if (cursor) {
    structuredQuery.startAt = {
      values: [
        encodeFirestoreValue(cursor.order),
        { referenceValue: fullFirestoreDocResourceName(`follows/${cursor.id}`) },
      ],
    };
  }

  const rows = await firestoreRunQuery('', structuredQuery, { useAdmin: true });
  const deduped = cursor ? rows.filter((row) => String(row.__id || '') !== cursor.id) : rows;
  let ids = deduped.map((row) => String(row[pickField] || '')).filter(Boolean);

  if (kind === 'friends') {
    // A friend is a mutual follow. Check the reverse edges in one batch; the
    // page is bounded, so this is not an N+1 read.
    const reverse = await Promise.all(ids.map((id) => edgeExists(`follows/${targetUid}_${id}`)));
    ids = ids.filter((_id, index) => reverse[index]);
  }

  const pageIds = ids.slice(0, limit);
  const hasMore = ids.length > limit;
  const lastServed = pageIds.length > 0
    ? deduped.find((row) => String(row[pickField] || '') === pageIds[pageIds.length - 1])
    : null;
  const nextCursor = hasMore && lastServed
    ? { id: String(lastServed.__id || ''), order: String(lastServed[orderField] || '') }
    : null;

  return {
    success: true,
    ids: pageIds,
    hasMore,
    nextCursor,
    count: pageIds.length,
  };
}
